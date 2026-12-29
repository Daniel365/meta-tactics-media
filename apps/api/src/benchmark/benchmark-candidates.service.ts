import { Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { SectorMapService } from './sector-map.service';
import { AccountMonitorService } from './account-monitor.service';
export { parseProfileInput, type ParsedProfile } from './benchmark-profile';
import { profileUrlOf } from './benchmark-profile';
import { aggregateAccount, metricLabelOf, metricNameOf, type WorkRow } from './benchmark-aggregate';

const now = () => new Date().toISOString();
const DAY = 864e5;

export interface AuthorWork {
  platform: string;
  author_id: string;
  name: string;
  avatar_url: string | null;
  follower_count: number | null;
  likes: number | null;
  reads?: number | null;
  form?: string;
  topics?: string[];
  at: string | null;
  title: string;
  url: string;
}

export interface Candidate {
  id: string;
  platform: string;
  author_id: string;
  name: string;
  avatar_url: string | null;
  follower_count: number | null;
  reason_codes: string[];
  reasons: string[];
  work_count: number;
  recent_30d_count: number;
  best_likes: number | null;
  median_likes: number | null;
  metric_name: 'reads' | 'likes';
  metric_label: string;
  median_performance: number | null;
  best_performance: number | null;
  outlier_count: number;
  max_multiplier: number | null;
  baseline_sample: number;
  baseline_ready: boolean;
  low_fans_hits: number;
  sample_title: string;
  sample_url: string;
  /** 主页链接：拼不出（抖音号/公众号/标识缺失）为空串，前端置灰说明 */
  profile_url: string;
  last_published_at: string | null;
  status: string;
}

const pos = (v: any): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const nonNeg = (v: any): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
export const medianOf = (nums: number[]): number | null => {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const percentile75 = (nums: number[]): number | null => {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.75))];
};
const normName = (s: string) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, '');

export function candidateId(ws: string, platform: string, authorKey: string) {
  return createHash('sha256').update(`${ws}|${platform}|${authorKey}`).digest('hex').slice(0, 32);
}

/**
 * 选题作者聚合 → 四类推荐理由（规则生成、摆门槛、不编）：
 * 1 低粉爆款作者 2 同赛道高产出（近30天≥3条且中位赞进同平台前25%）
 * 3 跨平台同名（疑似同人待确认）4 黑马雷达现名单。
 * 粉丝/点赞缺失保持 null，不假零、不进判定。
 */
export function aggregateCandidates(
  ws: string,
  works: AuthorWork[],
  opts: {
    low_fans_max: number;
    low_fans_min_likes: number;
    dark_horse_names?: Set<string>;
    monitored_keys?: Set<string>;
    now_ms?: number;
  },
): Candidate[] {
  const nowMs = opts.now_ms ?? Date.now();
  const groups = new Map<string, AuthorWork[]>();
  const BENCH_PLATFORMS = new Set(['douyin', 'xiaohongshu', 'wechat']);
  const PLACEHOLDER_NAMES = new Set(['本人导入', '未知作者', 'unknown', '手动导入']);
  for (const w of works) {
    const name = String(w.name ?? '').trim();
    if (!name || !BENCH_PLATFORMS.has(w.platform) || PLACEHOLDER_NAMES.has(name)) continue;
    const key = `${w.platform}|${String(w.author_id ?? '').trim() || normName(name)}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(w);
  }
  // 跨平台同名：同昵称出现在 ≥2 平台
  const namePlatforms = new Map<string, Set<string>>();
  for (const list of groups.values()) {
    const n = normName(list[0].name);
    (namePlatforms.get(n) ?? namePlatforms.set(n, new Set()).get(n)!).add(list[0].platform);
  }
  interface Agg { key: string; list: AuthorWork[]; median: number | null; agg: ReturnType<typeof aggregateAccount>['aggregate'] }
  const aggs: Agg[] = [...groups.entries()].map(([key, list]) => {
    const platform = list[0].platform;
    const rows: WorkRow[] = list.map((w, i) => ({
      work_key: `${key}:${i}`, source_kind: 'sources', row_id: String(i), platform,
      form: w.form || (platform === 'wechat' ? 'rich_article' : platform === 'xiaohongshu' ? 'card_note' : 'short_video'),
      title: w.title, url: w.url, cover_url: null,
      likes: w.likes, reads: w.reads ?? null, comments: null, collects: null, shares: null, plays: null,
      follower_count: w.follower_count, topics: w.topics ?? [],
      published_at: w.at, fetched_at: w.at, duration_s: null, video_url: null, body_excerpt: null,
    }));
    const { aggregate } = aggregateAccount(rows, {
      platform, now_ms: nowMs,
      low_fans_max: opts.low_fans_max, low_fans_min_metric: opts.low_fans_min_likes,
    });
    return { key, list, median: aggregate.median_performance, agg: aggregate };
  });
  // 同平台作者中位赞前 25% 门槛
  const thresholdByPlatform = new Map<string, number | null>();
  for (const platform of new Set(aggs.map((a) => a.list[0].platform))) {
    thresholdByPlatform.set(platform, percentile75(
      aggs.filter((a) => a.list[0].platform === platform).map((a) => a.median).filter((n): n is number => n !== null),
    ));
  }

  const out: Candidate[] = [];
  for (const { key, list, median, agg } of aggs) {
    const first = list[0];
    const authorKey = key.split('|').slice(1).join('|');
    if (opts.monitored_keys?.has(key) || opts.monitored_keys?.has(`${first.platform}|${normName(first.name)}`)) continue;
    const metricOf = (w: AuthorWork) => (w.platform === 'wechat' ? (w.reads ?? null) : w.likes);
    const likes = list.map(metricOf).filter((n): n is number => n !== null);
    const best = [...list].sort((a, b) => (metricOf(b) ?? -1) - (metricOf(a) ?? -1))[0];
    const recent30 = list.filter((w) => w.at && nowMs - new Date(w.at).getTime() <= 30 * DAY && new Date(w.at).getTime() <= nowMs + DAY).length;
    const lowFansHits = agg.low_fans_hits;
    const follower = list.map((w) => w.follower_count).filter((n): n is number => n !== null);
    const codes: string[] = [];
    const reasons: string[] = [];
    if (lowFansHits >= 1) {
      codes.push('low_fans_hit');
      reasons.push(`低粉爆款作者：${lowFansHits} 条命中低粉判定（粉丝≤${opts.low_fans_max}、单条${metricLabelOf(first.platform)}≥${opts.low_fans_min_likes}、${metricLabelOf(first.platform)}/粉≥1）`);
    }
    const threshold = thresholdByPlatform.get(first.platform);
    if (recent30 >= 3 && median !== null && threshold !== null && median >= threshold && threshold > 0) {
      codes.push('high_output');
      reasons.push(`同赛道高产出：近 30 天 ${recent30} 条，中位${metricLabelOf(first.platform)} ${median} 进同平台作者前 25%（门槛 ${threshold}）`);
    }
    const platforms = namePlatforms.get(normName(first.name));
    if (platforms && platforms.size >= 2) {
      codes.push('cross_platform');
      reasons.push(`跨平台同名出现（${platforms.size} 个平台：${[...platforms].join('、')}），疑似同人待确认`);
    }
    if (first.platform === 'douyin' && opts.dark_horse_names?.has(normName(first.name))) {
      codes.push('dark_horse');
      reasons.push(`黑马雷达现名单：最高${metricLabelOf(first.platform)} ${likes.length ? Math.max(...likes) : '未取到'}，低粉高表现、起号可复制性高`);
    }
    if (!codes.length) continue;
    const ats = list.map((w) => w.at).filter(Boolean).sort() as string[];
    out.push({
      id: candidateId(ws, first.platform, authorKey),
      platform: first.platform,
      author_id: String(first.author_id ?? ''),
      name: first.name,
      avatar_url: list.find((w) => w.avatar_url)?.avatar_url ?? null,
      follower_count: follower.length ? Math.max(...follower) : null,
      reason_codes: codes,
      reasons,
      work_count: list.length,
      recent_30d_count: recent30,
      best_likes: agg.best_likes,
      median_likes: agg.median_likes,
      metric_name: metricNameOf(first.platform),
      metric_label: metricLabelOf(first.platform),
      median_performance: agg.median_performance,
      best_performance: agg.best_performance,
      outlier_count: agg.outlier_count,
      max_multiplier: agg.max_multiplier,
      baseline_sample: agg.baseline_sample,
      baseline_ready: agg.baseline_ready,
      low_fans_hits: lowFansHits,
      sample_title: best?.title ?? '',
      sample_url: best?.url ?? '',
      profile_url: profileUrlOf(first.platform, String(first.author_id ?? '')),
      last_published_at: ats.length ? ats[ats.length - 1] : null,
      status: 'pending',
    });
  }
  const score = (c: Candidate) => c.low_fans_hits * 100 + c.reason_codes.length * 10 + c.recent_30d_count + (c.best_likes ?? 0) / 100000;
  return out.sort((a, b) => score(b) - score(a));
}

@Injectable()
export class BenchmarkCandidatesService {
  constructor(
    private readonly db: StorageService,
    private readonly sector: SectorMapService,
    private readonly monitors: AccountMonitorService,
  ) {}

  private rules(ws: string) {
    const row = this.db.get('SELECT collect_rules FROM workspace_settings WHERE workspace_id=?', ws) as any;
    let parsed: any = {};
    try { parsed = JSON.parse(row?.collect_rules || '{}'); } catch { parsed = {}; }
    const int = (v: any, d: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : d; };
    return { low_fans_max: int(parsed.low_fans_max, 10000), low_fans_min_likes: int(parsed.low_fans_min_likes, 1000) };
  }

  private works(ws: string): AuthorWork[] {
    const sources = this.db.all(
      `SELECT platform, form, author, author_id, author_avatar_url, fans, likes, reads, topics_json, published_at, created_at, title, url
         FROM sources WHERE workspace_id=? AND author IS NOT NULL AND TRIM(author)<>''`,
      ws,
    ) as any[];
    const intel = this.db.all(
      `SELECT author_nickname, author_sec_uid, author_unique_id, author_avatar_url, author_followers,
              likes, fetched_at, title, url, aweme_id
         FROM video_intel WHERE workspace_id=? AND author_nickname IS NOT NULL AND TRIM(author_nickname)<>''`,
      ws,
    ) as any[];
    return [
      ...sources.map((r) => ({
        platform: String(r.platform ?? ''), author_id: String(r.author_id ?? ''), name: String(r.author),
        avatar_url: r.author_avatar_url || null, follower_count: pos(r.fans), likes: nonNeg(r.likes),
        reads: nonNeg(r.reads), form: r.form || undefined,
        topics: (() => { try { const v = JSON.parse(r.topics_json || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } })(),
        at: r.published_at || r.created_at || null, title: String(r.title ?? ''), url: String(r.url ?? ''),
      })),
      ...intel.map((r) => ({
        platform: 'douyin', author_id: String(r.author_sec_uid || r.author_unique_id || ''),
        name: String(r.author_nickname), avatar_url: r.author_avatar_url || null,
        follower_count: pos(r.author_followers), likes: nonNeg(r.likes), reads: null, form: 'short_video',
        at: r.fetched_at || null,
        title: String(r.title ?? ''), url: String(r.url || (r.aweme_id ? `https://www.douyin.com/video/${r.aweme_id}` : '')),
      })),
    ];
  }

  /** 重新提取并落库：已忽略/已接受保留状态，不再推；已监控不推 */
  refresh(ws: string) {
    const summary: any = this.sector.summary(ws);
    const darkNames = new Set<string>((summary?.dark_horse_radar?.recent_dark_horses ?? []).map((d: any) => normName(d.name)));
    const accounts = this.db.all('SELECT platform, external_uid, name, note FROM video_intel_accounts WHERE workspace_id=?', ws) as any[];
    const monitored = new Set<string>();
    for (const a of accounts) {
      const platform = a.platform || (String(a.note ?? '').match(/^source_card:([a-z_]+)/)?.[1] ?? 'douyin');
      if (a.external_uid) monitored.add(`${platform}|${a.external_uid}`);
      if (a.name) monitored.add(`${platform}|${normName(a.name)}`);
    }
    const candidates = aggregateCandidates(ws, this.works(ws), { ...this.rules(ws), dark_horse_names: darkNames, monitored_keys: monitored });
    const ts = now();
    for (const c of candidates) {
      this.db.run(
        `INSERT INTO benchmark_candidates
           (id,workspace_id,platform,author_id,name,avatar_url,follower_count,reason_codes_json,reasons_json,
            work_count,recent_30d_count,best_likes,median_likes,low_fans_hits,sample_title,sample_url,
            last_published_at,status,generated_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name, avatar_url=excluded.avatar_url, follower_count=excluded.follower_count,
           reason_codes_json=excluded.reason_codes_json, reasons_json=excluded.reasons_json,
           work_count=excluded.work_count, recent_30d_count=excluded.recent_30d_count,
           best_likes=excluded.best_likes, median_likes=excluded.median_likes,
           low_fans_hits=excluded.low_fans_hits, sample_title=excluded.sample_title,
           sample_url=excluded.sample_url, last_published_at=excluded.last_published_at,
           generated_at=excluded.generated_at, updated_at=excluded.updated_at`,
        c.id, ws, c.platform, c.author_id, c.name, c.avatar_url, c.follower_count,
        JSON.stringify(c.reason_codes), JSON.stringify(c.reasons), c.work_count, c.recent_30d_count,
        c.best_likes, c.median_likes, c.low_fans_hits, c.sample_title, c.sample_url,
        c.last_published_at, ts, ts,
      );
    }
    // 本轮不再达标的待确认候选清掉（已忽略/已接受保留状态，不误删）
    const keep = candidates.map((c) => c.id);
    if (keep.length) {
      this.db.run(
        `DELETE FROM benchmark_candidates WHERE workspace_id=? AND status='pending' AND id NOT IN (${keep.map(() => '?').join(',')})`,
        ws, ...keep,
      );
    } else {
      this.db.run("DELETE FROM benchmark_candidates WHERE workspace_id=? AND status='pending'", ws);
    }
    return this.list(ws, candidates);
  }

  list(ws: string, fresh: Candidate[] = []) {
    const rows = this.db.all(
      "SELECT * FROM benchmark_candidates WHERE workspace_id=? AND status='pending' ORDER BY low_fans_hits DESC, recent_30d_count DESC, best_likes DESC LIMIT 50",
      ws,
    ) as any[];
    const freshById = new Map(fresh.map((c) => [c.id, c]));
    return {
      items: rows.map((r) => ({
        ...(freshById.get(r.id) ? {
          outlier_count: freshById.get(r.id)!.outlier_count,
          max_multiplier: freshById.get(r.id)!.max_multiplier,
          baseline_sample: freshById.get(r.id)!.baseline_sample,
          baseline_ready: freshById.get(r.id)!.baseline_ready,
        } : {}),
        id: r.id, platform: r.platform, author_id: r.author_id ?? '', name: r.name,
        avatar_url: r.avatar_url, follower_count: r.follower_count,
        reason_codes: JSON.parse(r.reason_codes_json || '[]'), reasons: JSON.parse(r.reasons_json || '[]'),
        work_count: r.work_count, recent_30d_count: r.recent_30d_count,
        best_likes: r.best_likes, median_likes: r.median_likes, low_fans_hits: r.low_fans_hits,
        metric_name: metricNameOf(r.platform), metric_label: metricLabelOf(r.platform),
        median_performance: r.median_likes, best_performance: r.best_likes,
        outlier_count: 0, max_multiplier: null, baseline_sample: r.work_count,
        baseline_ready: r.work_count > 8,
        sample_title: r.sample_title, sample_url: r.sample_url,
        profile_url: profileUrlOf(r.platform, r.author_id ?? ''),
        last_published_at: r.last_published_at, status: r.status, generated_at: r.generated_at,
      })),
      generated_at: rows[0]?.generated_at ?? null,
      note: '从本工作台已采集选题作者聚合，摆理由门槛；确认才加入监控，忽略后不再推荐。粉丝/点赞缺失不假零。',
    };
  }

  private candidate(ws: string, cid: string) {
    const c = this.db.get('SELECT * FROM benchmark_candidates WHERE id=? AND workspace_id=?', cid, ws) as any;
    if (!c) throw new NotFoundException('候选不存在，请重新提取');
    return c;
  }

  accept(ws: string, cid: string) {
    const c = this.candidate(ws, cid);
    const result = this.monitors.follow(ws, {
      platform: c.platform, author_id: c.author_id, name: c.name,
      followers: c.follower_count ?? 0, avatar_url: c.avatar_url,
      source: 'recommended', note: 'recommended:系统推荐',
    });
    this.db.run("UPDATE benchmark_candidates SET status='accepted', updated_at=? WHERE id=?", now(), cid);
    return { ...result, candidate_id: cid };
  }

  ignore(ws: string, cid: string) {
    this.candidate(ws, cid);
    this.db.run("UPDATE benchmark_candidates SET status='ignored', updated_at=? WHERE id=?", now(), cid);
    return { ok: true, candidate_id: cid, status: 'ignored' };
  }
}
