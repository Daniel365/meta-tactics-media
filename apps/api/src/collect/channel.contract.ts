/**
 * 统一采集层的契约。
 *
 * 为什么单独一个文件：能力面（supports）是**跨模块**的概念——
 * 选题要热榜、资源要解析下载、对标要账号作品，三者对通道的要求不同。
 * 把这些放进 video-intel 会让 resources 反向依赖它，所以抽到 collect/。
 *
 * 设计要点：
 * - 通道声明「我能干什么」（平台 × 场景），而不是靠上层 if/else 特判
 * - run 的每个方法都可选：不实现即「不支持该场景」，排序时自动跳过
 * - 场景按**语义**命名，不绑定任何供应商的接口路径
 */

export type Platform =
  | 'douyin'
  | 'xiaohongshu'
  | 'wechat_channels'
  | 'wechat_mp'
  | 'wechat' // 微信公众号（catalog 现行键，wechat_mp 为旧键别名）
  | 'bilibili'
  | 'kuaishou'
  | 'weibo'
  | 'zhihu'
  | 'toutiao'
  | 'baijiahao'
  | 'youtube'
  | 'tiktok'
  | 'instagram'
  | 'twitter'
  | 'x' // X（catalog 现行键，twitter 为旧键别名）
  | 'facebook';

/** 采集场景：业务层只需要说「我要什么」，不关心谁去拿 */
export type Scene =
  | 'hot' // 热榜 / 飙升榜
  | 'search' // 关键词搜索作品
  | 'accounts' // 账号作品列表
  | 'url' // 单条链接解析
  | 'comments' // 评论
  | 'profile' // 账号主页信息
  | 'download'; // 去水印下载地址

export interface ChannelHealth {
  available: boolean;
  reason?: string;
  /** true = 重试无用（key 无效/额度耗尽），false = 暂时性（限流） */
  fatal?: boolean;
  last_ok_at?: string;
}

/** 一条通道能覆盖的范围 */
export interface ChannelCapability {
  platform: Platform;
  scenes: Scene[];
}

/**
 * 通道契约。
 *
 * run 里只实现**自己真能做**的场景，其余留空。
 * 上层（CollectHub）按 supports 过滤后调用，不存在「实现了但返回空」的假通道。
 */
export interface CollectChannel {
  name: string;
  /** 能力面：CollectHub 据此判断这条通道能不能接这个活 */
  supports: ChannelCapability[];
  /** 单次调用成本（元）。0 / 缺省 = 免费，预算守卫据此决定要不要放行 */
  costPerCall?: number;
  health(): ChannelHealth;
  run: Partial<{
    hot: (p: Platform, max: number) => Promise<any[]>;
    search: (p: Platform, kw: string[], max: number) => Promise<any[]>;
    accounts: (p: Platform, ids: string[], max: number) => Promise<any[]>;
    url: (url: string) => Promise<any[]>;
    comments: (p: Platform, id: string) => Promise<any[]>;
    profile: (p: Platform, id: string) => Promise<any>;
    download: (url: string) => Promise<any>;
  }>;
}

/** 这条通道能不能接这个活 */
export function canRun(ch: CollectChannel, platform: Platform, scene: Scene): boolean {
  if (typeof ch.run[scene as keyof CollectChannel['run']] !== 'function') return false;
  return ch.supports.some((s) => s.platform === platform && s.scenes.includes(scene));
}
