/**
 * 平台 / 比例统一目录（需求 3/5 的前端单一来源）。
 *
 * 契约来源：
 * - docs/IMPLEMENTATION_SPEC.md「共享契约」+「需求 3/5」
 * - docs/research/UNIFIED_PLATFORM_RATIO_RESEARCH.md §4.1 / §4.2 / §5
 *
 * 设计约束：
 * - `wechat` = 微信公众号，`wechat_channels` = 视频号，两者彻底分开；
 * - `xhs` 等旧值只在 aliases 中保留，统一归一到 `xiaohongshu`；
 * - `saved` 是虚拟筛选项（kind='virtual'），不进平台主选择列表；
 * - 未知平台归一到 `other`，未知比例归一到 `9:16`（与 spec 一致）；
 * - 后端 apps/api/src/common/catalog/catalog.ts 保持同样的 key 契约，双端不互相 import。
 */

export type PlatformKey =
  | 'douyin'
  | 'xiaohongshu'
  | 'wechat'
  | 'wechat_channels'
  | 'bilibili'
  | 'kuaishou'
  | 'weibo'
  | 'zhihu'
  | 'x'
  | 'youtube'
  | 'toutiao'
  | 'xigua'
  | 'tencent_video'
  | 'baijiahao'
  | 'qiehao'
  | 'sohu'
  | 'wangyi'
  | 'douban'
  | 'tieba'
  | 'juejin'
  | 'csdn'
  | 'jianshu'
  | 'xiaoyuzhou'
  | 'moments'
  | 'qqzone'
  | 'weishi'
  | 'meipai'
  | 'baidu'
  | 'wechat_search'
  | 'tiktok'
  | 'instagram'
  | 'facebook'
  | 'linkedin'
  | 'threads'
  | 'pinterest'
  | 'telegram'
  | 'medium'
  | 'substack'
  | 'reddit'
  | 'quora'
  | 'tumblr'
  | 'other'
  | 'saved';

/** spec 共享契约的方向分类；'virtual' 用于 saved 这类不进主表的筛选项 */
export type PlatformKind = 'feed' | 'video' | 'article' | 'virtual';

/** 调研 §5 的业务面，platformsFor() 据此过滤 */
export type PlatformSurface =
  | 'sources'
  | 'library'
  | 'compliance'
  | 'repurpose'
  | 'review'
  | 'agentic'
  | 'rules'
  | 'publish';

export interface PlatformDef {
  /** 全局唯一稳定 key；存量数据 key 保持不变 */
  key: PlatformKey;
  /** 默认中文短名，用于 chip / tab / 报告 */
  label: string;
  /** 完整名称（微信公众号 vs 公众号等场景） */
  shortLabel: string;
  /** 中文/英文别名，NL 归一唯一来源 */
  aliases: readonly string[];
  /** 语义分类；'virtual' 不进主选择列表 */
  kind: PlatformKind;
  /** 展示顺序，越小越靠前 */
  order: number;
  /** 品牌主色（hex） */
  color?: string;
  /** 出现在哪些业务面 */
  surfaces?: readonly PlatformSurface[];
  /** 是否可作为发布/复盘账号目标 */
  supportPublish?: boolean;
  /** 是否参与违禁词平台差异化规则 */
  supportCompliance?: boolean;
}

/**
 * 顺序严格按 spec 共享契约注释：抖音、小红书、视频号、公众号、B站、快手、微博、知乎、X、YouTube、其他、稍后看。
 * 注意 wechat_channels（视频号）排在 wechat（公众号）之前。
 */
export const PLATFORMS: readonly PlatformDef[] = [
  {
    key: 'douyin',
    label: '抖音',
    shortLabel: '抖音',
    aliases: ['抖音', 'dy', 'douyin'],
    kind: 'video',
    order: 1,
    color: '#111827',
    surfaces: ['sources', 'library', 'compliance', 'repurpose', 'review', 'agentic', 'rules', 'publish'],
    supportPublish: true,
    supportCompliance: true,
  },
  {
    key: 'xiaohongshu',
    label: '小红书',
    shortLabel: '小红书',
    aliases: ['小红书', 'redbook', 'xhs', '红书', 'xiaohongshu'],
    kind: 'feed',
    order: 2,
    color: '#be123c',
    surfaces: ['sources', 'library', 'compliance', 'repurpose', 'review', 'agentic', 'rules', 'publish'],
    supportPublish: true,
    supportCompliance: true,
  },
  {
    key: 'wechat_channels',
    label: '视频号',
    shortLabel: '视频号',
    aliases: ['视频号', '微信视频号', 'channels', 'wechat_channels'],
    kind: 'video',
    order: 3,
    color: '#07c160',
    surfaces: ['sources', 'library', 'compliance', 'repurpose', 'review', 'agentic', 'rules', 'publish'],
    supportPublish: true,
    supportCompliance: true,
  },
  {
    key: 'wechat',
    label: '公众号',
    shortLabel: '公众号',
    aliases: ['公众号', '微信', '微信公众号', 'weixin', 'mp.weixin', 'wechat'],
    kind: 'article',
    order: 4,
    color: '#065f46',
    surfaces: ['sources', 'library', 'repurpose', 'agentic', 'rules', 'publish'],
    supportPublish: true,
    supportCompliance: false,
  },
  {
    key: 'bilibili',
    label: 'B站',
    shortLabel: 'B站',
    aliases: ['B站', 'b站', '哔哩哔哩', 'bilibili', 'b23'],
    kind: 'video',
    order: 5,
    color: '#00a1d6',
    surfaces: ['sources', 'library', 'compliance', 'repurpose', 'review', 'agentic', 'rules', 'publish'],
    supportPublish: true,
    supportCompliance: true,
  },
  {
    key: 'kuaishou',
    label: '快手',
    shortLabel: '快手',
    aliases: ['快手', 'kuaishou', 'ks'],
    kind: 'video',
    order: 6,
    color: '#ff4906',
    surfaces: ['sources', 'library', 'compliance', 'repurpose', 'review', 'agentic', 'rules', 'publish'],
    supportPublish: true,
    supportCompliance: true,
  },
  {
    key: 'weibo',
    label: '微博',
    shortLabel: '微博',
    aliases: ['微博', 'weibo'],
    kind: 'feed',
    order: 7,
    color: '#e6162d',
    surfaces: ['sources', 'library', 'compliance', 'repurpose', 'review', 'agentic', 'rules', 'publish'],
    supportPublish: true,
    supportCompliance: true,
  },
  {
    key: 'zhihu',
    label: '知乎',
    shortLabel: '知乎',
    aliases: ['知乎', 'zhihu'],
    kind: 'article',
    order: 8,
    color: '#0066ff',
    surfaces: ['sources', 'library', 'compliance', 'repurpose', 'review', 'agentic', 'rules', 'publish'],
    supportPublish: true,
    supportCompliance: true,
  },
  {
    key: 'x',
    label: 'X',
    shortLabel: 'X',
    aliases: ['X', 'x', '推特', 'twitter', 'x.com'],
    kind: 'feed',
    order: 9,
    color: '#0f172a',
    surfaces: ['sources', 'library', 'repurpose', 'agentic', 'rules'],
    supportPublish: false,
  },
  {
    key: 'youtube',
    label: 'YouTube',
    shortLabel: 'YT',
    aliases: ['YouTube', 'youtube', 'yt', '油管'],
    kind: 'video',
    order: 10,
    color: '#7f1d1d',
    surfaces: ['sources', 'library', 'repurpose', 'agentic', 'rules'],
    supportPublish: false,
  },
  {
    key: 'toutiao',
    label: '今日头条',
    shortLabel: '头条',
    aliases: ['今日头条', '头条', 'toutiao'],
    kind: 'article',
    order: 13,
    color: '#f04142',
    surfaces: ['rules', 'repurpose', 'sources', 'agentic'],
    supportPublish: false,
  },
  {
    key: 'xigua',
    label: '西瓜视频',
    shortLabel: '西瓜',
    aliases: ['西瓜视频', '西瓜', 'xigua'],
    kind: 'video',
    order: 14,
    color: '#ff5e00',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'tencent_video',
    label: '腾讯视频',
    shortLabel: '腾讯',
    aliases: ['腾讯视频', '腾讯视频号', 'tencent video', 'qq视频'],
    kind: 'video',
    order: 15,
    color: '#00a0e9',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'baijiahao',
    label: '百家号',
    shortLabel: '百家号',
    aliases: ['百家号', '百度百家号', 'baijiahao'],
    kind: 'article',
    order: 16,
    color: '#4e6ef2',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'qiehao',
    label: '企鹅号',
    shortLabel: '企鹅号',
    aliases: ['企鹅号', '腾讯企鹅号', 'qiehao'],
    kind: 'article',
    order: 17,
    color: '#12b7f5',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'sohu',
    label: '搜狐号',
    shortLabel: '搜狐',
    aliases: ['搜狐号', '搜狐', 'sohu'],
    kind: 'article',
    order: 18,
    color: '#ff6600',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'wangyi',
    label: '网易号',
    shortLabel: '网易',
    aliases: ['网易号', '网易', 'wangyi', '163'],
    kind: 'article',
    order: 19,
    color: '#e60012',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'douban',
    label: '豆瓣',
    shortLabel: '豆瓣',
    aliases: ['豆瓣', 'douban'],
    kind: 'feed',
    order: 20,
    color: '#42bd56',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'tieba',
    label: '百度贴吧',
    shortLabel: '贴吧',
    aliases: ['百度贴吧', '贴吧', 'tieba'],
    kind: 'feed',
    order: 21,
    color: '#4e6ef2',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'juejin',
    label: '掘金',
    shortLabel: '掘金',
    aliases: ['掘金', 'juejin'],
    kind: 'article',
    order: 22,
    color: '#1e80ff',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'csdn',
    label: 'CSDN',
    shortLabel: 'CSDN',
    aliases: ['CSDN', 'csdn'],
    kind: 'article',
    order: 23,
    color: '#fc5531',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'jianshu',
    label: '简书',
    shortLabel: '简书',
    aliases: ['简书', 'jianshu'],
    kind: 'article',
    order: 24,
    color: '#ea6f5a',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'xiaoyuzhou',
    label: '小宇宙',
    shortLabel: '小宇宙',
    aliases: ['小宇宙', '小宇宙播客', 'xiaoyuzhou', 'podcast', '播客'],
    kind: 'video',
    order: 25,
    color: '#f7ba2a',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'moments',
    label: '微信朋友圈',
    shortLabel: '朋友圈',
    aliases: ['朋友圈', '微信朋友圈', 'moments'],
    kind: 'feed',
    order: 26,
    color: '#07c160',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'qqzone',
    label: 'QQ空间',
    shortLabel: 'QQ空间',
    aliases: ['QQ空间', 'qq空间', 'qqzone', 'qzone'],
    kind: 'feed',
    order: 27,
    color: '#12b7f5',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'weishi',
    label: '微视',
    shortLabel: '微视',
    aliases: ['微视', 'weishi'],
    kind: 'video',
    order: 28,
    color: '#ff6600',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'meipai',
    label: '美拍',
    shortLabel: '美拍',
    aliases: ['美拍', 'meipai'],
    kind: 'video',
    order: 29,
    color: '#ff4b8b',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'baidu',
    label: '百度知道',
    shortLabel: '知道',
    aliases: ['百度知道', '知道', 'baidu zhidao'],
    kind: 'feed',
    order: 30,
    color: '#4e6ef2',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'wechat_search',
    label: '微信搜一搜',
    shortLabel: '搜一搜',
    aliases: ['微信搜一搜', '搜一搜', 'wechat search'],
    kind: 'feed',
    order: 31,
    color: '#07c160',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'tiktok',
    label: 'TikTok',
    shortLabel: 'TT',
    aliases: ['TikTok', 'tiktok', '海外抖音', '国际抖音'],
    kind: 'video',
    order: 40,
    color: '#fe2c55',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'instagram',
    label: 'Instagram',
    shortLabel: 'IG',
    aliases: ['Instagram', 'instagram', 'ig', 'ins'],
    kind: 'feed',
    order: 41,
    color: '#e1306c',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'facebook',
    label: 'Facebook',
    shortLabel: 'FB',
    aliases: ['Facebook', 'facebook', 'fb', '脸书'],
    kind: 'feed',
    order: 42,
    color: '#1877f2',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'linkedin',
    label: 'LinkedIn',
    shortLabel: '领英',
    aliases: ['LinkedIn', 'linkedin', '领英'],
    kind: 'article',
    order: 43,
    color: '#0a66c2',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'threads',
    label: 'Threads',
    shortLabel: 'Threads',
    aliases: ['Threads', 'threads'],
    kind: 'feed',
    order: 44,
    color: '#000000',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'pinterest',
    label: 'Pinterest',
    shortLabel: 'Pinterest',
    aliases: ['Pinterest', 'pinterest', 'pin'],
    kind: 'feed',
    order: 45,
    color: '#e60023',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'telegram',
    label: 'Telegram',
    shortLabel: 'Telegram',
    aliases: ['Telegram', 'telegram', '电报'],
    kind: 'feed',
    order: 46,
    color: '#229ed9',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'medium',
    label: 'Medium',
    shortLabel: 'Medium',
    aliases: ['Medium', 'medium'],
    kind: 'article',
    order: 47,
    color: '#000000',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'substack',
    label: 'Substack',
    shortLabel: 'Substack',
    aliases: ['Substack', 'substack', 'newsletter'],
    kind: 'article',
    order: 48,
    color: '#ff6719',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'reddit',
    label: 'Reddit',
    shortLabel: 'Reddit',
    aliases: ['Reddit', 'reddit'],
    kind: 'feed',
    order: 49,
    color: '#ff4500',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'quora',
    label: 'Quora',
    shortLabel: 'Quora',
    aliases: ['Quora', 'quora'],
    kind: 'article',
    order: 50,
    color: '#b92b27',
    surfaces: ['rules', 'repurpose', 'sources'],
    supportPublish: false,
  },
  {
    key: 'tumblr',
    label: 'Tumblr',
    shortLabel: 'Tumblr',
    aliases: ['Tumblr', 'tumblr'],
    kind: 'feed',
    order: 51,
    color: '#35465c',
    surfaces: ['rules', 'repurpose'],
    supportPublish: false,
  },
  {
    key: 'other',
    label: '其他来源',
    shortLabel: '其他',
    aliases: ['其他', '其他来源', 'unknown', 'other'],
    kind: 'feed',
    order: 11,
    color: '#312e81',
    surfaces: ['sources', 'library', 'compliance', 'repurpose', 'review', 'agentic', 'rules', 'publish'],
  },
  {
    key: 'saved',
    label: '我的收藏',
    shortLabel: '收藏',
    aliases: ['收藏', 'saved', '稍后看'],
    kind: 'virtual',
    order: 12,
    surfaces: ['sources', 'agentic'],
  },
];

/** 与 PLATFORMS 数组顺序一致的字面量联合，供需要精确类型的消费方使用 */
export const PLATFORM_KEYS = [
  'douyin',
  'xiaohongshu',
  'wechat_channels',
  'wechat',
  'bilibili',
  'kuaishou',
  'weibo',
  'zhihu',
  'x',
  'youtube',
  'toutiao',
  'xigua',
  'tencent_video',
  'baijiahao',
  'qiehao',
  'sohu',
  'wangyi',
  'douban',
  'tieba',
  'juejin',
  'csdn',
  'jianshu',
  'xiaoyuzhou',
  'moments',
  'qqzone',
  'weishi',
  'meipai',
  'baidu',
  'wechat_search',
  'tiktok',
  'instagram',
  'facebook',
  'linkedin',
  'threads',
  'pinterest',
  'telegram',
  'medium',
  'substack',
  'reddit',
  'quora',
  'tumblr',
  'other',
  'saved',
] as const satisfies readonly PlatformKey[];

/**
 * 参与违禁词平台差异化规则的 7 个 key（与后端 compliance 契约一致）。
 * 后端 compliance.rules.ts 直接消费此常量，保证两端 key 集合与顺序完全相同。
 */
export const COMPLIANCE_PLATFORM_KEYS = [
  'douyin',
  'xiaohongshu',
  'wechat_channels',
  'bilibili',
  'kuaishou',
  'weibo',
  'zhihu',
] as const satisfies readonly PlatformKey[];
export type CompliancePlatformKey = (typeof COMPLIANCE_PLATFORM_KEYS)[number];

/** 不进平台主表的虚拟筛选项（调研 §6.1 第 3 条） */
export const VIRTUAL_FILTERS: readonly PlatformDef[] = PLATFORMS.filter((p) => p.kind === 'virtual');

export const PLATFORM_LABELS = Object.freeze(
  Object.fromEntries(PLATFORMS.map((p) => [p.key, p.label])) as Record<PlatformKey, string>,
);

const PLATFORM_ALIAS_INDEX = new Map<string, PlatformKey>();
for (const p of PLATFORMS) {
  for (const candidate of [p.key, p.label, p.shortLabel, ...p.aliases]) {
    const v = String(candidate ?? '').trim().toLowerCase();
    if (v && !PLATFORM_ALIAS_INDEX.has(v)) PLATFORM_ALIAS_INDEX.set(v, p.key);
  }
}

/** 唯一别名归一入口：别名 → key，未知 → 'other' */
export function normalizePlatform(input: string): PlatformKey {
  const v = String(input ?? '').trim().toLowerCase();
  return PLATFORM_ALIAS_INDEX.get(v) ?? 'other';
}

export function platformLabel(key: string): string {
  return PLATFORM_LABELS[key as PlatformKey] ?? key;
}

/** 调研 §6.1：按业务面过滤，virtual 项自动排除 */
export function platformsFor(surface: PlatformSurface): PlatformDef[] {
  return PLATFORMS.filter((p) => p.kind !== 'virtual' && !!p.surfaces?.includes(surface));
}

/* ---------------------------------- 比例 ---------------------------------- */

/** spec 共享契约的方向分类 */
export type RatioCategory = 'vertical' | 'square' | 'horizontal';
/** 调研 §4.2 / §5 的用途分类，供 cover / production / repurpose 选择器过滤 */
export type RatioUsage = 'video' | 'cover' | 'graphic' | 'header';
/** 即梦图片 / 视频生成端来源（调研 §4） */
export type RatioGenerator = 'jimeng-image' | 'jimeng-video' | 'capcut';
/** 数据来源与可信度（调研 §4 + 即梦截图口径） */
export type RatioEvidence = 'official-jimeng' | 'official-api' | 'platform-community' | 'legacy' | 'jimeng-ui-screenshot';

/** 即梦官方口径的 11 个稳定 key，顺序即 sortOrder */
export type RatioKey =
  | '9:16'
  | '2:3'
  | '3:4'
  | '4:5'
  | '1:1'
  | '4:3'
  | '3:2'
  | '16:9'
  | '21:9'
  | '9:21'
  | '2.35:1';

/**
 * 逐字段对齐 docs/research/JIMENG_UNIFIED_CONFIG_RESEARCH.md §3.1 的 RatioDef。
 * 额外保留 width/height（与 pixel 同值）：cover.vue 的 ratioPixels() 仍读这两个字段。
 */
export interface RatioDef {
  /** 稳定 key，格式 `w:h`；API / 数据库只存这个 */
  key: RatioKey;
  /** 中文展示名（即梦口径优先） */
  label: string;
  /** 英文 / 内部别名（单值） */
  alias: string;
  /** 比例值 = width / height */
  ratio: number;
  /** 生成端对齐像素（即梦 API 口径，16 倍数对齐） */
  pixel: { width: number; height: number };
  /** 展示端常用像素（平台上传口径） */
  displayPixel: { width: number; height: number };
  /** 兼容旧消费者：与 pixel.width 同值 */
  width: number;
  /** 兼容旧消费者：与 pixel.height 同值 */
  height: number;
  category: RatioCategory;
  /** 生成端来源：即梦图片 / 视频原生支持 */
  generators: readonly RatioGenerator[];
  /** 分发 / 展示平台归属（jimeng 由 generators 表达，不污染 12 key 平台契约） */
  platforms: readonly PlatformKey[];
  usage: readonly RatioUsage[];
  /** 展示排序（竖版 → 方图 → 横版 → 超宽） */
  sortOrder: number;
  /** 仅兼容旧数据，不出现在新选择器 */
  legacy?: boolean;
  /** 数据来源与可信度 */
  evidence: RatioEvidence;
}

/** 即梦图片 + 视频合并去重 + 9:21 超长竖版 + 公众号头图 legacy，共 11 项，按 sortOrder 排列 */
export const RATIOS: readonly RatioDef[] = [
  {
    key: '9:16',
    label: '9:16 手机竖版 / 竖屏短视频',
    alias: 'portrait',
    ratio: 9 / 16,
    pixel: { width: 1088, height: 1920 },
    displayPixel: { width: 1080, height: 1920 },
    width: 1088,
    height: 1920,
    category: 'vertical',
    generators: ['jimeng-image', 'jimeng-video'],
    platforms: ['douyin', 'kuaishou', 'wechat_channels', 'xiaohongshu'],
    usage: ['video', 'cover', 'graphic'],
    sortOrder: 10,
    evidence: 'official-api',
  },
  {
    key: '2:3',
    label: '2:3 竖版长图',
    alias: 'tall',
    ratio: 2 / 3,
    pixel: { width: 1080, height: 1620 },
    displayPixel: { width: 1080, height: 1620 },
    width: 1080,
    height: 1620,
    category: 'vertical',
    generators: ['jimeng-image'],
    platforms: [],
    usage: ['graphic'],
    sortOrder: 20,
    evidence: 'official-jimeng',
  },
  {
    key: '3:4',
    label: '3:4 常规海报 / 竖版图文',
    alias: 'poster',
    ratio: 3 / 4,
    pixel: { width: 1248, height: 1664 },
    displayPixel: { width: 1080, height: 1440 },
    width: 1248,
    height: 1664,
    category: 'vertical',
    generators: ['jimeng-image', 'jimeng-video'],
    platforms: ['xiaohongshu', 'douyin', 'wechat_channels'],
    usage: ['video', 'cover', 'graphic'],
    sortOrder: 30,
    evidence: 'official-jimeng',
  },
  {
    // 小红书社区画幅；非截图图片生成比例，不进 jimeng-image 枚举
    key: '4:5',
    label: '4:5 社媒竖图',
    alias: 'social-portrait',
    ratio: 4 / 5,
    pixel: { width: 1080, height: 1350 },
    displayPixel: { width: 1080, height: 1350 },
    width: 1080,
    height: 1350,
    category: 'vertical',
    generators: [],
    platforms: ['xiaohongshu', 'weibo'],
    usage: ['graphic', 'cover'],
    sortOrder: 40,
    evidence: 'platform-community',
  },
  {
    key: '1:1',
    label: '1:1 方图 / 方形商品主图',
    alias: 'square',
    ratio: 1,
    pixel: { width: 1440, height: 1440 },
    displayPixel: { width: 1080, height: 1080 },
    width: 1440,
    height: 1440,
    category: 'square',
    generators: ['jimeng-image', 'jimeng-video'],
    platforms: ['xiaohongshu', 'weibo', 'wechat'],
    usage: ['video', 'cover', 'graphic', 'header'],
    sortOrder: 50,
    evidence: 'official-api',
  },
  {
    key: '4:3',
    label: '4:3 横版场景 / 常规横图',
    alias: 'landscape',
    ratio: 4 / 3,
    pixel: { width: 1664, height: 1248 },
    displayPixel: { width: 1440, height: 1080 },
    width: 1664,
    height: 1248,
    category: 'horizontal',
    generators: ['jimeng-image', 'jimeng-video'],
    platforms: ['bilibili', 'xiaohongshu', 'weibo', 'wechat', 'wechat_channels'],
    usage: ['video', 'cover', 'graphic', 'header'],
    sortOrder: 60,
    evidence: 'official-api',
  },
  {
    key: '3:2',
    label: '3:2 横版长图',
    alias: 'wide-image',
    ratio: 3 / 2,
    pixel: { width: 1440, height: 960 },
    displayPixel: { width: 1440, height: 960 },
    width: 1440,
    height: 960,
    category: 'horizontal',
    generators: ['jimeng-image'],
    platforms: [],
    usage: ['graphic'],
    sortOrder: 70,
    evidence: 'official-jimeng',
  },
  {
    key: '16:9',
    label: '16:9 横屏 / 横构图宽屏',
    alias: 'widescreen',
    ratio: 16 / 9,
    pixel: { width: 1920, height: 1088 },
    displayPixel: { width: 1920, height: 1080 },
    width: 1920,
    height: 1088,
    category: 'horizontal',
    generators: ['jimeng-image', 'jimeng-video'],
    platforms: ['bilibili', 'weibo', 'zhihu', 'wechat', 'douyin'],
    usage: ['video', 'cover', 'graphic', 'header'],
    sortOrder: 80,
    evidence: 'official-api',
  },
  {
    key: '21:9',
    label: '21:9 超宽幅 / 电影宽屏',
    alias: 'cinema',
    ratio: 21 / 9,
    pixel: { width: 2176, height: 928 },
    displayPixel: { width: 2560, height: 1080 },
    width: 2176,
    height: 928,
    category: 'horizontal',
    generators: ['jimeng-image', 'jimeng-video'],
    platforms: [],
    usage: ['video', 'graphic', 'cover', 'header'],
    sortOrder: 90,
    evidence: 'official-api',
  },
  {
    key: '9:21',
    label: '9:21 超长竖版',
    alias: 'ultra-tall',
    ratio: 9 / 21,
    pixel: { width: 864, height: 2016 },
    displayPixel: { width: 1080, height: 2520 },
    width: 864,
    height: 2016,
    category: 'vertical',
    generators: ['jimeng-image'],
    platforms: [],
    usage: ['graphic'],
    sortOrder: 95,
    evidence: 'jimeng-ui-screenshot',
  },
  {
    key: '2.35:1',
    label: '2.35:1 公众号头图宽幅（兼容）',
    alias: 'wechat-header',
    ratio: 2.35,
    pixel: { width: 900, height: 383 },
    displayPixel: { width: 900, height: 383 },
    width: 900,
    height: 383,
    category: 'horizontal',
    generators: [],
    platforms: ['wechat'],
    usage: ['header'],
    sortOrder: 100,
    legacy: true,
    evidence: 'legacy',
  },
];

/** 从目录派生、按 sortOrder 排列（RATIOS 已按 sortOrder 升序书写） */
export const RATIO_KEYS = RATIOS.map((r) => r.key) as RatioKey[];
export const DEFAULT_RATIO: RatioKey = '9:16';

const bySortOrder = (a: RatioDef, b: RatioDef) => a.sortOrder - b.sortOrder;

/** 按用途过滤（video / cover / graphic / header），legacy 项自动排除 */
export function ratiosFor(usage: RatioUsage): RatioDef[] {
  return RATIOS.filter((r) => r.usage.includes(usage) && !r.legacy).sort(bySortOrder);
}

/** 生成端过滤（jimeng-image / jimeng-video / capcut），给生成工具枚举用 */
export function ratiosForGenerator(g: string): RatioDef[] {
  return RATIOS.filter((r) => r.generators.includes(g as RatioGenerator)).sort(bySortOrder);
}

/** 封面默认比例：与 SCENE_CONFIG.cover.defaults 一致的 3:4（默认出图模型支持；4:5 不在即梦生图枚举内） */
export const DEFAULT_COVER_RATIO: RatioKey = '3:4';

export function ratioOptions(usage: RatioUsage): Array<{ key: string; label: string }> {
  return ratiosFor(usage).map((r) => ({ key: r.key, label: r.label }));
}

export function ratioLabel(key: string): string {
  return RATIOS.find((r) => r.key === key)?.label ?? key;
}

/** Tailwind aspect class 的唯一生成处，像素口径取生成端 pixel */
export function aspectClass(key: string): string {
  const r = RATIOS.find((x) => x.key === key);
  return r ? `aspect-[${r.pixel.width}/${r.pixel.height}]` : 'aspect-video';
}

/**
 * 别名索引：key / label / alias / 数字写法（2-3、2_3、2x3、2×3…）+ 中文场景名。
 * 注册顺序：RATIOS 派生项先入，随后语义别名表覆盖，保证旧别名（landscape→16:9）不失效，
 * wide/cinema 按即梦口径改指 21:9。
 */
const RATIO_ALIAS_INDEX = new Map<string, RatioKey>();
for (const r of RATIOS) {
  const [w, h] = r.key.split(':');
  const candidates = [
    r.key,
    r.label,
    r.alias,
    r.key.replace(':', '-'),
    r.key.replace(':', '_'),
    `${w}x${h}`,
    `${w}×${h}`,
    ...(h === '1' ? [w] : []),
  ];
  for (const candidate of candidates) {
    const v = String(candidate ?? '').trim().toLowerCase();
    if (v && !RATIO_ALIAS_INDEX.has(v)) RATIO_ALIAS_INDEX.set(v, r.key);
  }
}
for (const [alias, key] of [
  // 旧别名：保持历史行为
  ['square', '1:1'],
  ['portrait', '9:16'],
  ['landscape', '16:9'],
  ['9:16 竖版', '9:16'],
  ['3:4 竖版', '3:4'],
  ['4:5 竖版', '4:5'],
  ['1:1 方形', '1:1'],
  ['16:9 横版', '16:9'],
  ['4:3 横版（兼容）', '4:3'],
  ['2.35:1 宽幅', '2.35:1'],
  // 即梦口径修订：wide / cinema → 21:9
  ['wide', '21:9'],
  ['cinema', '21:9'],
  ['ultrawide', '21:9'],
  // 新增 key 的中文 / 英文别名
  ['tall', '2:3'],
  ['竖版长图', '2:3'],
  ['长图竖版', '2:3'],
  ['poster', '3:4'],
  ['常规海报', '3:4'],
  ['竖版图文', '3:4'],
  ['social-portrait', '4:5'],
  ['社媒竖图', '4:5'],
  ['方图', '1:1'],
  ['横版场景', '4:3'],
  ['常规横图', '4:3'],
  ['wide-image', '3:2'],
  ['横版长图', '3:2'],
  ['长图横版', '3:2'],
  ['widescreen', '16:9'],
  ['横屏', '16:9'],
  ['宽屏', '16:9'],
  ['超宽幅', '21:9'],
  ['电影宽屏', '21:9'],
  // 9:21 超长竖版别名
  ['9：21', '9:21'],
  ['9/21', '9:21'],
  ['超长竖版', '9:21'],
  ['长竖图', '9:21'],
  ['9x21', '9:21'],
  ['wechat-header', '2.35:1'],
  ['公众号头图', '2.35:1'],
] as const) {
  RATIO_ALIAS_INDEX.set(alias, key);
}

/** 别名归一：未知回退 DEFAULT_RATIO（9:16） */
export function normalizeRatio(input: string): RatioKey {
  const v = String(input ?? '').trim().toLowerCase();
  return RATIO_ALIAS_INDEX.get(v) ?? DEFAULT_RATIO;
}

/**
 * 展示裁切映射（替代旧 LEGACY_COVER_RATIO_MAP）：
 * 同一生成比例在不同分发平台落到不同封面展示比例；对齐即梦「3:4 母版 → 1:1 / 9:16 多尺寸适配」工作流。
 */
export const COVER_DISPLAY_RATIO: Record<PlatformKey, Partial<Record<RatioKey, RatioKey>>> = {
  douyin: { '9:16': '3:4', '16:9': '3:4' },
  xiaohongshu: { '9:16': '3:4', '16:9': '3:4' },
  wechat_channels: { '9:16': '3:4', '1:1': '3:4', '16:9': '4:3' },
  bilibili: { '16:9': '4:3', '21:9': '16:9' },
  wechat: {},
  kuaishou: {},
  weibo: {},
  zhihu: {},
  x: {},
  youtube: {},
  toutiao: {},
  xigua: {},
  tencent_video: {},
  baijiahao: {},
  qiehao: {},
  sohu: {},
  wangyi: {},
  douban: {},
  tieba: {},
  juejin: {},
  csdn: {},
  jianshu: {},
  xiaoyuzhou: {},
  moments: {},
  qqzone: {},
  weishi: {},
  meipai: {},
  baidu: {},
  wechat_search: {},
  tiktok: {},
  instagram: {},
  facebook: {},
  linkedin: {},
  threads: {},
  pinterest: {},
  telegram: {},
  medium: {},
  substack: {},
  reddit: {},
  quora: {},
  tumblr: {},
  other: {},
  saved: {},
};

/** 兼容旧 import：语义指向新的平台×比例二维表 */
export const LEGACY_COVER_RATIO_MAP = COVER_DISPLAY_RATIO;

/* ---------------------------------- 清晰度 ---------------------------------- */

/** 清晰度适用的使用面（与 RatioUsage 对齐，但只保留生成侧三面） */
export type ResolutionUsage = 'video' | 'image' | 'cover';
export type VideoResolutionKey = 'auto' | '480p' | '720p' | '1080p';
export type ImageResolutionKey = 'auto' | '1.5k' | '2k' | '3k';
export type ResolutionKey = VideoResolutionKey | ImageResolutionKey;
export type ResolutionEvidence =
  | 'jimeng-ui-screenshot'
  | 'official-seedance-2-5'
  | 'official-las-seedream'
  | 'third-party'
  | 'derived';

export interface ResolutionDef {
  key: ResolutionKey;
  /** 中文短标签，直接做 UI chip：智能 / 480P / 720P / 1080P / 1.5K / 2K / 3K */
  label: string;
  /** 适用维度；一个 key 只归属一类媒体，避免 480p 出现在图片端 */
  media: 'video' | 'image';
  /** 使用场景开放面：video 档进成片/封面，图片档进图卡/封面 */
  usage: readonly ResolutionUsage[];
  /** 长边像素下限（K 档/视频档的展示口径）；auto 为 null（由服务端按比例智能选） */
  pixelHint: number | null;
  /** 视频档：p 数字（480/720/1080）；图片档：K 数字（1.5/2/3）；auto 为 null */
  numeric: number | null;
  note?: string;
  /** 默认档位（每 media 恰有一个 true） */
  default?: boolean;
  /** 排序；video 组 10-19，image 组 20-29 */
  sortOrder: number;
  evidence: ResolutionEvidence;
}

export const RESOLUTIONS: readonly ResolutionDef[] = [
  // ── 视频清晰度（截图 1） ──
  { key: 'auto', label: '智能', media: 'video', usage: ['video', 'cover'],
    pixelHint: null, numeric: null, note: '由服务端按比例与平台选档；官方未定义具体策略',
    default: true, sortOrder: 10, evidence: 'jimeng-ui-screenshot' },
  { key: '480p', label: '480P', media: 'video', usage: ['video', 'cover'],
    pixelHint: 480, numeric: 480, note: 'Seedance 2.5 官方手册输出分辨率 480p/720p',
    sortOrder: 11, evidence: 'official-seedance-2-5' },
  { key: '720p', label: '720P', media: 'video', usage: ['video', 'cover'],
    pixelHint: 720, numeric: 720, note: 'Seedance 2.5 官方手册输出分辨率 480p/720p',
    sortOrder: 12, evidence: 'official-seedance-2-5' },
  { key: '1080p', label: '1080P', media: 'video', usage: ['video', 'cover'],
    pixelHint: 1080, numeric: 1080, note: '截图 1 面板有；公开文档未见输出口径，以截图为准',
    sortOrder: 13, evidence: 'jimeng-ui-screenshot' },

  // ── 图片清晰度（截图 2） ──
  { key: 'auto', label: '智能', media: 'image', usage: ['image', 'cover'],
    pixelHint: null, numeric: null, note: '由服务端按比例/平台选档',
    default: true, sortOrder: 20, evidence: 'jimeng-ui-screenshot' },
  { key: '1.5k', label: '1.5K', media: 'image', usage: ['image', 'cover'],
    pixelHint: 1536, numeric: 1.5, note: '截图 2 面板有；官方 LAS 5.0-lite 表仅列 2K/3K，1.5K 支持面以截图为准',
    sortOrder: 21, evidence: 'jimeng-ui-screenshot' },
  { key: '2k', label: '2K', media: 'image', usage: ['image', 'cover'],
    pixelHint: 2048, numeric: 2, note: '火山 LAS: Seedream 5.0-lite 支持 2K，默认 2048x2048',
    sortOrder: 22, evidence: 'official-las-seedream' },
  { key: '3k', label: '3K', media: 'image', usage: ['image', 'cover'],
    pixelHint: 3072, numeric: 3, note: '火山 LAS: Seedream 5.0-lite 支持 2K、3K；截图 2 有 3K',
    sortOrder: 23, evidence: 'official-las-seedream' },
] as const satisfies readonly ResolutionDef[];

export function resolutionLabel(key: string, media?: 'video' | 'image'): string {
  const hit = RESOLUTIONS.find((r) => r.key === key && (!media || r.media === media));
  return hit?.label ?? key;
}

/* ---------------------------------- 模型 ---------------------------------- */

// 'text' = 本地引擎等文本模型：不是视频/生图模型，但可被任意生成场景选用（成片/封面/图卡）
export type ModelUsage = 'video' | 'image' | 'text';
export type ModelTier = 'flash' | 'standard' | 'pro' | 'lite' | 'mini' | 'fast-vip' | 'preview' | 'legacy';
export type VideoModelKey =
  | 'seedance-2-5-flash'
  | 'seedance-2-5-sample'
  | 'seedance-2-5'
  | 'seedance-2-0-mini'
  | 'seedance-2-0-fast-vip';
export type ImageModelKey =
  | 'seedream-5-5'
  | 'seedream-5-0-pro'
  | 'seedream-5-0-flash'
  | 'seedream-5-0-lite'
  | 'seedream-4-7';
export type BuiltinModelKey = VideoModelKey | ImageModelKey;
/** 放宽：内置 key 保留补全，同时允许 `custom:<slug>` 等用户自定义模型 key */
export type ModelKey = BuiltinModelKey | (string & {});

/** 自定义生成模型（存 workspace_settings.generation_models，不混用文本模型 model_config） */
export interface CustomModelCapabilities {
  /** 空数组 = 继承该 usage 的场景全集 */
  ratios: RatioKey[];
  resolutions: ResolutionKey[];
}
export interface CustomModelDef {
  key: string;
  label: string;
  usage: ModelUsage;
  provider: string;
  /** 本地引擎分组展示名（Codex CLI / OpenCode / CodeBuddy Code …）；工作台自建模型不带 */
  group?: string;
  capabilities: CustomModelCapabilities;
  builtin: false;
  created_at: string;
}
export type AnyModelDef = ModelDef | CustomModelDef;

export interface ModelDef {
  key: ModelKey;
  /** 截图原始展示名，一字不改：如「Seedance 2.5 Flash」「Seedance 2.5（样片模式）」 */
  label: string;
  /** 归一别名（供 NL 路由 / 导入历史数据） */
  alias: readonly string[];
  usage: ModelUsage;
  tier: ModelTier;
  /** 供应商/生成端；目前全部即梦 */
  provider: 'jimeng';
  /** 排序（截图顺序） */
  sortOrder: number;
  /** 默认模型（每个 usage 恰有一个 true）：视频 Seedance 2.5，图片 Seedream 5.5 */
  default?: boolean;
  /** 能力表：每个内置模型都显式声明（B2），前端禁用与服务端校验共用；未知能力保守声明并在 note 标注假设 */
  ratios: readonly RatioKey[];
  resolutions: readonly ResolutionKey[];
  description: string;
  note?: string;
  evidence: 'jimeng-ui-screenshot' | 'official' | 'third-party';
}

export const MODELS: readonly ModelDef[] = [
  // ── 视频（截图 1，顺序即 sortOrder） ──
  { key: 'seedance-2-5-flash', label: 'Seedance 2.5 Flash', alias: ['seedance flash', '2.5 flash'],
    usage: 'video', tier: 'flash', provider: 'jimeng', sortOrder: 10,
    description: 'Seedance 2.5 轻量档，出片更快',
    ratios: ['9:16', '3:4', '1:1', '4:3', '16:9', '21:9'], resolutions: ['auto', '480p', '720p'],
    note: '假设：轻量档不超过 2.5 标准档官方口径（480p/720p），保守不开放 1080P；比例按即梦视频枚举', evidence: 'jimeng-ui-screenshot' },
  { key: 'seedance-2-5-sample', label: 'Seedance 2.5（样片模式）', alias: ['样片模式', 'seedance 2.5 sample'],
    usage: 'video', tier: 'preview', provider: 'jimeng', sortOrder: 11,
    description: 'Seedance 2.5 样片试拍档',
    ratios: ['9:16', '3:4', '1:1', '4:3', '16:9', '21:9'], resolutions: ['auto', '480p', '720p'],
    note: '假设：样片试拍保守按 2.5 标准档官方口径（480p/720p），不开放 1080P，待供应商确认', evidence: 'jimeng-ui-screenshot' },
  { key: 'seedance-2-5', label: 'Seedance 2.5', alias: ['seedance 2.5', 'seedance2.5'],
    usage: 'video', tier: 'standard', provider: 'jimeng', sortOrder: 12, default: true,
    description: 'Seedance 2.5 标准档，官方手册：输出 480p/720p，时长 -1 & [4,30]',
    ratios: ['9:16', '3:4', '1:1', '4:3', '16:9', '21:9'], resolutions: ['auto', '480p', '720p'],
    evidence: 'jimeng-ui-screenshot' },
  { key: 'seedance-2-0-mini', label: 'Seedance 2.0 mini', alias: ['2.0 mini', 'seedance mini'],
    usage: 'video', tier: 'mini', provider: 'jimeng', sortOrder: 13,
    description: 'Seedance 2.0 低成本档',
    ratios: ['9:16', '3:4', '1:1', '4:3', '16:9', '21:9'], resolutions: ['auto', '480p', '720p'],
    note: '第三方称仅 480p/720p，保守不开放 1080P；比例按即梦视频枚举', evidence: 'third-party' },
  { key: 'seedance-2-0-fast-vip', label: 'Seedance 2.0 Fast VIP', alias: ['2.0 fast', 'fast vip'],
    usage: 'video', tier: 'fast-vip', provider: 'jimeng', sortOrder: 14,
    description: 'Seedance 2.0 快速 VIP 档',
    ratios: ['9:16', '3:4', '1:1', '4:3', '16:9', '21:9'], resolutions: ['auto', '480p', '720p', '1080p'],
    note: '假设：截图面板的 1080P 由 VIP 档开放（官方未查到），故保留 1080P；比例按即梦视频枚举', evidence: 'jimeng-ui-screenshot' },

  // ── 图片（截图 2） ──
  { key: 'seedream-5-5', label: 'Seedream 5.5', alias: ['seedream 5.5', '5.5'],
    usage: 'image', tier: 'standard', provider: 'jimeng', sortOrder: 20, default: true,
    description: 'Seedream 5.5 标准档',
    ratios: ['9:16', '2:3', '3:4', '1:1', '4:3', '3:2', '16:9', '21:9', '9:21'], resolutions: ['auto', '1.5k', '2k', '3k'],
    note: '第三方称支持 1K/1.5K/2K/3K，目录无 1K 档故开放 1.5K 起；比例按即梦图片枚举（不含 4:5）', evidence: 'third-party' },
  { key: 'seedream-5-0-pro', label: 'Seedream 5.0 Pro', alias: ['5.0 pro'],
    usage: 'image', tier: 'pro', provider: 'jimeng', sortOrder: 21,
    description: 'Seedream 5.0 专业档',
    ratios: ['9:16', '2:3', '3:4', '1:1', '4:3', '3:2', '16:9', '21:9', '9:21'], resolutions: ['auto', '1.5k', '2k', '3k'],
    note: '假设：专业档不低于同代 Lite 官方口径（2K/3K）且含截图 1.5K；比例按即梦图片枚举', evidence: 'jimeng-ui-screenshot' },
  { key: 'seedream-5-0-flash', label: 'Seedream 5.0 Flash', alias: ['5.0 flash'],
    usage: 'image', tier: 'flash', provider: 'jimeng', sortOrder: 22,
    description: 'Seedream 5.0 快速档',
    ratios: ['9:16', '2:3', '3:4', '1:1', '4:3', '3:2', '16:9', '21:9', '9:21'], resolutions: ['auto', '1.5k', '2k'],
    note: '假设：快速档保守不开放 3K（官方未查到）；比例按即梦图片枚举', evidence: 'jimeng-ui-screenshot' },
  { key: 'seedream-5-0-lite', label: 'Seedream 5.0 Lite', alias: ['5.0 lite', 'seedream lite'],
    usage: 'image', tier: 'lite', provider: 'jimeng', sortOrder: 23,
    description: 'Seedream 5.0 轻量档',
    ratios: ['9:16', '2:3', '3:4', '1:1', '4:3', '3:2', '16:9', '21:9', '9:21'], resolutions: ['auto', '2k', '3k'],
    evidence: 'official' },
  { key: 'seedream-4-7', label: 'Seedream 4.7', alias: ['4.7', 'seedream 4.7'],
    usage: 'image', tier: 'legacy', provider: 'jimeng', sortOrder: 24,
    description: 'Seedream 4.7 存量档',
    ratios: ['9:16', '2:3', '3:4', '1:1', '4:3', '3:2', '16:9', '21:9', '9:21'], resolutions: ['auto', '1.5k', '2k'],
    note: '假设：存量档保守不开放 3K（官方未查到）；比例按即梦图片枚举', evidence: 'jimeng-ui-screenshot' },
] as const satisfies readonly ModelDef[];

export const MODELS_BY_USAGE = (u: ModelUsage): ModelDef[] =>
  MODELS.filter((m) => m.usage === u).sort((a, b) => a.sortOrder - b.sortOrder);

export const DEFAULT_MODEL: Record<'video' | 'image', ModelKey> = { video: 'seedance-2-5', image: 'seedream-5-5' };
export const DEFAULT_RESOLUTION: Record<'video' | 'image', ResolutionKey> = { video: 'auto', image: 'auto' };

export function resolutionsFor(media: 'video' | 'image', usage?: ResolutionUsage): ResolutionDef[] {
  return RESOLUTIONS.filter((r) => r.media === media && (!usage || r.usage.includes(usage))).sort(
    (a, b) => a.sortOrder - b.sortOrder,
  );
}

export function resolutionOptions(media: 'video' | 'image', usage?: ResolutionUsage): Array<{ key: ResolutionKey; label: string }> {
  return resolutionsFor(media, usage).map((r) => ({ key: r.key, label: r.label }));
}

export function modelLabel(key: string): string {
  return MODELS.find((m) => m.key === key)?.label ?? key;
}

export function modelAllowsRatio(m: ModelDef, r: RatioKey): boolean {
  return m.ratios.includes(r);
}

export function modelAllowsResolution(m: ModelDef, k: ResolutionKey): boolean {
  return m.resolutions.includes(k);
}

/** 自定义模型判定：builtin === false */
export function isCustomModel(m: AnyModelDef): m is CustomModelDef {
  return (m as any).builtin === false;
}

/** 某 usage 下的全部模型（内置 + 自定义），按内置在前、自定义按创建顺序 */
export function allModelsForUsage(u: ModelUsage, custom: readonly CustomModelDef[] = []): AnyModelDef[] {
  return [...MODELS_BY_USAGE(u), ...custom.filter((m) => m.usage === u)];
}

/** 某 scene 允许的模型 key 全集：SCENE_CONFIG[scene].models ∪ 匹配 usage 的自定义模型 */
export function allowedModelsForScene(scene: SceneKey, custom: readonly CustomModelDef[] = []): string[] {
  // video 场景收视频模型；image 收图片模型；cover 全收；'text'（本地引擎等文本模型）三个场景都可用
  const customs = scene === 'video'
    ? custom.filter((m) => m.usage === 'video' || m.usage === 'text')
    : scene === 'image'
      ? custom.filter((m) => m.usage === 'image' || m.usage === 'text')
      : custom;
  return Array.from(new Set([...SCENE_CONFIG[scene].models, ...customs.map((m) => m.key)]));
}

/** 取模型定义：内置优先，其次 workspace 自定义 */
export function resolveModelDef(key: string, custom: readonly CustomModelDef[] = []): AnyModelDef | undefined {
  return MODELS.find((m) => m.key === key) ?? custom.find((m) => m.key === key);
}

/** 模型下拉的分组项 */
export interface ModelOptionItem {
  key: string;
  label: string;
  /** 仅「自定义」组用：来源提示（provider / 自建） */
  hint?: string;
}
export interface ModelOptionGroup {
  label: string;
  options: ModelOptionItem[];
}

/**
 * 模型下拉按组分区：内置 → 本地引擎分组（CustomModelDef.group：Codex CLI / OpenCode / CodeBuddy Code …）→ 自定义。
 * 引擎模型按它所属的引擎分组，不混在「自定义」里；工作台自建 / BYOK 模型才进「自定义」。
 */
export function modelOptionGroups(
  keys: readonly string[],
  custom: readonly CustomModelDef[] = [],
): ModelOptionGroup[] {
  const groups: ModelOptionGroup[] = [];
  const bucket = (label: string): ModelOptionGroup => {
    let g = groups.find((x) => x.label === label);
    if (!g) {
      g = { label, options: [] };
      groups.push(g);
    }
    return g;
  };
  for (const key of keys) {
    const def = resolveModelDef(key, custom);
    const isCustom = def ? (def as any).builtin === false : false;
    const label = def ? def.label : modelLabel(key);
    if (!isCustom) {
      bucket('内置').options.push({ key, label });
      continue;
    }
    const group = String((def as any).group ?? '').trim();
    if (group) {
      bucket(group).options.push({ key, label });
      continue;
    }
    const provider = String((def as any).provider ?? '');
    bucket('自定义').options.push({
      key,
      label,
      hint: provider && !['jimeng', ''].includes(provider) ? provider : '自建',
    });
  }
  return groups;
}

/** ratio 校验：内置沿用 modelAllowsRatio；自定义用 capabilities，空=继承场景全集 */
export function modelAllowsRatioFor(def: AnyModelDef, ratio: RatioKey, scene?: SceneKey): boolean {
  if (isCustomModel(def)) {
    const caps = def.capabilities?.ratios ?? [];
    if (caps.length === 0) {
      if (scene) return SCENE_CONFIG[scene].ratios.includes(ratio);
      return (def.usage === 'video' ? SCENE_CONFIG.video.ratios : SCENE_CONFIG.image.ratios).includes(ratio);
    }
    return caps.includes(ratio);
  }
  return modelAllowsRatio(def as ModelDef, ratio);
}

/** resolution 校验：内置沿用 modelAllowsResolution；自定义用 capabilities，空=继承场景全集 */
export function modelAllowsResolutionFor(def: AnyModelDef, res: ResolutionKey, scene?: SceneKey): boolean {
  if (isCustomModel(def)) {
    const caps = def.capabilities?.resolutions ?? [];
    if (caps.length === 0) {
      if (scene === 'cover') {
        return [...(SCENE_CONFIG.cover.resolutions.video ?? []), ...(SCENE_CONFIG.cover.resolutions.image ?? [])].includes(res);
      }
      // 有 scene 就按场景全集（'text' 用法=本地引擎等文本模型，不能靠 usage 推断视频/图片）
      if (scene === 'video') return (SCENE_CONFIG.video.resolutions.video ?? []).includes(res);
      if (scene === 'image') return (SCENE_CONFIG.image.resolutions.image ?? []).includes(res);
      return (def.usage === 'video' ? SCENE_CONFIG.video.resolutions.video : SCENE_CONFIG.image.resolutions.image ?? []).includes(res);
    }
    return caps.includes(res);
  }
  return modelAllowsResolution(def as ModelDef, res);
}

/* ---------------------------------- 场景 ---------------------------------- */

export type SceneKey = 'video' | 'cover' | 'image' | 'avatar';

export interface SceneConfig {
  key: SceneKey;
  label: string;
  ratios: readonly RatioKey[];
  resolutions: { video?: readonly ResolutionKey[]; image?: readonly ResolutionKey[] };
  models: readonly ModelKey[];
  defaults: { ratio: RatioKey; resolution: ResolutionKey; model: ModelKey };
}

/** 唯一事实源：从三个目录派生，禁止在页面手写 */
export const SCENE_CONFIG: Record<SceneKey, SceneConfig> = {
  video: {
    key: 'video',
    label: '成片',
    ratios: ratiosFor('video').map((r) => r.key),
    resolutions: { video: resolutionsFor('video', 'video').map((r) => r.key) },
    models: MODELS_BY_USAGE('video').map((m) => m.key),
    defaults: { ratio: '9:16', resolution: 'auto', model: 'seedance-2-5' },
  },
  cover: {
    key: 'cover',
    label: '视频封面',
    ratios: ratiosFor('cover').map((r) => r.key),
    resolutions: {
      video: resolutionsFor('video', 'cover').map((r) => r.key),
      image: resolutionsFor('image', 'cover').map((r) => r.key),
    },
    models: [...MODELS_BY_USAGE('image').map((m) => m.key), ...MODELS_BY_USAGE('video').map((m) => m.key)],
    defaults: { ratio: '3:4', resolution: 'auto', model: 'seedream-5-5' },
  },
  /**
   * 数字人口播：走数字人驱动层（local / 即梦云 / MuseTalk），不是文生视频模型。
   * 所以这里不挂 video/image 模型——`models` 空表示「本场景不选生成模型」，
   * 驱动由 digital_humans.driver 决定。比例/清晰度仍沿用视频全集，
   * 因为最终产物是一段 mp4，画幅要跟成片对齐。
   */
  avatar: {
    key: 'avatar',
    label: '数字人口播',
    ratios: ratiosFor('video').map((r) => r.key),
    resolutions: { video: resolutionsFor('video', 'video').map((r) => r.key) },
    models: [],
    defaults: { ratio: '9:16', resolution: 'auto', model: 'seedance-2-5' },
  },
  image: {
    key: 'image',
    label: '图文/图卡',
    ratios: RATIOS.filter((r) => r.usage.includes('graphic') && r.generators.includes('jimeng-image')).map((r) => r.key),
    resolutions: { image: resolutionsFor('image', 'image').map((r) => r.key) },
    models: MODELS_BY_USAGE('image').map((m) => m.key),
    defaults: { ratio: '3:4', resolution: 'auto', model: 'seedream-5-5' },
  },
};

/** 进一步按模型过滤：给 UI 下拉与 Agent/MCP enum 用 */
export function configForScene(scene: SceneKey, model?: ModelKey, customModels: readonly CustomModelDef[] = []): {
  ratios: RatioKey[];
  resolutions: { video?: ResolutionKey[]; image?: ResolutionKey[] };
} {
  const c = SCENE_CONFIG[scene];
  const m = model ? resolveModelDef(model, customModels) : undefined;
  if (!m) {
    return {
      ratios: [...c.ratios],
      resolutions: {
        ...(c.resolutions.video ? { video: [...c.resolutions.video] } : {}),
        ...(c.resolutions.image ? { image: [...c.resolutions.image] } : {}),
      },
    };
  }
  return {
    ratios: c.ratios.filter((r) => modelAllowsRatioFor(m, r, scene)),
    resolutions: {
      ...(c.resolutions.video ? { video: c.resolutions.video.filter((r) => modelAllowsResolutionFor(m, r, scene)) } : {}),
      ...(c.resolutions.image ? { image: c.resolutions.image.filter((r) => modelAllowsResolutionFor(m, r, scene)) } : {}),
    },
  };
}

/* -------------------------------- 工作台平台配置 -------------------------------- */

/** workspace_settings.platform_config 列（TEXT JSON） */
export interface WorkspacePlatformConfig {
  /** 唯一平台清单（catalog PlatformKey 子集）；采集可用 = ∩ sources，一稿多吃可用 = ∩ repurpose */
  enabledPlatforms: PlatformKey[];
  /** 各场景开放配置（空 = 按 SCENE_CONFIG 全集；填了 = 在全集内收窄） */
  scene?: Partial<Record<SceneKey, {
    /** 可选画幅（空/缺省 = 场景全集；填了 = 在全集内收窄） */
    ratios?: RatioKey[];
    resolutions?: Partial<Record<'video' | 'image', ResolutionKey[]>>;
    models?: ModelKey[];
    /** 该场景的默认值（缺省 = SCENE_CONFIG[scene].defaults；不在可选范围内时回落范围首项） */
    defaults?: { ratio?: RatioKey; resolution?: ResolutionKey; model?: ModelKey };
  }>>;
}

/** 场景 override 的归一形态（platform_config.scene[scene]） */
export type SceneOverride = NonNullable<WorkspacePlatformConfig['scene']>[SceneKey];

export interface EffectiveScene {
  ratios: RatioKey[];
  resolutions: { video?: ResolutionKey[]; image?: ResolutionKey[] };
  models: string[];
  defaults: { ratio: RatioKey; resolution: ResolutionKey; model: ModelKey };
}

/**
 * 工作台有效场景配置：开放范围 = 场景全集 ∩ override 非空数组（空 = 全集）；
 * 默认值 = override.defaults → SCENE_CONFIG 默认 → 范围首项。
 * 后端校验与前端选项都用这一份，避免「面板存了、页面不读」。
 */
export function effectiveScene(
  scene: SceneKey,
  pc?: Partial<WorkspacePlatformConfig> | null,
  customModels: readonly CustomModelDef[] = [],
): EffectiveScene {
  const base = SCENE_CONFIG[scene];
  const ov: SceneOverride = (pc?.scene?.[scene] ?? {}) as SceneOverride;
  const narrow = <T extends string>(full: readonly T[], sel?: readonly string[]): T[] => {
    if (!Array.isArray(sel) || sel.length === 0) return [...full];
    const kept = full.filter((x) => sel.includes(x));
    return kept.length ? kept : [...full];
  };
  const ratios = narrow(base.ratios, ov.ratios);
  const resolutions: { video?: ResolutionKey[]; image?: ResolutionKey[] } = {};
  for (const media of ['video', 'image'] as const) {
    const full = base.resolutions[media];
    if (!full) continue;
    resolutions[media] = narrow(full, ov.resolutions?.[media]);
  }
  const allModels = allowedModelsForScene(scene, customModels) as ModelKey[];
  const models = narrow(allModels, ov.models);
  const allRes = Array.from(new Set([
    ...(resolutions.video ?? []),
    ...(resolutions.image ?? []),
  ])) as ResolutionKey[];
  const pickDef = <T extends string>(preferred: T | undefined, fallback: T, pool: readonly T[]): T => {
    if (preferred && pool.includes(preferred)) return preferred;
    if (pool.includes(fallback)) return fallback;
    return pool[0] ?? fallback;
  };
  const model = pickDef(ov.defaults?.model, base.defaults.model, models);
  // 存量纠正（读取时）：默认比例/清晰度必须与默认模型兼容，如旧 cover 默认 4:5 + Seedream 5.5 → 回落 3:4。
  const def = resolveModelDef(model, customModels);
  const ratioPool = def ? ratios.filter((r) => modelAllowsRatioFor(def, r, scene)) : ratios;
  const resPool = def ? allRes.filter((r) => modelAllowsResolutionFor(def, r, scene)) : allRes;
  return {
    ratios,
    resolutions,
    models,
    defaults: {
      ratio: pickDef(ov.defaults?.ratio, base.defaults.ratio, ratioPool.length ? ratioPool : ratios),
      resolution: pickDef(ov.defaults?.resolution, base.defaults.resolution, resPool.length ? resPool : allRes),
      model,
    },
  };
}

/** 兼容旧数据：enabledPlatforms 缺省时由 collect.platforms ∪ normalizePlatform(repurpose.formats) 派生 */
export function normalizePlatformConfig(input: {
  platform_config?: Partial<WorkspacePlatformConfig>;
  collect?: { platforms?: string[] };
  repurpose?: { formats?: string[] };
}): WorkspacePlatformConfig {
  // enabledPlatforms 缺省（undefined / 非数组）时由 collect.platforms ∪ normalizePlatform(repurpose.formats) 派生；
  // 显式空数组保留空数组语义（不回落派生）
  const hasRaw = Array.isArray(input.platform_config?.enabledPlatforms);
  const legacy = [
    ...(input.collect?.platforms ?? []),
    ...(input.repurpose?.formats ?? []),
  ].map((v) => normalizePlatform(String(v ?? '')));
  const source = hasRaw ? input.platform_config!.enabledPlatforms! : legacy;
  const enabled = Array.from(new Set(source.map((v) => normalizePlatform(String(v ?? '')))));
  const out: WorkspacePlatformConfig = { enabledPlatforms: enabled };
  if (input.platform_config?.scene) out.scene = input.platform_config.scene;
  return out;
}

/* -------------------------------- 长文类型 -------------------------------- */

/** 一稿多吃「长文类型」统一词表：工作台配置、创作页、后端 prompt 共用一份 key */
export const ARTICLE_TYPES = [
  { key: 'auto', label: '根据稿件自动选择' },
  { key: 'personal', label: '个人实战' },
  { key: 'tech', label: '科技资讯' },
  { key: 'tutorial', label: '实操教程' },
  { key: 'opinion', label: '观点深读' },
  { key: 'list', label: '清单体' },
  { key: 'deep', label: '深度长文' },
  { key: 'talk', label: '口播转图文' },
] as const;

export type ArticleTypeKey = (typeof ARTICLE_TYPES)[number]['key'];

const ARTICLE_TYPE_ALIAS: Record<string, ArticleTypeKey> = {
  '': 'auto',
  auto: 'auto',
  根据稿件自动选择: 'auto',
  自动: 'auto',
  personal: 'personal',
  个人实战: 'personal',
  tech: 'tech',
  科技资讯: 'tech',
  tutorial: 'tutorial',
  实操教程: 'tutorial',
  opinion: 'opinion',
  观点长文: 'opinion',
  观点深读: 'opinion',
  list: 'list',
  清单体: 'list',
  deep: 'deep',
  深度长文: 'deep',
  talk: 'talk',
  口播转图文: 'talk',
};

/** 存量中文 / 新 key 统一归一；未知回落 auto */
export function normalizeArticleType(input: unknown): ArticleTypeKey {
  const v = String(input ?? '').trim();
  return ARTICLE_TYPE_ALIAS[v] ?? ARTICLE_TYPE_ALIAS[v.toLowerCase()] ?? 'auto';
}

export function articleTypeLabel(input: unknown): string {
  const key = normalizeArticleType(input);
  return ARTICLE_TYPES.find((t) => t.key === key)?.label ?? '根据稿件自动选择';
}

/** 一稿多吃产出形态的统一展示名：公众号长文 / 小红书图文 / 其余平台视频 */
export function repurposeFormatLabel(format: string): string {
  const k = normalizePlatform(format);
  return `${platformLabel(k)}${k === 'wechat' ? '长文' : k === 'xiaohongshu' ? '图文' : '视频'}`;
}
