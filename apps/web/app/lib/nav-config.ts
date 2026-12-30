/**
 * 侧栏导航树（单一真源）
 *
 * 侧栏 AppSidebar 直接渲染它，命令面板的 nav.* 命令由 useCommands 从它 flatten 生成。
 * 改菜单只改这一份：顺序、文案、图标、阶段开关、高亮规则全部同源，避免两处说法打架
 * （历史问题：侧栏 04 叫「视频封面」，命令面板叫「封面」）。
 */
export interface NavNode {
  /** 唯一标识，也用于折叠状态持久化（localStorage 里的 Record<key, 是否展开>） */
  key: string;
  label: string;
  /** 有 path 就能导航；没有则是纯分组 */
  path?: string;
  /** kebab-case 图标名，查 nav-icons 注册表 */
  icon?: string;
  /** '01'..'06' 方形序号徽标 */
  index?: string;
  /** 阶段开关 key，运行时过滤 */
  stage?: string;
  /** 运行时徽标来源，目前只有插件中心用 */
  badge?: 'pluginCount';
  /** 运行时动作 id，映射到 openDrawer */
  action?: 'pluginCenter';
  /** /skills/xxx 也要高亮 /skills */
  matchPrefix?: boolean;
  /** 置顶独立入口（侧栏最前，无分组标题） */
  pinned?: boolean;
  /** 二级 */
  children?: NavNode[];
  /** 命令面板里的副标题 */
  subtitle?: string;
  /** 命令面板的搜索关键词（title / path 已自动进入检索） */
  keywords?: string[];
}

export const NAV_TREE: NavNode[] = [
  {
    key: 'today',
    label: '今天从哪开始',
    path: '/today',
    icon: 'star',
    pinned: true,
    subtitle: '每日总览，从选题开始或接着完成上次项目',
    keywords: ['今天从哪开始', '最强编导', '首页', '总览', 'today', 'home'],
  },
  {
    key: 'flow',
    label: '创作流程',
    children: [
      {
        key: 'sources',
        label: '选题',
        path: '/sources',
        index: '01',
        icon: 'compass',
        stage: 'sources',
        subtitle: '采集素材、发现热点与低粉爆款',
        keywords: ['选题', '素材', '采集', 'xuan ti', 'sources', 'topic'],
      },
      {
        key: 'writing',
        label: '成稿',
        path: '/writing',
        index: '02',
        icon: 'pen-tool',
        stage: 'writing',
        subtitle: '按选题写稿、改写与定稿',
        keywords: ['成稿', '写稿', 'draft', 'writing'],
      },
      {
        key: 'production',
        label: '成片',
        path: '/production',
        index: '03',
        icon: 'clapperboard',
        stage: 'production',
        subtitle: '生成与管理成片任务',
        keywords: ['成片', '视频', 'production'],
      },
      {
        key: 'cover',
        label: '视频封面',
        path: '/cover',
        index: '04',
        icon: 'images',
        stage: 'cover',
        subtitle: '视频封面 · 标题方案与出图',
        keywords: ['封面', '视频封面', 'cover', '出图'],
      },
      {
        key: 'repurpose',
        label: '一稿多吃',
        path: '/repurpose',
        index: '05',
        icon: 'repeat-2',
        stage: 'repurpose',
        subtitle: '定稿改公众号 / 小红书多端分发',
        keywords: ['一稿多吃', '多端', 'repurpose'],
      },
      {
        key: 'distribute',
        label: '发布',
        path: '/distribute',
        index: '06',
        icon: 'send',
        stage: 'distribute',
        subtitle: '绑定平台账号，一键发布到各平台',
        keywords: ['发布', '一键发布', '分发', 'distribute', 'publish', 'multipost'],
      },
      {
        key: 'review',
        label: '复盘',
        path: '/publish',
        index: '07',
        icon: 'chart-no-axes-combined',
        stage: 'review',
        subtitle: '导入作品数据并生成下周方案',
        keywords: ['复盘', '数据', 'publish', 'review'],
      },
    ],
  },
  {
    key: 'studio',
    label: '工作室',
    children: [
      {
        key: 'insights',
        label: '热点分析',
        path: '/insights',
        icon: 'chart-no-axes-combined',
        subtitle: '这一批热点怎么样、先看哪，点图下钻选题',
        keywords: ['热点分析', '分析', '热点', '采集结果', 'insights', 'analysis'],
      },
      {
        key: 'profile',
        label: '作战简报',
        path: '/brief',
        icon: 'brain',
        subtitle: '发什么、为什么、怎么发；画像理解是后台燃料',
        keywords: ['作战简报', '今日简报', '本周简报', '我的画像', '画像理解', '授权分析', '行动简报', 'brief', 'profile', 'analysis'],
      },
      {
        key: 'tasks',
        label: '任务与成果',
        path: '/tasks',
        icon: 'package',
        subtitle: '查看采集与生成任务进度',
        keywords: ['任务', '成果', 'tasks'],
      },
      {
        key: 'records',
        label: '生成记录',
        path: '/records',
        icon: 'history',
        subtitle: '一稿多吃全部产物：图卡笔记 / 富文本长文',
        keywords: ['生成记录', '记录', '历史', 'records', 'history'],
      },
      {
        key: 'billing',
        label: '会员与积分',
        path: '/billing',
        icon: 'gem',
        subtitle: '余额、积分与充值',
        keywords: ['会员', '积分', '账单', '充值', 'billing'],
      },
      {
        key: 'referral',
        label: '邀请奖励',
        path: '/referral',
        icon: 'ticket',
        subtitle: '推广链接与返佣记录',
        keywords: ['邀请奖励', '返佣', 'referral'],
      },
      {
        key: 'settings',
        label: '工作台设置',
        path: '/settings',
        icon: 'sliders-horizontal',
        subtitle: '外观、规则、成员与工作台管理',
        keywords: ['设置', '工作台', 'settings'],
      },
    ],
  },
  {
    key: 'resources',
    label: '资源',
    children: [
      {
        key: 'library',
        label: '素材库',
        path: '/library',
        icon: 'library',
        subtitle: '浏览全部素材与稿件',
        keywords: ['素材库', 'library', '素材'],
      },
      {
        key: 'resources',
        label: '解析管理',
        path: '/resources',
        icon: 'download',
        subtitle: '链接解析、去水印下载与主页采集',
        keywords: ['解析', '去水印', '下载', '资源', '主页', 'resources'],
      },
      {
        key: 'styles',
        label: 'IP 风格',
        path: '/styles',
        icon: 'pen-tool',
        subtitle: '提取运营档案，分析账号风格',
        keywords: ['IP风格', 'ip', '风格分析'],
      },
      {
        key: 'voices',
        label: '音色管理',
        path: '/voices',
        icon: 'audio-lines',
        subtitle: '成片口播音色与默认音色',
        keywords: ['音色', '音色管理', 'voices', 'tts', 'say'],
      },
      {
        key: 'digital-humans',
        label: '数字人',
        path: '/digital-humans',
        icon: 'user-round',
        subtitle: '形象、绑定音色与出片授权',
        keywords: ['数字人', '形象', 'avatar', 'digital human', '口播'],
      },
      {
        key: 'skills',
        label: '技能中心',
        path: '/skills',
        icon: 'sparkles',
        matchPrefix: true,
        subtitle: '平台内置技能与我的技能，挂载到创作环节',
        keywords: ['技能', '技能中心', '我的技能', 'skills', 'skill'],
      },
      {
        key: 'models',
        label: '我的模型',
        path: '/models',
        icon: 'cpu',
        subtitle: '我的供应商（BYOK）、本地桥接与平台供给',
        keywords: ['模型', '我的模型', '供应商', 'BYOK', 'models'],
      },
      {
        key: 'plugins',
        label: '插件中心',
        path: '/plugins',
        icon: 'blocks',
        matchPrefix: true,
        subtitle: '插件生态：本地 Agent 桥 / 一键发布 / ima·Obsidian·飞书知识连接，安装配置与状态都在这里',
        keywords: ['插件', '插件中心', '本地Agent', '一键发布', '扩展', 'plugins', 'plugin', '知识库', '知识连接', 'ima', 'obsidian', '飞书', 'knowledge'],
      },
      {
        key: 'plugin-market',
        label: '插件市场',
        path: '/plugins/market',
        icon: 'store',
        matchPrefix: true,
        subtitle: '发现免费/会员/积分插件，看权限一屏再安装；配置仍在插件中心详情',
        keywords: ['插件市场', '市场', '安装插件', 'plugin market', 'market'],
      },
    ],
  },
  {
    key: 'help',
    label: '帮助与产品手册',
    path: '/help',
    icon: 'book-open',
    subtitle: '五分钟跑通第一条稿',
    keywords: ['帮助手册', '帮助', 'help', '文档'],
  },
];

/** 路径是否命中节点：matchPrefix 时 /skills/xxx 也算 /skills */
export const navNodeMatches = (node: Pick<NavNode, 'path' | 'matchPrefix'>, path: string) => {
  if (!node.path) return false;
  if (path === node.path) return true;
  return Boolean(node.matchPrefix) && path.startsWith(`${node.path}/`);
};

/** 可导航的叶子节点（跳过纯分组与运行时 action 节点），供命令面板 flatten */
export const flattenNav = (nodes: NavNode[] = NAV_TREE): NavNode[] =>
  nodes.flatMap((node) => [
    ...(node.path && !node.action ? [node] : []),
    ...(node.children ? flattenNav(node.children) : []),
  ]);
