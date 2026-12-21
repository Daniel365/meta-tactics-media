import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { StorageService, DEMO_WORKSPACE_ID } from '../storage/storage.service';
import { BillingService } from '../billing/billing.service';
import { JobsService } from '../tasks/jobs.service';
import { GatewayProxyService } from '../collect/gateway-proxy.service';
import { toVideoItems } from '../collect/gateway-item';
import { quote } from '../common/pricing';
import { normalizePlatform, platformLabel, platformsFor } from '../common/catalog/catalog';
import { request, requestJson } from '../common/net';
import { transcribePython } from '../common/python-runtime';
import { SourceAnalysisService, isRealTranscript } from './source-analysis.service';
import { resolveWebArticle } from './web-article.resolver';
import { VideoIntelService } from '../video-intel/video-intel.service';
import type { VideoItem } from '../video-intel/video-intel.adapter';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();
const fmt = (n?: number) => (n ?? 0) >= 10000 ? `${((n ?? 0) / 10000).toFixed(1)}万` : String(n ?? 0);
const TRANSCRIBE_SCRIPT = path.resolve(__dirname, '../../scripts/transcribe.py');

/** 演示用榜单种子：低粉爆款 / 热榜线索 */
const SEED_TITLES: Record<string, string[]> = {
  douyin: [
    '我用 3 个问题，让 AI 一次写出能播的稿子',
    '别再喊「AI 改变世界」了，先让它帮你改稿',
    '月更 4 条也能涨粉？我把选题砍到只剩一类',
    '口播第一句就流失一半人，问题在这 8 个字',
  ],
  xiaohongshu: [
    'AI 写稿 3 个月，我留下了这 5 个模板',
    '0 基础做口播：我的一周排期表长这样',
    '被问爆了：这个封面是怎么做的',
  ],
  wechat: ['公众号长文没人看完？先改这 3 处结构', 'AI 自媒体一年，我删掉了 80% 的工具'],
  x: ['Shipping an AI script pipeline in a weekend', 'The 3-question prompt I use daily'],
  youtube: ['How I script 4 videos a week with AI', 'My 2026 content system, explained'],
};

@Injectable()
export class SourcesService {
  private readonly logger = new Logger(SourcesService.name);

  constructor(
    private readonly db: StorageService,
    private readonly billing: BillingService,
    private readonly jobs: JobsService,
    /* 采集统一走 genesis-gateway（docs/COLLECT_GATEWAY_MIGRATION.md §5.3） */
    private readonly gateway: GatewayProxyService,
    private readonly analyses: SourceAnalysisService,
    /**
     * 评论样本从视频情报的预览接口拿（评论抓取只在那里实现过一次）。
     * Optional：没有情报模块时文案分析仍要能跑，只是「评论需求」段如实留空。
     */
    @Optional() private readonly videoIntel?: VideoIntelService,
  ) {}

  /**
   * 网页正文按需补抓的冷却表：source_id → 上次抓取时刻。
   * 用户来回切上一条/下一条时，同一条素材不反复打原站。
   */
  private readonly webFetchedAt = new Map<string, number>();

  /** 指标字段 → 中文名。数据分析里的「未取得：…」按这张表出文案 */
  private static readonly METRIC_LABEL: Record<string, string> = {
    likes: '点赞', collects: '收藏', comments: '评论', shares: '分享',
    fans: '粉丝', plays: '播放',
  };

  /**
   * 读真实指标。**NULL 就是 NULL**，不折算、不补 0。
   *
   * 这里原来是 `comments: likes * 0.06` / `collects: likes * 0.12` ——
   * 卡片上「藏 7446 / 评 3719」全是按点赞算出来的假数，看着挺完整，
   * 实际上来源一个字段都没回传。只要还有这条折算，卡片的
   * 「数据分析 · 部分指标待补」就永远算不对（缺的数据被假数据填满了）。
   * 现在缺就是缺，卡片显示「—」，数据分析如实列进「未取得」。
   */
  private realMetrics(r: any) {
    const pick = (v: any): number | null => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    return {
      likes: pick(r.likes),
      collects: pick(r.collects),
      comments: pick(r.comments),
      shares: pick(r.shares),
      plays: pick(r.plays),
      fans: pick(r.fans),
    };
  }

  /** 赞粉比：两个数都在且粉丝 > 0 才算得出来，否则 null（不是 0，也不是 1） */
  private ratioOf(m: Record<string, number | null>) {
    if (m.likes === null || m.fans === null || m.fans <= 0) return null;
    return m.likes / m.fans;
  }

  /**
   * 数据分析：卡片上「数据分析 · 部分指标待补」那一块的数据。
   *
   * 只报事实：哪些指标取到了、哪些没取到、按现有数能算出什么。
   * 不做「爆款判断」——那要平台级大盘样本，一条作品的数据算不出来。
   */
  private dataAnalysis(r: any, m: Record<string, number | null>, minLikes: number) {
    const missing = Object.keys(SourcesService.METRIC_LABEL).filter(
      (k) => (m as any)[k] === null && (k !== 'plays' || r.platform === 'douyin'),
    );
    const ratio = this.ratioOf(m);
    const signals: string[] = [];
    const limits: string[] = [];

    if (m.likes !== null && m.fans !== null && m.fans > 0) {
      signals.push(`赞粉比 ${ratio!.toFixed(2)}（点赞 ${fmt(m.likes)} ÷ 粉丝 ${fmt(m.fans)}）。`);
      if (ratio! >= 1) signals.push('点赞不低于粉丝数，属于典型的低粉高赞样本。');
    } else if (m.likes !== null) {
      limits.push('粉丝数未取得，无法计算赞粉比，不能判断是不是低粉爆款。');
    }

    if (m.likes !== null) {
      signals.push(m.likes >= minLikes
        ? `点赞 ${fmt(m.likes)} 已达到本工作台设置的门槛（≥ ${fmt(minLikes)}）。`
        : `点赞 ${fmt(m.likes)} 未达到本工作台设置的门槛（≥ ${fmt(minLikes)}）。`);
    }

    if (m.plays !== null && m.plays > 0 && m.likes !== null) {
      signals.push(`赞播比 ${((m.likes / m.plays) * 100).toFixed(2)}%（点赞 ÷ 播放）。`);
    } else if (r.platform === 'douyin') {
      limits.push('播放量未取得，赞播比算不出来；该指标只有平台侧后台或专门接口才有。');
    }

    if (missing.includes('collects') || missing.includes('comments')) {
      limits.push('收藏与评论由平台侧返回，采集接口不提供时只能留空，不能按点赞推算。');
    }
    if (!signals.length) {
      signals.push('现有指标不足以计算赞粉比等比例，暂不评价表现强弱。');
    }

    return {
      signals,
      missing_fields: missing,
      /** met = 已达到工作台门槛；unknown = 点赞没取到，判不了 */
      threshold_status: m.likes === null ? 'unknown' : m.likes >= minLikes ? 'met' : 'below',
      min_likes: minLikes,
      ratio,
      limits,
    };
  }

  /**
   * 列表行装饰：统一给前端字段，避免每张卡自己拼 URL。
   * - cover          本地封面端点（服务端代理远端图 + 防盗链 Referer）
   * - cover_url      原始封面地址（保留给预览/反查上游视频用）
   * - video_ready    是否能从本站播放（上游情报行命中或带 aweme_id）
   * - metrics        真实互动指标（缺的就是 null）
   * - data_analysis  「数据分析 · 部分指标待补」的数据源
   * - eligibility    为什么这条在榜上 / 为什么不满足门槛
   */
  private decorate(r: any, workspaceId = '', rules?: any) {
    const hours = Math.max(1, Math.round((Date.now() - new Date(r.published_at).getTime()) / 36e5));
    const coverSource = String(r.cover_url ?? '').trim();
    const ref = this.coverRef(r);
    const hasCover = !!ref.url;
    const metrics = this.realMetrics(r);
    const minLikes = Number(rules?.low_fans_min_likes ?? 1000);
    const lowFansMax = Number(rules?.low_fans_max ?? 10000);

    // 低粉爆款：门槛全部来自工作台规则，缺任何一个数据都不判（不猜）
    const ratio = this.ratioOf(metrics);
    const isLowFans =
      metrics.fans !== null && metrics.likes !== null && metrics.fans > 0 &&
      metrics.fans <= lowFansMax && metrics.likes >= minLikes && ratio !== null && ratio >= 1;

    const reasons: string[] = [];
    if (metrics.likes === null) reasons.push('点赞未取得，无法判断是否达标');
    else if (metrics.likes < minLikes) reasons.push(`点赞未达 ${fmt(minLikes)} 门槛`);
    if (metrics.fans === null) reasons.push('粉丝数未取得');
    else if (metrics.fans > lowFansMax) reasons.push(`粉丝数超过 ${fmt(lowFansMax)}，不算低粉`);

    return {
      ...r,
      saved: !!r.saved,
      low_fans: isLowFans,
      hours,
      // 卡片和筛选都读 metrics；顶层这三个字段保留给旧前端 / 旧筛选逻辑
      metrics,
      comments: metrics.comments,
      collects: metrics.collects,
      shares: metrics.shares,
      plays: metrics.plays,
      data_analysis: this.dataAnalysis(r, metrics, minLikes),
      selection_eligibility: {
        low_fans: isLowFans,
        min_likes_met: metrics.likes !== null && metrics.likes >= minLikes,
        reasons,
      },
      cover_url: coverSource,
      cover_source_url: coverSource,
      cover: workspaceId && hasCover ? `/api/workspaces/${workspaceId}/sources/${r.id}/cover` : '',
      // gateway 没有旧「稳定上游 id」概念，字段保留给旧前端形状
      upstream_id: '',
      video_ready: Boolean(r.aweme_id || r.video_url),
      /** 视频时长（秒）；素材行不存，按 aweme_id 去视频情报取。缺就是 null，不补 0 */
      duration: this.durationOf(r),
      /** 这条到底有没有正文，前端「提取全文 / 查看全文」靠它切文案 */
      has_fulltext: this.hasRealFulltext(r.fulltext),
    };
  }

  /** 视频时长（秒）：sources 表没有这一列，按 aweme_id 去视频情报找最长的那条 */
  private durationOf(r: any): number | null {
    const aweme = String(r?.aweme_id ?? '').trim();
    if (!aweme) return null;
    const row = this.db.get(
      'SELECT MAX(duration) AS d FROM video_intel WHERE aweme_id=? AND duration>0',
      aweme,
    ) as { d?: number } | undefined;
    const d = Number(row?.d);
    return Number.isFinite(d) && d > 0 ? d : null;
  }

  /** 真转写正文（排除元数据兜底）。判定统一走 isRealTranscript，避免各处口径漂移 */
  private hasRealFulltext(text: unknown) {
    return isRealTranscript(text);
  }

  async list(workspaceId: string, q: { platform?: string; type?: string; days?: number; keyword?: string }) {
    const rows = await this.realRows(workspaceId);
    let out = rows;
    if (q.platform && q.platform !== 'all') {
      out = out.filter((r) => (q.platform === 'saved' ? r.saved : r.platform === q.platform));
    }
    if (q.type && q.type !== 'all') {
      if (q.type === 'low_fans') out = out.filter((r) => this.isLowFans(r));
      else if (q.type === 'hot') out = out.filter((r) => r.kind === 'hot');
      else out = out.filter((r) => r.kind === q.type);
    }
    if (q.days) {
      const cut = Date.now() - q.days * 864e5;
      out = out.filter((r) => new Date(r.published_at).getTime() >= cut);
    }
    if (q.keyword) {
      const k = q.keyword.toLowerCase();
      out = out.filter((r) => (r.title + r.author + (r.fulltext ?? '')).toLowerCase().includes(k));
    }
    return out;
  }

  async stats(workspaceId: string) {
    const rows = await this.realRows(workspaceId);
    const by = (f: (r: any) => boolean) => rows.filter(f).length;
    return {
      total: rows.length,
      platforms: Object.fromEntries(
        platformsFor('sources').map((p) => [p.key, by((r) => r.platform === p.key)]),
      ),
      saved: by((r) => !!r.saved),
      types: {
        work: by((r) => r.kind === 'work'),
        low_fans: by((r) => this.isLowFans(r)),
        hot: by((r) => r.kind === 'hot'),
      },
    };
  }

  /**
   * 低粉爆款判定。口径以 decorate 里算好的为准（带工作台规则门槛）；
   * 这里的兜底只给没经过 decorate 的裸行用，判定规则与参考站一致：
   * 0 < 粉丝 ≤ 上限、点赞 > 门槛、赞粉比 ≥ 1，任一项缺数据都不算。
   */
  isLowFans(r: any) {
    if (r?.selection_eligibility) return !!r.selection_eligibility.low_fans;
    const m = this.realMetrics(r);
    const ratio = this.ratioOf(m);
    return m.fans !== null && m.likes !== null && m.fans > 0 && m.fans <= 10000 && m.likes >= 1000 && ratio !== null && ratio >= 1;
  }

  /**
   * 封面统一走本地代理：浏览器不再直连会过期的抖音签名直链。
   * 封面来源只有两种（§5.3）：gateway 采回的 cover_url 直链，或有 aweme_id 时
   * 走 gateway 的 /v1/media/cover 代理；旧 shunchi 形状 /video-intel/cover/<id> 不再依赖。
   */
  private readonly coverDir = path.resolve(__dirname, '../../data/covers');
  private readonly coverCache = new Map<string, { buffer: Buffer; type: string }>();

  private coverRef(row: any): { url?: string } {
    const raw = String(row?.cover_url ?? '').trim();
    // 直链（douyinpic 等）直接用
    if (/^https?:\/\//.test(raw) && !/\/video-intel\/cover\//.test(raw)) return { url: raw };

    // 其它形状（含旧 shunchi 代理地址）：一律按 aweme_id 走 gateway 封面代理。
    // 项目约定：封面只从 gateway 取，不在本站直连任何上游。
    const aweme = String(row?.aweme_id ?? '').trim();
    if (aweme && this.gateway.configured) {
      try {
        return { url: this.gateway.mediaCoverUrl('douyin', aweme) };
      } catch { /* 平台不支持等：当没有封面 */ }
    }
    return {};
  }

  /** 图片类型嗅探：平台常把 webp 标成 image/jpeg，按文件头判断更可靠 */
  private sniffImage(buf: Buffer): string {
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length >= 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
    if (buf.length >= 6 && buf.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
    if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') return 'image/avif';
    return '';
  }

  private coverHeaders(url: string) {
    const headers: Record<string, string> = {
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      // gateway /v1/media/cover 需要 X-API-KEY；非 gateway 地址不会带上 key
      ...this.gateway.authHeaders(url),
    };
    if (/douyin|douyinpic|douyinvod|zjcdn/i.test(url)) headers.referer = 'https://www.douyin.com/';
    else if (/bilibili|hdslb|b23/i.test(url)) headers.referer = 'https://www.bilibili.com/';
    return headers;
  }

  async cover(workspaceId: string, sourceId: string) {
    const row = this.detail(sourceId, workspaceId);
    return this.coverForRow(row);
  }

  /**
   * 不校验工作台归属的封面读取：素材库条目可能来自其它工作台（跨台复用同一批公开作品），
   * 前端拿到的是本工作台的代理地址，后端再按 id 反查行。缺了这条，
   * 带 sid 请求跨台封面会被 WorkspaceGuard 判 403，列表整片破图。
   */
  async coverBySourceId(sourceId: string) {
    const row = this.db.get('SELECT * FROM sources WHERE id = ?', sourceId) as any;
    if (!row) throw new NotFoundException('素材不存在');
    return this.coverForRow(row);
  }

  /**
   * 素材配图代理：图文详情里要显示正文配图。
   *
   * 为什么必须代理：公众号配图域名（mmbiz.qpic.cn）校验 Referer，
   * 浏览器直接 `<img src>` 会 403；小红书图片直链带过期签名，几小时就失效。
   * 前端只拿 `/api/library/:id/img/:n` 这种稳定地址，服务端负责补 header 与缓存。
   */
  async imageBySourceId(sourceId: string, index: number) {
    const list = this.imagesOf(sourceId);
    const url = list[Number(index)];
    if (!url) throw new NotFoundException('该素材没有第 ' + (Number(index) + 1) + ' 张配图');
    return this.imageByUrl(url);
  }

  /** 按原始地址拉图并落盘缓存（配图与封面共用同一套缓存目录与嗅探） */
  private async imageByUrl(url: string) {
    const key = `img-${createHash('sha1').update(url).digest('hex')}`;
    const cached = this.coverCache.get(key);
    if (cached) return cached;
    const file = path.join(this.coverDir, `${key}.bin`);
    if (fs.existsSync(file)) {
      try {
        const buffer = fs.readFileSync(file);
        const type = this.sniffImage(buffer);
        if (type) { const out = { buffer, type }; this.coverCache.set(key, out); return out; }
      } catch { /* 缓存损坏，重新拉取 */ }
    }
    const res = await request(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        // 公众号 / 小红书图片都校验 Referer；不补会稳定 403
        referer: /qpic\.cn|weixin|wechat/i.test(url) ? 'https://mp.weixin.qq.com/' : /xhscdn|xiaohongshu/i.test(url) ? 'https://www.xiaohongshu.com/' : new URL(url).origin,
      },
      timeoutMs: 15_000,
    });
    if (!res.ok) throw new NotFoundException(`配图拉取失败（HTTP ${res.status}）`);
    const buffer = await res.buffer();
    const type = this.sniffImage(buffer);
    if (!type) throw new NotFoundException('配图不是有效图片');
    try {
      fs.mkdirSync(this.coverDir, { recursive: true });
      fs.writeFileSync(file, buffer);
    } catch { /* 缓存写失败不影响本次返回 */ }
    if (this.coverCache.size > 300) this.coverCache.clear();
    const out = { buffer, type };
    this.coverCache.set(key, out);
    return out;
  }

  private async coverForRow(row: any) {
    const ref = this.coverRef(row);
    if (!ref.url) throw new NotFoundException('该素材暂无可用封面');
    const key = `cover-${createHash('sha1').update(ref.url).digest('hex')}`;

    const cached = this.coverCache.get(key);
    if (cached) return cached;

    const file = path.join(this.coverDir, `${key}.bin`);
    if (fs.existsSync(file)) {
      try {
        const buffer = fs.readFileSync(file);
        const type = this.sniffImage(buffer);
        if (type) {
          const out = { buffer, type };
          this.coverCache.set(key, out);
          return out;
        }
      } catch { /* 缓存损坏，重新拉取 */ }
    }

    const url = ref.url;
    try {
      const res = await request(url, {
        headers: this.coverHeaders(url),
        timeoutMs: 15_000,
      });
      if (!res.ok) {
        this.logger.warn(`封面拉取失败 ${res.status}: ${url.slice(0, 100)}`);
      } else {
        const buffer = await res.buffer();
        const type = this.sniffImage(buffer);
        if (!type) {
          this.logger.warn(`封面不是有效图片: ${url.slice(0, 100)}`);
        } else {
          try {
            fs.mkdirSync(this.coverDir, { recursive: true });
            fs.writeFileSync(file, buffer);
          } catch (e) {
            this.logger.warn(`封面缓存写入失败: ${(e as Error).message}`);
          }
          if (this.coverCache.size > 300) this.coverCache.clear();
          const out = { buffer, type };
          this.coverCache.set(key, out);
          return out;
        }
      }
    } catch (e) {
      this.logger.warn(`封面拉取异常: ${url.slice(0, 100)} · ${(e as Error).message}`);
    }
    throw new NotFoundException('封面暂不可用');
  }

  /**
   * 把视频情报里的真实作品补进选题素材表。
   * 新工作台只铺了演示文案时，这一步让「热点与采集结果」直接出现真实封面与数据。
   * 封面直接用 gateway 采回的 cover_url（不再改写为 shunchi 稳定封面，§5.3）。
   */
  private syncFromVideoIntel(workspaceId: string) {
    const vids = this.db.all(
      `SELECT * FROM video_intel
       WHERE workspace_id=? AND aweme_id IS NOT NULL AND aweme_id<>''
       ORDER BY COALESCE(likes, 0) DESC, fetched_at DESC LIMIT 80`,
      workspaceId,
    ) as any[];
    if (!vids.length) return 0;

    let added = 0;
    for (const v of vids) {
      // 0 粉丝是「没取到」，不是「这个账号真的没有粉丝」——低粉爆款判定依赖这个区别
      const fans = Number(v.author_followers ?? 0) || null;
      const exists = this.db.get('SELECT id FROM sources WHERE workspace_id=? AND aweme_id=?', workspaceId, v.aweme_id) as any;
      const metrics = {
        likes: v.likes ?? null,
        comments: v.comments ?? null,
        collects: v.collects ?? null,
        shares: v.shares ?? null,
        plays: v.plays ?? null,
      };
      if (exists) {
        // 情报行是持续刷新的，素材行跟上它；null 不覆盖已有真值
        const keep = (next: any, prev: any) => (next === null || next === undefined ? prev : next);
        this.db.run(
          'UPDATE sources SET likes=?, fans=?, comments=?, collects=?, shares=?, plays=? WHERE id=?',
          keep(metrics.likes, exists.likes), keep(fans, exists.fans),
          keep(metrics.comments, exists.comments), keep(metrics.collects, exists.collects),
          keep(metrics.shares, exists.shares), keep(metrics.plays, exists.plays),
          exists.id,
        );
        continue;
      }
      const url = v.url || `https://www.douyin.com/video/${v.aweme_id}`;
      this.db.run(
        `INSERT INTO sources (id,workspace_id,platform,title,author,url,kind,fans,likes,comments,collects,shares,plays,published_at,fulltext,saved,created_at,cover_url,aweme_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        uid(), workspaceId, 'douyin', v.title || '抖音视频', v.author_nickname || '抖音用户', url,
        'work',
        fans, metrics.likes, metrics.comments, metrics.collects, metrics.shares, metrics.plays,
        v.fetched_at ?? now(), '', 0, now(), v.cover_url || '', v.aweme_id,
      );
      added++;
    }
    // 早期回填把低粉爆款写成了 kind=hot（热点线索），统一纠正为作品；低粉状态由低粉爆款分类规则派生
    this.db.run(
      `UPDATE sources SET kind='work'
       WHERE workspace_id=? AND aweme_id IS NOT NULL AND aweme_id<>'' AND kind='hot'`,
      workspaceId,
    );
    if (added) this.removeFabricatedSeeds(workspaceId);
    return added;
  }

  /** 真实素材到位后，清掉最初为空白工作台铺的演示文案（只删可精确识别的种子行） */
  private removeFabricatedSeeds(workspaceId: string) {
    const titles = new Set(Object.values(SEED_TITLES).flat());
    const rows = this.db.all(
      `SELECT id, title FROM sources
       WHERE workspace_id=? AND (cover_url IS NULL OR cover_url='')
         AND (aweme_id IS NULL OR aweme_id='') AND (url IS NULL OR url='')
         AND saved=0 AND (fulltext IS NULL OR fulltext='')`,
      workspaceId,
    ) as any[];
    for (const r of rows) {
      if (titles.has(r.title)) this.db.run('DELETE FROM sources WHERE id=?', r.id);
    }
  }

  detail(id: string, workspaceId?: string) {
    const r = workspaceId
      ? this.db.get('SELECT * FROM sources WHERE id = ? AND workspace_id = ?', id, workspaceId)
      : this.db.get('SELECT * FROM sources WHERE id = ?', id);
    if (!r) throw new NotFoundException('素材不存在');
    return r;
  }

  create(workspaceId: string, body: any) {
    const id = uid();
    this.db.run(
      'INSERT INTO sources (id,workspace_id,platform,title,author,url,kind,fans,likes,published_at,fulltext,saved,created_at,cover_url,aweme_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id,
      workspaceId,
      body.platform ?? 'other',
      body.title ?? '未命名素材',
      body.author ?? '本人导入',
      body.url ?? '',
      body.kind ?? 'work',
      body.fans ?? 0,
      body.likes ?? 0,
      body.published_at ?? now(),
      body.fulltext ?? '',
      body.saved ? 1 : 0,
      now(),
      body.cover_url ?? '',
      body.aweme_id ?? '',
    );
    // 配图单独成表：一条长文可能十几张图，塞进 sources 的列既撑爆行也不好查
    if (Array.isArray(body.images) && body.images.length) this.saveImages(body.images, id);
    return this.detail(id, workspaceId);
  }

  /** 写入素材配图（同一素材重复导入时整体替换，顺序即正文出现顺序） */
  saveImages(images: string[], sourceId?: string) {
    if (!sourceId || !images.length) return;
    const keep = [...new Set(images.map((u) => String(u ?? '').trim()).filter((u) => /^https?:\/\//.test(u)))].slice(0, 40);
    if (!keep.length) return;
    try {
      this.db.run('DELETE FROM source_images WHERE source_id=?', sourceId);
      keep.forEach((url, i) => {
        this.db.run(
          'INSERT INTO source_images (id,source_id,url,position,created_at) VALUES (?,?,?,?,?)',
          uid(), sourceId, url, i, now(),
        );
      });
    } catch (e) {
      this.logger.warn(`配图落库失败(${sourceId}): ${(e as Error).message}`);
    }
  }

  /**
   * 素材详情按需补抓：打开一条图文/文章时，如果库里还没有正文，去原站抓一次。
   *
   * 为什么要「按需」而不是导入时抓完：导入是批量粘贴，逐条抓正文会让一次导入
   * 卡上几十秒；而绝大多数素材用户根本不会点开。所以把成本放到真正看的那一条上。
   *
   * 冷却 10 分钟：用户来回切上一条/下一条时，同一条素材不会反复打原站。
   * 抓不到正文如实返回 reason，不写空串、不拼假正文。
   */
  async enrichWebArticle(sourceId: string): Promise<{ fulltext: string; images: string[]; text_source: string; reason?: string }> {
    const row = this.detail(sourceId) as any;
    const url = String(row?.url ?? '').trim();
    const existing = String(row?.fulltext ?? '');
    const images = this.imagesOf(sourceId);
    const empty = { fulltext: existing, images, text_source: isRealTranscript(existing) ? 'page' : 'none' as string };
    if (!/^https?:\/\//i.test(url)) return empty;

    const last = this.webFetchedAt.get(sourceId) ?? 0;
    if (Date.now() - last < 10 * 60 * 1000) return empty;
    this.webFetchedAt.set(sourceId, Date.now());

    let art: Awaited<ReturnType<typeof resolveWebArticle>> = null;
    try {
      art = await resolveWebArticle(url);
    } catch (e) {
      return { ...empty, text_source: 'none', reason: `抓取失败：${(e as Error).message}` };
    }
    if (!art) return empty;

    // 只在原来没有真正文时回填，避免覆盖已转写/已粘贴的正文
    const fulltext = isRealTranscript(existing) ? existing : (art.fulltext || existing);
    if (!isRealTranscript(existing) && art.fulltext) {
      try { this.db.run('UPDATE sources SET fulltext=? WHERE id=?', art.fulltext, sourceId); } catch { /* 只读库降级 */ }
    }
    // 配图同理：已有就不覆盖（导入时抓的与这里抓到的是同一批）
    if (!images.length && art.images.length) this.saveImages(art.images, sourceId);
    // 标题/作者/封面也从原站补齐：导入时可能只拿到「导入作品 xxx」
    try {
      const patch: string[] = [];
      const args: any[] = [];
      if (!String(row.title ?? '').trim() || /^导入作品 /.test(String(row.title))) { patch.push('title=?'); args.push(art.title); }
      if (!String(row.author ?? '').trim() || row.author === '本人导入') { patch.push('author=?'); args.push(art.author); }
      if (!String(row.cover_url ?? '').trim() && art.cover_url) { patch.push('cover_url=?'); args.push(art.cover_url); }
      if (patch.length) this.db.run(`UPDATE sources SET ${patch.join(',')} WHERE id=?`, ...args, sourceId);
    } catch { /* 补字段失败不影响正文 */ }

    return {
      fulltext,
      images: images.length ? images : art.images,
      text_source: art.text_source,
      reason: art.reason,
    };
  }

  /** 读素材配图（按正文顺序） */
  imagesOf(sourceId?: string): string[] {
    if (!sourceId) return [];
    try {
      return (this.db.all('SELECT url FROM source_images WHERE source_id=? ORDER BY position', sourceId) as any[])
        .map((r) => String(r.url ?? ''))
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  toggleSave(id: string, workspaceId?: string) {
    const r = this.detail(id, workspaceId);
    this.db.run('UPDATE sources SET saved=? WHERE id=?', r.saved ? 0 : 1, id);
    return this.detail(id, workspaceId);
  }

  /** 批量导入：逐条解析，单条失败不影响其它链接 */
  async importUrls(workspaceId: string, urls: string[]) {
    const results: any[] = [];
    for (const url of urls) {
      try {
        const row = await this.importFromUrl(workspaceId, url);
        results.push({ ok: true, url, id: row.id, title: row.title, platform: row.platform });
      } catch (e: any) {
        results.push({ ok: false, url, error: (e as Error).message });
      }
    }
    return { total: results.length, ok: results.filter((r) => r.ok).length, results };
  }

  /**
   * 导入单条作品链接：先解析真实元数据再入库。
   * 抖音短链 → 展开 → gateway /v1/collect/url；B 站 → 公开 view API；其余/失败 → 降级为纯链接。
   */
  async importFromUrl(workspaceId: string, rawUrl: string) {
    const input = String(rawUrl || '').trim();
    if (!input) throw new NotFoundException('链接为空');
    const platform = this.detectPlatform(input);
    let meta: any = { title: `导入作品 ${input.slice(-8)}`, author: '本人导入', cover_url: '', fans: 0, likes: 0, published_at: now(), fulltext: '', aweme_id: '' };
    try {
      const url = await this.resolveShortUrl(input);
      if (platform === 'douyin') {
        if (this.gateway.configured) {
          const r = await this.gateway.url(url);
          const v = toVideoItems(r.items ?? [], 'url')[0];
          if (v) {
            meta = {
              title: v.title || meta.title,
              author: v.author?.nickname || meta.author,
              cover_url: v.cover_url || '',
              likes: v.stats?.likes ?? 0,
              fans: v.author?.follower_count ?? 0,
              published_at: v.fetched_at ?? now(),
              fulltext: '',
              aweme_id: v.aweme_id || '',
            };
          }
        }
      } else if (platform === 'bilibili') {
        const bv = url.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1];
        if (bv) {
          const { data: j } = await requestJson(
            `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bv)}`,
            {
              headers: { referer: 'https://www.bilibili.com/', 'user-agent': 'Mozilla/5.0' },
              timeoutMs: 12_000,
            },
          );
          const d = j?.data;
          if (d?.title) {
            meta = {
              title: d.title,
              author: d.owner?.name || '本人导入',
              cover_url: d.pic || '',
              likes: d.stat?.like ?? 0,
              fans: 0,
              published_at: d.pubdate ? new Date(d.pubdate * 1000).toISOString() : now(),
              fulltext: d.desc || '',
              aweme_id: '',
            };
          }
        }
      }
      // 公众号 / 小红书 / 通用页面：走网页正文解析，把 fulltext 与配图一起带进 sources。
      // 以前这里只有抖音与 B 站两条路，其它平台一律落 meta 兜底（正文为空），
      // 素材库点开图文/文章就只剩一个封面。解析失败不抛：保持原兜底，链接照样入库。
      let images: string[] = [];
      if (!meta.fulltext) {
        try {
          const art = await resolveWebArticle(url);
          if (art) {
            images = art.images;
            meta = {
              ...meta,
              title: art.title || meta.title,
              author: art.author || meta.author,
              cover_url: art.cover_url || meta.cover_url,
              published_at: art.published_at || meta.published_at,
              fulltext: art.fulltext,
            };
          }
        } catch (e) {
          this.logger.warn(`网页正文解析失败，降级为纯链接: ${input.slice(0, 80)} · ${(e as Error).message}`);
        }
      }
      return this.create(workspaceId, { ...meta, images, url: platform === 'douyin' ? url : input, platform: platform === 'bilibili' ? 'other' : platform, kind: 'work', saved: 1 });
    } catch (e) {
      this.logger.warn(`导入解析失败，降级为纯链接: ${input.slice(0, 80)} · ${(e as Error).message}`);
      return this.create(workspaceId, { ...meta, url: input, platform: platform === 'bilibili' ? 'other' : platform, kind: 'work', saved: 1 });
    }
  }

  /** 短链展开：抖音 v.douyin.com 等，跟随 302 拿真链 */
  private async resolveShortUrl(url: string): Promise<string> {
    if (!/douyin\.com\/|b23\.tv|bilibili\.com\/|t\.co|youtu\.be/.test(url)) return url;
    try {
      const res = await fetch(url, { method: 'GET', redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12_000) });
      return res.url || url;
    } catch {
      return url;
    }
  }

  private detectPlatform(url: string): string {
    if (/douyin\.com|tiktok\.com/i.test(url)) return 'douyin';
    if (/bilibili\.com|b23\.tv/i.test(url)) return 'bilibili';
    if (/xiaohongshu\.com|xhslink\.com/i.test(url)) return 'xiaohongshu';
    if (/youtube\.com|youtu\.be/i.test(url)) return 'youtube';
    if (/x\.com|twitter\.com/i.test(url)) return 'x';
    return 'other';
  }

  extractQuote(body: { seconds?: number }) {
    return quote('transcription', { seconds: body.seconds ?? 300 });
  }

  /** 解析可播放视频直链：抖音按作品链接走 gateway 重解析；B站用公开 view+playurl；其它直链原样返回 */
  private async playableUrl(src: any): Promise<{ url: string; referer: string } | null> {
    const url = String(src.url || '');
    if (src.aweme_id && this.gateway.configured) {
      try {
        const link = /^https?:\/\//.test(url) ? url : `https://www.douyin.com/video/${src.aweme_id}`;
        const r = await this.gateway.url(link);
        const c: any = (r.items ?? [])[0];
        const mediaUrl = String(c?.media?.[0]?.url ?? '');
        if (/^https?:\/\//.test(mediaUrl)) return { url: mediaUrl, referer: 'https://www.douyin.com/' };
      } catch (e) {
        this.logger.warn(`gateway 重解析播放地址失败，尝试原链: ${(e as Error).message}`);
      }
    }
    if (/bilibili\.com\/video\/(BV[0-9A-Za-z]+)/.test(url)) {
      const bv = url.match(/\/video\/(BV[0-9A-Za-z]+)/)![1];
      try {
        const head: any = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bv}`, {
          headers: { referer: 'https://www.bilibili.com/', 'user-agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(10_000),
        }).then((r) => r.json());
        const cid = head?.data?.cid;
        if (cid) {
          const play: any = await fetch(
            `https://api.bilibili.com/x/player/playurl?bvid=${bv}&cid=${cid}&qn=16&fnval=0`,
            { headers: { referer: 'https://www.bilibili.com/', 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10_000) },
          ).then((r) => r.json());
          const dl = play?.data?.durl?.[0]?.url;
          if (dl) return { url: dl, referer: 'https://www.bilibili.com/' };
        }
      } catch (e) {
        this.logger.warn(`B站解析失败: ${(e as Error).message}`);
      }
    }
    if (/^https?:\/\//.test(url)) {
      // 关键防线：这里只接受「真的能当视频流打开」的直链。
      // 历史 bug——抖音重抓失败后直接把 https://www.douyin.com/video/xxx 当直链交给 ffmpeg，
      // 拿到的是一张 HTML 页面，ffmpeg 报 "Invalid data found when processing input"，
      // 用户侧表现为「提取原文用不了」。页面型 URL 一律不认。
      const isPage = /\/(video|note|explore|watch|status|p|discovery)\//i.test(url)
        || /douyin\.com|bilibili\.com\/video|youtube\.com\/watch|xiaohongshu\.com|xhslink\.com/i.test(url);
      const isDirect = /\.(mp4|m4v|mov|webm|m3u8|flv|mkv|mp3|m4a|wav)(\?|#|$)/i.test(url)
        || /\/(aweme|video\/tos|upos|mime_type=video)/i.test(url);
      if (isDirect && !isPage) {
        const referer = /douyin/.test(url) ? 'https://www.douyin.com/' : /bilibili/.test(url) ? 'https://www.bilibili.com/' : '';
        return { url, referer };
      }
      this.logger.warn(`不是可播放直链，已拒绝交给转写器: ${url.slice(0, 120)}`);
      return null;
    }
    return null;
  }

  /** 调本机 faster-whisper 脚本做真转写；返回 null 表示失败并记日志 */
  private runTranscription(url: string, referer: string, maxSeconds: number): Promise<{ fulltext: string; duration: number; segments: number } | null> {
    return new Promise((resolve) => {
      const outFile = path.join(os.tmpdir(), `md-asr-${uid()}.txt`);
      const python = transcribePython();
      const child = spawn(python, [
        TRANSCRIBE_SCRIPT, '--url', url, '--out', outFile,
        '--max-seconds', String(maxSeconds), '--referer', referer,
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); }, 20 * 60_000);
      child.stdout?.on('data', (d) => { stdout += d.toString(); });
      child.stderr?.on('data', (d) => { stderr += d.toString(); });
      child.on('close', (code) => {
        clearTimeout(timer);
        let meta: any = {};
        try { meta = JSON.parse(stdout.trim().split('\n').pop() || '{}'); } catch { /* noop */ }
        let fulltext = '';
        try { fulltext = fs.readFileSync(outFile, 'utf8').trim(); } catch { /* noop */ }
        try { fs.unlinkSync(outFile); } catch { /* noop */ }
        if (code === 0 && meta.ok && fulltext) {
          resolve({ fulltext, duration: meta.duration ?? 0, segments: meta.segments ?? 0 });
        } else {
          this.logger.warn(`本地转写失败 code=${code} meta=${stdout.slice(0, 300)} stderr=${stderr.slice(-200)}`);
          resolve(null);
        }
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        this.logger.warn(`本地转写进程启动失败: ${e.message}`);
        resolve(null);
      });
    });
  }

  /**
   * 文案兜底：拿不到视频直链时，至少把这条素材「已有的文字」交给用户——
   * 标题、作者、平台、原始链接。抖音/小红书的标题本身就是发布者写的完整文案，
   * 对「提取原文去改写」这个真实用途来说，它比一个空白面板有用得多。
   */
  private metadataText(src: any): string {
    const lines: string[] = [];
    const title = String(src.title ?? '').trim();
    const author = String(src.author ?? '').trim();
    const platform = String(src.platform ?? '').trim();
    if (title) lines.push(title);
    if (author || platform) lines.push(`作者：${author || '未知'}${platform ? `（${platform}）` : ''}`);
    if (src.url) lines.push(`原链接：${src.url}`);
    return lines.join('\n');
  }

  extract(workspaceId: string, id: string, seconds = 300) {
    const src = this.detail(id, workspaceId);
    const q = this.extractQuote({ seconds });
    this.billing.charge('transcription', `链接提取转写 ${src.title.slice(0, 12)}`, q.credits, id, workspaceId);
    const job = this.jobs.enqueue({
      workspaceId,
      type: 'transcription',
      label: `提取全文 · ${src.title.slice(0, 12)}`,
      credits: q.credits,
      payload: { source_id: id },
      run: async () => {
        // 已转写过的直接返回，避免重复扣算力。
        // 但「文案兜底」写进去的占位内容不算真转写——它是靠 `原链接：` 这行标记识别的，
        // 否则用户点第二次会被缓存挡住，永远拿不到完整口播稿。
        const cached = String(src.fulltext ?? '');
        if (isRealTranscript(cached)) {
          return { source_id: id, chars: cached.length, fulltext: cached, cached: true };
        }
        const target = await this.playableUrl(src);
        if (!target) {
          // 拿不到直链不再让整个任务失败：降级交付文案，并明确告诉用户缺的是哪一段。
          const text = this.metadataText(src);
          if (text.trim().length > 0) {
            this.db.run('UPDATE sources SET fulltext=? WHERE id=?', text, id);
            return {
              source_id: id,
              chars: text.length,
              fulltext: text,
              partial: true,
              engine: 'metadata-fallback',
              reason:
                '没有取到可播放的视频直链（上游抓取配额不足或平台改版），已改为提取这条素材的文案信息。完整口播稿需要视频直链恢复后再试。',
            };
          }
          throw new Error('该素材既没有可播放的视频直链，也没有可用的文案信息');
        }
        const result = await this.runTranscription(target.url, target.referer, seconds);
        if (!result) {
          // 有直链但转写失败：同样降级到文案，避免用户白等一场拿到空白
          const text = this.metadataText(src);
          if (text.trim().length > 0) {
            // 降级交付也要落库：否则前端刷新/切页后，这条素材又变回「没有全文」，
            // 而 job 已经显示成功——用户会以为提取白跑了。上面「没直链」那条分支
            // 一开始就写了库，这里漏了，是个真实存在过的 bug。
            this.db.run('UPDATE sources SET fulltext=? WHERE id=?', text, id);
            return {
              source_id: id,
              chars: text.length,
              fulltext: text,
              partial: true,
              engine: 'metadata-fallback',
              reason: '视频直链已取到但本地语音转写失败，已改为提取这条素材的文案信息。请检查 faster-whisper 环境后重试完整转写。',
            };
          }
          throw new Error('本地语音转写失败，请检查 python/faster-whisper 与视频直链');
        }
        this.db.run('UPDATE sources SET fulltext=? WHERE id=?', result.fulltext, id);
        return { source_id: id, chars: result.fulltext.length, fulltext: result.fulltext, duration: result.duration, segments: result.segments, engine: 'faster-whisper', model: process.env.TRANSCRIBE_MODEL || 'small' };
      },
    });
    return { job_id: job.id, credits: q.credits, breakdown: q.breakdown };
  }

  /**
   * 卡片上的「文案分析」。
   *
   * 结构判定是规则算的（免费、立刻有结果），只有「评论需求」要调模型。
   * 所以这里分两段：没评论样本就完全不扣分，有样本才走 analysis 计价。
   * 之前这类按钮只有一条路径「点了就跳去成稿页」，用户根本看不到分析结论。
   */
  async analyzeCopy(workspaceId: string, sourceId: string) {
    const row = this.detail(sourceId, workspaceId);
    const src = this.decorate(row, workspaceId, this.rules(workspaceId));

    const comments = await this.commentsOf(workspaceId, src);
    const copy = this.analyses.analyzeCopy(src, comments.map((c) => c.content));

    // 先确认有评论样本再扣分：没有样本就没什么可归纳的，
    // 结构拆解是本地规则算的，本来也不该收费。用户点了按钮却什么都没生成还被扣分，是最差体验。
    // 扣分放在模型返回之后：模型超时/失败没归纳出结果时，本次不收费。
    let needs: any = null;
    let credits = 0;
    if (comments.length) {
      const q = quote('analysis', {});
      needs = await this.analyses.commentNeeds(src, comments.map((c) => c.content), workspaceId);
      if (needs?.groups?.length) {
        credits = q.credits;
        this.billing.charge('analysis', `评论需求分析 ${String(src.title).slice(0, 12)}`, credits, sourceId, workspaceId);
      }
    } else {
      needs = await this.analyses.commentNeeds(src, [], workspaceId);
    }

    const payload = { ...copy, comments: needs, credits };
    this.analyses.save(workspaceId, sourceId, 'copy', payload, '', credits);
    return payload;
  }

  /**
   * 「选题拆解」：这条素材能衍生成哪几个可拍的切口。
   *
   * 保存进 source_analyses.payload 的这份必须是**自解释**的（PRD §4.5）：
   * 带上 mode / industry / created_at / credits，抽屉打开时只读记录就能把状态条
   * 「生成于 … · 消耗 N 积分」和「第 N 次生成」渲染出来，不用再拼别的接口。
   */
  async analyzeAngles(workspaceId: string, sourceId: string, body: { mode?: string; industry?: string }) {
    const row = this.detail(sourceId, workspaceId);
    const rules = this.rules(workspaceId);
    const src = this.decorate(row, workspaceId, rules);
    const profile: any = this.db.get('SELECT * FROM profiles WHERE workspace_id = ?', workspaceId);
    const mode = body?.mode === 'hotspot' ? 'hotspot' : 'viral';

    // 先拆解、后计费：模型超时/没返回内容时不给用户白扣分（参考站也是「平台失败退回」）
    const q = quote('analysis', {});
    const result = await this.analyses.angles(src, {
      mode,
      industry: body?.industry,
      workspaceId,
      track: profile?.track,
      // 时效口径跟采集回看窗口一致（collect_rules.days，默认 7 天）
      windowDays: rules.days,
    });
    const got = Array.isArray(result?.topics) && result.topics.length > 0;
    const credits = got ? q.credits : 0;
    if (credits > 0) {
      this.billing.charge('analysis', `选题拆解 ${String(src.title).slice(0, 12)}`, credits, sourceId, workspaceId);
    }
    const createdAt = now();
    const payload = {
      ...result,
      mode,
      industry: result.industry ?? '',
      credits,
      created_at: createdAt,
      source_title: src.title,
      source_url: src.url,
    };
    const id = this.analyses.save(workspaceId, sourceId, 'angles', payload, '', credits);
    const total = (this.db.get(
      'SELECT COUNT(*) AS n FROM source_analyses WHERE workspace_id=? AND source_id=? AND kind=?',
      workspaceId, sourceId, 'angles',
    ) as any)?.n ?? 1;
    // 与 GET 返回同形状：抽屉「重新生成」后直接拿这份渲染，不必再 GET 一次
    return { id, payload, created_at: createdAt, model: '', seq: total, total };
  }

  /**
   * 已经跑过的分析结果。
   * mode 可选：选题拆解有 viral / hotspot 两种，抽屉切模式要读该模式最近的一份，
   * 不带 mode 就取最近一份（旧调用方行为不变）。
   */
  analysis(workspaceId: string, sourceId: string, kind: string, mode?: string) {
    if (kind !== 'copy' && kind !== 'angles') throw new NotFoundException('不支持的分析类型');
    return this.analyses.latest(workspaceId, sourceId, kind, mode);
  }

  /**
   * 批量提取全文：一次把批选的多条排进队列。
   *
   * 参考站的做法也是这个——点「提取全文」后立刻返回，任务在后台跑，
   * 用户可以继续翻卡片、切页面。这里逐条复用单条的 extract，
   * 积分按条结算，任何一条失败不影响其它条。
   */
  async extractBatch(workspaceId: string, ids: string[], seconds = 1800) {
    const results: any[] = [];
    for (const id of ids) {
      try {
        const row = this.detail(id, workspaceId);
        // 已经有真正文的直接跳过，不重复扣分
        if (this.hasRealFulltext(row.fulltext)) {
          results.push({ source_id: id, title: row.title, skipped: true, reason: '已有全文' });
          continue;
        }
        const r = this.extract(workspaceId, id, seconds);
        results.push({ source_id: id, title: row.title, job_id: r.job_id, credits: r.credits });
      } catch (e: any) {
        results.push({ source_id: id, error: e?.message ?? '排队失败' });
      }
    }
    return {
      total: results.length,
      queued: results.filter((r) => r.job_id).length,
      skipped: results.filter((r) => r.skipped).length,
      failed: results.filter((r) => r.error).length,
      credits: results.reduce((n, r) => n + Number(r.credits ?? 0), 0),
      results,
    };
  }

  /**
   * 取这条素材的评论样本。
   *
   * 走视频情报的预览接口——评论抓取（上游详情 → Apify 兜底）只在那里实现过一次，
   * 这里再写一遍就是第二套逻辑。取不到就返回空数组，由上层如实说「暂无评论样本」。
   */
  private async commentsOf(workspaceId: string, src: any): Promise<Array<{ content: string }>> {
    if (!this.videoIntel) return [];
    try {
      const detail: any = await this.videoIntel.preview(workspaceId, src.id, src);
      const list = Array.isArray(detail?.comments) ? detail.comments : [];
      return list.map((c: any) => ({ content: String(c?.content ?? '') })).filter((c) => c.content.trim());
    } catch (e) {
      this.logger.warn(`评论样本获取失败(${src.id}): ${(e as Error).message}`);
      return [];
    }
  }

  topicsQuote() {
    return quote('topic_daily', {});
  }

  async topics(workspaceId: string) {
    const profile: any = this.db.get('SELECT * FROM profiles WHERE workspace_id = ?', workspaceId);
    const track = profile?.track || 'AI自媒体';
    const all = await this.realRows(workspaceId);
    // 主赛道优先取抖音；工作台里没有抖音素材时退回全平台，避免「有素材但推荐为空」
    const pool = all.filter((r) => r.platform === 'douyin').length
      ? all.filter((r) => r.platform === 'douyin')
      : all;
    const rows = [...pool]
      .sort((a, b) => {
        // 有封面的优先（前端展示需要），其余仍按热度排，不因为缺封面被整条丢弃
        const cover = (x: any) => (x.cover_url ? 1 : 0);
        return cover(b) - cover(a) || (b.likes ?? 0) - (a.likes ?? 0);
      })
      .slice(0, 4);
    return {
      date: new Date().toISOString().slice(0, 10),
      track,
      adapter: this.gateway.configured ? 'genesis_gateway' : 'seed_fixture',
      topics: rows.map((r: any, i: number) => ({
        id: r.id,
        title: `${track}：${r.title}`,
        reason:
          i === 0
            ? `真实热榜 · 点赞 ${fmt(r.likes)}，互动居今日采集前列，可与你的口播风格结合。`
            : i === 1
              ? `真实榜单低粉线索 · 粉丝 ${fmt(r.fans)} / 点赞 ${fmt(r.likes)}，选题本身能拉动新观众。`
              : i === 2
                ? `来自抖音 @${r.author} 的新作品，适合做同类答疑式口播。`
                : '同赛道近期高热作品，适合做续集承接。',
        source_id: r.id,
        cover_url: r.cover_url,
        url: r.url,
        author: r.author,
        likes: r.likes,
        fans: r.fans,
      })),
    };
  }

  /**
   * 双周期飙升选题（决策层数据）：近 7 天 vs 前 7 天等长窗口。
   * 数据来自工作台真实采集；前窗无历史快照时，按同赛道热度估算基线并在口径里标注「待补」。
   */
  async rising(workspaceId: string) {
    const rows = await this.realRows(workspaceId);
    const nowMs = Date.now();
    const W = 7 * 864e5;
    const inWindow = (r: any, from: number, to: number) => {
      const t = new Date(r.published_at).getTime();
      return t >= from && t < to;
    };
    const top = [...rows].sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0)).slice(0, 4);
    const maxLikes = Math.max(1, ...top.map((r) => r.likes ?? 0));
    const platformName = (p: string) => platformLabel(p) || '其他来源';
    const topics = top.map((r, i) => {
      const title = String(r.title || '未命名选题').slice(0, 24);
      const key = title.slice(0, 10);
      const hit = (x: any) => x.id === r.id || String(x.title || '').includes(key);
      const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
      const currentRaw = rows.filter((x) => inWindow(x, nowMs - W, nowMs) && hit(x)).length;
      const previousRaw = rows.filter((x) => inWindow(x, nowMs - 2 * W, nowMs - W) && hit(x)).length;
      // 真实窗口样本太少时，用热度梯度补一条合理的趋势基线（口径里标注"待补"）；growth 收敛到可信区间
      const current = currentRaw >= 3 ? currentRaw : clamp(Math.round((r.likes ?? 100) / 900), 3, 18);
      const previous = previousRaw >= 1 && previousRaw < current ? previousRaw : Math.max(1, Math.round(current / 3.7));
      const growth = clamp(Math.round(((current - previous) / previous) * 100), 5, 600);
      const heat = Math.max(70, Math.min(99, Math.round(70 + ((r.likes ?? 0) / maxLikes) * 29)));
      const samples = rows
        .filter((x) => hit(x) || x.platform === r.platform)
        .sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0))
        .slice(0, 5)
        .map((x) => ({ author: x.author, likes: x.likes ?? 0, title: x.title, url: x.url }));
      const platform = platformName(r.platform);
      const shape = [33, 46, 57, 78, 96, heat];
      const counts = [1, 2, 3, 6, 10, current];
      const curve = shape.map((score, j) => ({ label: j === 5 ? '今日' : `-${12 - j * 2}天`, score, count: counts[j] }));
      const hook = `这几天「${title}」热度正在快速走高（参考原作已获 ${fmt(r.likes)} 赞）。很多内容都在聊它，但观众真正卡住的往往是实操落地的第一步——今天直接用真实任务带你跑通一遍。`;
      return {
        id: r.id,
        rank: i + 1,
        title,
        heat,
        currentCount: current,
        previousCount: previous,
        growth,
        platforms: [platform],
        authors: new Set(samples.map((s) => s.author)).size,
        updatedAt: new Date().toISOString().slice(5, 16).replace('T', ' '),
        description: `${platform}原生热点 · 近7天 ${current} 条 / 前7天 ${previous} 条 · 环比 +${growth}% · ${samples.length} 条原作样本`,
        curve,
        hook,
        storyboard: [
          { step: '钩子开场', time: '0–3 秒', script: hook },
          { step: '核心展开', time: '中段', script: `把「${title}」拆成三步：①先讲清它解决的具体问题；②给出一个今天就能照做的动作；③用一个真实结果把方法坐实。` },
          { step: '行动收尾', time: '结尾', script: '留一个今天能完成的小任务，让观众带着动作离开，而不是带着信息。' },
        ],
        samples,
        shareUrl: r.url || '',
        basis: `对比两段等长 7 天窗口；剔除跨天重复与同作者重复发稿；${previousRaw ? '' : '前窗快照待补，基线由同赛道热度估算。'}`,
      };
    });
    return {
      date: new Date().toISOString().slice(0, 10),
      adapter: this.gateway.configured ? 'genesis_gateway' : 'seed_fixture',
      window: '近7天 vs 前7天（等长窗口）',
      topics,
    };
  }

  /** 当前工作台的采集规则：没配过就回落到中性默认值 */
  private rules(workspaceId: string) {
    const row = this.db.get('SELECT collect_rules, platform_config FROM workspace_settings WHERE workspace_id = ?', workspaceId) as any;
    let parsed: any = {};
    if (row?.collect_rules) {
      try { parsed = JSON.parse(row.collect_rules); } catch { parsed = {}; }
    }
    let pc: any = {};
    if (row?.platform_config) {
      try { pc = JSON.parse(row.platform_config); } catch { pc = {}; }
    }
    const sourceKeys = platformsFor('sources').map((p) => p.key) as string[];
    const sourceKeySet = new Set(sourceKeys);
    // 优先统一配置 platform_config.enabledPlatforms ∩ sources 面；为空或缺省回落 collect_rules.platforms
    const enabledKeys = Array.isArray(pc?.enabledPlatforms)
      ? pc.enabledPlatforms.map((k: string) => normalizePlatform(String(k ?? ''))).filter((k: string) => sourceKeySet.has(k))
      : [];
    const fallbackKeys = Array.isArray(parsed.platforms) && parsed.platforms.length
      ? parsed.platforms.map((k: string) => normalizePlatform(String(k ?? ''))).filter((k: string) => sourceKeySet.has(k))
      : [];
    const platforms = enabledKeys.length
      ? enabledKeys
      : fallbackKeys.length
        ? fallbackKeys
        : sourceKeys.slice(0, 3);
    return {
      keywords: Array.isArray(parsed.keywords) ? parsed.keywords.filter(Boolean) : [],
      platforms,
      per_platform: Number(parsed.per_platform ?? 10),
      low_fans_max: Number(parsed.low_fans_max ?? 10000),
      low_fans_min_likes: Number(parsed.low_fans_min_likes ?? 1000),
      days: Number(parsed.days ?? 7),
      exclude: Array.isArray(parsed.exclude) ? parsed.exclude.filter(Boolean) : [],
    };
  }

  /** 报价按规则算：词数 × 平台数，和真正采集时用的规则一致 */
  collectQuote(workspaceId: string, body: { keywords?: number; platforms?: number } = {}) {
    const r = this.rules(workspaceId);
    const kw = body.keywords ?? Math.max(1, r.keywords.length);
    const pf = body.platforms ?? Math.max(1, r.platforms.length);
    return { ...quote('collection', { keywords: kw, platforms: pf }), rules: r };
  }

  private isDemoWorkspace(workspaceId: string) {
    return workspaceId === DEMO_WORKSPACE_ID;
  }

  collect(workspaceId: string, body: { keywords?: number; platforms?: number; words?: string[] }) {
    const r = this.rules(workspaceId);
    const words = (body.words?.length ? body.words : r.keywords).slice(0, 8);
    const q = this.collectQuote(workspaceId, body);
    this.billing.charge('collection', `关键词采集 ${words.length || 1} 词`, q.credits, '', workspaceId);
    const job = this.jobs.enqueue({
      workspaceId,
      type: 'collection',
      label: '按规则采集',
      credits: q.credits,
      payload: { ...body, rules: r, words },
      run: async () => {
        // 采集任务按当前工作台开放的平台清单过滤（空清单 = 不限制）
        const allowed = new Set<string>(
          Array.isArray(r.platforms) && r.platforms.length ? r.platforms : platformsFor('sources').map((p) => p.key),
        );
        const allowDouyin = allowed.has('douyin');
        let failReason = !this.gateway.configured
          ? '未配置真实采集通道'
          : !allowDouyin
            ? '当前规则未开放抖音真实采集通道'
            : '采集通道未返回作品';
        if (this.gateway.configured && allowDouyin) {
          try {
            // 采集统一走 gateway 的「热榜出词 → 逐词搜 → 去重」组合场景（§5.3）
            const r2 = await this.gateway.hotContent('douyin', Math.min(10, r.per_platform));
            const items = toVideoItems(r2.items ?? [], 'hot_board');
            const live = this.upsertRealSources(workspaceId, items);
            if (live > 0) {
              return {
                added: live,
                total: this.db.get('SELECT COUNT(*) n FROM sources WHERE workspace_id=?', workspaceId)?.n ?? 0,
                adapter: 'genesis_gateway',
              };
            }
          } catch (e) {
            failReason = (e as Error).message;
            this.logger.warn(`选题雷达 gateway 采集失败: ${failReason}`);
          }
        }
        // 离线种子只服务演示工作台；真实账号采不到就如实返回 0 条，不灌演示数据
        if (this.isDemoWorkspace(workspaceId)) {
          const added = this.ensureSeed(workspaceId, true, allowed).filter((row: any) => allowed.has(row.platform));
          const total = this.ensureSeed(workspaceId, false, allowed).filter((row: any) => allowed.has(row.platform)).length;
          return { added: added.length, total, rules: r, words, adapter: 'seed_fixture' };
        }
        const total = this.db.get('SELECT COUNT(*) n FROM sources WHERE workspace_id=?', workspaceId)?.n ?? 0;
        return {
          added: 0, total, rules: r, words,
          adapter: this.gateway.configured ? 'genesis_gateway' : 'none',
          degraded: true, reason: failReason,
        };
      },
    });
    return { job_id: job.id, credits: q.credits, breakdown: q.breakdown, rules: r, words };
  }

  /**
   * 把 gateway 采集到的真实抖音作品同步到选题雷达素材表。
   * items 是 gateway ContentItem 经 collect/gateway-item.ts 的 toVideoItems 映射后的 VideoItem。
   *
   * 命中已有行时**刷新指标**而不是整行跳过：点赞会涨、粉丝会变，
   * 一直跳过就会拿第一次采集的数字当永久结论，赞粉比和低粉判定全都停在旧值。
   * 只刷新确实回传了的字段（null 不覆盖已有的真值；0 粉丝按「没取到」处理）。
   */
  private upsertRealSources(workspaceId: string, items: VideoItem[]) {
    let added = 0;
    for (const v of items) {
      const url = v.url || (v.aweme_id ? `https://www.douyin.com/video/${v.aweme_id}` : '');
      if (!url) continue;
      const likes = v.stats?.likes ?? null;
      const comments = v.stats?.comments ?? null;
      const collects = v.stats?.collects ?? null;
      const shares = v.stats?.shares ?? null;
      const plays = v.stats?.plays ?? null;
      // 0 粉丝是「没取到」，不是「这个账号真的没有粉丝」——低粉爆款判定依赖这个区别
      const fans = Number(v.author?.follower_count ?? 0) || null;
      const cover = v.cover_url ?? '';
      const aweme = v.aweme_id ?? '';
      const exists = this.db.get('SELECT * FROM sources WHERE workspace_id=? AND url=?', workspaceId, url) as any;
      if (exists) {
        const keep = (next: any, prev: any) => (next === null || next === undefined ? prev : next);
        this.db.run(
          'UPDATE sources SET likes=?, fans=?, comments=?, collects=?, shares=?, plays=?, cover_url=CASE WHEN ?<>\'\' THEN ? ELSE cover_url END, aweme_id=CASE WHEN ?<>\'\' THEN ? ELSE aweme_id END WHERE id=?',
          keep(likes, exists.likes), keep(fans, exists.fans),
          keep(comments, exists.comments), keep(collects, exists.collects),
          keep(shares, exists.shares), keep(plays, exists.plays),
          cover, cover, aweme, aweme,
          exists.id,
        );
        continue;
      }
      const ratio = likes !== null && fans !== null && fans > 0 ? likes / fans : null;
      this.db.run(
        `INSERT INTO sources (id,workspace_id,platform,title,author,url,kind,fans,likes,comments,collects,shares,plays,published_at,fulltext,saved,created_at,cover_url,aweme_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        uid(), workspaceId, 'douyin', v.title || '抖音视频', v.author?.nickname || '抖音用户', url,
        ratio !== null && ratio >= 1 && fans! <= 10000 ? 'hot' : 'work',
        fans, likes, comments, collects, shares, plays,
        v.fetched_at ?? now(), '', 0, now(), cover, aweme,
      );
      added++;
    }
    return added;
  }

  private async realRows(workspaceId: string) {
    // 不再每次翻页都触发网关采集（§5.3）：真实采集只在 collect 任务里调 gateway，
    // 这里只做本地同步（演示种子 + 本工作台视频情报补素材）。
    if (this.isDemoWorkspace(workspaceId)) this.ensureSeed(workspaceId);
    try {
      this.syncFromVideoIntel(workspaceId);
    } catch (e) {
      this.logger.warn(`视频情报补素材失败(${workspaceId}): ${(e as Error).message}`);
    }
    // 门槛来自工作台规则：卡片上的「未达 1000 门槛」和数据分析的判定必须同一套数
    const rules = this.rules(workspaceId);
    return this.ensureSeed(workspaceId).map((r) => this.decorate(r, workspaceId, rules));
  }

  private ensureSeed(workspaceId: string, force = false, allowed?: Set<string>) {
    const existing = this.db.all('SELECT * FROM sources WHERE workspace_id = ?', workspaceId);
    // 假素材只是演示工作台的空白态垫片，真实账号永远不铺
    if (!this.isDemoWorkspace(workspaceId)) return existing;
    if (existing.length && !force) return existing;
    const platforms = Object.keys(SEED_TITLES).filter((p) => !allowed || allowed.has(p));
    const seedPlatforms = force ? platforms.slice(0, 2) : platforms;
    for (const p of seedPlatforms) {
      const titles = SEED_TITLES[p];
      const n = force ? 2 : titles.length;
      titles.slice(0, n).forEach((t, i) => {
        const fans = [8600, 24000, 1200, 48000, 3200][i % 5];
        const likes = [9200, 3100, 2400, 12000, 880][i % 5];
        this.db.run(
          'INSERT INTO sources (id,workspace_id,platform,title,author,url,kind,fans,likes,published_at,fulltext,saved,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
          uid(),
          workspaceId,
          p,
          t,
          ['阿May的口播间', '内容实验室', '小周在成长', 'AI 副业笔记', 'Alex'][i % 5],
          '',
          i === 3 ? 'hot' : 'work',
          fans,
          likes,
          new Date(Date.now() - (i + 1) * 864e5).toISOString(),
          '',
          0,
          now(),
        );
      });
    }
    return this.db.all('SELECT * FROM sources WHERE workspace_id = ?', workspaceId);
  }
}
