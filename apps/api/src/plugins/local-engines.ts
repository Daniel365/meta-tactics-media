import { execFile } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * 本地引擎清单（本地 agent）：CC Switch 支持的 CLI 应用（claude / codex / gemini /
 * grok / opencode / openclaw / hermes / pi / mcode / agy）+ 额外补的 codebuddy 与 claude-desktop。
 *
 * **唯一真源，归插件中心（本地桥接）所有**——检测、版本、安装引导、新旧引擎清单都在这里；
 * 模型管理只消费它（经 `GET /plugins/:id/engines`），不再自己扫 PATH。
 * 见 docs/LOCAL_AGENT_MODEL_GROUP_PLAN.md §6。
 *
 * CC Switch 的做法是「列出一堆供应商 → 判断本机装没装 → 没装就给安装引导」。
 * 这里把同一份清单搬过来当唯一真源：
 *   - `bin`     本机可执行名（PATH 里找得到就算已安装）
 *   - `app`     桌面应用（macOS .app 名，如 Claude Desktop）：按 /Applications 与 ~/Applications 探测，不走 PATH
 *   - `install` 一条可复制的安装命令（照抄 CC Switch 内置的那条）
 *   - `chat`    非交互调用参数；**没验证过的留空**，不假装能跑
 */
/** 「本地 agent 模式」所在的插件：插件启停 = 模式开关；停用时删除它建的引擎分组 */
export const LOCAL_ENGINE_PLUGIN_ID = 'local-agent-bridge';

export interface BridgeAgentSpec {
  id: string;
  label: string;
  vendor: string;
  /** 本机可执行名 */
  bin: string;
  /** 桌面应用名（如 'Claude' → Claude.app）：给了就按 macOS 应用包探测，不查 PATH。可给多个候选名，按顺序取第一个存在的 */
  app?: string | string[];
  /** 一条安装命令（npm 全局 / 官方脚本），给用户复制用 */
  install: string;
  docs: string;
  /** 非交互对话：给定模型 id 与 prompt，返回 argv（不含 bin）；未验证的留空 */
  chat?: (modelId: string, prompt: string) => string[];
}

export const BRIDGE_AGENTS: BridgeAgentSpec[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    vendor: 'Anthropic',
    bin: 'claude',
    install: 'npm i -g @anthropic-ai/claude-code@latest',
    docs: 'https://www.anthropic.com/claude-code',
    chat: (_modelId, prompt) => ['-p', prompt],
  },
  {
    // 桌面应用（不是 CLI）：只做检测 + 安装引导（chat=false），没有非交互调用方式
    id: 'claude-desktop',
    label: 'Claude Desktop',
    vendor: 'Anthropic',
    bin: 'claude-desktop',
    app: 'Claude',
    install: 'brew install --cask claude',
    docs: 'https://claude.com/download',
  },
  {
    // 腾讯桌面 AI 工作台（WorkBuddy）：与 Claude Desktop 同类，只做检测 + 安装引导（chat=false）。
    // 官网装的是桌面应用，本机可能同时存在 WorkBuddy.app / WorkBuddy AI.app 两份，按顺序探测。
    id: 'workbuddy',
    label: 'WorkBuddy',
    vendor: 'Tencent',
    bin: 'workbuddy',
    app: ['WorkBuddy', 'WorkBuddy AI'],
    install: 'open https://www.workbuddy.cn/',
    docs: 'https://www.workbuddy.cn/',
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    vendor: 'OpenAI',
    bin: 'codex',
    install: 'npm i -g @openai/codex@latest',
    docs: 'https://chatgpt.com/codex',
    // codex 走 exec -o 文件读回（见 BridgeAdapter.codexExec），这里不配
  },
  {
    // CC Switch 清单之外补的引擎：CodeBuddy Code（腾讯的 coding CLI，非交互 `-p` 与 Claude Code 同形）
    id: 'codebuddy',
    label: 'CodeBuddy Code',
    vendor: 'Tencent',
    bin: 'codebuddy',
    install: 'brew install tencent-codebuddy/tap/codebuddy-code',
    docs: 'https://cnb.cool/codebuddy/codebuddy-code',
    chat: (modelId, prompt) => ['-p', ...(modelId ? ['--model', modelId] : []), prompt],
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    vendor: 'Google',
    bin: 'gemini',
    install: 'npm i -g @google/gemini-cli@latest',
    docs: 'https://ai.google.dev/',
    chat: (_modelId, prompt) => ['-p', prompt],
  },
  {
    id: 'grok',
    label: 'Grok CLI',
    vendor: 'xAI',
    bin: 'grok',
    install: 'npm i -g @xai-official/grok@latest',
    docs: 'https://x.ai/cli',
    chat: (_modelId, prompt) => ['-p', prompt],
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    vendor: 'OpenCode',
    bin: 'opencode',
    install: 'npm i -g opencode-ai@latest',
    docs: 'https://opencode.ai',
    chat: (modelId, prompt) => ['run', ...(modelId ? ['--model', modelId] : []), prompt],
  },
  {
    id: 'openclaw',
    label: 'OpenClaw',
    vendor: 'OpenClaw',
    bin: 'openclaw',
    install: 'npm i -g openclaw@latest',
    docs: 'https://openclaw.ai',
    // 没验证过非交互调用方式：只做检测 + 安装引导
  },
  {
    id: 'hermes',
    label: 'Hermes Agent',
    vendor: 'Nous Research',
    bin: 'hermes',
    install: 'curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash',
    docs: 'https://hermes-agent.nousresearch.com',
  },
  {
    id: 'pi',
    label: 'Pi',
    vendor: 'Earendil',
    bin: 'pi',
    install: 'npm i -g @earendil-works/pi-coding-agent@latest',
    docs: 'https://www.npmjs.com/package/@earendil-works/pi-coding-agent',
    chat: (modelId, prompt) => ['-p', ...(modelId ? ['--model', modelId] : []), prompt],
  },
  {
    id: 'mcode',
    label: 'MiniMax Code',
    vendor: 'MiniMax',
    bin: 'mcode',
    install: 'npm i -g @minimax-ai/code@latest --ignore-scripts=false --include=optional --allow-scripts=@minimax-ai/code,better-sqlite3',
    docs: 'https://www.npmjs.com/package/@minimax-ai/code',
    chat: (modelId, prompt) => ['exec', ...(modelId ? ['--model', modelId] : []), prompt],
  },
  {
    id: 'agy',
    label: 'Antigravity CLI',
    vendor: 'Google',
    bin: 'agy',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    docs: 'https://antigravity.google',
  },
];

export interface BridgeAgentStatus extends Omit<BridgeAgentSpec, 'chat'> {
  installed: boolean;
  path?: string;
  version?: string;
  /** 是否已接入非交互调用（false = 只做检测 + 安装引导） */
  chat: boolean;
  /** 用户是否启用了该引擎（false = 已安装但被手动禁用，不参与桥接/模型接入） */
  enabled: boolean;
}

/** PATH 里找可执行文件；找不到返回 null */
function whichSync(bin: string): string | null {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const p = join(dir, bin);
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      /* 不在这个目录，继续找 */
    }
  }
  return null;
}

/**
 * 桌面应用探测：macOS 上 /Applications/<name>.app 或 ~/Applications/<name>.app 存在即已安装。
 * 返回 .app 路径（不存在返回 null）。
 */
function desktopAppPath(appNames: string | string[]): string | null {
  const names = Array.isArray(appNames) ? appNames : [appNames];
  for (const appName of names) {
    const candidates = [
      `/Applications/${appName}.app`,
      join(homedir(), 'Applications', `${appName}.app`),
    ];
    for (const p of candidates) {
      try {
        accessSync(p, constants.F_OK);
        return p;
      } catch {
        /* 不在这个位置，继续找 */
      }
    }
  }
  return null;
}

/** 读 .app 的 Info.plist 里 CFBundleShortVersionString（拿不到返回空串） */
function appVersion(appPath: string): string {
  try {
    const text = readFileSync(join(appPath, 'Contents', 'Info.plist'), 'utf8');
    const m = text.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

/** 去掉 ANSI 颜色码（opencode --version 带色，直接显示会是一串 \u001b[1m） */
const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim();

/** `<bin> --version` 第一行；失败/超时给空串 */
function versionOf(path: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(path, ['--version'], { timeout: 3000 }, (err, stdout) => {
      if (err) return resolve('');
      resolve(stripAnsi(String(stdout ?? '').split('\n')[0]).slice(0, 80));
    });
  });
}

/** 探测本机装了哪些 agent。结果缓存 15s，避免每次开抽屉都 spawn 一轮 */
let cached: { at: number; list: BridgeAgentStatus[] } | null = null;
const CACHE_TTL_MS = 15_000;

/**
 * 被用户手动禁用的引擎 id 集合（持久化在 plugin_engine_state 表，plugin.service 启动时载入）。
 * 禁用 = 已安装但不想用：不再出现在「本机可用」里、不能接入模型、桥接调用也会拒绝。
 */
let disabledEngines = new Set<string>();

/** 由 plugin.service 在启动时 / 切换开关时同步（会清掉探测缓存，开关立即生效） */
export function setDisabledEngines(ids: string[]): void {
  disabledEngines = new Set(ids);
  cached = null;
}

export function disabledEngineIds(): string[] {
  return [...disabledEngines];
}

/** 该引擎是否被用户禁用（禁用后不允许拉目录 / 发起调用） */
export function isEngineDisabled(id: string): boolean {
  return disabledEngines.has(id);
}

/** 按 id 取引擎规格（纯数据，不探测） */
export function engineSpec(id: string): BridgeAgentSpec | undefined {
  return BRIDGE_AGENTS.find((a) => a.id === id);
}

/** 引擎展示名（找不到回落 id）：建组 / 数据迁移用 */
export function engineLabel(id: string): string {
  return engineSpec(id)?.label ?? id;
}

export async function detectBridgeAgents(force = false): Promise<BridgeAgentStatus[]> {
  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.list;

  const list = await Promise.all(
    BRIDGE_AGENTS.map(async (spec): Promise<BridgeAgentStatus> => {
      const { chat, ...rest } = spec;
      // codex 走 codexExec（-o 落文件），不走 chat 配方，但它确实已接入调用
      const canChat = Boolean(chat) || spec.id === 'codex';
      // 桌面应用按 .app 路径探测；CLI 按 PATH 找可执行
      const path = spec.app ? desktopAppPath(spec.app) : whichSync(spec.bin);
      const enabled = !disabledEngines.has(spec.id);
      if (!path) return { ...rest, chat: canChat, installed: false, enabled };
      const version = spec.app ? appVersion(path) : await versionOf(path);
      return { ...rest, chat: canChat, installed: true, enabled, path, version: version || undefined };
    }),
  );
  cached = { at: Date.now(), list };
  return list;
}
