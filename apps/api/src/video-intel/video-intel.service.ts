import { Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { StorageService, DEMO_WORKSPACE_ID } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import { JobsService } from '../tasks/jobs.service';
import { AiService } from '../common/ai.service';
import { CollectHub } from '../collect/collect-hub.service';
import { Scene, Platform, ChannelCapability } from '../collect/channel.contract';
import { fromLegacy } from '../collect/bridge';
import { GatewayProxyService } from '../collect/gateway-proxy.service';
import { toVideoItems } from '../collect/gateway-item';
import { ConfigService } from '../system/config.service';
import { runtimeConfigBool } from '../config-center/runtime-config';
import {
  ChannelHealth,
  ChannelSpec,
  SeedFixtureAdapter,
  VideoItem,
} from './video-intel.adapter';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

/**
 * genesis-gateway 的能力面（docs/COLLECT_GATEWAY_MIGRATION.md §2.3 / §4）。
 *
 * 每个场景单独列平台，不用 '*' 一把铺开——能力面是给 CollectHub 做通道
 * 筛选用的，声明了却跑不通，代价是「本来该降级到 seed 的请求先打一次
 * gateway 再失败」，白等一轮超时，错误信息还挂在错的通道上。
 *
 * gateway 实际通道（apps/api/src/collect/channels.ts）：
 *   DirectDouyinChannel  douyin: hot(给词) / url / profile
 *   DirectWebChannel     weibo hot、bilibili hot+search、youtube search/url/comments、xiaohongshu url
 *   RedFoxChannel        douyin hot/search/profile、xiaohongshu hot/hot-works/search/profile/works/url、
 *                        weibo/zhihu hot、bilibili/kuaishou/公众号/视频号 search、youtube search/url/comments
 *   §4 新增 media 端点（/v1/media/cover /v1/media/stream）按 platform+id 代理，不扩场景
 * 已知缺口（不在此表里声明）：douyin 的 comments / works 暂无通道（comments 待 G1 迁移通道补齐）；
 * works（accounts）目前只有小红书。metadream 的 hot 走 gateway 的 hot-content 组合场景（出词→搜→去重）。
 *
 * 用 metadream 自己的平台名，不是 gateway 的（映射在 gateway-platform.ts 的 TO_GATEWAY 里做）。
 */
export const GATEWAY_SUPPORTS: ChannelCapability[] = [
  { platform: 'douyin', scenes: ['hot', 'search', 'url', 'profile'] as Scene[] },
  { platform: 'xiaohongshu', scenes: ['hot', 'search', 'url', 'profile', 'accounts'] as Scene[] },
  { platform: 'youtube', scenes: ['search', 'url', 'comments'] as Scene[] },
  { platform: 'bilibili', scenes: ['hot', 'search'] as Scene[] },
  { platform: 'kuaishou', scenes: ['search'] as Scene[] },
  { platform: 'wechat_mp', scenes: ['search'] as Scene[] },
  { platform: 'wechat_channels', scenes: ['search'] as Scene[] },
  { platform: 'weibo', scenes: ['hot'] as Scene[] },
  { platform: 'zhihu', scenes: ['hot'] as Scene[] },
  // X 在 gateway 侧没有实现任何场景，不列。
];

@Injectable()
export class VideoIntelService implements OnModuleInit {
  private readonly logger = new Logger(VideoIntelService.name);
  private gatewayReady = false;

  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
    private readonly jobs: JobsService,
    private readonly ai: AiService,
    private readonly seed: SeedFixtureAdapter,
    private readonly hub: CollectHub,
    private readonly gateway: GatewayProxyService,
    @Optional() private readonly config?: ConfigService,
  ) {
    // ConfigService 由全局 SystemModule 导出，仅回滚路径实例化旧适配器时用得到。
    this.gatewayReady = this.gateway.configured;
    // 通道优先级只在 channels() 里排一次；这里只把启动时的配置情况打进日志
    this.logger.log(`采集通道: 自建网关 ${this.gatewayReady ? 'on' : 'off'} · 种子仅演示工作台`);
  }

  async onModuleInit() {
    // StorageService.onModuleInit 先于本模块执行，此时 db 已就绪
    // 演示快照只属于演示工作台；真实账号保持自己的数据，不能拿同一批种子充数
    try {
      this.ensureSeedMeta(DEMO_WORKSPACE_ID);
    } catch (e) {
      this.logger.warn(`演示种子初始化失败: ${(e as Error).message}`);
    }
    // 启动采集默认关闭：dev 模式下 tsc --watch 每次编译成功就重启，
    // 而这条路径每跑一次约 16 条 × $0.00499 ≈ $0.08，重启 60 次就能烧光 $5 月额度。
    // 需要预热库存时在配置中心开启 collect.video_intel_auto_fetch（或 env VIDEO_INTEL_AUTO_FETCH=on）。
    const autoFetch = runtimeConfigBool('collect.video_intel_auto_fetch');
    // 启动预热同样走统一通道：配了哪条真实通道就用哪条，没配就只同步上游库存
    const startup = this.pickChannel(true);
    const paid = startup.name !== 'seed_fixture';
    if (paid && !autoFetch) {
      this.logger.log(`启动采集已跳过（collect.video_intel_auto_fetch 未开启，避免每次重启消耗 ${startup.name} 额度）`);
    } else if (paid && startup.health.available) {
      try {
        const items = await startup.run.hot(16);
        if (items.length) {
          const r = this.saveItems(DEMO_WORKSPACE_ID, items, startup.name);
          this.logger.log(`${startup.name} 真实采集初始化完成: ${r.added} 条新增 / ${r.total} 条总计`);
        }
      } catch (e) {
        this.logger.warn(`${startup.name} 初始化采集失败: ${(e as Error).message}`);
      }
    } else if (paid) {
      this.logger.warn(`${startup.name} 通道不可用，跳过启动采集：${startup.health.reason}`);
    }
    // 旧上游直连同步已移除（§5.2）：真实采集统一经 genesis-gateway。
  }

  /** 演示工作台才铺离线快照；真实账号的新库保持为空，等待自己的真实采集 */
  private isDemoWorkspace(ws: string) {
    return ws === DEMO_WORKSPACE_ID;
  }

  /** 给演示工作台铺种子：关键词、对标账号、首批热门视频 */
  ensureSeedMeta(ws: string) {
    if (!this.isDemoWorkspace(ws)) return;
    if (!this.db.get('SELECT id FROM video_intel_keywords WHERE workspace_id=? LIMIT 1', ws)) {
      for (const k of this.seed.keywords()) {
        this.db.run(
          'INSERT INTO video_intel_keywords (id,workspace_id,keyword,category,enabled,created_at) VALUES (?,?,?,?,?,?)',
          uid(), ws, k.keyword, k.category ?? null, k.enabled ? 1 : 0, now(),
        );
      }
    }
    if (!this.db.get('SELECT id FROM video_intel_accounts WHERE workspace_id=? LIMIT 1', ws)) {
      for (const a of this.seed.accounts()) {
        this.db.run(
          'INSERT INTO video_intel_accounts (id,workspace_id,name,url,external_uid,followers,note,last_fetched_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          uid(), ws, a.name, a.url ?? null, a.external_uid ?? null, a.followers ?? 0,
          a.note ?? null, a.last_fetched_at ?? null, now(),
        );
      }
    }
    // 首次启动时把种子视频落库，保证 feed 立即可见
    if (!this.db.get('SELECT id FROM video_intel WHERE workspace_id=? LIMIT 1', ws)) {
      this.ingestSync(ws, async () => [
        ...(await this.seed.fetchHotBoard(10)),
        ...(await this.seed.fetchByKeywords(this.seed.keywords().map((k: any) => k.keyword), 10)),
        ...(await this.seed.fetchByAccounts([], 10)),
      ], 'seed');
    }
  }

  private ingestSync(ws: string, fetcher: () => Promise<VideoItem[]> | Promise<VideoItem>, source: string) {
    // 同步入口：在构造函数中 fire-and-forget，异步落库
    Promise.resolve(fetcher()).then((res) => {
      const items = Array.isArray(res) ? res : [res];
      try {
        this.saveItems(ws, items, source);
      } catch (e) {
        this.logger.warn(`种子落库失败: ${(e as Error).message}`);
      }
    });
  }

  private saveItems(ws: string, items: VideoItem[], source: string) {
    let added = 0;
    for (const v of items) {
      const exists = this.db.get('SELECT * FROM video_intel WHERE workspace_id=? AND aweme_id=?', ws, v.aweme_id) as any;
      if (exists) {
        // 已入库不等于「无事可做」：热榜和搜索给的行 video_url 通常是空的
        // （RedFox 的搜索接口不返回直链），只有用户主动粘贴链接时才会拿到播放地址。
        // 原来这里直接 continue，于是「解析成功」了库里却还是打不开，
        // 用户看到 added:0 会以为失败。这里只补空字段，绝不覆盖已有值——
        // 已有直链是之前解析出来的，不该被这次的空值冲掉。
        if (v.video_url && !String(exists.video_url ?? '')) {
          this.db.run('UPDATE video_intel SET video_url=? WHERE id=?', v.video_url, exists.id);
        }
        if (v.cover_url && !String(exists.cover_url ?? '')) {
          this.db.run('UPDATE video_intel SET cover_url=? WHERE id=?', v.cover_url, exists.id);
        }
        if (v.title && !String(exists.title ?? '')) {
          this.db.run('UPDATE video_intel SET title=? WHERE id=?', v.title, exists.id);
        }
        continue;
      }
      this.db.run(
        `INSERT INTO video_intel (
          id,workspace_id,aweme_id,source,account_id,account_name,keyword,category,url,
          cover_url,video_url,title,author_nickname,author_unique_id,author_sec_uid,author_avatar_url,author_followers,
          plays,likes,comments,shares,collects,duration,hashtags,status,summary,breakdown,fetched_at,created_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        uid(), ws, v.aweme_id, v.source ?? source, v.account_id ?? null, v.account_name ?? null,
        v.keyword ?? null, v.category ?? null, v.url ?? null, v.cover_url ?? '', v.video_url ?? '',
        v.title ?? '', v.author?.nickname ?? '', v.author?.unique_id ?? '', v.author?.sec_uid ?? '',
        v.author?.avatar_url ?? '', v.author?.follower_count ?? 0,
        v.stats?.plays ?? 0, v.stats?.likes ?? 0, v.stats?.comments ?? 0, v.stats?.shares ?? 0, v.stats?.collects ?? 0,
        v.duration ?? null, JSON.stringify(v.hashtags ?? []), v.status ?? 'new', null, null,
        v.fetched_at ?? now(), now(),
      );
      added++;
    }
    return { added, total: this.db.get('SELECT COUNT(*) n FROM video_intel WHERE workspace_id=?', ws)?.n ?? 0 };
  }

  private rowToItem(r: any) {
    return {
      id: r.id,
      aweme_id: r.aweme_id,
      source: r.source,
      account_id: r.account_id,
      account_name: r.account_name,
      keyword: r.keyword,
      category: r.category,
      url: r.url,
      cover_url: r.cover_url,
      video_url: r.video_url,
      title: r.title,
      desc: r.title,
      author: {
        nickname: r.author_nickname,
        unique_id: r.author_unique_id,
        sec_uid: r.author_sec_uid,
        avatar_url: r.author_avatar_url,
        follower_count: r.author_followers,
      },
      stats: {
        plays: r.plays, likes: r.likes, comments: r.comments, shares: r.shares, collects: r.collects,
      },
      duration: r.duration,
      hashtags: JSON.parse(r.hashtags || '[]'),
      status: r.status,
      summary: r.summary,
      breakdown: r.breakdown,
      fetched_at: r.fetched_at,
    };
  }

  feed(ws: string) {
    // 仅演示工作台首次打开时按需铺离线种子；真实账号空库就如实展示空态
    try {
      if (this.isDemoWorkspace(ws) && !this.db.get('SELECT id FROM video_intel_keywords WHERE workspace_id=? LIMIT 1', ws)) {
        this.ensureSeedMeta(ws);
      }
    } catch (e) {
      this.logger.warn(`按需铺种子失败(${ws}): ${(e as Error).message}`);
    }
    const rows = this.db.all('SELECT * FROM video_intel WHERE workspace_id=? ORDER BY fetched_at DESC, created_at DESC', ws);
    const items = rows.map((r) => this.rowToItem(r));
    // 最新一条数据的抓取时间；空库时给 null，前端据此显示「暂无数据」而不是伪造时间
    const latestFetchedAt = (rows[0] as any)?.fetched_at ?? null;
    const status = this.channelStatus(this.isDemoWorkspace(ws));
    const bySource = (s: string) => items.filter((v) => v.source === s);
    const keyword_groups: Record<string, any[]> = {};
    for (const v of items.filter((x) => x.source === 'keyword')) {
      (keyword_groups[v.keyword ?? '未分类'] ??= []).push(v);
    }
    return {
      hot_board: bySource('hot_board'),
      keyword_groups,
      accounts_videos: bySource('account'),
      url_videos: bySource('url'),
      keywords: this.db.all('SELECT * FROM video_intel_keywords WHERE workspace_id=? ORDER BY created_at', ws)
        .map((k: any) => ({ ...k, enabled: !!k.enabled })),
      accounts: this.db.all('SELECT * FROM video_intel_accounts WHERE workspace_id=? ORDER BY created_at', ws),
      // adapter 要说的是「现在实际走哪条通道」，不是「配了哪条」。
      // 原来只看 token 非空，额度耗尽时仍报 apify_douyin，前端把它当正常状态展示。
      adapter: status.name,
      // 抓取时间：取库里最新一条数据的 fetched_at。
      // 原来是 now()（请求时刻），每刷新一次就变成「刚刚」，把库存说成新数据。
      fetched_at: latestFetchedAt,
      // 请求时刻，保留原字段名向后兼容，但语义改清楚了
      updated_at: now(),
      channel: status,
    };
  }

  /**
   * 采集通道表：从高到低排一次，四个采集入口共用同一份判断。
   *
   * 原来「Apify 能用吗 → 上游能用吗 → 种子」这个三级判断在四个 fetch 方法里各写一遍，
   * 新增一个通道要改四处，漏一处就会悄悄走错通道。现在只在这里排一次序。
   *
   * 收口后只剩两条：
   *   genesis_gateway —— 唯一真实采集出口（见 docs/COLLECT_GATEWAY_MIGRATION.md §5）
   *   seed_fixture    —— 离线兜底快照
   *
   * 旧多通道（tikhub / apify_douyin）的回滚分支已删除：数据源统一由 gateway 决定，
   * 本仓不再持有任何私有采集凭据与实现。
   */
  private channels(platform: Platform = 'douyin', allowFixture = false): ChannelSpec[] {
    const list: ChannelSpec[] = [];
    // 用实时判断而不是构造期快照：ConfigService 依赖 db，而 db 的初始化时机
    // 晚于本服务构造，构造期读到的 key 可能是空的，通道就再也注册不上了。
    if (this.gateway.configured) {
      // health 必须是一个「会被调用当场改」的对象，不能写死 available: true。
      // CollectHub 的降级规则是：通道自报可用却抛错 = 调用方 bug，直接向上抛不降级。
      // 写死可用的话，gateway 一挂就会把整次采集打死，而不是回落到下一条通道。
      // bridge 的 health: () => ch.health 返回的是同一个引用，所以原地改字段即可生效。
      const health: ChannelHealth = { available: true };
      const markOk = () => {
        health.available = true;
        health.fatal = false;
        health.reason = undefined;
        health.last_ok_at = new Date().toISOString();
      };
      const markDown = (e: unknown) => {
        // 鉴权/连不上属于通道级故障：标记不可用，让 hub 降级到下一条通道（回滚路径的旧通道或 seed），
        // 而不是把这次任务判死。其它错误（解析 bug）原样抛出。
        health.available = false;
        health.fatal = true;
        health.reason = `自建网关调用失败：${(e as Error).message}`;
      };
      // 参数原样透传：这些 run 方法的签名各不相同（hot 只吃 max，url 只吃 link），
      // 包一层只为维护健康状态，不能顺手改它们的调用约定。
      const guard = <A extends any[], T>(fn: (...args: A) => Promise<T>) =>
        async (...args: A): Promise<T> => {
          try {
            const out = await fn(...args);
            markOk();
            return out;
          } catch (e) {
            markDown(e);
            throw e;
          }
        };
      list.push({
        name: 'genesis_gateway',
        health,
        run: {
          // 热榜走 gateway 的组合场景：它内部出词 → 逐词搜 → 去重，
          // 对外返回的仍是作品列表，与本通道其它方法的形状一致。
          hot: guard((max: number) =>
            this.gateway.hotContent(platform, max, 3).then((r) => toVideoItems(r.items, 'hot_board')),
          ),
          keywords: guard(async (kws: string[], max: number) => {
            const out: VideoItem[] = [];
            for (const kw of kws) {
              const r = await this.gateway.search(platform, kw, max);
              out.push(...toVideoItems(r.items, 'keyword', { keyword: kw }));
            }
            return out;
          }),
          // accounts 必须是「这个人发过什么」，不是「搜这个 id 能搜到什么」。
          // 之前这里拿账号 id 当关键词去 search，搜回来的是一批标题里碰巧
          // 含这个字符串的作品，相关性完全是错的；而且账号 id 是数字串，
          // 搜索命中率极低，表现为「跟踪账号一直是空的」。
          //
          // gateway 的 works 接口目前**只有小红书**有，所以先按 id 形态判平台：
          // 小红书的 userId 是 64 位十六进制（accountUserid），抖音的 sec_uid
          // 是 MS4wLjABAAAA 开头的 base64 串。判不出来就跳过并留下原因，
          // 而不是硬塞给小红书接口——那样只会拿回一个 3203「优质库暂未收录」，
          // 看起来像「这个账号没作品」，实际是平台压根不对。
          accounts: guard(async (ids: string[], max: number) => {
            const out: VideoItem[] = [];
            for (const id of ids) {
              if (!/^[0-9a-f]{24,64}$/i.test(id)) continue;
              const r = await this.gateway.works('xiaohongshu', id, max, 0);
              out.push(...toVideoItems(r.items, 'account', { account_id: id }));
            }
            return out;
          }),
          url: guard((link: string) =>
            this.gateway.url(link).then((r) => toVideoItems(r.items, 'url')),
          ),
        },
      });
    }
    list.push({
      name: 'seed_fixture',
      // 离线快照只服务演示工作台；真实账号不能把演示数据当成本账号采集结果
      health: allowFixture
        ? { available: true }
        : { available: false, reason: '演示离线快照仅用于演示工作台，不参与真实账号采集' },
      run: {
        hot: (max) => this.seed.fetchHotBoard(max),
        keywords: (kws, max) => this.seed.fetchByKeywords(kws, max),
        accounts: (ids, max) => this.seed.fetchByAccounts(ids, max),
        url: (url) => this.seed.fetchByUrl(url).then((v) => [v]),
      },
    });
    return list;
  }

  /**
   * 取第一个「现在真的能用」的通道。
   * 不能只看 token 非空：额度耗尽后 token 还在，但每次请求都必然 403，
   * 所以判可用性一律走 health()。
   */
  private pickChannel(allowFixture = false): ChannelSpec {
    const all = this.channels('douyin', allowFixture);
    return all.find((c) => c.health.available) ?? all[all.length - 1];
  }

  /** 对外暴露的通道状态，供 feed 与状态展示消费 */
  private channelStatus(allowFixture = false) {
    const all = this.channels('douyin', allowFixture);
    const active = this.pickChannel(allowFixture);
    const reasons = all
      .filter((c) => !c.health.available && c.health.reason)
      .map((c) => `${c.name}：${c.health.reason}`);
    return {
      name: active.name,
      available: active.health.available,
      reason: reasons.join('；') || undefined,
      fatal: active.health.fatal,
      fallback: active.name !== all[0]?.name,
      // 通道全貌：设置页要把每条通道的配置与状态都列出来
      channels: all.map((c) => ({
        name: c.name,
        available: c.health.available,
        reason: c.health.reason,
        fatal: c.health.fatal,
        last_ok_at: c.health.last_ok_at,
        active: c.name === active.name,
      })),
    };
  }

  /**
   * 统一采集入口：所有 fetch* 都从这里走。
   * run 只负责「怎么调某个通道」，通道选择、形状归一、故障降级都在这里做一次。
   */
  private startFetch(ws: string, source: string, label: string, scene: Scene, max: number, run: (ch: ChannelSpec) => Promise<VideoItem[]>, rawUrl = '', platform: Platform = 'douyin') {
    const job = this.jobs.enqueue({
      workspaceId: ws,
      type: 'collection' as any,
      label,
      credits: 0,
      payload: { video_intel_source: source },
      run: async () => {
        // 旧通道包成新契约，交给 CollectHub 统一排序/降级/预算。
        // 旧代码行为不变：能力面默认抖音四场景，成本按 0（apify 另标）。
        //
        // 唯一的例外是自建网关：它背后是 genesis-gateway，平台覆盖
        // 比旧通道宽得多（抖音/小红书/B站/快手/微博/知乎/公众号/视频号/YouTube）。
        // 沿用默认的「只有抖音」会让这些平台永远走不进 gateway。
        //
        // 但**不能无条件放开**：能力面声明了不代表上游真支持那个场景。
        // 比如 works 目前只有小红书有、comments 只有 YouTube 有。
        // 所以每个场景单独给它能覆盖的平台，而不是一把 '*' 铺开。
        const allowFixture = this.isDemoWorkspace(ws);
        const legacy = this.channels(platform, allowFixture);
        const bridged = legacy.map((ch) =>
          fromLegacy(ch, {
            costPerCall: ch.name === 'apify_douyin' ? 0.04 : 0,
            ...(ch.name === 'genesis_gateway' ? { supports: GATEWAY_SUPPORTS } : {}),
          }),
        );
        try {
          // 通道按 name 回查，避免把 max 当平台参数传进去。
          //
          // 参数必须按场景给：url 场景的签名是 url(link)，热榜是 hot(_p, max)。
          // 早先统一传 ('douyin', max)，于是粘贴链接时真正被解析的是字符串
          // "douyin"，必然失败并被静默降级到下一条通道——错误信息还挂在别的
          // 通道上，排查时完全看不出是这个原因。
          const r = await this.hub.exec(bridged, platform, scene, async (c) => {
            const found = legacy.find((l) => l.name === c.name);
            // 找不到就如实报错。原来的 `?? legacy[0]` 会把「通道没注册」伪装成
            // 「用第一个通道」，错误信息指向错误的通道，把真正的原因盖住。
            if (!found) throw new Error(`通道 ${c.name} 未注册`);
            return run(found);
          });
          const arr = Array.isArray(r.items) ? r.items : [];
          const saved = this.saveItems(ws, arr, source);
          const extra: Record<string, any> = { channel: r.channel };
          if (r.fallback_from?.length) extra.fallback_from = r.fallback_from;
          if (r.skipped_paid?.length) extra.skipped_paid = r.skipped_paid;
          return { ...saved, ...extra };
        } catch (e) {
          // 全部通道都不可用：如实返回降级，不伪造条目——库存数据仍然可用。
          const reason = (e as Error).message;
          this.logger.warn(`采集降级：${reason}`);
          return { added: 0, total: 0, degraded: true, channel: this.pickChannel(allowFixture).name, reason };
        }
      },
    });
    return { job_id: job.id };
  }

  /**
   * 从 body 取平台。缺省仍是抖音——这是历史行为，不能改：
   * 现有调用方都不传 platform，改了默认值会让它们集体换平台。
   */
  private platformOf(body: any): Platform {
    const p = String(body?.platform ?? '').trim();
    return (p || 'douyin') as Platform;
  }

  fetchHotBoard(ws: string, body: any) {
    const max = Math.min(50, Number(body?.max_items ?? 10));
    const platform = this.platformOf(body);
    return this.startFetch(ws, 'hot_board', `视频情报 · 今日热门（${max}）`, 'hot', max, (ch) => ch.run.hot(max), '', platform);
  }

  fetchKeywords(ws: string, body: any) {
    const kws: string[] = Array.isArray(body?.keywords) ? body.keywords : [];
    const max = Math.min(50, Number(body?.max_items ?? 10));
    const platform = this.platformOf(body);
    return this.startFetch(ws, 'keyword', `视频情报 · 关键词（${kws.join('/')}）`, 'search', max, (ch) => ch.run.keywords(kws, max), '', platform);
  }

  fetchAccounts(ws: string, body: any) {
    const ids: string[] = Array.isArray(body?.account_ids) ? body.account_ids.map(String) : [];
    const max = Math.min(50, Number(body?.max_items ?? 10));
    // accounts 场景缺省平台只能是小红书：gateway 的 works 接口只支持它，
    // 而缺省抖音会让 CollectHub 在能力面过滤时把 gateway 整条通道排除掉，
    // 于是「跟踪账号」永远只能落到 tikhub/redfox 上。
    const platform = body?.platform ? this.platformOf(body) : 'xiaohongshu';
    return this.startFetch(ws, 'account', `视频情报 · 跟踪账号（${ids.length}）`, 'accounts', max, (ch) => ch.run.accounts(ids, max), '', platform);
  }

  fetchUrl(ws: string, body: any) {
    const url = String(body?.url ?? '').trim();
    if (!url) throw new Error('url 不能为空');
    return this.startFetch(ws, 'url', `视频情报 · 粘贴链接`, 'url', 1, (ch) => ch.run.url(url), url, this.platformOf(body));
  }

  jobDetail(ws: string, jid: string) {
    const j = this.db.get('SELECT * FROM jobs WHERE id=? AND workspace_id=?', jid, ws);
    if (!j) throw new NotFoundException('任务不存在');
    const status = j.status === 'success' ? 'done' : j.status === 'failed' ? 'error' : j.status;
    return {
      job_id: j.id,
      status,
      result: j.result ? JSON.parse(j.result) : null,
      error: j.error ?? null,
    };
  }

  addKeyword(ws: string, body: any) {
    const id = uid();
    this.db.run(
      'INSERT INTO video_intel_keywords (id,workspace_id,keyword,category,enabled,created_at) VALUES (?,?,?,?,?,?)',
      id, ws, String(body?.keyword ?? ''), body?.category ?? null, body?.enabled === false ? 0 : 1, now(),
    );
    return this.db.get('SELECT * FROM video_intel_keywords WHERE id=?', id);
  }

  updateKeyword(ws: string, kid: string, body: any) {
    const k = this.db.get('SELECT * FROM video_intel_keywords WHERE id=? AND workspace_id=?', kid, ws);
    if (!k) throw new NotFoundException('关键词不存在');
    if (body?.keyword !== undefined) this.db.run('UPDATE video_intel_keywords SET keyword=? WHERE id=?', body.keyword, kid);
    if (body?.category !== undefined) this.db.run('UPDATE video_intel_keywords SET category=? WHERE id=?', body.category, kid);
    if (body?.enabled !== undefined) this.db.run('UPDATE video_intel_keywords SET enabled=? WHERE id=?', body.enabled ? 1 : 0, kid);
    return this.db.get('SELECT * FROM video_intel_keywords WHERE id=?', kid);
  }

  deleteKeyword(ws: string, kid: string) {
    this.db.run('DELETE FROM video_intel_keywords WHERE id=? AND workspace_id=?', kid, ws);
    return { ok: true };
  }

  addAccount(ws: string, body: any) {
    const id = uid();
    this.db.run(
      'INSERT INTO video_intel_accounts (id,workspace_id,name,url,external_uid,followers,note,last_fetched_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, ws, String(body?.name ?? '未命名账号'), body?.url ?? null, body?.external_uid ?? null,
      Number(body?.followers ?? 0), body?.note ?? null, null, now(),
    );
    return this.db.get('SELECT * FROM video_intel_accounts WHERE id=?', id);
  }

  deleteAccount(ws: string, aid: string) {
    this.db.run('DELETE FROM video_intel_accounts WHERE id=? AND workspace_id=?', aid, ws);
    return { ok: true };
  }

  private video(ws: string, vid: string) {
    const r = this.db.get('SELECT * FROM video_intel WHERE id=? AND workspace_id=?', vid, ws);
    if (!r) throw new NotFoundException('视频不存在');
    return r;
  }

  async summary(ws: string, vid: string) {
    const v = this.video(ws, vid);
    if (v.summary) return { summary: v.summary };
    const prompt = `请为以下抖音视频生成一段中文摘要，突出内容主题、核心观点、受众价值。\n标题：${v.title}\n话题：${v.hashtags}\n作者：${v.author_nickname}`;
    let text = await this.ai.chat(prompt, '你是短视频内容分析助手，输出简洁中文摘要。', 'sources');
    if (!text) text = `【演示摘要】${v.title} —— 围绕 ${JSON.parse(v.hashtags || '[]').join('、') || '相关主题'} 展开，展示了一套可落地的方法与思路。`;
    this.db.run('UPDATE video_intel SET summary=?, status=? WHERE id=?', text, v.status === 'new' ? 'summarized' : v.status, vid);
    return { summary: text };
  }

  async breakdown(ws: string, vid: string) {
    const v = this.video(ws, vid);
    if (v.breakdown) return { breakdown: v.breakdown };
    const prompt = `请拆解以下抖音视频的选题结构：开场钩子、内容结构、爆款要素、可复用选题角度。\n标题：${v.title}\n话题：${v.hashtags}`;
    let text = await this.ai.chat(prompt, '你是短视频编导，输出结构化中文拆解。', 'sources');
    if (!text) text = `【演示拆解】\n开场钩子：${v.title.slice(0, 20)}…\n结构：痛点引入 → 方法拆解 → 行动号召\n爆款要素：强话题标签 + 具体收益点\n可复用角度：把「${v.title.slice(0, 12)}」改写为你的领域版本。`;
    this.db.run('UPDATE video_intel SET breakdown=?, status=? WHERE id=?', text, 'broken_down', vid);
    return { breakdown: text };
  }

  async toInspiration(ws: string, vid: string) {
    const v = this.video(ws, vid);
    const text = v.breakdown ?? v.summary ?? v.title;
    const id = uid();
    this.content.insertContent({
      id, workspace_id: ws,
      title: `选题灵感 · ${String(v.title).slice(0, 20)}`,
      body: String(text), mode: 'inspiration', status: 'draft', revision: '1',
      parent_id: '', source_id: v.id, created_at: now(), updated_at: now(),
    });
    return { content_id: id };
  }

  /**
   * 服务端去取某个媒体地址时要带的头（仅 gateway 同源前缀带 X-API-KEY）。
   * 浏览器拿不到 key，所以 /video-intel/cover 与 /video-intel/stream 由 controller
   * 代取/透传；直接 302 给浏览器会让 gateway 的 apikey 鉴权 401。
   */
  mediaFetchHeaders(url: string): Record<string, string> {
    return this.gateway.authHeaders(url);
  }

  async coverRedirectUrl(ws: string, vid: string) {
    const v = this.video(ws, vid);
    const url = String(v.cover_url ?? '');
    const legacyCover = /\/video-intel\/cover\//.test(url);
    // gateway 采回的封面直链（douyinpic 等）直接 302，不再依赖旧上游封面代理形状
    if (/^https?:\/\//.test(url) && !legacyCover) return url;
    // 旧 shunchi 形状（/video-intel/cover/<id>）或空封面：走 gateway 的封面代理
    // GET /v1/media/cover?platform=douyin&id=<aweme_id>（§4）
    const aweme = String(v.aweme_id ?? '').trim();
    if (aweme && this.gateway.configured) {
      try {
        return this.gateway.mediaCoverUrl('douyin', aweme);
      } catch (e) {
        this.logger.warn(`gateway 封面地址构造失败(${vid}): ${(e as Error).message}`);
      }
    }
    throw new NotFoundException('该视频暂无可用封面');
  }

  cover(ws: string, vid: string) {
    const v = this.video(ws, vid);
    return { url: v.cover_url, title: v.title };
  }

  /**
   * 视频流的服务端拉取目标。
   *
   * 优先走 gateway media 代理 GET /v1/media/stream?platform=douyin&id=<aweme_id>
   * （§4：gateway 代持上游 token 按次实时重签、透传 Range）。端点尚未上线或
   * 不可用时回退到采集时落库的直链（primaryMedia.url），再不行按 aweme 跨台找一条。
   * 旧的 /video-intel/stream 上游直连已下线（§5.2）。
   *
   * 关键点：浏览器绝不直连这些地址，而是由 controller 服务端 fetch 后流式透传。
   * 因为抖音 CDN 校验 Referer——浏览器带 localhost Referer 会 403，服务端 fetch
   * 不带该 Referer 就能 206。
   */
  async streamTargetUrl(ws: string, vid: string): Promise<string> {
    const v = (this.db.get('SELECT * FROM video_intel WHERE id=? AND workspace_id=?', vid, ws)
      ?? this.db.get('SELECT * FROM video_intel WHERE id=?', vid)) as any;
    // 雷达/素材库传的是 sources 行 id：没有同台情报行时按 sources 行取 aweme_id/直链
    const src = v ? null : ((this.db.get('SELECT * FROM sources WHERE id=? AND workspace_id=?', vid, ws)
      ?? this.db.get('SELECT * FROM sources WHERE id=?', vid)) as any);
    const row = v ?? src;
    const aweme = String(row?.aweme_id ?? '').trim();

    // 1) gateway /v1/media/stream（端点未上线时探活失败 → 回退本地直链，不把播放打死）
    if (aweme && this.gateway.configured) {
      try {
        const target = this.gateway.mediaStreamUrl('douyin', aweme);
        if (await this.gateway.mediaAvailable(target)) return target;
        this.logger.warn(`gateway /v1/media/stream 暂不可用，回退本地直链(${aweme})`);
      } catch (e) {
        this.logger.warn(`gateway /v1/media/stream 调用失败(${aweme}): ${(e as Error).message}`);
      }
    }

    // 2) 回退：采集落库的 CDN 直链
    const direct = String(row?.video_url ?? '');
    if (/^https?:\/\//.test(direct)) return direct;
    // 3) 该行没有直链时，按 aweme 跨工作台找一条已采集直链
    const sibling = aweme
      ? (this.db.get('SELECT video_url FROM video_intel WHERE aweme_id=? AND length(video_url) > 0 LIMIT 1', aweme) as any)
      : null;
    const sib = String(sibling?.video_url ?? '');
    if (/^https?:\/\//.test(sib)) return sib;
    // 4) 无可用源：如实报错（旧的 /video-intel/stream 已移除）
    if (!row) throw new NotFoundException('视频不存在');
    throw new NotFoundException('该视频暂无可用播放地址');
  }

  /** 找到素材对应的同工作台情报行；找不到时降级为「素材行」本身，不阻断预览 */
  private findVideoRowForSource(ws: string, src: any): any | null {
    const aweme = String(src?.aweme_id ?? '').trim();
    if (!aweme) return null;
    return (this.db.get('SELECT * FROM video_intel WHERE workspace_id=? AND aweme_id=? LIMIT 1', ws, aweme) as any) ?? null;
  }

  private sourceToItem(src: any) {
    const likes = Number(src?.likes ?? 0);
    return {
      id: src.id,
      aweme_id: src.aweme_id ?? '',
      source: 'radar',
      account_id: null,
      account_name: src.author,
      keyword: null,
      category: null,
      url: src.url,
      cover_url: src.cover_url,
      video_url: '',
      title: src.title,
      desc: src.title,
      author: {
        nickname: src.author,
        unique_id: '',
        sec_uid: '',
        avatar_url: '',
        follower_count: Number(src.fans ?? 0),
      },
      stats: {
        plays: 0,
        likes,
        comments: Math.max(3, Math.round(likes * 0.06)),
        shares: 0,
        collects: Math.max(2, Math.round(likes * 0.12)),
      },
      duration: null,
      hashtags: [],
      status: null,
      summary: null,
      breakdown: null,
      fetched_at: src.created_at,
    };
  }

  /**
   * 预览详情：只返回当前工作台的行。播放走本地 stream 代理 → gateway media/stream，
   * 评论样本改走 gateway.comments('douyin', aweme_id)（§5.2）。
   */
  async preview(ws: string, vid: string, source?: any) {
    // 雷达卡片传的是 sources 行：按 id 读库，再用 aweme_id 反查同台情报行。
    // 找不到情报行时用素材行本身降级预览，不再直接 404。
    // 素材库会引用其它工作台的公开作品（跨台复用同一批语料），
    // 严格按 workspace_id 查会 404，这里先按归属查，未命中再按 id 放宽。
    const src = source
      ? ((this.db.get('SELECT * FROM sources WHERE id=? AND workspace_id=?', vid, ws)
          ?? this.db.get('SELECT * FROM sources WHERE id=?', vid)) as any)
      : null;
    if (source && !src) throw new NotFoundException('素材不存在');
    const row = source ? this.findVideoRowForSource(ws, src) : this.video(ws, vid);
    const item = row ? this.rowToItem(row) : this.sourceToItem(src);
    const aweme = String(item?.aweme_id ?? '').trim();
    const streamId = source ? src.id : row.id;

    let comments: any[] = [];
    let commentsSource = 'unavailable';
    let commentsNote = '评论暂不可用';
    let gatewayDetail: any = null;

    if (this.gateway.configured && aweme) {
      // 评论样本：gateway /v1/collect/comments（douyin 通道由 G1 迁移后提供；
      // 暂不可用时空列表 + 文案说明，不阻断预览）
      try {
        const r = await this.gateway.comments('douyin', aweme);
        const list = Array.isArray(r?.comments) ? r.comments : [];
        comments = list.slice(0, 30).map((c: any, i: number) => ({
          id: String(c.id ?? c.comment_id ?? `${aweme}-${i}`),
          author: String(c.author?.nickname ?? c.nickname ?? c.user_name ?? c.author ?? '网友'),
          avatar_url: String(c.author?.avatar_url ?? c.avatar ?? ''),
          content: String(c.text ?? c.content ?? c.desc ?? ''),
          likes: Number(c.likes ?? c.like_count ?? 0),
          created_at: c.created_at ?? c.create_time ?? null,
        })).filter((c: any) => c.content);
        if (comments.length) {
          // 沿用前端既有标签键（upstream = 来自上游；gateway 就是现在的上游）
          commentsSource = 'upstream';
          commentsNote = '评论样本由 genesis-gateway 提供';
        } else {
          commentsSource = 'upstream_empty';
          commentsNote = 'genesis-gateway 未返回评论样本，已展示空列表';
        }
      } catch (e) {
        commentsSource = 'unavailable';
        commentsNote = 'genesis-gateway 评论接口暂不可用';
        this.logger.warn(`预览评论获取失败(${vid}): ${(e as Error).message}`);
      }
      // 作品详情（duration / 收藏 / 作者粉丝等）：可选端点 /v1/collect/detail（§4），
      // 尚未上线时静默跳过，不把预览判死
      try {
        gatewayDetail = await this.gateway.detail('douyin', aweme);
      } catch {
        gatewayDetail = null;
      }
    }

    const detailMedia = Array.isArray(gatewayDetail?.media) ? gatewayDetail.media[0] : gatewayDetail?.media;
    const detailStats = gatewayDetail?.stats ?? {};
    const detailAuthor = gatewayDetail?.author ?? {};
    const detailTags = Array.isArray(gatewayDetail?.topics)
      ? gatewayDetail.topics.map((t: any) => String(t?.name ?? '')).filter(Boolean)
      : (Array.isArray(gatewayDetail?.hashtags) ? gatewayDetail.hashtags.map(String) : []);
    const rawDuration = detailMedia?.duration_s ?? gatewayDetail?.duration;
    const detailDuration = typeof rawDuration === 'number' && rawDuration > 0 ? rawDuration : null;

    return {
      ...item,
      desc: item.title,
      cover_url: item.cover_url,
      // 老库行可能缺直链/时长/作者头像：gateway 详情补齐，不落库也能预览
      video_url: item.video_url || String(detailMedia?.url ?? gatewayDetail?.video_url ?? ''),
      duration: item.duration || detailDuration,
      author: {
        ...item.author,
        nickname: item.author?.nickname || String(detailAuthor.nickname ?? ''),
        unique_id: item.author?.unique_id || String(detailAuthor.id ?? ''),
        avatar_url: item.author?.avatar_url || String(detailAuthor.avatar_url ?? ''),
        follower_count: item.author?.follower_count || Number(detailAuthor.follower_count ?? 0),
      },
      stats: {
        ...item.stats,
        plays: item.stats.plays || Number(detailStats.play ?? 0),
        shares: item.stats.shares || Number(detailStats.share ?? 0),
        collects: item.stats.collects || Number(detailStats.collect ?? 0),
      },
      hashtags: item.hashtags?.length ? item.hashtags : detailTags,
      preview_url: source
        ? `/api/workspaces/${ws}/sources/${encodeURIComponent(src.id)}/cover`
        : `/api/workspaces/${ws}/video-intel/cover/${encodeURIComponent(row.id)}`,
      // 稳定播放地址：本地 stream 代理 → gateway media/stream 实时重签
      stream_url: `/api/workspaces/${ws}/video-intel/stream/${encodeURIComponent(streamId)}`,
      // gateway 不暴露上游稳定 id（旧 shunchi 概念）；保留字段给旧前端形状
      upstream_id: '',
      synthetic: !row,
      comments,
      comments_source: commentsSource,
      comments_note: commentsNote,
    };
  }
}
