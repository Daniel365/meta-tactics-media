import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { VideoIntelService } from '../video-intel/video-intel.service';
import { SectorMapService } from './sector-map.service';
import { ConfigService } from '../system/config.service';
import { parseProfileInput } from './benchmark-profile';
import { BenchmarkSnapshotService } from './benchmark-snapshot.service';
import { BenchmarkIdentityService } from './benchmark-identity.service';
import { PipelineService } from '../pipeline/pipeline.service';
import {
  aggregateAccount, conclusionOf, milestonesOf, numOrNull, posOrNull,
  publishRhythm, topicPatterns, type WorkRow, type WorkWithMultiplier,
} from './benchmark-aggregate';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();
const plusHours = (h: number) => new Date(Date.now() + h * 3600e3).toISOString();

/**
 * 已监控账号（对标账号 02）。七点 P1：
 * - platform/source/status/同步状态落表，不再靠 note 前缀猜平台
 * - 自己添加粘贴识别（抖音/小红书主页、抖音号、小红书 userId、公众号名），识别不了明说
 * - 上限默认 20 个/工作台、每天同步 1 次（后台配置中心可调，不填 env）
 * - 同步去假：只有小红书 hex userId 走网关 works 真同步；抖音/公众号明示暂不支持
 */
@Injectable()
export class AccountMonitorService {
  private cache = new Map<string, { at: number; data: any[] }>();
  private readonly TTL = 30_000;

  constructor(
    private readonly db: StorageService,
    private readonly vi: VideoIntelService,
    private readonly sector: SectorMapService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly snapshots?: BenchmarkSnapshotService,
    @Optional() private readonly identities?: BenchmarkIdentityService,
    @Optional() private readonly pipeline?: PipelineService,
  ) {}

  invalidate(ws?: string) {
    if (ws) this.cache.delete(ws);
    else this.cache.clear();
  }

  maxAccounts() { return Math.max(1, Math.min(200, Math.round(this.config?.getNumber('BENCHMARK_MAX_ACCOUNTS', 20) ?? 20))); }
  intervalHours() { return Math.max(1, Math.min(24 * 30, Math.round(this.config?.getNumber('BENCHMARK_SYNC_INTERVAL_HOURS', 24) ?? 24))); }
  maxItems() { return Math.max(1, Math.min(50, Math.round(this.config?.getNumber('BENCHMARK_SYNC_MAX_ITEMS', 20) ?? 20))); }
  syncEnabled() { return this.config?.getBool('BENCHMARK_SYNC_ENABLED', true) ?? true; }

  syncSettings(ws: string) {
    const count = this.db.get('SELECT COUNT(*) n FROM video_intel_accounts WHERE workspace_id=?', ws)?.n ?? 0;
    return {
      enabled: this.syncEnabled(),
      max_accounts: this.maxAccounts(),
      account_count: count,
      interval_hours: this.intervalHours(),
      max_items: this.maxItems(),
      note: '默认上限 20 个账号、每账号每天同步 1 次、单次上限 20 条（后台可调）。小红书可真同步新作；抖音、公众号暂不支持自动采集，作品靠既有采集匹配，公众号只手动添加。',
    };
  }

  /** 同步 job 完成回写：last_synced_at 只记真同步成功，不拿采集观测时间冒充 */
  reconcileSync(ws: string) {
    const pending = this.db.all(
      'SELECT id, last_sync_job_id FROM video_intel_accounts WHERE workspace_id=? AND last_sync_job_id IS NOT NULL',
      ws,
    ) as any[];
    for (const a of pending) {
      try {
        const st: any = this.vi.jobDetail(ws, a.last_sync_job_id);
        if (st?.status === 'done') {
          if (st.result?.degraded) {
            this.db.run('UPDATE video_intel_accounts SET last_sync_job_id=NULL, last_error=?, next_sync_at=?, updated_at=? WHERE id=?',
              String(st.result.reason ?? '采集通道不可用'), plusHours(Math.min(6, this.intervalHours())), now(), a.id);
          } else {
            this.db.run('UPDATE video_intel_accounts SET last_sync_job_id=NULL, last_synced_at=?, last_error=NULL, next_sync_at=?, updated_at=? WHERE id=?',
              now(), plusHours(this.intervalHours()), now(), a.id);
          }
          this.invalidate(ws);
        } else if (st?.status === 'error') {
          this.db.run('UPDATE video_intel_accounts SET last_sync_job_id=NULL, last_error=?, next_sync_at=?, updated_at=? WHERE id=?',
            String(st.error ?? '同步失败'), plusHours(Math.min(6, this.intervalHours())), now(), a.id);
          this.invalidate(ws);
        }
      } catch { /* job 已清理：清掉悬挂标记 */
        this.db.run('UPDATE video_intel_accounts SET last_sync_job_id=NULL WHERE id=?', a.id);
      }
    }
  }

  list(ws: string, q: { period_days?: number } = {}) {
    this.reconcileSync(ws);
    const periodDays = [7, 28, 90].includes(Number(q.period_days)) ? Number(q.period_days) : 28;
    const accounts = this.db.all(
      'SELECT * FROM video_intel_accounts WHERE workspace_id=? ORDER BY created_at', ws,
    ) as any[];
    const items = accounts.map((a) => this.accountSummary(ws, a, periodDays));
    return {
      items, cached: false, settings: this.syncSettings(ws), period_days: periodDays,
      note: '中位/最高为平台原生口径（公众号阅读、其余点赞）；爆款倍数按平台+形态、基线至少 8 条，累计口径；缺失显示 — 不假零。',
    };
  }

  /** 02 列表行 = 统一聚合（与 01 候选同口径）：作品匹配/中位/最高/低粉/倍数一套算 */
  private accountSummary(ws: string, a: any, periodDays = 28) {
    const key = this.matchKey(a);
    const platform = this.platformOf(a);
    const works = this.rowsOf(ws, a);
    const { aggregate } = aggregateAccount(works, {
      platform, period_days: periodDays,
      follower_count: posOrNull(a.followers),
    });
    const sync = this.syncCapability(a);
    const paused = String(a.status ?? 'active') === 'paused';
    const avatar = works.find((w) => (w as any).author_avatar_url)?.author_avatar_url || a.avatar_url || '';
    return {
      id: a.id, name: a.name, url: a.url, platform,
      external_uid: a.external_uid, note: a.note, source: a.source ?? 'manual',
      status: a.status ?? 'active',
      follower_count: aggregate.follower_count,
      avatar_url: avatar,
      work_count: aggregate.work_count,
      synced_count: aggregate.work_count,
      recent_30d_count: aggregate.recent_30d_count,
      period_count: aggregate.period_count,
      period_days: periodDays,
      metric_name: aggregate.metric_name,
      metric_label: aggregate.metric_label,
      median_performance: aggregate.median_performance,
      best_performance: aggregate.best_performance,
      median_likes: aggregate.median_likes,
      best_likes: aggregate.best_likes,
      best_work: aggregate.best_work,
      low_fans_hits: aggregate.low_fans_hits,
      outlier_count: aggregate.outlier_count,
      max_multiplier: aggregate.max_multiplier,
      baseline_sample: aggregate.baseline_sample,
      baseline_ready: aggregate.baseline_ready,
      baseline_note: aggregate.baseline_note,
      completeness_pct: aggregate.completeness_pct,
      last_published_at: aggregate.last_published_at,
      last_effective_at: aggregate.last_effective_at,
      last_fetched_at: aggregate.last_fetched_at || a.last_fetched_at || null,
      last_sync_at: a.last_synced_at || null,
      last_synced_at: a.last_synced_at || null,
      next_sync_at: sync.supported && !paused ? (a.next_sync_at || null) : null,
      sync_interval_hours: a.sync_interval_hours ?? this.intervalHours(),
      last_error: a.last_error || null,
      syncing: !!a.last_sync_job_id,
      sync_supported: sync.supported, sync_note: sync.note,
      sync_status: paused ? 'paused' : a.last_error ? 'error' : sync.supported ? 'monitoring' : 'unsupported',
      source_label: this.sourceLabel(a),
      created_at: a.created_at || null,
      ...(this.identities?.identityOf(ws, a.id, a.name) ?? { identity_id: null, identity_name: null, identity_platforms: [] }),
      identity_verified: !!key && ((a.url ?? '').includes('/user/') || /^[0-9a-f]{24,64}$/i.test(key)),
    };
  }

  /** 跨账号动态：最新作品流 / 爆款动态（同一聚合口径，稀疏期如实空） */
  feed(ws: string, q: { view?: string; period_days?: number; limit?: number } = {}) {
    this.reconcileSync(ws);
    const periodDays = [7, 28, 90].includes(Number(q.period_days)) ? Number(q.period_days) : 28;
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 50)));
    const accounts = this.db.all(
      'SELECT * FROM video_intel_accounts WHERE workspace_id=? ORDER BY created_at', ws,
    ) as any[];
    const all: any[] = [];
    for (const a of accounts) {
      const platform = this.platformOf(a);
      const { works } = aggregateAccount(this.rowsOf(ws, a), { platform, period_days: periodDays });
      for (const w of works) {
        all.push({ ...this.workOut(w), account_id: a.id, account_name: a.name, account_avatar_url: a.avatar_url || '' });
      }
    }
    const cutoff = Date.now() - periodDays * 864e5;
    const inPeriod = all.filter((w) => w.effective_at && new Date(w.effective_at).getTime() >= cutoff);
    const latest = [...inPeriod].sort((x, y) => String(y.effective_at).localeCompare(String(x.effective_at)));
    const outliers = inPeriod.filter((w) => (w.multiplier ?? 0) >= 1.5)
      .sort((x, y) => (y.multiplier ?? 0) - (x.multiplier ?? 0));
    return {
      period_days: periodDays,
      account_count: accounts.length,
      latest: latest.slice(0, limit),
      outliers: outliers.slice(0, limit),
      note: accounts.length
        ? '最新作品按发布时间（无发布时间的按采集观测时间并标注）；爆款动态只收达到 1.5x 的作品，基线不足的账号不会出现在这里。'
        : '还没有监控账号，先去 01 挑博主或自己添加。',
    };
  }

  private workOut(w: WorkWithMultiplier) {
    return {
      id: w.work_key, work_key: w.work_key, row_id: w.row_id, source_kind: w.source_kind,
      platform: w.platform, form: w.form, title: w.title, url: w.url, cover_url: w.cover_url,
      likes: w.likes, reads: w.reads, comments: w.comments, collects: w.collects,
      shares: w.shares, plays: w.plays,
      metric_name: w.metric_name, metric_label: w.platform === 'wechat' ? '阅读' : '点赞',
      metric_value: w.metric_value,
      multiplier: w.multiplier, baseline_median: w.baseline_median,
      baseline_sample: w.baseline_sample, outlier_level: w.outlier_level,
      multiplier_note: w.multiplier_note,
      hashtags: w.topics, topics: w.topics,
      published_at: w.published_at, fetched_at: w.fetched_at,
      effective_at: w.effective_at, time_basis: w.time_basis,
      fetched_label: String(w.effective_at ?? '').slice(5, 16).replace('T', ' '),
      duration_s: w.duration_s, video_url: w.video_url, body_excerpt: w.body_excerpt,
      author_avatar_url: (w as any).author_avatar_url ?? null,
    };
  }

  private sourceLabel(a: any): string {
    const s = String(a.source ?? '');
    if (s === 'sector' || String(a.note ?? '').startsWith('sector:')) return '发现页加入';
    if (s === 'source_card' || String(a.note ?? '').startsWith('source_card:')) return '选题卡加入';
    if (s === 'recommended' || String(a.note ?? '').startsWith('recommended')) return '系统推荐加入';
    if (a.note === '解析管理采集') return '解析管理采集';
    if (s === 'manual' || a.note === '手动添加') return '手动添加';
    return '工作台账号';
  }

  private platformOf(a: any): string {
    if (a.platform) return String(a.platform);
    const m = String(a.note ?? '').match(/^source_card:([a-z_]+)/);
    return m ? m[1] : 'douyin';
  }

  private syncCapability(a: any): { supported: boolean; note: string } {
    const platform = this.platformOf(a);
    const key = this.matchKey(a);
    if (platform === 'xiaohongshu') {
      return /^[0-9a-f]{24,64}$/i.test(key)
        ? { supported: true, note: '小红书账号可同步新作' }
        : { supported: false, note: '小红书需 userId 才能同步新作，当前只有昵称，作品靠既有采集匹配' };
    }
    if (platform === 'wechat') return { supported: false, note: '公众号暂不支持自动监控，只手动添加，作品靠既有采集匹配' };
    return { supported: false, note: '抖音暂不支持自动采集新作，作品来自既有采集的同 ID/同名匹配' };
  }

  private matchKey(a: any): string {
    const fromUrl = String(a.url ?? '').match(/\/user\/(?:profile\/)?([^/?#]+)/)?.[1] ?? '';
    return String(a.external_uid || fromUrl || a.name || '').trim();
  }

  private account(ws: string, mid: string) {
    const a = this.db.get('SELECT * FROM video_intel_accounts WHERE id=? AND workspace_id=?', mid, ws) as any;
    if (!a) throw new NotFoundException('监控账号不存在');
    return a;
  }

  /** 统一作品匹配：video_intel + sources 同作者合并去重，字段全下划线、缺失 null */
  rowsOf(ws: string, a: any): WorkRow[] {
    const key = this.matchKey(a);
    const platform = this.platformOf(a);
    if (!key && !a.name) return [];
    const intel = this.db.all(
      `SELECT id, aweme_id, title, hashtags, url, cover_url, likes, comments, author_followers,
              author_nickname, author_avatar_url, fetched_at
         FROM video_intel
        WHERE workspace_id=? AND (author_sec_uid=? OR author_unique_id=? OR author_nickname=?)`,
      ws, key, key, key,
    ) as any[];
    const srcRows = this.db.all(
      `SELECT id, platform, form, title, url, cover_url, likes, reads, comments, collects, shares, plays,
              fans, published_at, created_at, topics_json, duration, video_url, digest, fulltext,
              author_avatar_url
         FROM sources WHERE workspace_id=? AND platform=? AND (author_id=? OR author=?)`,
      ws, platform, key, a.name,
    ) as any[];
    const parseTopics = (raw: any): string[] => {
      try {
        const v = JSON.parse(raw || '[]');
        return Array.isArray(v) ? v.map(String).filter(Boolean) : [];
      } catch { return []; }
    };
    const seen = new Set<string>();
    const out: WorkRow[] = [];
    for (const r of intel) {
      const url = r.url || (r.aweme_id ? `https://www.douyin.com/video/${r.aweme_id}` : '');
      const dedupe = url || `intel:${r.id}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      out.push({
        work_key: `video_intel:${r.aweme_id || r.id}`, source_kind: 'video_intel', row_id: r.id,
        platform: 'douyin', form: 'short_video', title: String(r.title ?? ''), url,
        cover_url: r.cover_url || null,
        likes: numOrNull(r.likes), reads: null, comments: numOrNull(r.comments),
        collects: null, shares: null, plays: null,
        follower_count: posOrNull(r.author_followers),
        topics: parseTopics(r.hashtags),
        published_at: null, fetched_at: r.fetched_at || null,
        duration_s: null, video_url: null, body_excerpt: null,
        ...({ author_avatar_url: r.author_avatar_url || null } as any),
      } as WorkRow);
    }
    for (const r of srcRows) {
      const url = r.url || '';
      const dedupe = url || `sources:${r.id}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      const form = ['card_note', 'rich_article', 'short_video', 'hotspot'].includes(r.form)
        ? r.form
        : platform === 'wechat' ? 'rich_article' : platform === 'xiaohongshu' ? 'card_note' : 'short_video';
      out.push({
        work_key: `sources:${r.id}`, source_kind: 'sources', row_id: r.id,
        platform, form, title: String(r.title ?? ''), url,
        cover_url: r.cover_url || null,
        likes: numOrNull(r.likes), reads: numOrNull(r.reads), comments: numOrNull(r.comments),
        collects: numOrNull(r.collects), shares: numOrNull(r.shares), plays: numOrNull(r.plays),
        follower_count: posOrNull(r.fans),
        topics: parseTopics(r.topics_json),
        published_at: r.published_at || null, fetched_at: r.created_at || null,
        duration_s: numOrNull(r.duration), video_url: r.video_url || null,
        body_excerpt: String(r.digest || r.fulltext || '').slice(0, 600) || null,
        ...({ author_avatar_url: r.author_avatar_url || null } as any),
      } as WorkRow);
    }
    return out;
  }

  works(ws: string, mid: string, q: {
    mode?: string; sort?: string; form?: string; only_outliers?: string;
    period_days?: number; limit?: number; offset?: number;
  } = {}) {
    const a = this.account(ws, mid);
    const platform = this.platformOf(a);
    const { works } = aggregateAccount(this.rowsOf(ws, a), { platform });
    let list = [...works];
    if (q.form) list = list.filter((w) => w.form === q.form);
    if (String(q.only_outliers ?? '') === '1') list = list.filter((w) => (w.multiplier ?? 0) >= 3);
    const periodDays = Number(q.period_days ?? 0);
    if ([7, 28, 90].includes(periodDays)) {
      const cutoff = Date.now() - periodDays * 864e5;
      list = list.filter((w) => w.effective_at && new Date(w.effective_at).getTime() >= cutoff);
    }
    const sort = String(q.sort ?? (q.mode === 'likes' ? 'performance' : 'latest'));
    const byNullLast = (x: number | null, y: number | null) =>
      x === null && y === null ? 0 : x === null ? 1 : y === null ? -1 : y - x;
    if (sort === 'performance') list.sort((x, y) => byNullLast(x.metric_value, y.metric_value));
    else if (sort === 'multiplier') list.sort((x, y) => byNullLast(x.multiplier, y.multiplier));
    else list.sort((x, y) => String(y.effective_at ?? '').localeCompare(String(x.effective_at ?? '')));
    const limit = Math.min(50, Math.max(1, Number(q.limit ?? 12)));
    const offset = Math.max(0, Number(q.offset ?? 0));
    return {
      monitor_id: a.id, name: a.name, platform, sort,
      total: list.length, offset, limit,
      works: list.slice(offset, offset + limit).map((w) => this.workOut(w)),
    };
  }

  /**
   * 博主详情五段数据（概览/作品入口/爆款拆解/发布节奏/数据状态）。
   * 全部规则生成、带证据；playbook 模板句与假深度三档已下线。
   */
  report(ws: string, mid: string, q: { period_days?: number } = {}) {
    const a = this.account(ws, mid);
    const platform = this.platformOf(a);
    const periodDays = [7, 28, 90].includes(Number(q.period_days)) ? Number(q.period_days) : 28;
    const { aggregate, works } = aggregateAccount(this.rowsOf(ws, a), {
      platform, period_days: periodDays, follower_count: posOrNull(a.followers),
    });
    const patterns = topicPatterns(works);
    const conclusion = conclusionOf(aggregate, patterns, periodDays);
    const rhythm = publishRhythm(works);
    const sync = this.syncCapability(a);
    const handoffs = this.db.all(
      'SELECT angle_index, source_work_key, target, thread_id FROM benchmark_report_handoffs WHERE workspace_id=? AND account_id=?',
      ws, a.id,
    ) as any[];
    const handoffOf = (workKey: string, target: string) =>
      handoffs.find((h) => h.source_work_key === workKey && h.target === target)?.thread_id ?? null;

    // 可复用角度（规则生成）：取倍数最高（无倍数取表现最高）的原作，附证据链
    const ranked = [...works].sort((x, y) =>
      (y.multiplier ?? -1) - (x.multiplier ?? -1) || (y.metric_value ?? -1) - (x.metric_value ?? -1));
    const reusableAngles = ranked.filter((w) => w.metric_value !== null).slice(0, 3).map((w, i) => ({
      angle_index: i,
      source_work_key: w.work_key,
      angle: `借这条的切口重做：「${w.title.slice(0, 32)}」${w.topics.length ? `（选题 ${w.topics.slice(0, 3).join('、')}）` : ''}，换成你赛道的真实案例，不照搬原文`,
      evidence: w.multiplier !== null
        ? `${w.metric_value} ${aggregate.metric_label}，${w.multiplier}x 于其同形态基线中位 ${w.baseline_median}（基线 ${w.baseline_sample} 条，累计口径）`
        : `${w.metric_value} ${aggregate.metric_label}（${aggregate.baseline_note}，暂无倍数）`,
      source_url: w.url,
      source_title: w.title,
      multiplier: w.multiplier,
      baseline_median: w.baseline_median,
      topics: w.topics,
      copyright_note: '参考结构不搬运原文；继承原图/原作资产需版权确认',
      handoff_thread_id: handoffOf(w.work_key, 'writing'),
      repurpose_thread_id: handoffOf(w.work_key, 'repurpose'),
    }));

    const outliers = works.filter((w) => (w.multiplier ?? 0) >= 3)
      .sort((x, y) => (y.multiplier ?? 0) - (x.multiplier ?? 0));
    const lows = works.filter((w) => w.multiplier !== null && w.multiplier <= 0.5)
      .sort((x, y) => (x.multiplier ?? 0) - (y.multiplier ?? 0));
    const missing: string[] = [];
    if (aggregate.follower_count === null) missing.push('粉丝数未取到');
    if (aggregate.metric_coverage < 1) missing.push(`${aggregate.metric_label}缺失 ${Math.round((1 - aggregate.metric_coverage) * 100)}% 作品`);
    if (aggregate.published_coverage < 1) missing.push(`发布时间缺失 ${Math.round((1 - aggregate.published_coverage) * 100)}% 作品（节奏统计只用有发布时间的）`);
    if (!aggregate.baseline_ready) missing.push(aggregate.baseline_note);
    if (!sync.supported) missing.push(sync.note);

    return {
      monitor_id: a.id, name: a.name, platform, as_of: now(), period_days: periodDays,
      account: this.accountSummary(ws, a, periodDays),
      conclusion,
      aggregate,
      work_count: aggregate.work_count,
      median_likes: aggregate.median_likes,
      median_performance: aggregate.median_performance,
      best_work: aggregate.best_work,
      scatter: works.filter((w) => w.effective_at).map((w) => ({
        work_key: w.work_key, title: w.title, url: w.url, at: w.effective_at,
        time_basis: w.time_basis, metric_value: w.metric_value, multiplier: w.multiplier,
        is_outlier: (w.multiplier ?? 0) >= 3,
      })),
      milestones: milestonesOf(works),
      snapshot_trend: this.snapshots?.accountTrend(ws, a.id) ?? null,
      breakout: {
        outliers: outliers.slice(0, 12).map((w) => this.workOut(w)),
        lows: lows.slice(0, 12).map((w) => this.workOut(w)),
        note: outliers.length
          ? '爆款（≥3x）与普通（≤0.5x）对照看差异；只看爆款会把账号固有特征误认成爆款原因。'
          : aggregate.baseline_ready
            ? '近周期暂无 ≥3x 爆款；对照组为 ≤0.5x 的普通作品。'
            : `${aggregate.baseline_note}，倍数出来后这里自动出爆款对照。`,
        topic_patterns: patterns,
      },
      rhythm,
      data_status: {
        work_count: aggregate.work_count,
        completeness_pct: aggregate.completeness_pct,
        metric_coverage: aggregate.metric_coverage,
        published_coverage: aggregate.published_coverage,
        missing,
        baseline_sample: aggregate.baseline_sample,
        baseline_ready: aggregate.baseline_ready,
        baseline_note: aggregate.baseline_note,
        sync_supported: sync.supported,
        sync_note: sync.note,
        last_synced_at: a.last_synced_at || null,
        last_error: a.last_error || null,
        status: a.status ?? 'active',
        cost_note: sync.supported
          ? `自动同步每 ${this.intervalHours()} 小时 1 次、单次上限 ${this.maxItems()} 条（后台可调）；暂停后不再产生采集成本。`
          : '该平台暂不支持自动同步，不产生自动采集成本；作品靠既有采集匹配。',
        ungenerated: [
          ...(aggregate.baseline_ready ? [] : ['爆款倍数结论：基线不足未生成']),
          ...(rhythm.sample_count ? [] : ['发布节奏结论：无发布时间未生成']),
          ...(aggregate.follower_count === null ? ['粉丝增量结论：粉丝未取到未生成'] : []),
        ],
      },
      reusable_angles: reusableAngles,
      topic_terms: patterns.map((t) => ({ term: t.topic, count: t.work_count })),
    };
  }

  detail(ws: string, mid: string, q: { period_days?: number } = {}) {
    return this.report(ws, mid, q);
  }

  pause(ws: string, mid: string) {
    this.account(ws, mid);
    this.db.run("UPDATE video_intel_accounts SET status='paused', updated_at=? WHERE id=? AND workspace_id=?", now(), mid, ws);
    this.invalidate(ws);
    return { ok: true, status: 'paused', note: '已暂停监控：不再自动同步、不产生采集成本，已采数据保留。' };
  }

  resume(ws: string, mid: string) {
    const a = this.account(ws, mid);
    const cap = this.syncCapability(a);
    this.db.run(
      'UPDATE video_intel_accounts SET status=?, next_sync_at=?, updated_at=? WHERE id=? AND workspace_id=?',
      'active', cap.supported ? plusHours(this.intervalHours()) : a.next_sync_at, now(), mid, ws,
    );
    this.invalidate(ws);
    return { ok: true, status: 'active', sync_supported: cap.supported, note: cap.note };
  }

  /** 存量回填昵称/头像/粉丝：只查本工作台已采集数据，不外采、不花钱 */
  private backfillProfile(ws: string, platform: string, authorId: string, nameHint: string) {
    const key = authorId || nameHint;
    if (!key) return null;
    const src = this.db.get(
      `SELECT author, author_avatar_url, fans FROM sources
        WHERE workspace_id=? AND platform=? AND (author_id=? OR author=?) ORDER BY fans DESC LIMIT 1`,
      ws, platform, key, nameHint || key,
    ) as any;
    if (src?.author) return { name: src.author, avatar_url: src.author_avatar_url || null, followers: src.fans > 0 ? src.fans : null };
    const intel = this.db.get(
      `SELECT author_nickname, author_avatar_url, author_followers FROM video_intel
        WHERE workspace_id=? AND (author_sec_uid=? OR author_unique_id=? OR author_nickname=?)
        ORDER BY author_followers DESC LIMIT 1`,
      ws, key, key, nameHint || key,
    ) as any;
    if (intel?.author_nickname) return { name: intel.author_nickname, avatar_url: intel.author_avatar_url || null, followers: intel.author_followers > 0 ? intel.author_followers : null };
    return null;
  }

  private parseOr400(input: string, hint: string) {
    try { return parseProfileInput(input, hint); }
    catch (e) { throw new BadRequestException((e as Error).message); }
  }

  add(ws: string, body: any) {
    // 自己添加粘贴识别：input 优先；旧 payload（url/author_id/platform）兼容
    let platform = String(body?.platform ?? '').trim().toLowerCase();
    let authorId = String(body?.author_id ?? '').trim();
    let profileUrl = String(body?.profile_url ?? '').trim();
    let nameHint = '';
    let recognized = '';
    const input = String(body?.input ?? '').trim();
    if (input) {
      const parsed = this.parseOr400(input, String(body?.platform_hint ?? platform ?? ''));
      platform = parsed.platform; authorId = parsed.author_id || authorId;
      profileUrl = parsed.profile_url || profileUrl; nameHint = parsed.name_hint; recognized = parsed.recognized;
    } else {
      const raw = String(body?.url ?? '').trim();
      if (raw && !authorId && !platform) {
        const parsed = this.parseOr400(raw, '');
        platform = parsed.platform; authorId = parsed.author_id; profileUrl = parsed.profile_url; nameHint = parsed.name_hint; recognized = parsed.recognized;
      } else if (raw && !profileUrl && /^https?:\/\//.test(raw)) profileUrl = raw;
      else if (raw && !authorId) { authorId = raw; nameHint = raw; }
    }
    if (!platform) platform = 'douyin';
    const explicitName = String(body?.name ?? '').trim();
    const backfill = this.backfillProfile(ws, platform, authorId, explicitName || nameHint);
    const name = explicitName || backfill?.name || nameHint
      || (authorId ? `${platform === 'xiaohongshu' ? '小红书' : platform === 'wechat' ? '公众号' : '抖音'}账号 ${authorId.slice(-6)}` : '');
    if (!name && !authorId) throw new BadRequestException('账号主页或 ID 不能为空');
    const isSecUid = /^MS4wLjABAAAA/.test(authorId);
    const url = profileUrl || (platform === 'douyin' && isSecUid ? `https://www.douyin.com/user/${encodeURIComponent(authorId)}`
      : platform === 'xiaohongshu' && /^[0-9a-f]{24,64}$/i.test(authorId) ? `https://www.xiaohongshu.com/user/profile/${authorId}` : '');
    const externalUid = authorId;
    const exists = this.db.get(
      `SELECT id FROM video_intel_accounts WHERE workspace_id=? AND platform=?
         AND ((url<>'' AND url=?) OR name=? OR (external_uid<>'' AND external_uid=?))`,
      ws, platform, url, name, externalUid,
    );
    if (exists) {
      const row = this.db.get('SELECT * FROM video_intel_accounts WHERE id=?', exists.id);
      return { ...row, already_exists: true, recognized };
    }
    const count = this.db.get('SELECT COUNT(*) n FROM video_intel_accounts WHERE workspace_id=?', ws)?.n ?? 0;
    if (count >= this.maxAccounts()) {
      throw new BadRequestException(`对标监控已达上限 ${this.maxAccounts()} 个账号（个人规模默认，可在后台调），请先移除不看的账号再添加`);
    }
    const source = String(body?.source ?? (String(body?.note ?? '').startsWith('sector:') ? 'sector'
      : String(body?.note ?? '').startsWith('source_card:') ? 'source_card'
        : String(body?.note ?? '').startsWith('recommended') ? 'recommended' : 'manual'));
    const id = uid();
    const supported = platform === 'xiaohongshu' && /^[0-9a-f]{24,64}$/i.test(authorId);
    this.db.run(
      `INSERT INTO video_intel_accounts
         (id,workspace_id,name,url,external_uid,followers,note,last_fetched_at,created_at,
          platform,avatar_url,source,status,sync_interval_hours,next_sync_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, ws, name, url, externalUid,
      Number(body?.followers ?? backfill?.followers ?? 0) || 0,
      body?.note ?? '手动添加', null, now(),
      platform, body?.avatar_url ?? backfill?.avatar_url ?? null, source, 'active',
      this.intervalHours(), supported ? plusHours(this.intervalHours()) : null, now(),
    );
    this.invalidate(ws);
    this.sector.invalidate(ws);
    const row = this.db.get('SELECT * FROM video_intel_accounts WHERE id=?', id);
    return { ...row, recognized, profile_source: backfill ? 'matched_existing' : 'input_only' };
  }

  remove(ws: string, mid: string) {
    this.account(ws, mid);
    this.db.run('DELETE FROM video_intel_accounts WHERE id=? AND workspace_id=?', mid, ws);
    this.invalidate(ws);
    this.sector.invalidate(ws);
    return { ok: true };
  }

  sync(ws: string, mid: string) {
    const a = this.account(ws, mid);
    if (String(a.status ?? 'active') === 'paused') {
      return { supported: false, job_id: null, reason: '该账号已暂停监控，先恢复再同步' };
    }
    const cap = this.syncCapability(a);
    if (!cap.supported) return { supported: false, job_id: null, reason: cap.note };
    const key = this.matchKey(a);
    const job = this.vi.fetchAccounts(ws, { account_ids: [key], max_items: this.maxItems(), platform: 'xiaohongshu' });
    this.db.run('UPDATE video_intel_accounts SET last_sync_job_id=?, last_error=NULL, updated_at=? WHERE id=?',
      job?.job_id ?? null, now(), mid);
    this.invalidate(ws);
    this.sector.invalidate(ws);
    return { supported: true, ...job };
  }

  /** 每日定时同步：只同步到期且真支持的账号；不支持的明示计数，不起假 job */
  syncDue(ws: string) {
    this.reconcileSync(ws);
    if (!this.syncEnabled()) return { workspace_id: ws, enabled: false, started: 0, unsupported: 0, not_due: 0 };
    const accounts = (this.db.all(
      'SELECT * FROM video_intel_accounts WHERE workspace_id=? ORDER BY created_at LIMIT ?',
      ws, this.maxAccounts(),
    ) as any[]);
    let started = 0; let unsupported = 0; let notDue = 0;
    const ts = now();
    for (const a of accounts) {
      if (String(a.status ?? 'active') === 'paused') { notDue += 1; continue; }
      const cap = this.syncCapability(a);
      if (!cap.supported) { unsupported += 1; continue; }
      if (a.last_sync_job_id) { notDue += 1; continue; }
      // 存量账号 next_sync_at 为空：先排到下一周期，避免重启即全量外采
      if (!a.next_sync_at) {
        this.db.run('UPDATE video_intel_accounts SET next_sync_at=? WHERE id=?', plusHours(this.intervalHours()), a.id);
        notDue += 1; continue;
      }
      if (a.next_sync_at > ts) { notDue += 1; continue; }
      try { this.sync(ws, a.id); started += 1; } catch (e) {
        this.db.run('UPDATE video_intel_accounts SET last_error=?, next_sync_at=? WHERE id=?',
          (e as Error).message, plusHours(Math.min(6, this.intervalHours())), a.id);
      }
    }
    return { workspace_id: ws, enabled: true, started, unsupported, not_due: notDue, total: accounts.length };
  }

  /**
   * 拆解进流水线/一稿多吃：按来源作品标识键控（source_work_key），
   * 后端重算角度与证据链，不信前端文案；旧 angle_index 仅作兼容入口。
   * 同一账号同一原作同一入口复用已建流水线，防连点建一堆。
   */
  toPipeline(ws: string, mid: string, body: any) {
    const a = this.account(ws, mid);
    const target = String(body?.target ?? 'writing') === 'repurpose' ? 'repurpose' : 'writing';
    const report = this.report(ws, mid);
    const workKey = String(body?.source_work_key ?? '').trim();
    let angle = workKey
      ? report.reusable_angles.find((x: any) => x.source_work_key === workKey)
      : report.reusable_angles[Number(body?.angle_index)];
    if (!angle && workKey) {
      // 任意一条作品都能拆：现场按统一聚合重算该原作的证据链
      const platform = this.platformOf(a);
      const { aggregate, works } = aggregateAccount(this.rowsOf(ws, a), { platform });
      const w = works.find((x) => x.work_key === workKey);
      if (w) {
        angle = {
          angle_index: 0, source_work_key: w.work_key,
          angle: `借这条的切口重做：「${w.title.slice(0, 32)}」${w.topics.length ? `（选题 ${w.topics.slice(0, 3).join('、')}）` : ''}，换成你赛道的真实案例，不照搬原文`,
          evidence: w.multiplier !== null
            ? `${w.metric_value} ${aggregate.metric_label}，${w.multiplier}x 于其同形态基线中位 ${w.baseline_median}（基线 ${w.baseline_sample} 条，累计口径）`
            : `${w.metric_value ?? '未取到'} ${aggregate.metric_label}（${aggregate.baseline_note}）`,
          source_url: w.url, source_title: w.title, multiplier: w.multiplier,
          baseline_median: w.baseline_median, topics: w.topics,
          copyright_note: '参考结构不搬运原文；继承原图/原作资产需版权确认',
          handoff_thread_id: null, repurpose_thread_id: null,
        };
      }
    }
    if (!angle) throw new BadRequestException('该原作角度已不存在（样本变化），请刷新详情再选');
    if (!this.pipeline) throw new BadRequestException('流水线服务未就绪');

    const existing = this.db.get(
      'SELECT thread_id FROM benchmark_report_handoffs WHERE workspace_id=? AND account_id=? AND source_work_key=? AND target=?',
      ws, a.id, angle.source_work_key, target,
    ) as any;
    if (existing?.thread_id) {
      const thread = this.db.get(
        "SELECT id FROM content_threads WHERE id=? AND workspace_id=? AND (deleted_at='' OR deleted_at IS NULL)",
        existing.thread_id, ws,
      );
      if (thread) {
        return {
          ok: true, reused: true, thread_id: existing.thread_id, target,
          source_origin: 'benchmark_report', source_work_key: angle.source_work_key,
          href: target === 'repurpose'
            ? `/repurpose?content=${existing.thread_id}&from=pipeline&origin=benchmark_report`
            : `/writing?content=${existing.thread_id}&mode=original&from=benchmark_report`,
        };
      }
      this.db.run('DELETE FROM benchmark_report_handoffs WHERE workspace_id=? AND account_id=? AND source_work_key=? AND target=?',
        ws, a.id, angle.source_work_key, target);
    }

    const platformLabel = ({ douyin: '抖音', xiaohongshu: '小红书', wechat: '公众号' } as Record<string, string>)[this.platformOf(a)] ?? this.platformOf(a);
    const title = String(angle.source_title ?? angle.angle).slice(0, 60) || `监控博主拆解：${a.name}`;
    const brief = [
      `来源：监控博主拆解（${platformLabel} · ${a.name}），人工确认后带入流水线。`,
      `原作：${angle.source_title ?? ''}${angle.source_url ? ` ${angle.source_url}` : ''}`,
      `证据链：${angle.evidence}${angle.topics?.length ? `；选题簇 ${angle.topics.join('、')}` : ''}`,
      `可复用角度（规则生成）：${angle.angle}`,
      `版权提醒：${angle.copyright_note}`,
      '要求：借切口与结构，不照搬原文；换成自己赛道的真实案例与数据。',
    ].filter(Boolean).join('\n');
    const created = this.pipeline.createFromHandoff(ws, {
      title,
      source_origin: 'benchmark_report',
      draft: { mode: 'original', topic: title, draftText: brief, extra: brief },
    });
    this.db.run(
      `INSERT INTO benchmark_report_handoffs
         (id,workspace_id,account_id,angle_index,source_work_key,angle,evidence,source_url,target,thread_id,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(workspace_id, account_id, angle_index, target) DO UPDATE SET
         source_work_key=excluded.source_work_key, angle=excluded.angle,
         evidence=excluded.evidence, source_url=excluded.source_url, thread_id=excluded.thread_id`,
      uid(), ws, a.id, angle.angle_index, angle.source_work_key, angle.angle, angle.evidence,
      angle.source_url ?? '', target, created.threadId, now(),
    );
    this.invalidate(ws);
    return {
      ok: true, reused: false, thread_id: created.threadId, target,
      source_origin: 'benchmark_report', source_work_key: angle.source_work_key, title,
      href: target === 'repurpose'
        ? `/repurpose?content=${created.threadId}&from=pipeline&origin=benchmark_report`
        : `/writing?content=${created.threadId}&mode=original&from=benchmark_report`,
      note: target === 'repurpose'
        ? '已建流水线并带入一稿多吃入口；母稿定稿后即可生成各平台版本。'
        : '已用这个角度新建流水线，成稿页已预填证据链。',
    };
  }

  follow(ws: string, body: any) {
    const created = this.add(ws, { ...body, note: body?.note ?? 'sector:加入' });
    const cap = this.syncCapability(created);
    const job = cap.supported && !created.already_exists ? this.sync(ws, created.id) : null;
    return { account: created, job, sync_supported: cap.supported, sync_note: cap.note };
  }
}
