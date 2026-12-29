import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { aggregateAccount, medianOf, numOrNull, posOrNull, type WorkRow } from './benchmark-aggregate';

const now = () => new Date().toISOString();
/** 本地日（Asia/Shanghai 业务日近似：用本地时区日期） */
export const dayOf = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const idOf = (...parts: string[]) => createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);

export interface TrendPoint { day: string; [k: string]: any }

/**
 * P2 真趋势组装（纯函数）：有几天画几天。
 * - 只按真实快照日排序，不补缺日、不插值、不合成点；
 * - 少于 2 天 trend_ready=false、delta=null，页面明示样本不足；
 * - gap_days 只报缺口天数，让读者知道线中间断过。
 */
export function buildTrend<T extends TrendPoint>(points: T[], valueKey: string) {
  const sorted = [...points].sort((a, b) => a.day.localeCompare(b.day));
  const days = sorted.map((p) => p.day);
  let gapDays = 0;
  if (days.length >= 2) {
    const span = Math.round((Date.parse(days[days.length - 1]) - Date.parse(days[0])) / 864e5) + 1;
    gapDays = Math.max(0, span - new Set(days).size);
  }
  const first = sorted[0]?.[valueKey];
  const latest = sorted[sorted.length - 1]?.[valueKey];
  const delta = sorted.length >= 2 && typeof first === 'number' && typeof latest === 'number'
    ? latest - first : null;
  return {
    points: sorted,
    sample_days: sorted.length,
    trend_ready: sorted.length >= 2,
    first_day: days[0] ?? null,
    latest_day: days[days.length - 1] ?? null,
    gap_days: gapDays,
    delta,
    note: sorted.length >= 2
      ? `已积累 ${sorted.length} 天真实快照${gapDays ? `（中间缺 ${gapDays} 天，线只连真实点、不补造）` : ''}，变化为首末两日真实计数差。`
      : `快照只积累了 ${sorted.length} 天，样本不足以画趋势线；每天自动埋点，积累到 2 天以上才显示变化，不合成假线。`,
  };
}

/**
 * 七点 P1 快照埋点：只记自己池子与已知样本，不造趋势。
 * - pool_daily_snapshots：总量/平台构成/关键词构成/低粉数，一天一行（同日重跑覆盖为最新口径）
 * - benchmark_account_snapshots：监控账号已知作品口径的粉丝/作品数/中位赞
 * - source_metric_snapshots：素材指标，NULL 保持 NULL
 * 积累多日后 P2 才画真趋势线；在此之前页面只报「已埋点 N 天」。
 */
@Injectable()
export class BenchmarkSnapshotService {
  constructor(private readonly db: StorageService) {}

  captureWorkspace(ws: string, day = dayOf()) {
    const ts = now();
    const rulesRow = this.db.get('SELECT collect_rules FROM workspace_settings WHERE workspace_id=?', ws) as any;
    let rules: any = {};
    try { rules = JSON.parse(rulesRow?.collect_rules || '{}'); } catch { rules = {}; }
    const keywords: string[] = Array.isArray(rules.keywords) ? rules.keywords.map(String).filter(Boolean) : [];
    const lowMax = Number(rules.low_fans_max) > 0 ? Number(rules.low_fans_max) : 10000;
    const lowMin = Number(rules.low_fans_min_likes) > 0 ? Number(rules.low_fans_min_likes) : 1000;

    const rows = this.db.all(
      'SELECT id, platform, title, fans, likes, collects, comments, reads, plays FROM sources WHERE workspace_id=?',
      ws,
    ) as any[];
    const byPlatform: Record<string, number> = {};
    const byKeyword: Record<string, number> = {};
    for (const k of keywords) byKeyword[k] = 0;
    let lowFans = 0;
    for (const r of rows) {
      byPlatform[r.platform ?? 'unknown'] = (byPlatform[r.platform ?? 'unknown'] ?? 0) + 1;
      const title = String(r.title ?? '');
      for (const k of keywords) if (title.includes(k.replace(/\s+/g, '')) || title.includes(k)) byKeyword[k] += 1;
      if (r.fans > 0 && r.likes !== null && r.fans <= lowMax && r.likes >= lowMin && r.likes / r.fans >= 1) lowFans += 1;
      this.db.run(
        `INSERT INTO source_metric_snapshots
           (id,workspace_id,source_id,platform,day,likes,collects,comments,reads,plays,taken_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(source_id, day) DO UPDATE SET likes=excluded.likes, collects=excluded.collects,
           comments=excluded.comments, reads=excluded.reads, plays=excluded.plays, taken_at=excluded.taken_at`,
        idOf(r.id, day), ws, r.id, r.platform, day,
        r.likes, r.collects, r.comments, r.reads, r.plays, ts,
      );
    }
    this.db.run(
      `INSERT INTO pool_daily_snapshots
         (id,workspace_id,day,total,by_platform_json,by_keyword_json,low_fans_count,taken_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(workspace_id, day) DO UPDATE SET total=excluded.total,
         by_platform_json=excluded.by_platform_json, by_keyword_json=excluded.by_keyword_json,
         low_fans_count=excluded.low_fans_count, taken_at=excluded.taken_at`,
      idOf(ws, day), ws, day, rows.length, JSON.stringify(byPlatform), JSON.stringify(byKeyword), lowFans, ts,
    );

    const accounts = this.db.all('SELECT * FROM video_intel_accounts WHERE workspace_id=?', ws) as any[];
    for (const a of accounts) {
      // 与 01/02 同一聚合：video_intel + sources 合并，公众号用阅读、缺失 null
      const platform = a.platform || (String(a.note ?? '').match(/^source_card:([a-z_]+)/)?.[1] ?? 'douyin');
      const key = String(a.external_uid || String(a.url ?? '').match(/\/user\/(?:profile\/)?([^/?#]+)/)?.[1] || a.name || '').trim();
      const intel = key ? this.db.all(
        `SELECT id, aweme_id, title, url, cover_url, likes, comments, author_followers, fetched_at, hashtags
           FROM video_intel WHERE workspace_id=? AND (author_sec_uid=? OR author_unique_id=? OR author_nickname=?)`,
        ws, key, key, key,
      ) as any[] : [];
      const src = this.db.all(
        `SELECT id, form, title, url, cover_url, likes, reads, comments, collects, shares, plays,
                fans, published_at, created_at, topics_json, duration, video_url
           FROM sources WHERE workspace_id=? AND platform=? AND (author_id=? OR author=?)`,
        ws, platform, key, a.name,
      ) as any[];
      const seen = new Set<string>();
      const works: WorkRow[] = [];
      for (const r of intel) {
        const url = r.url || (r.aweme_id ? `https://www.douyin.com/video/${r.aweme_id}` : '');
        if (url && seen.has(url)) continue;
        if (url) seen.add(url);
        works.push({
          work_key: `video_intel:${r.aweme_id || r.id}`, source_kind: 'video_intel', row_id: r.id,
          platform: 'douyin', form: 'short_video', title: String(r.title ?? ''), url,
          cover_url: r.cover_url || null, likes: numOrNull(r.likes), reads: null,
          comments: numOrNull(r.comments), collects: null, shares: null, plays: null,
          follower_count: posOrNull(r.author_followers), topics: [],
          published_at: null, fetched_at: r.fetched_at || null,
          duration_s: null, video_url: null, body_excerpt: null,
        });
      }
      for (const r of src) {
        if (r.url && seen.has(r.url)) continue;
        if (r.url) seen.add(r.url);
        works.push({
          work_key: `sources:${r.id}`, source_kind: 'sources', row_id: r.id,
          platform, form: r.form || (platform === 'wechat' ? 'rich_article' : platform === 'xiaohongshu' ? 'card_note' : 'short_video'),
          title: String(r.title ?? ''), url: r.url || '', cover_url: r.cover_url || null,
          likes: numOrNull(r.likes), reads: numOrNull(r.reads), comments: numOrNull(r.comments),
          collects: numOrNull(r.collects), shares: numOrNull(r.shares), plays: numOrNull(r.plays),
          follower_count: posOrNull(r.fans), topics: [],
          published_at: r.published_at || null, fetched_at: r.created_at || null,
          duration_s: numOrNull(r.duration), video_url: r.video_url || null, body_excerpt: null,
        });
      }
      const { aggregate } = aggregateAccount(works, { platform, follower_count: posOrNull(a.followers) });
      this.db.run(
        `INSERT INTO benchmark_account_snapshots
           (id,workspace_id,account_id,day,follower_count,work_count,median_likes,best_likes,taken_at)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(account_id, day) DO UPDATE SET follower_count=excluded.follower_count,
           work_count=excluded.work_count, median_likes=excluded.median_likes,
           best_likes=excluded.best_likes, taken_at=excluded.taken_at`,
        idOf(a.id, day), ws, a.id, day,
        aggregate.follower_count, aggregate.work_count,
        aggregate.median_performance, aggregate.best_performance, ts,
      );
    }
    return { workspace_id: ws, day, pool_total: rows.length, metric_rows: rows.length, accounts: accounts.length, taken_at: ts };
  }

  /** 每日埋点：所有有素材或监控账号的工作台（纯本地落库，不外采、不花钱） */
  captureAll(day = dayOf()) {
    const wsRows = this.db.all(
      `SELECT workspace_id AS id FROM sources WHERE workspace_id IS NOT NULL GROUP BY workspace_id
       UNION SELECT workspace_id AS id FROM video_intel_accounts WHERE workspace_id IS NOT NULL GROUP BY workspace_id`,
    ) as any[];
    const results = wsRows.map((r) => this.captureWorkspace(r.id, day));
    return { day, workspaces: results.length, results };
  }

  summary(ws: string) {
    const pool = (this.db.all(
      'SELECT day,total,by_platform_json,by_keyword_json,low_fans_count,taken_at FROM pool_daily_snapshots WHERE workspace_id=? ORDER BY day DESC LIMIT 90',
      ws,
    ) as any[]).reverse();
    const metricDays = this.db.get(
      'SELECT COUNT(DISTINCT day) n FROM source_metric_snapshots WHERE workspace_id=?', ws,
    ) as any;
    const poolPoints = pool.map((r) => ({
      day: r.day, total: r.total, low_fans_count: r.low_fans_count,
      by_platform: JSON.parse(r.by_platform_json || '{}'),
      by_keyword: JSON.parse(r.by_keyword_json || '{}'),
      taken_at: r.taken_at,
    }));
    const trend = buildTrend(poolPoints, 'total');
    const latest = poolPoints[poolPoints.length - 1] ?? null;
    // 素材指标按日聚合：只统计取到值的素材，覆盖数明示，NULL 不当 0 拉低中位
    const metricRows = this.db.all(
      'SELECT day, likes FROM source_metric_snapshots WHERE workspace_id=? ORDER BY day ASC', ws,
    ) as any[];
    const byDay = new Map<string, { total: number; likes: number[] }>();
    for (const r of metricRows) {
      const g = byDay.get(r.day) ?? byDay.set(r.day, { total: 0, likes: [] }).get(r.day)!;
      g.total += 1;
      if (r.likes !== null && r.likes !== undefined) g.likes.push(Number(r.likes));
    }
    const metricPoints = [...byDay.entries()].map(([day, g]) => ({
      day, source_count: g.total, likes_coverage: g.likes.length,
      median_likes: medianOf(g.likes),
    }));
    const metricTrend = buildTrend(metricPoints, 'median_likes');
    return {
      pool_days: pool.length,
      metric_days: metricDays?.n ?? 0,
      latest,
      history: poolPoints.map((r) => ({ day: r.day, total: r.total, low_fans_count: r.low_fans_count })),
      trend,
      metric_trend: metricTrend,
      note: trend.note,
    };
  }

  /** 单个对标账号快照趋势：粉丝/作品数/中位赞，有几天给几天，缺失保持 null */
  accountTrend(ws: string, accountId: string) {
    const rows = (this.db.all(
      `SELECT day, follower_count, work_count, median_likes, best_likes, taken_at
         FROM benchmark_account_snapshots WHERE workspace_id=? AND account_id=? ORDER BY day DESC LIMIT 90`,
      ws, accountId,
    ) as any[]).reverse();
    const points = rows.map((r) => ({
      day: r.day, follower_count: r.follower_count, work_count: r.work_count,
      median_likes: r.median_likes, best_likes: r.best_likes, taken_at: r.taken_at,
    }));
    return {
      ...buildTrend(points, 'median_likes'),
      follower_delta: points.length >= 2
        && typeof points[0].follower_count === 'number'
        && typeof points[points.length - 1].follower_count === 'number'
        ? points[points.length - 1].follower_count - points[0].follower_count : null,
    };
  }

}
