import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { medianOf } from './benchmark-candidates.service';

const now = () => new Date().toISOString();
/** 本地日（Asia/Shanghai 业务日近似：用本地时区日期） */
export const dayOf = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const idOf = (...parts: string[]) => createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);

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
      const key = String(a.external_uid || String(a.url ?? '').match(/\/user\/([^/?#]+)/)?.[1] || a.name || '').trim();
      const works = key ? this.db.all(
        `SELECT likes, author_followers FROM video_intel
          WHERE workspace_id=? AND (author_sec_uid=? OR author_unique_id=? OR author_nickname=?)`,
        ws, key, key, key,
      ) as any[] : [];
      const likes = works.map((w) => w.likes).filter((n: any) => n !== null && n !== undefined).map(Number);
      const fans = works.map((w) => Number(w.author_followers)).filter((n: number) => n > 0);
      this.db.run(
        `INSERT INTO benchmark_account_snapshots
           (id,workspace_id,account_id,day,follower_count,work_count,median_likes,best_likes,taken_at)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(account_id, day) DO UPDATE SET follower_count=excluded.follower_count,
           work_count=excluded.work_count, median_likes=excluded.median_likes,
           best_likes=excluded.best_likes, taken_at=excluded.taken_at`,
        idOf(a.id, day), ws, a.id, day,
        fans.length ? Math.max(...fans) : (a.followers > 0 ? a.followers : null),
        works.length, medianOf(likes), likes.length ? Math.max(...likes) : null, ts,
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
    const pool = this.db.all(
      'SELECT day,total,by_platform_json,by_keyword_json,low_fans_count,taken_at FROM pool_daily_snapshots WHERE workspace_id=? ORDER BY day DESC LIMIT 30',
      ws,
    ) as any[];
    const metricDays = this.db.get(
      'SELECT COUNT(DISTINCT day) n FROM source_metric_snapshots WHERE workspace_id=?', ws,
    ) as any;
    return {
      pool_days: pool.length,
      metric_days: metricDays?.n ?? 0,
      latest: pool[0] ? {
        day: pool[0].day, total: pool[0].total,
        by_platform: JSON.parse(pool[0].by_platform_json || '{}'),
        by_keyword: JSON.parse(pool[0].by_keyword_json || '{}'),
        low_fans_count: pool[0].low_fans_count, taken_at: pool[0].taken_at,
      } : null,
      history: pool.map((r) => ({ day: r.day, total: r.total, low_fans_count: r.low_fans_count })).reverse(),
      note: pool.length >= 2
        ? '快照为自己池子每日真实计数，可看总量变化；指标涨跌需同一素材多日快照，不用发布时间冒充。'
        : '快照埋点已开始：积累多日后才有真趋势，现在不画假趋势线。',
    };
  }
}
