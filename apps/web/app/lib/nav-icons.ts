/**
 * 导航图标白名单
 *
 * 只 import 用到的 lucide 图标（不要 `import * as`，那会把整包打进 bundle）。
 * 未命中返回 null，调用方不渲染 <component>，避免空白占位。
 */
import type { Component } from 'vue';
import {
  AudioLines,
  Blocks,
  Brain,
  BookOpen,
  ChartNoAxesCombined,
  Clapperboard,
  Compass,
  Cpu,
  Download,
  Gem,
  History,
  Images,
  Library,
  Package,
  PenTool,
  Repeat2,
  Send,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  Store,
  Ticket,
  UserRound,
} from 'lucide-vue-next';

/** 键名与 NAV_TREE 里的 icon 字段一一对应（kebab-case） */
const NAV_ICONS: Record<string, Component> = {
  package: Package,
  history: History,
  download: Download,
  sparkles: Sparkles,
  blocks: Blocks,
  store: Store,
  brain: Brain,
  gem: Gem,
  ticket: Ticket,
  'sliders-horizontal': SlidersHorizontal,
  settings: Settings,
  'book-open': BookOpen,
  cpu: Cpu,
  'audio-lines': AudioLines,
  'user-round': UserRound,
  library: Library,
  star: Star,
  // 创作流程 01-07
  compass: Compass,
  'pen-tool': PenTool,
  clapperboard: Clapperboard,
  images: Images,
  'repeat-2': Repeat2,
  send: Send,
  'chart-no-axes-combined': ChartNoAxesCombined,
};

export const navIcon = (name?: string): Component | null => (name ? (NAV_ICONS[name] ?? null) : null);
