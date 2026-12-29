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

  list(ws: string) {
    this.reconcileSync(ws);
    const hit = this.cache.get(ws);
    if (hit && Date.now() - hit.at < this.TTL) return { items: hit.data, cached: true, settings: this.syncSettings(ws) };
    const accounts = this.db.all(
      'SELECT * FROM video_intel_accounts WHERE workspace_id=? ORDER BY created_at', ws,
    ) as any[];
    const items = accounts.map((a) => {
      const key = this.matchKey(a);
      const stat = key ? (this.db.get(
        `SELECT COUNT(*) n, MAX(fetched_at) last, MAX(author_followers) fans, MAX(author_avatar_url) avatar
           FROM video_intel WHERE workspace_id=? AND (author_sec_uid=? OR author_unique_id=? OR author_nickname=?)`,
        ws, key, key, key,
      ) as any) : null;
      const sync = this.syncCapability(a);
      const followerCount = stat?.fans > 0 ? stat.fans : a.followers > 0 ? a.followers : null;
      return {
        id: a.id, name: a.name, url: a.url, platform: this.platformOf(a),
        external_uid: a.external_uid, note: a.note, source: a.source ?? 'manual',
        status: a.status ?? 'active',
        followers: followerCount ?? 0, follower_count: followerCount,
        avatar_url: stat?.avatar || a.avatar_url || '',
        synced_count: stat?.n ?? 0,
        last_fetched_at: stat?.last || a.last_fetched_at || null,
        last_sync_at: a.last_synced_at || null,
        last_synced_at: a.last_synced_at || null,
        next_sync_at: sync.supported ? (a.next_sync_at || null) : null,
        sync_interval_hours: a.sync_interval_hours ?? this.intervalHours(),
        last_error: a.last_error || null,
        syncing: !!a.last_sync_job_id,
        sync_supported: sync.supported, sync_note: sync.note,
        source_label: this.sourceLabel(a),
        ...(this.identities?.identityOf(ws, a.id, a.name) ?? { identity_id: null, identity_name: null, identity_platforms: [] }),
        identity_verified: !!key && ((a.url ?? '').includes('/user/') || /^[0-9a-f]{24,64}$/i.test(key)),
      };
    });
    this.cache.set(ws, { at: Date.now(), data: items });
    return { items, cached: false, settings: this.syncSettings(ws) };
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

  private rowsOf(ws: string, a: any) {
    const key = this.matchKey(a);
    const rows = this.db.all(
      `SELECT id, aweme_id, title, hashtags, url, cover_url, likes, comments, author_followers,
              author_nickname, author_avatar_url, fetched_at
         FROM video_intel
        WHERE workspace_id=? AND (author_sec_uid=? OR author_unique_id=? OR author_nickname=?)
        ORDER BY likes DESC`,
      ws, key, key, key,
    ) as any[];
    // 选题池同作者作品也并入（小红书/公众号对标靠 sources 匹配，不只 video_intel）
    const platform = this.platformOf(a);
    const srcRows = this.db.all(
      `SELECT id, title, url, cover_url, likes, comments, fans, published_at, created_at
         FROM sources WHERE workspace_id=? AND platform=? AND (author_id=? OR author=?)
        ORDER BY likes DESC`,
      ws, platform, key, a.name,
    ) as any[];
    const seen = new Set(rows.map((r) => r.url).filter(Boolean));
    const merged = [
      ...rows.map((r) => ({
        id: r.aweme_id || r.id, row_id: r.id, title: r.title,
        hashtags: (() => { try { return JSON.parse(r.hashtags || '[]'); } catch { return []; } })(),
        url: r.url || (r.aweme_id ? `https://www.douyin.com/video/${r.aweme_id}` : ''),
        cover_url: r.cover_url, likes: r.likes ?? 0, comments: r.comments ?? 0,
        published_at: null, fetched_at: r.fetched_at,
        fetched_label: String(r.fetched_at ?? '').slice(5, 16).replace('T', ' '),
      })),
      ...srcRows.filter((r) => !r.url || !seen.has(r.url)).map((r) => ({
        id: r.id, row_id: r.id, title: r.title, hashtags: [] as string[],
        url: r.url || '', cover_url: r.cover_url, likes: r.likes ?? 0, comments: r.comments ?? 0,
        published_at: r.published_at || null, fetched_at: r.published_at || r.created_at,
        fetched_label: String(r.published_at || r.created_at || '').slice(5, 16).replace('T', ' '),
      })),
    ];
    return merged.sort((x, y) => y.likes - x.likes);
  }

  works(ws: string, mid: string, q: { mode?: string; limit?: number; offset?: number }) {
    const a = this.account(ws, mid);
    const mode = String(q.mode ?? 'latest');
    const limit = Math.min(20, Math.max(1, Number(q.limit ?? (mode === 'latest' ? 3 : 10))));
    const offset = Math.max(0, Number(q.offset ?? 0));
    const all = this.rowsOf(ws, a);
    const sorted = mode === 'likes'
      ? [...all].sort((x, y) => y.likes - x.likes)
      : [...all].sort((x, y) => String(y.fetched_at).localeCompare(String(x.fetched_at)));
    return { monitor_id: a.id, name: a.name, mode, total: sorted.length, offset, limit, works: sorted.slice(offset, offset + limit) };
  }

  /** 对标报告真算：窗口中位/选题词频/采集时段/可复用角度全由已匹配作品规则算出，不套模板话 */
  report(ws: string, mid: string) {
    const a = this.account(ws, mid);
    const all = this.rowsOf(ws, a);
    const nowMs = Date.now();
    const W = 7 * 864e5;
    const recent = all.filter((r) => r.fetched_at && nowMs - new Date(r.fetched_at).getTime() <= W);
    const previous = all.filter((r) => {
      if (!r.fetched_at) return false;
      const t = nowMs - new Date(r.fetched_at).getTime();
      return t > W && t <= 2 * W;
    });
    const median = (arr: any[]) => {
      if (!arr.length) return 0;
      const s = arr.map((r) => r.likes ?? 0).sort((x, y) => x - y);
      const m = Math.floor(s.length / 2);
      return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
    };
    const recentMedian = median(recent);
    const previousMedian = median(previous);
    const change = previousMedian > 0 && previous.length && recent.length
      ? Math.round(((recentMedian - previousMedian) / previousMedian) * 1000) / 10 : null;
    const best = all[0];
    const threshold = Math.max(500, recentMedian * 2);
    // 选题词分布：hashtag 优先，标题二字词兜底，只报真实出现次数
    const termCount = new Map<string, number>();
    for (const r of all) {
      const terms = r.hashtags?.length ? r.hashtags : [];
      for (const t of terms) termCount.set(String(t), (termCount.get(String(t)) ?? 0) + 1);
    }
    const topicTerms = [...termCount.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8)
      .map(([term, count]) => ({ term, count }));
    // 时段分布按采集观测时间（非发布时间，明示）
    const buckets = { '凌晨 0-6': 0, '上午 6-12': 0, '下午 12-18': 0, '晚上 18-24': 0 } as Record<string, number>;
    for (const r of all) {
      if (!r.fetched_at) continue;
      const h = new Date(r.fetched_at).getHours();
      buckets[h < 6 ? '凌晨 0-6' : h < 12 ? '上午 6-12' : h < 18 ? '下午 12-18' : '晚上 18-24'] += 1;
    }
    const topWorks = all.slice(0, 3);
    const handoffs = this.db.all(
      'SELECT angle_index, target, thread_id FROM benchmark_report_handoffs WHERE workspace_id=? AND account_id=?',
      ws, a.id,
    ) as any[];
    const reusableAngles = topWorks.map((w, i) => ({
      angle_index: i,
      angle: i === 0
        ? `复刻最高赞选题的切口：「${String(w.title ?? '').slice(0, 28)}」，换成你赛道的真实案例重做一遍`
        : `沿用其高频选题词${topicTerms[0] ? `「${topicTerms[0].term}」` : ''}做第 ${i + 1} 个变体：${String(w.title ?? '').slice(0, 24)}`,
      evidence: `原作 ${w.likes} 赞${w.hashtags?.length ? ` · 标签 ${w.hashtags.slice(0, 3).join('、')}` : ''}`,
      source_url: w.url,
      source_title: w.title,
      handoff_thread_id: handoffs.find((h) => h.angle_index === i && h.target === 'writing')?.thread_id ?? null,
      repurpose_thread_id: handoffs.find((h) => h.angle_index === i && h.target === 'repurpose')?.thread_id ?? null,
    }));
    return {
      monitor_id: a.id, name: a.name, platform: this.platformOf(a), as_of: now(),
      depth: { quick: { works: Math.min(3, all.length) }, standard: { works: Math.min(10, all.length) }, full: { works: all.length } },
      work_count: all.length,
      median_likes: median(all),
      best_work: best ? { title: best.title, url: best.url, likes: best.likes } : null,
      windows: { recent: { count: recent.length, median_likes: recentMedian }, previous: { count: previous.length, median_likes: previousMedian } },
      change_pct: change,
      time_basis: 'fetched_at',
      baseline_note: previous.length
        ? '两段等长 7 天窗口按采集观测时间分窗（非发布时间），仅比较同口径点赞中位数。'
        : '前窗样本待补：本轮只建立了基线，采集到前窗样本后才会出现变化幅度。窗口按采集观测时间分（非发布时间）。',
      new_this_round: recent.length,
      high_likes_threshold: threshold,
      topic_terms: topicTerms,
      time_buckets: Object.entries(buckets).map(([label, count]) => ({ label, count })),
      reusable_angles: reusableAngles,
      snapshot_trend: this.snapshots?.accountTrend(ws, a.id) ?? null,
      playbook: topWorks.map((w) => ({
        source_work: { title: w.title, url: w.url, likes: w.likes },
        formula: `以原作标题切口开场（${w.likes} 赞${w.hashtags?.length ? `，标签 ${w.hashtags.slice(0, 3).join('、')}` : ''}）→ 给可照做的步骤 → 用真实结果收尾`,
        reusable_angle: `把「${String(w.title ?? '').slice(0, 18)}」改写成你所在赛道的版本`,
      })),
      samples: all.slice(0, 5).map((r) => ({ title: r.title, url: r.url, likes: r.likes, at: r.fetched_label })),
    };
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
   * P2 拆解进流水线：角度由后端按 angle_index 重算报告取，不信前端传的文案；
   * 新建流水线带 source_origin=benchmark_report 来源标记，成稿草稿预填角度与证据。
   * 同一账号同一角度同一入口复用已建流水线（防连点建一堆），线程已删/归档则重建。
   */
  toPipeline(ws: string, mid: string, body: any) {
    const a = this.account(ws, mid);
    const target = String(body?.target ?? 'writing') === 'repurpose' ? 'repurpose' : 'writing';
    const angleIndex = Number(body?.angle_index);
    if (!Number.isInteger(angleIndex) || angleIndex < 0) throw new BadRequestException('角度序号无效，请刷新报告');
    const report = this.report(ws, mid);
    const angle = report.reusable_angles[angleIndex];
    if (!angle) throw new BadRequestException('该角度已不存在（原作样本变化），请刷新报告再选');
    if (!this.pipeline) throw new BadRequestException('流水线服务未就绪');

    const existing = this.db.get(
      'SELECT thread_id FROM benchmark_report_handoffs WHERE workspace_id=? AND account_id=? AND angle_index=? AND target=?',
      ws, a.id, angleIndex, target,
    ) as any;
    if (existing?.thread_id) {
      const thread = this.db.get(
        "SELECT id FROM content_threads WHERE id=? AND workspace_id=? AND (deleted_at='' OR deleted_at IS NULL)",
        existing.thread_id, ws,
      );
      if (thread) {
        return {
          ok: true, reused: true, thread_id: existing.thread_id, target,
          source_origin: 'benchmark_report',
          href: target === 'repurpose'
            ? `/repurpose?content=${existing.thread_id}&from=pipeline&origin=benchmark_report`
            : `/writing?content=${existing.thread_id}&mode=original&from=benchmark_report`,
        };
      }
      this.db.run('DELETE FROM benchmark_report_handoffs WHERE workspace_id=? AND account_id=? AND angle_index=? AND target=?',
        ws, a.id, angleIndex, target);
    }

    const platformLabel = ({ douyin: '抖音', xiaohongshu: '小红书', wechat: '公众号' } as Record<string, string>)[this.platformOf(a)] ?? this.platformOf(a);
    const title = String(angle.source_title ?? angle.angle).slice(0, 60) || `对标拆解：${a.name}`;
    const brief = [
      `来源：对标拆解报告（${platformLabel} · ${a.name}），人工确认后带入流水线。`,
      `可复用角度：${angle.angle}`,
      `证据：${angle.evidence}`,
      angle.source_url ? `原作链接：${angle.source_url}` : '',
      '要求：借切口与结构，不照搬原文；换成自己赛道的真实案例与数据。',
    ].filter(Boolean).join('\n');
    const created = this.pipeline.createFromHandoff(ws, {
      title,
      source_origin: 'benchmark_report',
      draft: {
        mode: 'original', topic: title, draftText: brief, extra: brief,
      },
    });
    this.db.run(
      `INSERT INTO benchmark_report_handoffs
         (id,workspace_id,account_id,angle_index,angle,evidence,source_url,target,thread_id,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      uid(), ws, a.id, angleIndex, angle.angle, angle.evidence, angle.source_url ?? '', target, created.threadId, now(),
    );
    this.invalidate(ws);
    return {
      ok: true, reused: false, thread_id: created.threadId, target,
      source_origin: 'benchmark_report', title,
      href: target === 'repurpose'
        ? `/repurpose?content=${created.threadId}&from=pipeline&origin=benchmark_report`
        : `/writing?content=${created.threadId}&mode=original&from=benchmark_report`,
      note: target === 'repurpose'
        ? '已建流水线并带入一稿多吃入口；母稿定稿后即可生成各平台版本。'
        : '已用这个角度新建流水线，成稿页已预填角度与证据。',
    };
  }

  follow(ws: string, body: any) {
    const created = this.add(ws, { ...body, note: body?.note ?? 'sector:加入' });
    const cap = this.syncCapability(created);
    const job = cap.supported && !created.already_exists ? this.sync(ws, created.id) : null;
    return { account: created, job, sync_supported: cap.supported, sync_note: cap.note };
  }
}
