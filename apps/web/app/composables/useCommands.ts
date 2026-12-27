/**
 * 全局命令注册表（单一真源）
 *
 * 设计约束：
 * - 注册表顶层不调用 useRouter / useRoute / useState 等依赖 Nuxt setup 上下文的 API；
 *   所有跨平台能力（导航、刷新、侧栏折叠、外观切换、剪贴板、阶段开关…）
 *   统一通过 CommandBridge 由 CommandPaletteProvider 在 setup 内注入。
 * - 命令 ID 稳定，可被面板、快捷键、AI 工具三源共享。
 */
import type { Component } from 'vue';
import {
  Compass,
  FilePlus,
  FolderOpen,
  Link2,
  PanelLeftClose,
  PlugZap,
  RefreshCw,
  ScanSearch,
  Sparkles,
  SunMoon,
  UserRound,
} from 'lucide-vue-next';
import { NAV_TREE, flattenNav } from '~/lib/nav-config';
import { navIcon } from '~/lib/nav-icons';

export type CommandGroup = '导航' | '页面操作' | '工具与设置' | 'AI助手';

/** 命令模型：面板 UI / 快捷键 / AI 工具三种触发源共享同一份定义 */
export interface AppCommand {
  id: string;
  title: string;
  subtitle?: string;
  group: CommandGroup;
  icon: Component;
  keywords: string[];
  shortcut?: string;
  when?: () => boolean;
  run: () => void | Promise<void>;
  confirm?: string;
  danger?: boolean;
}

/** Provider 注入的跨平台能力；注册表本身只持有接口，不碰框架上下文 */
export interface CommandBridge {
  navigate: (to: string) => void | Promise<void>;
  refresh: () => void;
  newDraft: () => void;
  startCollect: () => void | Promise<void>;
  openImport: () => void;
  openPlugins: () => void;
  openAccount: () => void;
  openAssistant: () => void;
  toggleSidebar: () => void;
  toggleTheme: () => void;
  copyUrl: () => void | Promise<void>;
  routePath: () => string;
  stageOn: (key: string) => boolean;
}

const bridge: CommandBridge = {
  navigate: (to) => {
    if (typeof window !== 'undefined') window.location.assign(to);
  },
  refresh: () => {
    if (typeof window !== 'undefined') window.location.reload();
  },
  newDraft: () => {},
  startCollect: () => {},
  openImport: () => {},
  openPlugins: () => {},
  openAccount: () => {},
  openAssistant: () => {},
  toggleSidebar: () => {},
  toggleTheme: () => {},
  copyUrl: () => {},
  routePath: () => '',
  stageOn: () => true,
};

/** Provider 在 setup 内注入真实实现；重复注入幂等（Object.assign 覆盖） */
export const setCommandBridge = (next: Partial<CommandBridge>) => Object.assign(bridge, next);
export const getCommandBridge = () => bridge;

const FALLBACK_NAV_ICON: Component = Compass;

/**
 * 导航命令 = 侧栏菜单树 flatten（~/lib/nav-config.ts），不再手写第二份。
 * 跳过无 path 的纯分组与只有 action 的运行时节点（插件中心走 page.plugins 命令）。
 * icon 用白名单查表，未命中给 Compass 兜底（AppCommand.icon 是必填的 Component）。
 */
const navCommands: AppCommand[] = flattenNav(NAV_TREE).map((node) => {
  const path = node.path as string;
  return {
    id: `nav.${node.key}`,
    title: node.label,
    subtitle: node.subtitle,
    group: '导航',
    icon: navIcon(node.icon) ?? FALLBACK_NAV_ICON,
    keywords: [...(node.keywords ?? []), path.replace(/^\//, '')],
    when: node.stage ? () => getCommandBridge().stageOn(node.stage as string) : undefined,
    run: () => getCommandBridge().navigate(path),
  };
});

/** 6 条页面操作命令：复用已有页面能力，不重写业务逻辑 */
const actionCommands: AppCommand[] = [
  {
    id: 'page.refresh',
    title: '刷新当前页',
    subtitle: '重新载入当前页面数据',
    group: '页面操作',
    icon: RefreshCw,
    keywords: ['刷新', 'reload', 'refresh', '重新加载'],
    shortcut: 'F5',
    run: () => getCommandBridge().refresh(),
  },
  {
    id: 'page.newDraft',
    title: '新建空白稿',
    subtitle: '进入成稿页，从零开始写',
    group: '页面操作',
    icon: FilePlus,
    keywords: ['新建空白稿', '写稿', 'draft', 'new'],
    run: () => getCommandBridge().newDraft(),
  },
  {
    id: 'page.collect',
    title: '开始按规则采集',
    subtitle: '按工作台采集规则批量抓取选题',
    group: '页面操作',
    icon: ScanSearch,
    keywords: ['采集', '按规则采集', 'collect', '抓数据'],
    confirm: '将按当前工作台规则开始采集，可能消耗积分，确认继续？',
    danger: true,
    run: () => getCommandBridge().startCollect(),
  },
  {
    id: 'page.import',
    title: '打开导入素材',
    subtitle: '批量导入链接与素材',
    group: '页面操作',
    icon: FolderOpen,
    keywords: ['导入素材', '导入', 'import', '批量导入'],
    run: () => getCommandBridge().openImport(),
  },
  {
    id: 'page.account',
    title: '打开账户信息',
    subtitle: '查看账号资料与绑定情况',
    group: '页面操作',
    icon: UserRound,
    keywords: ['账户信息', '账号', 'account', '个人资料'],
    run: () => getCommandBridge().openAccount(),
  },
];

/** 3 条工具与设置命令 */
const toolCommands: AppCommand[] = [
  {
    id: 'tool.sidebar',
    title: '切换侧栏折叠',
    subtitle: '收起或展开左侧导航',
    group: '工具与设置',
    icon: PanelLeftClose,
    keywords: ['侧栏', '折叠', 'sidebar', '收起导航'],
    shortcut: '⌘\\',
    run: () => getCommandBridge().toggleSidebar(),
  },
  {
    id: 'tool.theme',
    title: '切换外观',
    subtitle: '在浅色与深色之间切换',
    group: '工具与设置',
    icon: SunMoon,
    keywords: ['外观', '主题', '深色', 'theme', 'dark'],
    shortcut: '⇧⌘D',
    run: () => getCommandBridge().toggleTheme(),
  },
  {
    id: 'tool.copyUrl',
    title: '复制当前页 URL',
    subtitle: '把当前地址复制到剪贴板',
    group: '工具与设置',
    icon: Link2,
    keywords: ['复制链接', '复制URL', 'copy url', '地址'],
    run: () => getCommandBridge().copyUrl(),
  },
];

/** AI 助手入口：AI助手 分组的首条命令，后续 AI 能力可注册到同组 */
const aiCommands: AppCommand[] = [
  {
    id: 'ai.assistant',
    title: '打开我的 Agent',
    subtitle: '交代一句委托，推进到待发布',
    group: 'AI助手',
    icon: Sparkles,
    keywords: ['我的Agent', 'Agent', 'AI助手', '委托', 'assistant'],
    run: () => getCommandBridge().openAssistant(),
  },
];

export const BUILTIN_COMMANDS: AppCommand[] = Object.freeze([
  ...navCommands,
  ...actionCommands,
  ...toolCommands,
  ...aiCommands,
]);

/** 运行时注册的命令（插件 / AI 可追加），不修改内置表 */
const extraCommands = shallowRef<AppCommand[]>([]);
export const allCommands = computed(() => [...BUILTIN_COMMANDS, ...extraCommands.value]);

export const registerCommand = (command: AppCommand) => {
  if (extraCommands.value.some((c) => c.id === command.id)) return;
  extraCommands.value = [...extraCommands.value, command];
};
export const unregisterCommand = (id: string) => {
  extraCommands.value = extraCommands.value.filter((c) => c.id !== id);
};
export const useCommands = () => ({ commands: allCommands, registerCommand, unregisterCommand });

/** 分组展示顺序 */
export const COMMAND_GROUP_ORDER: CommandGroup[] = ['导航', '页面操作', '工具与设置', 'AI助手'];
