import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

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
/** 「本地 agent 模式」所在的插件：停用=真停用不删组；断开连接才整组级联删（2026-12-24 定版） */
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
    // 腾讯桌面 AI 工作台（WorkBuddy）：桌面应用本身没有非交互调用接口，
    // 模型接入走同账号的 WorkBuddy Code CLI（命令名 codebuddy / cbc，-p 非交互）。
    // 因此 bin 指向 codebuddy：装了桌面应用只算已安装，chat 还要求 CLI 在 PATH 里
    // （detectBridgeAgents 里单独判定），没装 CLI 时安装按钮装的是 CLI。
    // 本机可能同时存在 WorkBuddy.app / WorkBuddy AI.app 两份，按顺序探测。
    id: 'workbuddy',
    label: 'WorkBuddy',
    vendor: 'Tencent',
    bin: 'codebuddy',
    app: ['WorkBuddy', 'WorkBuddy AI'],
    install: 'brew install tencent-codebuddy/tap/codebuddy-code',
    docs: 'https://www.workbuddy.cn/',
    chat: (modelId, prompt) => ['-p', ...(modelId ? ['--model', modelId] : []), prompt],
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
  /** 安装方式：command = 后端直接执行安装命令；open = 只打开官方下载页（桌面应用） */
  installKind: 'command' | 'open';
  /** 后端是否正在执行该引擎的安装命令 */
  installing: boolean;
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

export type BridgeInstallStatus = 'running' | 'succeeded' | 'failed';

export interface BridgeInstallJob {
  engineId: string;
  status: BridgeInstallStatus;
  /** 毫秒时间戳 */
  startedAt: number;
  finishedAt?: number;
  exitCode?: number | null;
  /** 已脱色的最近安装输出（尾部截断，供失败排查/进度展示） */
  output: string;
  error?: string;
}

interface InstallEntry {
  job: BridgeInstallJob;
  done: Promise<BridgeInstallJob>;
}

/** 安装任务（内存态，进程重启清空；同一引擎同时只允许一个安装任务） */
const installEntries = new Map<string, InstallEntry>();
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const INSTALL_OUTPUT_LIMIT = 8000;

/** `open https://…` 只是打开官网下载页，不是真正的安装命令 */
export function engineInstallKind(spec: BridgeAgentSpec): 'command' | 'open' {
  return spec.install.trimStart().startsWith('open ') ? 'open' : 'command';
}

export function getBridgeInstallJob(id: string): BridgeInstallJob | null {
  const entry = installEntries.get(id);
  return entry ? { ...entry.job } : null;
}

function appendInstallOutput(job: BridgeInstallJob, chunk: unknown): void {
  const text = String(chunk ?? '')
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\r/g, '');
  job.output = (job.output + text).slice(-INSTALL_OUTPUT_LIMIT);
}

/**
 * 后端执行安装命令的环境：补齐 GUI 启动时可能缺失的 PATH（nvm 的 node 目录、
 * Homebrew、/usr/local/bin），并关掉 npm 的更新检查/审计以加快输出。
 */
function installEnv(): NodeJS.ProcessEnv {
  const extra = [
    dirname(process.execPath),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(homedir(), '.npm-global', 'bin'),
  ];
  const path = [...extra, process.env.PATH ?? ''].filter(Boolean).join(delimiter);
  return {
    ...process.env,
    PATH: path,
    HOMEBREW_NO_AUTO_UPDATE: '1',
    HOMEBREW_NO_INSTALL_CLEANUP: '1',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    npm_config_update_notifier: 'false',
  };
}

export interface BridgeInstallStart {
  ok: boolean;
  error?: string;
  alreadyInstalled?: boolean;
  job?: BridgeInstallJob;
  /** 仅本次调用真正启动了新任务时返回，用于挂完成事件 */
  done?: Promise<BridgeInstallJob>;
}

/**
 * 启动一键安装：只接受服务端 BRIDGE_AGENTS 白名单里的 engineId，
 * 执行的永远是清单里的 install 命令，前端不能传任意命令。
 * 返回的 job 供前端轮询；done 供调用方记录完成事件。
 */
export function startBridgeAgentInstall(id: string): BridgeInstallStart {
  const spec = engineSpec(id);
  if (!spec) return { ok: false, error: `未知引擎：${id}` };

  const existing = installEntries.get(id);
  if (existing?.job.status === 'running') {
    return { ok: true, job: { ...existing.job } };
  }

  // 已安装就不重复执行（例如另一个标签页刚装完）
  // WorkBuddy 例外：安装命令装的是 CLI（模型接入靠它），桌面应用在不在不算数
  const found =
    spec.id === 'workbuddy' ? whichSync(spec.bin) : spec.app ? desktopAppPath(spec.app) : whichSync(spec.bin);
  if (found) return { ok: true, alreadyInstalled: true };

  const job: BridgeInstallJob = {
    engineId: id,
    status: 'running',
    startedAt: Date.now(),
    output: '',
  };

  let child: ReturnType<typeof spawn>;
  try {
    // 命令来自上面的服务端白名单常量；用 bash 是为了支持清单里的管道/curl 官方脚本。
    child = spawn('/bin/bash', ['-c', spec.install], {
      env: installEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
  } catch (e) {
    job.status = 'failed';
    job.finishedAt = Date.now();
    job.error = (e as Error)?.message || '无法启动安装进程';
    const failed = Promise.resolve({ ...job });
    installEntries.set(id, { job, done: failed });
    return { ok: false, error: job.error, job: { ...job } };
  }

  cached = null;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolveDone!: (job: BridgeInstallJob) => void;
  const done = new Promise<BridgeInstallJob>((resolve) => {
    resolveDone = resolve;
  });
  const entry: InstallEntry = { job, done };
  installEntries.set(id, entry);

  const killProcessGroup = () => {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        /* 进程已经退出 */
      }
    }
  };

  const finish = (status: BridgeInstallStatus, code: number | null, error?: string) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    job.status = status;
    job.finishedAt = Date.now();
    job.exitCode = code;
    if (error) job.error = error;
    cached = null;
    resolveDone({ ...job });
  };

  timer = setTimeout(() => {
    appendInstallOutput(job, `\n[安装超时：超过 ${Math.round(INSTALL_TIMEOUT_MS / 60000)} 分钟，已终止]\n`);
    killProcessGroup();
    finish('failed', null, '安装超时，已终止安装进程');
  }, INSTALL_TIMEOUT_MS);

  child.stdout?.on('data', (chunk) => appendInstallOutput(job, chunk));
  child.stderr?.on('data', (chunk) => appendInstallOutput(job, chunk));
  child.on('error', (err) => finish('failed', null, err.message || '安装进程启动失败'));
  child.on('close', (code, signal) => {
    if (settled) return;
    if (code === 0) {
      finish('succeeded', 0);
    } else if (signal) {
      finish('failed', code, `安装进程被终止（${signal}）`);
    } else {
      finish('failed', code, `安装命令退出码 ${code ?? '未知'}`);
    }
  });

  return { ok: true, job: { ...job }, done };
}

/**
 * 被用户手动禁用的引擎 id 集合（持久化在 plugin_engine_state 表，plugin.service 启动时载入）。
 * 禁用 = 已安装但不想用：不再出现在「本机可用」里、不能接入模型、桥接调用也会拒绝。
 */
const disabledByOwner = new Map<string, Set<string>>();

/** 引擎启停的 owner 作用域键：user/admin 同 id 也不会串（'' 为旧全局兼容桶） */
export function ownerScopeKey(ownerType: string, ownerId: string): string {
  return ownerId ? `${ownerType || 'user'}:${ownerId}` : '';
}

/** 由 plugin.service 同步某 owner 的禁用集（key=ownerScopeKey，'' 为旧全局兼容桶） */
export function setDisabledEngines(ids: string[], ownerKey = ''): void {
  disabledByOwner.set(ownerKey || '', new Set(ids));
}

/** 启动时全量载入：owner 作用域 -> 禁用引擎 */
export function setAllDisabledEngines(
  rows: Array<{ owner_type?: string; owner_user_id: string; engine_id: string }>,
): void {
  disabledByOwner.clear();
  for (const r of rows) {
    const k = ownerScopeKey(r.owner_type || 'user', r.owner_user_id || '');
    if (!disabledByOwner.has(k)) disabledByOwner.set(k, new Set());
    disabledByOwner.get(k)!.add(r.engine_id);
  }
}

export function disabledEngineIds(ownerKey = ''): string[] {
  return [...(disabledByOwner.get(ownerKey || '') ?? [])];
}

/** 该引擎是否被该 owner 禁用（key=ownerScopeKey）；未传时只看旧全局桶 */
export function isEngineDisabled(id: string, ownerKey?: string): boolean {
  return disabledByOwner.get(ownerKey ?? '')?.has(id) ?? false;
}

/** 按 id 取引擎规格（纯数据，不探测） */
export function engineSpec(id: string): BridgeAgentSpec | undefined {
  return BRIDGE_AGENTS.find((a) => a.id === id);
}

/** 引擎展示名（找不到回落 id）：建组 / 数据迁移用 */
export function engineLabel(id: string): string {
  return engineSpec(id)?.label ?? id;
}

export async function detectBridgeAgents(force = false, ownerKey = ''): Promise<BridgeAgentStatus[]> {
  const overlay = (list: BridgeAgentStatus[]) =>
    list.map((a) => ({ ...a, enabled: !isEngineDisabled(a.id, ownerKey) }));
  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) return overlay(cached.list);

  const list = await Promise.all(
    BRIDGE_AGENTS.map(async (spec): Promise<BridgeAgentStatus> => {
      const { chat, ...rest } = spec;
      const installKind = engineInstallKind(spec);
      const installing = installEntries.get(spec.id)?.job.status === 'running';
      // codex 走 codexExec（-o 落文件），不走 chat 配方，但它确实已接入调用
      // WorkBuddy 桌面应用没有非交互接口：chat 还要求 codebuddy CLI 在 PATH 里，
      // 只装了桌面应用时 chat=false（仅检测），装上 CLI 后自动接入模型
      const canChat =
        (Boolean(chat) || spec.id === 'codex') &&
        (spec.id !== 'workbuddy' || Boolean(whichSync(spec.bin)));
      // 桌面应用按 .app 路径探测；CLI 按 PATH 找可执行
      // WorkBuddy 两边都认：桌面应用或 CLI 任一存在都算已安装
      const path =
        spec.id === 'workbuddy'
          ? (desktopAppPath(spec.app!) ?? whichSync(spec.bin))
          : spec.app
            ? desktopAppPath(spec.app)
            : whichSync(spec.bin);
      const enabled = true; // enabled 按用户 overlay，不进全局缓存
      if (!path) return { ...rest, chat: canChat, installed: false, enabled, installKind, installing };
      const version = spec.app ? appVersion(path) : await versionOf(path);
      return { ...rest, chat: canChat, installed: true, enabled, installKind, installing, path, version: version || undefined };
    }),
  );
  cached = { at: Date.now(), list };
  return overlay(list);
}
