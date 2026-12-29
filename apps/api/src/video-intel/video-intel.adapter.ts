import * as fs from 'node:fs';
import * as path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { runtimeConfigString } from '../config-center/runtime-config';

export type VideoSource = 'hot_board' | 'keyword' | 'account' | 'url' | 'download';

export interface VideoItem {
  aweme_id: string;
  source: VideoSource;
  account_id?: string | null;
  account_name?: string | null;
  keyword?: string | null;
  category?: string | null;
  url?: string | null;
  cover_url: string;
  video_url: string;
  title: string;
  author: {
    nickname: string;
    unique_id: string;
    sec_uid: string;
    follower_count: number;
    avatar_url: string;
  };
  stats: { plays: number; likes: number; comments: number; shares: number; collects: number; reads?: number; watch?: number | null };
  /** 平台内容统一模型（§2）：形态/封面/图片数组/视频/摘要/正文块/作者/完整度，入库原样落 sources */
  form?: string;
  /** 网关 kind（note/video/article…）与上游类型信号（video/normal/image）：形态判定证据，不靠图片数量猜 */
  kind?: string | null;
  upstream_type?: string | null;
  /** 形态未探明（gxai 无类型信号的小红书）：入库标 completeness.missing=form_probe 待免费补采探 */
  form_probe?: boolean;
  cover?: any;
  images?: any[];
  video?: any;
  digest?: string | null;
  body?: string | null;
  blocks?: any[] | null;
  author_verified?: boolean | null;
  completeness?: { level: string; missing: string[] } | null;
  duration?: number | null;
  hashtags: string[];
  status?: string;
  fetched_at: string;
  /** 发布时间（gateway ContentItem.published_at）；上游不给时为 null，不拿抓取时间冒充 */
  published_at?: string | null;
  /** 失效/下架/违规原因；有值表示这条不该进选题池，采集过滤时计数明示 */
  unavailable_reason?: string | null;
}

export interface CollectorAdapter {
  readonly name: string;
  fetchHotBoard(max: number): Promise<VideoItem[]>;
  fetchByKeywords(kws: string[], max: number): Promise<VideoItem[]>;
  fetchByAccounts(ids: string[], max: number): Promise<VideoItem[]>;
  fetchByUrl(url: string): Promise<VideoItem>;
  /** 通道健康状态；不实现即视为「未知」，不影响原有行为 */
  health?(): ChannelHealth;
}

/**
 * 采集通道健康状态。
 *
 * 为什么要这个东西：额度耗尽 / token 过期这类故障是**通道级**的，
 * 一旦发生，后续每次请求都必然失败。原来的代码只看「token 非空」就认为通道可用，
 * 于是额度用光后仍然每次硬打 API、吃 403、被 catch 吞成一行 warn，
 * 前端看到的 `adapter` 字段还是 `apify_douyin`，用户完全无从判断。
 */
/**
 * 一条采集通道：名字 + 健康状态 + 四个采集入口。
 *
 * 有了这个结构，VideoIntelService 只要排一次序就能决定走哪条通道，
 * 不用在每个 fetch 方法里各写一遍 if 链。
 */
export interface ChannelSpec {
  name: string;
  health: ChannelHealth;
  run: {
    hot: (max: number) => Promise<VideoItem[]>;
    keywords: (kws: string[], max: number) => Promise<VideoItem[]>;
    accounts: (ids: string[], max: number) => Promise<VideoItem[]>;
    url: (url: string) => Promise<VideoItem[]>;
  };
}

export interface ChannelHealth {
  /** 通道是否真的能用。false 时上层应直接走降级，不再发起请求 */
  available: boolean;
  /** 不可用的原因，要能直接展示给用户 */
  reason?: string;
  /** 是否属于「再试也没用」的硬故障（额度耗尽、鉴权失败）；网络抖动不算 */
  fatal?: boolean;
  /** 上次成功的时间，ISO 串 */
  last_ok_at?: string;
}

/**
 * P0 打样适配器：读取调研阶段从目标站抓取的真实 feed 快照作为离线采集源。
 * 数据来自 ai.shunchi.vip 实测响应，字段结构与线上一致，用来跑通「抓取→入库→展示」链路。
 * P2 阶段可用 SelfCollectAdapter / UpstreamApiAdapter 替换。
 */
@Injectable()
export class SeedFixtureAdapter implements CollectorAdapter {
  readonly name = 'seed_fixture';
  private readonly logger = new Logger(SeedFixtureAdapter.name);
  private cache: any = null;

  private load() {
    if (this.cache) return this.cache;
    const seedPath = runtimeConfigString('collect.video_intel_seed_path').trim();
    const file = seedPath
      ? path.resolve(seedPath)
      : path.resolve(__dirname, '../../data/video-intel-seed.json');
    if (!fs.existsSync(file)) {
      this.logger.warn(`种子文件不存在: ${file}`);
      this.cache = { hot_board: [], keyword_groups: {}, accounts_videos: [], keywords: [], accounts: [] };
      return this.cache;
    }
    this.cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    return this.cache;
  }

  private normalize(raw: any, source: VideoSource, extra: Partial<VideoItem> = {}): VideoItem {
    return {
      aweme_id: String(raw.aweme_id),
      source,
      account_id: extra.account_id ?? raw.account_id ?? null,
      account_name: extra.account_name ?? raw.account_name ?? null,
      keyword: extra.keyword ?? raw.keyword ?? null,
      category: extra.category ?? raw.category ?? null,
      url: extra.url ?? raw.url ?? null,
      cover_url: raw.cover_url ?? '',
      video_url: raw.video_url ?? '',
      title: raw.desc ?? raw.title ?? '',
      author: {
        nickname: raw.author?.nickname ?? '',
        unique_id: raw.author?.unique_id ?? '',
        sec_uid: raw.author?.sec_uid ?? '',
        follower_count: raw.author?.follower_count ?? 0,
        avatar_url: raw.author?.avatar_url ?? '',
      },
      stats: {
        plays: raw.stats?.plays ?? 0,
        likes: raw.stats?.likes ?? 0,
        comments: raw.stats?.comments ?? 0,
        shares: raw.stats?.shares ?? 0,
        collects: raw.stats?.collects ?? 0,
      },
      duration: raw.duration ?? null,
      hashtags: Array.isArray(raw.hashtags) ? raw.hashtags : [],
      status: raw.status ?? 'new',
      fetched_at: raw.fetched_at ?? new Date().toISOString(),
    };
  }

  async fetchHotBoard(max: number): Promise<VideoItem[]> {
    return (this.load().hot_board ?? []).slice(0, max).map((r: any) => this.normalize(r, 'hot_board'));
  }

  async fetchByKeywords(kws: string[], max: number): Promise<VideoItem[]> {
    const groups = this.load().keyword_groups ?? {};
    const out: VideoItem[] = [];
    for (const kw of kws) {
      const rows = groups[kw] ?? [];
      for (const r of rows.slice(0, max)) {
        out.push(this.normalize(r, 'keyword', { keyword: kw }));
      }
    }
    return out;
  }

  async fetchByAccounts(ids: string[], max: number): Promise<VideoItem[]> {
    const rows = this.load().accounts_videos ?? [];
    return rows
      .filter((r: any) => ids.length === 0 || ids.includes(String(r.account_id)))
      .slice(0, max)
      .map((r: any) => this.normalize(r, 'account'));
  }

  async fetchByUrl(url: string): Promise<VideoItem> {
    // 离线模式下从一个真实样本派生一条记录，aweme_id 用 url 派生保证唯一
    const sample = (this.load().hot_board ?? [])[0];
    if (!sample) throw new Error('种子文件无可用样本');
    const item = this.normalize(sample, 'url', { url });
    item.aweme_id = `url_${Buffer.from(url).toString('base64url').slice(0, 24)}`;
    item.title = `粘贴链接收录：${url}`;
    return item;
  }

  keywords() {
    return this.load().keywords ?? [];
  }

  accounts() {
    return this.load().accounts ?? [];
  }
}
