/**
 * 系统配置项元数据。
 *
 * 每一项都对应一个环境变量：页面里改过的值存 DB（system_settings，敏感项加密），
 * 没改过的项仍从 process.env 现算。这样 `.env` 继续作为部署默认值，
 * 页面只是「覆盖层」，不会在 DB 里留一份和 env 不一致的副本。
 */

export type ConfigGroup = 'model' | 'collect' | 'schedule' | 'transcribe' | 'publish' | 'system';

export interface ConfigItem {
  key: string;
  group: ConfigGroup;
  label: string;
  desc: string;
  /** 代码默认值（env 未设时生效） */
  fallback?: string;
  /** 1 = 页面只显示掩码，接口不回明文 */
  secret?: boolean;
  /** 改了必须重启才生效的项（启动期读取，页面只展示） */
  restartRequired?: boolean;
  /** 引导项：只能放 .env，页面只读明示、禁止保存（set 拒绝） */
  bootstrap?: boolean;
  /** 枚举型：给下拉选项 */
  options?: Array<{ value: string; label: string }>;
  type?: 'text' | 'number' | 'switch';
}

export const CONFIG_GROUPS: Array<{ key: ConfigGroup; label: string; desc: string }> = [
  { key: 'model', label: '文本模型', desc: '写稿、拆解、建档与复盘分析使用的模型网关。' },
  { key: 'collect', label: '采集服务', desc: '统一采集层的通道与预算。按「场景 × 平台」自动选通道，付费通道受日预算约束。' },
  { key: 'schedule', label: '自动采集', desc: '选题定时同步与赛道地图数据的定时抓取周期与开关。' },
  { key: 'publish', label: '发布', desc: '一键发布配合的指纹浏览器（AdsPower / 比特浏览器 / MoreLogin）本地 API 与凭据，修改后即时生效。' },
  { key: 'system', label: '系统', desc: '引导项只读明示；其余运行时配置在配置中心动态分组维护。' },
];

export const CONFIG_ITEMS: ConfigItem[] = [
  // ── 文本模型 ──────────────────────────────────────────────
  { key: 'OPENAI_BASE_URL', group: 'model', label: '模型网关地址', desc: 'OpenAI 兼容接口的 base url', fallback: '' },
  { key: 'OPENAI_API_KEY', group: 'model', label: '模型密钥', desc: '调用模型网关的 API Key', secret: true },
  {
    key: 'OPENAI_MODEL', group: 'model', label: '默认模型', desc: '未在模型中心单独指定时使用',
    fallback: 'doubao-seed-2-1-pro-260915',
  },

  // ── 发布 ──────────────────────────────────────────────────
  {
    key: 'ADSPOWER_API_BASE', group: 'publish', label: 'AdsPower 本地 API 地址',
    desc: 'AdsPower 指纹浏览器 Local API 根地址（默认 http://127.0.0.1:50325）；修改后即时生效，无需重启。',
    fallback: 'http://127.0.0.1:50325',
  },
  {
    key: 'BITBROWSER_API_BASE', group: 'publish', label: '比特浏览器 Local Server 地址',
    desc: 'BitBrowser Local Server 根地址（默认 http://127.0.0.1:54345）；客户端开启 Local Server 后使用。',
    fallback: 'http://127.0.0.1:54345',
  },
  {
    key: 'MORELOGIN_API_BASE', group: 'publish', label: 'MoreLogin 本地 API 地址',
    desc: 'MoreLogin Local API 根地址（默认 http://127.0.0.1:40000，以客户端「开发者」页显示的地址为准）。',
    fallback: 'http://127.0.0.1:40000',
  },
  {
    key: 'MORELOGIN_API_ID', group: 'publish', label: 'MoreLogin API ID',
    desc: 'MoreLogin 客户端「开发者与 AI Agent → 开发者」页的 API ID；与 API Key 一起用于请求签名。',
    fallback: '',
  },
  {
    key: 'MORELOGIN_API_KEY', group: 'publish', label: 'MoreLogin API Key', secret: true,
    desc: 'MoreLogin 的 API Key（SecretKey）；签名 Authorization = MD5(API ID + NonceId + SecretKey)。',
    fallback: '',
  },

  // ── 采集服务 ──────────────────────────────────────────────
  // 采集与封面唯一出口是 genesis-gateway（GATEWAY_URL / GATEWAY_KEY）。
  // 旧 shunchi 上游（VIDEO_INTEL_UPSTREAM_*）已彻底移除：它的封面端点只认自家数字编号、
  // 不认 aweme_id，留着只会让封面代理走一条必然失败的路径。
  {
    key: 'GATEWAY_URL', group: 'collect', label: '自建网关地址', desc: 'genesis-gateway 的 API 根地址（自建采集与计费）',
    fallback: 'http://127.0.0.1:3101/api',
  },
  { key: 'GATEWAY_KEY', group: 'collect', label: '自建网关 Key', desc: 'genesis-gateway 的 API Key，在网关 /keys 页面创建', secret: true },
  {
    key: 'TIKHUB_API_KEY', group: 'collect', label: 'TikHub 令牌（已迁往 genesis-gateway，不再生效）',
    desc: '发现层：热榜/搜索/账号作品；已迁往 genesis-gateway，不再生效', secret: true,
  },
  {
    key: 'TIKHUB_BASE_URL', group: 'collect', label: 'TikHub 地址（已迁往 genesis-gateway，不再生效）',
    desc: 'TikHub API 根地址；已迁往 genesis-gateway，不再生效', fallback: 'https://api.tikhub.io/api/v1',
  },
  {
    key: 'REDFOX_API_KEY', group: 'collect', label: 'RedFox 令牌（已迁往 genesis-gateway，不再生效）',
    desc: '广度层：公众号/视频号/B站/知乎/小红书主页；已迁往 genesis-gateway，不再生效', secret: true,
  },
  {
    key: 'REDFOX_BASE_URL', group: 'collect', label: 'RedFox 地址（已迁往 genesis-gateway，不再生效）',
    desc: 'RedFox API 根地址；已迁往 genesis-gateway，不再生效', fallback: 'https://redfox.hk',
  },
  {
    key: 'COLLECT_DAILY_BUDGET', group: 'collect', label: '日预算（元）', desc: '付费通道每天最多花多少；0 = 不限。超预算后只走免费通道',
    fallback: '20', type: 'number',
  },
  {
    key: 'APIFY_API_TOKEN', group: 'collect', label: 'Apify 令牌（已迁往 genesis-gateway，不再生效）',
    desc: 'Apify 真实采集通道，按条计费；已迁往 genesis-gateway，不再生效', secret: true,
  },
  {
    key: 'APIFY_ACTOR_ID', group: 'collect', label: '采集 Actor（已迁往 genesis-gateway，不再生效）',
    desc: '抖音作品采集 Actor；已迁往 genesis-gateway，不再生效', fallback: 'selleraim.com~douyin-pro-scraper',
  },
  {
    key: 'APIFY_COMMENTS_ACTOR_ID', group: 'collect', label: '热评 Actor（已迁往 genesis-gateway，不再生效）',
    desc: '抖音评论采集 Actor；已迁往 genesis-gateway，不再生效', fallback: 'atomus~douyin-scraper',
  },

  // ── 自动采集 ──────────────────────────────────────────────
  {
    key: 'SCHEDULE_ENABLED', group: 'schedule', label: '定时采集开关', desc: '关闭后不再按周期自动抓取',
    fallback: 'on', type: 'switch',
  },
  {
    key: 'SCHEDULE_INTERVAL_DAYS', group: 'schedule', label: '抓取周期（天）', desc: '两次自动采集之间隔多少天',
    fallback: '30', type: 'number',
  },
  {
    key: 'SCHEDULE_MAX_ITEMS', group: 'schedule', label: '单次抓取条数', desc: '每路通道单次最多抓多少条，影响费用',
    fallback: '20', type: 'number',
  },
  {
    key: 'SCHEDULE_KEYWORDS', group: 'schedule', label: '赛道关键词', desc: '自动采集时按这些词补赛道细分样本，逗号分隔',
    fallback: 'AI 工具,Agent 工作流,AI 编程,AI 剪辑,AI 变现',
  },
  {
    key: 'BENCHMARK_SYNC_ENABLED', group: 'schedule', label: '对标账号定时同步开关',
    desc: '每天同步已监控账号新作（仅小红书可真同步；抖音、公众号明示暂不支持，不假同步）',
    fallback: 'on', type: 'switch',
  },
  {
    key: 'BENCHMARK_MAX_ACCOUNTS', group: 'schedule', label: '对标监控账号上限（个/工作台）',
    desc: '个人规模默认 20 个，超限需先移除旧账号', fallback: '20', type: 'number',
  },
  {
    key: 'BENCHMARK_SYNC_INTERVAL_HOURS', group: 'schedule', label: '对标同步间隔（小时）',
    desc: '每个账号两次自动同步之间隔多少小时，默认每天 1 次', fallback: '24', type: 'number',
  },
  {
    key: 'BENCHMARK_SYNC_MAX_ITEMS', group: 'schedule', label: '对标单次同步条数',
    desc: '每个账号单次最多拉多少条新作', fallback: '20', type: 'number',
  },
  {
    key: 'SCHEDULE_WORKSPACES', group: 'schedule', label: '参与采集的工作台',
    desc: '留空 = 只跑作品最多的那个工作台；填工作台 ID 逗号分隔可指定多个。上游数据源是全局的，逐个工作台重复抓取只会重复烧额度。',
    fallback: '',
  },
  {
    key: 'TOPIC_COLLECT_ENABLED', group: 'schedule', label: '选题定时同步开关',
    desc: '开启后选题素材按下面的节奏自动同步：热词与赛道趋势先轻量检查，有新内容才入库；关闭后只在手动点采集时更新。',
    fallback: 'on', type: 'switch',
  },
  {
    key: 'TOPIC_COLLECT_INTERVAL_MINUTES', group: 'schedule', label: '选题增量同步间隔（分钟）',
    desc: '多久检查一次热词与赛道趋势有没有新内容；没变化不重复抓取、不产生付费调用。',
    fallback: '30', type: 'number',
  },
  {
    key: 'TOPIC_COLLECT_FULL_INTERVAL_HOURS', group: 'schedule', label: '选题全量采集间隔（小时）',
    desc: '多久按已保存的采集规则完整采一轮（付费关键词通道）；与增量检查共用同一套规则，日预算超限时本轮只走免费通道。',
    fallback: '12', type: 'number',
  },
  {
    key: 'TOPIC_COLLECT_WORKSPACES', group: 'schedule', label: '选题定时同步的工作台',
    desc: '留空 = 只同步选题素材最多的主工作台；填工作台 ID 逗号分隔可指定多个。逐个工作台重复采集会重复产生调用成本。',
    fallback: '',
  },

  // 转写 / Codex / Python / yt-dlp / 插件目录等运行时项已迁入动态配置中心
  // （config-center/config-schemas.ts，env 回落），此处不再重复维护。

  // ── 系统 ──────────────────────────────────────────────────
  {
    key: 'DATABASE_PATH', group: 'system', label: '数据库路径（引导项）', desc: 'SQLite 文件位置；打开数据库前就需要，只能在 .env 修改后重启，页面只读', restartRequired: true, bootstrap: true,
  },
];

export const CONFIG_MAP = new Map(CONFIG_ITEMS.map((i) => [i.key, i]));
