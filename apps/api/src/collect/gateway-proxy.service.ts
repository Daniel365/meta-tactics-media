import { Injectable, Logger, Optional } from '@nestjs/common';
import { request, requestJson } from '../common/net';
import { ConfigService } from '../system/config.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { toGatewayPlatform } from './gateway-platform';

/**
 * genesis-gateway 客户端。
 *
 * 与 UpstreamProxyService（ai.shunchi.vip）并列：两者都提供视频情报，
 * 但 gateway 是自建服务，鉴权/计费/审计都在自己手里。
 *
 * 环境变量：
 *   GATEWAY_URL   gateway API 根地址，默认 http://127.0.0.1:3101/api
 *   GATEWAY_KEY   gateway 的 API Key（在 gateway 的 /keys 页面创建）
 *
 * 为什么走 HTTP 而不是进程内嵌 gateway 的适配器代码：
 * gateway 的价值一半在采集能力，一半在计费/配额/审计。进程内嵌会绕开
 * 那套体系，等于只用了一半，而且两套鉴权模型（metadream 的 workspace
 * 与 gateway 的 account/workspace）会搅在一起。
 */
/** 采集调用方标识：透传给网关做风控归属，避免共用 internal key/IP 限流误伤全站 */
export interface GatewayCollectCtx {
  workspaceId?: string;
  userId?: string;
  /** 网关契约 trigger：manual=手动 / scheduled=定时（body 字段，以 body 为准，不再发旧头） */
  trigger?: 'manual' | 'scheduled';
}

/** 定时采集三层契约（与网关 docs/collect-schedule-tiers.md 对齐，字段全下划线） */
export type GatewayScheduleTier = 'hot_check' | 'gxai_radar' | 'keyword_full';
export interface GatewayCollectOpts {
  /** 指定供给来源（如赛道趋势通道 id）；不传走网关默认路由，null=显式不指定 */
  source?: string | null;
  /** 三层层级：hot_check 热词检查 / gxai_radar 趋势雷达校验 / keyword_full 付费关键词全量。
   *  trigger/schedule_tier 不进网关缓存键，定时与人工共享同一共享池条目。 */
  schedule_tier?: GatewayScheduleTier;
}

/** 网关 429 退避识别：detail.collect_backoff=true 是「本轮跳过」不是失败/风控限流 */
export function isCollectBackoffError(e: any): boolean {
  return Boolean(e?.collect_backoff || e?.detail?.collect_backoff);
}

/** 雷达未变识别：meta.radar_unchanged 优先，兼容旧 unchanged 字段 */
export function radarUnchangedOf(r: any): boolean {
  return Boolean(r?.meta?.radar_unchanged ?? r?.unchanged ?? r?.meta?.unchanged);
}

/** 三层请求体拼装：只带网关认的字段（trigger/schedule_tier/source），不带旧 incremental/free_only */
export function collectScheduleBody(ctx: GatewayCollectCtx = {}, opts: GatewayCollectOpts = {}) {
  return {
    trigger: ctx.trigger ?? 'manual',
    ...(opts.schedule_tier ? { schedule_tier: opts.schedule_tier } : {}),
    ...(opts.source ? { source: opts.source } : {}),
  };
}

@Injectable()
export class GatewayProxyService {
  private readonly logger = new Logger(GatewayProxyService.name);
  constructor(
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly dynamicConfig?: DynamicConfigService,
  ) {}

  /**
   * 配置读取：ConfigService 优先，但它返回空字符串时不能短路回退。
   *
   * ConfigService.get() 在 db 未就绪或没配 fallback 时返回 ''，而 `??` 只挡
   * null/undefined——空串会一路穿过去，把 .env 里的值盖掉。表现就是通道
   * 日志显示「自建网关 on」、进程里 keylen=0、所有调用 401。
   */
  private cfg(key: string, fallback: string): string {
    const fromDb = this.config?.get(key);
    if (fromDb) return fromDb;
    const fromEnv = process.env[key];
    if (fromEnv) return fromEnv;
    return fallback;
  }

  private get base() {
    // 配置中心 gateway.base_url 是现行口径（目录同步/风控同源）；旧 GATEWAY_URL 仅作回退。
    // 两套配置曾分叉：internal key 只填了配置中心，采集读旧 GATEWAY_KEY 导致 API Key 无效。
    const fromCenter = this.dynamicConfig?.getString('gateway.base_url')?.trim();
    if (fromCenter) return fromCenter.replace(/\/$/, '');
    return this.cfg('GATEWAY_URL', 'http://127.0.0.1:3301/api').replace(/\/$/, '');
  }

  private get key() {
    const fromCenter = this.dynamicConfig?.getString('gateway.api_key')?.trim();
    if (fromCenter) return fromCenter;
    return this.cfg('GATEWAY_KEY', '');
  }

  get configured() {
    return !!this.key;
  }

  /** 一次探活。gateway 不可达时返回 false，让通道排序把它排到最后而不是整条链路报错。 */
  async healthy(): Promise<boolean> {
    if (!this.configured) return false;
    try {
      const { status } = await requestJson(`${this.base}/health`, { timeoutMs: 4000 });
      return status === 200;
    } catch {
      return false;
    }
  }

  /**
   * 给 gateway 自己的地址附加鉴权头（media 代理端点沿用 X-API-KEY，§4）。
   * 非 gateway 地址或未配置 key 时返回空对象，调用方拿去合并 headers 不会泄漏。
   */
  authHeaders(url: string): Record<string, string> {
    if (!this.key) return {};
    try {
      const target = new URL(url);
      const base = new URL(this.base);
      const prefix = base.pathname.replace(/\/$/, '');
      if (target.origin === base.origin && target.pathname.startsWith(prefix)) {
        return { 'X-API-KEY': this.key };
      }
    } catch { /* 非法 URL 不带 key */ }
    return {};
  }

  /** GET 请求（带 X-API-KEY），用于只读端点 */
  private async get(path: string, timeoutMs = 8000) {
    const { data } = await requestJson(`${this.base}${path}`, {
      headers: { 'X-API-KEY': this.key },
      timeoutMs,
    });
    if (data?.error) throw new Error(`gateway: ${data.error.message ?? data.error.code}`);
    return data;
  }

  /**
   * 封面代理地址：GET /v1/media/cover?platform=&id=（docs/COLLECT_GATEWAY_MIGRATION.md §4）。
   * gateway 代持上游 token，避免客户端拿过期签名直链 401/403。
   * 端点尚未上线时由调用方兜底（不在这里发请求）。
   */
  mediaCoverUrl(platform: string, id: string): string {
    const p = toGatewayPlatform(platform as any);
    return `${this.base}/v1/media/cover?platform=${encodeURIComponent(p)}&id=${encodeURIComponent(id)}`;
  }

  /** 视频流代理地址：GET /v1/media/stream?platform=&id=（支持 Range 透传，§4） */
  mediaStreamUrl(platform: string, id: string): string {
    const p = toGatewayPlatform(platform as any);
    return `${this.base}/v1/media/stream?platform=${encodeURIComponent(p)}&id=${encodeURIComponent(id)}`;
  }

  /**
   * media 端点可用性探活（G2 端点可能还没上线）：
   * 带 key 发一个 0 字节 Range 请求，只读状态码，拿到响应头后立刻丢弃 body。
   * 2xx/3xx 视为可用；404/401/5xx/超时/网络错误返回 false，调用方回退本地直链。
   */
  async mediaAvailable(url: string): Promise<boolean> {
    if (!this.configured || !url) return false;
    try {
      const res = await request(url, {
        headers: { 'X-API-KEY': this.key, range: 'bytes=0-0' },
        timeoutMs: 6000,
      });
      const ok = res.status >= 200 && res.status < 400;
      // 不下载整条流，只要响应状态
      (res.body as any)?.destroy?.();
      return ok;
    } catch {
      return false;
    }
  }

  /** 作品详情（可选端点 /v1/collect/detail，§4）；未上线时会抛错，调用方负责降级 */
  async detail(platform: string, contentId: string, ctx: GatewayCollectCtx = {}) {
    const p = toGatewayPlatform(platform as any);
    const r = await this.post('/v1/collect/detail', { platform: p, content_id: contentId }, ctx);
    return r?.detail ?? r?.item ?? r ?? null;
  }

  /** 通道矩阵（可选端点 /v1/collect/channels，§4）；未上线/失败返回 null 让调用方走本地兜底 */
  async channels(): Promise<any[] | null> {
    if (!this.configured) return null;
    try {
      const data = await this.get('/v1/collect/channels', 6000);
      const list = Array.isArray(data) ? data : data?.channels;
      return Array.isArray(list) ? list : null;
    } catch {
      return null;
    }
  }

  /**
   * POST /v1/collect/*：必须透传 X-Workspace-Id / X-User-Id（网关风控契约），
   * 否则网关只能按共用 internal key / 出口 IP 限流，会误伤全站。
   * 429 RATE_LIMITED（detail.risk_code=COLLECT_RISK_THROTTLED）转成明确中文提示，
   * 采集免费、不扣费；错误对象带 status/code/risk_code 供上层识别。
   */
  private async post(
    path: string,
    payload: any,
    ctx: GatewayCollectCtx = {},
    opts: { timeoutMs?: number; bearer?: boolean } = {},
  ) {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'X-API-KEY': this.key,
    };
    // 文章解析契约（设计 §4.1）以 Authorization: Bearer 为准；采集旧口径只带 X-API-KEY，不动
    if (opts.bearer && this.key) headers.Authorization = `Bearer ${this.key}`;
    if (ctx.workspaceId) headers['X-Workspace-Id'] = String(ctx.workspaceId);
    if (ctx.userId) headers['X-User-Id'] = String(ctx.userId);
    // trigger 以 body 为准（collectScheduleBody），旧 X-Collect-Trigger 头已删除；
    // X-User-Id/X-Workspace-Id 系统身份保留，网关风控按此归属（internal key 才采信）。
    const res = await request(`${this.base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      timeoutMs: opts.timeoutMs ?? 60_000,
    });
    const text = await res.text();
    let data: any;
    try { data = JSON.parse(text || '{}'); } catch { data = { raw: text.slice(0, 400) }; }
    if (!res.ok || data?.error) {
      const errObj = data?.error ?? {};
      const code = String(errObj.code ?? data?.code ?? '');
      const detail = errObj.detail ?? data?.detail ?? {};
      const riskCode = String(detail?.risk_code ?? errObj.risk_code ?? data?.risk_code ?? '');
      const backoff = res.status === 429 && detail?.collect_backoff === true;
      const throttled = !backoff && (res.status === 429 || code === 'RATE_LIMITED' || riskCode === 'COLLECT_RISK_THROTTLED');
      const message = backoff
        ? '定时采集本轮跳过：该平台/关键词刚采过，稍后再自动重试；手动采集不受限制。'
        : throttled
          ? '采集频率过高，请稍后再试。采集免费，本次不扣费。'
          : `gateway: ${errObj.message ?? data?.message ?? code ?? `HTTP ${res.status}`}`;
      const err: any = new Error(message);
      err.status = res.status;
      err.code = code || undefined;
      err.risk_code = riskCode || undefined;
      err.detail = detail;
      // 退避是跳过信号不是失败：上层据此记退避、不计失败不降级、继续其他词
      err.collect_backoff = backoff || undefined;
      err.retry_after_at = backoff ? (detail?.retry_after_at ?? null) : undefined;
      throw err;
    }
    return data;
  }

  /** 关键词搜索作品。返回归一化后的 ContentItem 数组（见 gateway 的 contracts）。 */
  async search(platform: string, keyword: string, max: number, ctx: GatewayCollectCtx = {}, opts: GatewayCollectOpts = {}) {
    const p = toGatewayPlatform(platform as any);
    // 赛道趋势全量首拉实测约 75s，60s 默认超时会在网关成功前先断。
    // 参数逐轮固定：只带 trigger/schedule_tier/source，不带 force/时间戳，保缓存命中。
    const r = await this.post('/v1/collect/search', {
      platform: p, keyword, max,
      ...collectScheduleBody(ctx, opts),
    }, ctx, { timeoutMs: 150_000 });
    return {
      items: r?.items ?? [], failed: r?.failed ?? [], meta: r?.meta,
      unchanged: radarUnchangedOf(r),
      radar_unchanged: r?.meta?.radar_unchanged ?? null,
      radar_version: r?.meta?.radar_version ?? null,
      radar_checked_at: r?.meta?.radar_checked_at ?? null,
      snapshot_hash: r?.snapshot_hash ?? r?.meta?.snapshot_hash ?? null,
    };
  }

  /**
   * 热榜 → 作品 的组合场景。
   *
   * metadream 的选题流要的是作品列表，而 gateway 的热榜只给词。
   * 这条组合接口在 gateway 侧完成「出词 → 逐词搜 → 去重」，
   * 对 metadream 来说语义与原来的 fetchHotBoard 一致。
   */
  async hotContent(platform: string, max: number, words = 3, ctx: GatewayCollectCtx = {}, opts: GatewayCollectOpts = {}) {
    const p = toGatewayPlatform(platform as any);
    const r = await this.post('/v1/collect/hot-content', {
      platform: p, max, words,
      ...collectScheduleBody(ctx, opts),
    }, ctx, { timeoutMs: 150_000 });
    return {
      items: r?.items ?? [],
      failed: r?.failed ?? [],
      sourceWords: r?.source_words ?? [],
      meta: r?.meta,
      unchanged: radarUnchangedOf(r),
      snapshot_hash: r?.snapshot_hash ?? r?.meta?.snapshot_hash ?? null,
    };
  }

  /**
   * 稿序赛道热词（热点分析 P1 图8）：指定 source=gxai_topics 只走稿序通道
   * （live 热点优先、rising 趋势兜底，成本 0），不落付费热榜通道。
   * 返回 HotWord 原形（word/hot_value/rank/platform_fields），来源标记由调用方拆。
   * 雷达首拉可达 75 秒，超时给足；调用方必须异步加载、失败降级，不进首屏同步链。
   */
  async hotWords(
    platform: string, max: number, ctx: GatewayCollectCtx = {},
    opts: GatewayCollectOpts = {},
  ) {
    const p = toGatewayPlatform(platform as any);
    // 默认只走赛道趋势通道（成本 0）；定时热词检查显式传 source=null 时不指定来源，
    // 走网关 live 热词路由（真抓受网关热榜缓存 TTL 限频）。
    const source = opts.source === undefined ? 'gxai_topics' : opts.source;
    const r = await this.post(
      '/v1/collect/hot',
      {
        platform: p, max,
        ...collectScheduleBody(ctx, { ...opts, source }),
      },
      ctx,
      { timeoutMs: 120_000 },
    );
    return {
      words: Array.isArray(r?.words) ? r.words : [],
      notes: Array.isArray(r?.notes) ? r.notes : [],
      channel: r?.channel ?? null,
      cached: Boolean(r?.cached ?? r?.meta?.cached ?? r?.meta?.cache_hit),
      fetched_at: r?.fetched_at ?? r?.meta?.fetched_at ?? null,
      unchanged: radarUnchangedOf(r),
      radar_unchanged: r?.meta?.radar_unchanged ?? null,
      radar_version: r?.meta?.radar_version ?? null,
      radar_checked_at: r?.meta?.radar_checked_at ?? null,
      snapshot_hash: r?.snapshot_hash ?? r?.meta?.snapshot_hash ?? null,
      meta: r?.meta,
    };
  }

  /** 单条链接解析。 */
  async url(link: string, ctx: GatewayCollectCtx = {}) {
    const r = await this.post('/v1/collect/url', { url: link }, ctx);
    return { items: r?.items ?? [], meta: r?.meta };
  }

  /**
   * 作品下载直链 POST /v1/collect/download（小红书视频笔记 P1 第二落点）。
   * 网关内免费直连优先、失败才落 RedFox videoDownload（6 分/次成本账）；
   * 调用方只许在用户手动 force 时调，自动补采永不走这里。
   */
  async download(link: string, ctx: GatewayCollectCtx = {}, platform?: string) {
    const r = await this.post('/v1/collect/download', {
      url: link,
      ...(platform ? { platform: toGatewayPlatform(platform as any) } : {}),
    }, ctx);
    return { items: r?.items ?? [], meta: r?.meta };
  }

  /** 账号主页。gateway 返回的是判别联合里的 profile 分支。 */
  async profile(platform: string, id: string, ctx: GatewayCollectCtx = {}) {
    const p = toGatewayPlatform(platform as any);
    const r = await this.post('/v1/collect/profile', { platform: p, id }, ctx);
    return r?.profile ?? null;
  }

  /**
   * 账号作品列表。
   *
   * 这才是 accounts 场景该调的接口。之前 video-intel 里 accounts 是拿账号 id
   * 去 search 当关键词搜——搜出来的是「和这个 id 相关的作品」，不是
   * 「这个人发过什么」，相关性完全是错的。
   *
   * offset 必须按返回的 paging.next_offset 推进，不能按 max 累加：
   * 上游忽略 size（传 5 也返回 20 条），按 max 推会拿到重复数据。
   * paging.unstable_order 为真时列表顺序不稳定，翻页可能重复或漏，
   * 调用方要按 id 自行去重——这里把标记原样透出，不假装是干净分页。
   */
  async works(platform: string, id: string, max: number, offset = 0, ctx: GatewayCollectCtx = {}) {
    const p = toGatewayPlatform(platform as any);
    const r = await this.post('/v1/collect/works', { platform: p, id, max, offset }, ctx);
    return {
      items: r?.items ?? [],
      failed: r?.failed ?? [],
      paging: r?.paging ?? null,
      meta: r?.meta,
    };
  }

  /** 作品评论。cursor 是上游的不透明续页令牌，第一页不传。 */
  async comments(platform: string, contentId: string, cursor?: string, ctx: GatewayCollectCtx = {}) {
    const p = toGatewayPlatform(platform as any);
    const r = await this.post('/v1/collect/comments', {
      platform: p,
      content_id: contentId,
      ...(cursor ? { cursor } : {}),
    }, ctx);
    return { comments: r?.comments ?? [], cursor: r?.cursor ?? null, meta: r?.meta };
  }

  /**
   * 热词下挂的作品（一步到位）。
   *
   * 和 hotContent 的差别不是快慢，是语义：hotContent 搜「这个词」的全网
   * 相关作品，这个取「挂在该热词条目下的作品」——相关性更硬，但条数完全
   * 取决于上游收录（实测同一个榜单里有 1 条、3 条、202 条三种）。
   * 条数少通常不是接口坏了，别据此判断通道故障。
   */
  async hotWorks(platform: string, max: number, words = 3, ctx: GatewayCollectCtx = {}) {
    const p = toGatewayPlatform(platform as any);
    const r = await this.post('/v1/collect/hot-works-combo', { platform: p, max, words }, ctx);
    return {
      items: r?.items ?? [],
      failed: r?.failed ?? [],
      sourceWords: r?.source_words ?? [],
      meta: r?.meta,
    };
  }

  /**
   * 文章解析 POST /v1/parse/articles（设计 §4.1，批量内核，单篇=长度 1）。
   *
   * 梦媒只消费 ParsedContent，不在本地写公众号/掘金/知乎解析器；密钥只在
   * 服务端（配置中心 gateway.base_url/api_key，base 已含 /api），前端永不接触。
   * ≤5 篇 sync 分批逐篇 results；>5 篇 mode=async 建任务，查/取消/重试走下方 parseJob*。
   * 网关未配置时抛带 code 的错误，由上层转人话逐篇展示，不假成功。
   */
  async parseArticles(
    items: { url: string; client_ref: string }[],
    ctx: GatewayCollectCtx = {},
    idempotencyKey?: string,
    mode: 'sync' | 'async' | 'auto' = 'sync',
  ) {
    if (!this.configured) {
      this.logger.warn('文章解析未配置：后台配置中心缺 gateway.base_url / gateway.api_key');
      const err: any = new Error('文章解析暂时不可用，请稍后再试');
      err.code = 'gateway_not_configured';
      throw err;
    }
    return this.post(
      '/v1/parse/articles',
      {
        items,
        mode,
        options: {
          formats: ['markdown', 'text'],
          include_images: true,
          localize_images: false,
          include_metrics: true,
          cache: 'prefer',
          timeout_ms: 20_000,
        },
        ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
      },
      ctx,
      // sync：5 篇 × 单篇 20s 并行抓取给足余量；async 建任务只落库，短超时即可
      { timeoutMs: mode === 'sync' ? 120_000 : 30_000, bearer: true },
    );
  }

  /** 文章解析 async 任务代理（P1）：查进度/取消/重试失败，密钥只在服务端 */
  private assertParseConfigured() {
    if (!this.configured) {
      this.logger.warn('文章解析未配置：后台配置中心缺 gateway.base_url / gateway.api_key');
      const err: any = new Error('文章解析暂时不可用，请稍后再试');
      err.code = 'gateway_not_configured';
      throw err;
    }
  }

  async parseJob(jobId: string, ctx: GatewayCollectCtx = {}) {
    this.assertParseConfigured();
    const headers: Record<string, string> = {
      'X-API-KEY': this.key,
      Authorization: `Bearer ${this.key}`,
    };
    if (ctx.workspaceId) headers['X-Workspace-Id'] = String(ctx.workspaceId);
    if (ctx.userId) headers['X-User-Id'] = String(ctx.userId);
    // 一批最多 20 篇，一页取全逐篇状态（网关上限 100）
    const res = await request(
      `${this.base}/v1/parse/jobs/${encodeURIComponent(jobId)}?page=1&page_size=100`,
      { headers, timeoutMs: 15_000 },
    );
    const text = await res.text();
    let data: any;
    try { data = JSON.parse(text || '{}'); } catch { data = { raw: text.slice(0, 400) }; }
    if (!res.ok || data?.error) {
      const errObj = data?.error ?? {};
      const err: any = new Error(`gateway: ${errObj.message ?? data?.message ?? `HTTP ${res.status}`}`);
      err.status = res.status;
      err.code = String(errObj.code ?? data?.code ?? '') || undefined;
      throw err;
    }
    return data;
  }

  async cancelParseJob(jobId: string, ctx: GatewayCollectCtx = {}) {
    this.assertParseConfigured();
    return this.post(`/v1/parse/jobs/${encodeURIComponent(jobId)}/cancel`, {}, ctx,
      { timeoutMs: 15_000, bearer: true });
  }

  async retryParseJob(jobId: string, ctx: GatewayCollectCtx = {}) {
    this.assertParseConfigured();
    return this.post(`/v1/parse/jobs/${encodeURIComponent(jobId)}/retry-failed`, {}, ctx,
      { timeoutMs: 15_000, bearer: true });
  }
}
