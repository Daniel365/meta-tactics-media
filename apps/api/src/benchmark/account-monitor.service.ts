import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { VideoIntelService } from '../video-intel/video-intel.service';
import { SectorMapService } from './sector-map.service';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

/**
 * 已监控账号（对标账号 02）。
 *
 * 参考站的 /account-monitors 一次返回 22 个账号 × 每条 8 条作品 = 158 KB，
 * 而且前端切换「最新 3 / 近 10 / 高赞 Top 10」只是本地切片，数据却早就全量下发了。
 * 这里拆成三件事：壳（list）/ 作品切片（works）/ 报告（report）。
 */
@Injectable()
export class AccountMonitorService {
  private cache = new Map<string, { at: number; data: any[] }>();
  private readonly TTL = 30_000;

  constructor(
    private readonly db: StorageService,
    private readonly vi: VideoIntelService,
    private readonly sector: SectorMapService,
  ) {}

  invalidate(ws?: string) {
    if (ws) this.cache.delete(ws);
    else this.cache.clear();
  }

  /** 账号壳：不含作品明细，体积控制在几 KB */
  list(ws: string) {
    const hit = this.cache.get(ws);
    if (hit && Date.now() - hit.at < this.TTL) return { items: hit.data, cached: true };

    const accounts = this.db.all(
      'SELECT * FROM video_intel_accounts WHERE workspace_id=? ORDER BY created_at',
      ws,
    ) as any[];

    const items = accounts.map((a) => {
      const key = this.matchKey(a);
      const stat = key
        ? (this.db.get(
          `SELECT COUNT(*) n, MAX(fetched_at) last, MAX(author_followers) fans, MAX(author_avatar_url) avatar
             FROM video_intel WHERE workspace_id=? AND (author_sec_uid=? OR author_unique_id=? OR author_nickname=?)`,
          ws, key, key, key,
        ) as any)
        : null;
      const sync = this.syncCapability(a);
      return {
        id: a.id,
        name: a.name,
        url: a.url,
        platform: this.platformOf(a),
        external_uid: a.external_uid,
        note: a.note,
        followers: stat?.fans || a.followers || 0,
        avatar_url: stat?.avatar || '',
        synced_count: stat?.n ?? 0,
        // 这是「最近采集到该作者作品的时间」，不是同步成功时间；抖音无自动同步，不冒充 last_sync
        last_fetched_at: stat?.last || a.last_fetched_at || null,
        last_sync_at: stat?.last || a.last_fetched_at || null,
        sync_supported: sync.supported,
        sync_note: sync.note,
        source_label: a.note?.startsWith('sector:') ? '发现页加入'
          : a.note?.startsWith('source_card:') ? '选题卡加入'
            : a.note === '手动添加' ? '手动添加'
              : a.note === '解析管理采集' ? '解析管理采集'
                : '工作台账号',
        identity_verified: !!key && ((a.url ?? '').includes('/user/') || /^[0-9a-f]{24,64}$/i.test(key)),
      };
    });

    this.cache.set(ws, { at: Date.now(), data: items });
    return { items, cached: false };
  }

  /** 平台记在 note 前缀里（表无 platform 列，P1 再扩表）：source_card:<platform>，其余为抖音存量 */
  private platformOf(a: any): string {
    const m = String(a.note ?? '').match(/^source_card:([a-z_]+)/);
    return m ? m[1] : 'douyin';
  }

  /**
   * 同步能力去假（§6）：网关 works 只有小红书（64 位 hex userId）。
   * 抖音 sec_uid / 抖音号传过去会被通道直接跳过、job 却报 done——那是假同步。
   * 这里先判能力：不支持就明示，不起 job、不报完成。
   */
  private syncCapability(a: any): { supported: boolean; note: string } {
    const key = this.matchKey(a);
    if (/^[0-9a-f]{24,64}$/i.test(key)) return { supported: true, note: '小红书账号可同步新作' };
    const platform = this.platformOf(a);
    if (platform === 'wechat') return { supported: false, note: '公众号暂不支持自动监控，作品靠既有采集匹配' };
    return { supported: false, note: '抖音暂不支持自动采集新作，作品来自既有采集的同 ID/同名匹配' };
  }

  private matchKey(a: any): string {
    const fromUrl = String(a.url ?? '').match(/\/user\/([^/?#]+)/)?.[1] ?? '';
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
    return rows.map((r) => ({
      id: r.aweme_id || r.id,
      row_id: r.id,
      title: r.title,
      hashtags: (() => { try { return JSON.parse(r.hashtags || '[]'); } catch { return []; } })(),
      url: r.url || (r.aweme_id ? `https://www.douyin.com/video/${r.aweme_id}` : ''),
      cover_url: r.cover_url,
      likes: r.likes ?? 0,
      comments: r.comments ?? 0,
      // video_intel 无发布时间字段：只有采集观测时间，不再冒充 published_at（§6）
      published_at: null,
      fetched_at: r.fetched_at,
      fetched_label: String(r.fetched_at ?? '').slice(5, 16).replace('T', ' '), 
    }));
  }

  /** 作品切片：最新 N / 近 N 条 / 高赞 Top N 由后端切，不再全量下发 */
  works(ws: string, mid: string, q: { mode?: string; limit?: number; offset?: number }) {
    const a = this.account(ws, mid);
    const mode = String(q.mode ?? 'latest');
    const limit = Math.min(20, Math.max(1, Number(q.limit ?? (mode === 'latest' ? 3 : 10))));
    const offset = Math.max(0, Number(q.offset ?? 0));
    const all = this.rowsOf(ws, a);
    const sorted = mode === 'likes'
      ? [...all].sort((x, y) => y.likes - x.likes)
      : [...all].sort((x, y) => String(y.fetched_at).localeCompare(String(x.fetched_at))); 
    return {
      monitor_id: a.id,
      name: a.name,
      mode,
      total: sorted.length,
      offset,
      limit,
      works: sorted.slice(offset, offset + limit),
    };
  }

  /**
   * 对标报告：本轮增量 + 可验证打法。
   * 参考站这个接口只有 433 B，说明它也是按需算的；这里同样只算单账号。
   */
  report(ws: string, mid: string) {
    const a = this.account(ws, mid);
    const all = this.rowsOf(ws, a);
    const nowMs = Date.now();
    const W = 7 * 864e5;
    const recent = all.filter((r) => nowMs - new Date(r.fetched_at).getTime() <= W);
    const previous = all.filter((r) => {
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
    const change = previousMedian > 0
      ? Math.round(((recentMedian - previousMedian) / previousMedian) * 1000) / 10
      : null;
    const best = all[0];
    const threshold = Math.max(500, recentMedian * 2);

    return {
      monitor_id: a.id,
      name: a.name,
      as_of: now(),
      depth: { quick: { works: Math.min(3, all.length) }, standard: { works: Math.min(10, all.length) }, full: { works: all.length } },
      windows: { recent: { count: recent.length, median_likes: recentMedian }, previous: { count: previous.length, median_likes: previousMedian } },
      change_pct: change,
      time_basis: 'fetched_at',
      baseline_note: previous.length
        ? '两段等长 7 天窗口按采集观测时间分窗（非发布时间），仅比较同口径点赞中位数。'
        : '前窗样本待补：本轮只建立了基线，采集到前窗样本后才会出现变化幅度。窗口按采集观测时间分（非发布时间）。', 
      new_this_round: recent.length,
      high_likes_threshold: threshold,
      playbook: best ? [{
        source_work: { title: best.title, url: best.url, likes: best.likes },
        formula: `开场直接抛结果（原作 ${best.likes} 赞）→ 拆三步可照做的动作 → 用真实数据收尾`,
        reusable_angle: `把「${String(best.title ?? '').slice(0, 18)}」改写成你所在赛道的版本`,
      }] : [],
      samples: all.slice(0, 5).map((r) => ({ title: r.title, url: r.url, likes: r.likes, at: r.fetched_label })), 
    };
  }

  add(ws: string, body: any) {
    const platform = String(body?.platform ?? '').trim().toLowerCase();
    const authorId = String(body?.author_id ?? '').trim();
    const profileUrl = String(body?.profile_url ?? '').trim();
    const raw = String(body?.url ?? profileUrl ?? authorId ?? body?.name ?? '').trim();
    if (!raw && !authorId) throw new Error('账号主页或 ID 不能为空');
    const fromUrl = raw.match(/\/user\/([^/?#]+)/)?.[1] ?? '';
    // 选题卡加入：author_id 可能是抖音 unique_id 而非 sec_uid，不能拼成 /user/<unique_id> 假主页；
    // 只有 sec_uid 形态才拼主页链接，其余 url 留空、靠 external_uid/昵称匹配已采集作品
    const isSecUid = /^MS4wLjABAAAA/.test(authorId || fromUrl);
    const url = profileUrl || (/^https?:\/\//.test(raw) ? raw
      : platform && platform !== 'douyin' ? ''
        : authorId && !isSecUid ? ''
          : `https://www.douyin.com/user/${encodeURIComponent(authorId || raw)}`);
    const name = String(body?.name ?? '').trim() || (fromUrl ? `抖音号 ${fromUrl.slice(-6)}` : raw);
    const externalUid = authorId || fromUrl || raw;
    const exists = this.db.get(
      'SELECT id FROM video_intel_accounts WHERE workspace_id=? AND ((url<>\'\' AND url=?) OR name=? OR (external_uid<>\'\' AND external_uid=?))',
      ws, url, name, externalUid,
    );
    if (exists) return this.db.get('SELECT * FROM video_intel_accounts WHERE id=?', exists.id);

    const id = uid();
    this.db.run(
      'INSERT INTO video_intel_accounts (id,workspace_id,name,url,external_uid,followers,note,last_fetched_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, ws, name, url, externalUid, Number(body?.followers ?? 0), body?.note ?? '手动添加', null, now(),
    );
    this.invalidate(ws);
    this.sector.invalidate(ws);
    return this.db.get('SELECT * FROM video_intel_accounts WHERE id=?', id);
  }

  remove(ws: string, mid: string) {
    this.account(ws, mid);
    this.db.run('DELETE FROM video_intel_accounts WHERE id=? AND workspace_id=?', mid, ws);
    this.invalidate(ws);
    this.sector.invalidate(ws);
    return { ok: true };
  }

  /**
   * 单账号同步去假（§6）：只有小红书 hex userId 能走网关 works 真同步；
   * 抖音/公众号明示暂不支持，不起 job、不报「同步完成」。支持时返回 job_id 轮询。
   */
  sync(ws: string, mid: string) {
    const a = this.account(ws, mid);
    this.invalidate(ws);
    this.sector.invalidate(ws);
    const cap = this.syncCapability(a);
    if (!cap.supported) return { supported: false, job_id: null, reason: cap.note };
    const key = this.matchKey(a);
    const job = this.vi.fetchAccounts(ws, { account_ids: [key], max_items: 20, platform: 'xiaohongshu' });
    return { supported: true, ...job };
  }

  /** 01 博主卡 / 选题卡「加入对标」：落表后仅在真支持同步时才起采集 job */
  follow(ws: string, body: any) {
    const created = this.add(ws, { ...body, note: body?.note ?? 'sector:加入' });
    const cap = this.syncCapability(created);
    const job = cap.supported ? this.sync(ws, created.id) : null;
    return { account: created, job, sync_supported: cap.supported, sync_note: cap.note };
  }
}
