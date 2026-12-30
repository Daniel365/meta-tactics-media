import { Injectable, Logger, Optional } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ChatRequest, ChatResult, ModelAdapter } from './adapter.interface';
import { openAiChat } from './adapter.interface';
import type { DiscoveredModel, LlmModelRow, ProbeResult } from '../models.entity';
import { BRIDGE_AGENTS, isEngineDisabled, ownerScopeKey } from '../../plugins/local-engines';
import { runtimeConfigNumber } from '../../config-center/runtime-config';
import { StorageService } from '../../storage/storage.service';
import { checkPluginGate } from '../../plugins/plugin-gate';

/**
 * 桥接 CLI 的子进程环境：剥掉服务端自己的模型通道配置（apps/api/.env 的 OPENAI_* / AI_LOCAL_AGENT）。
 *
 * 这些是给内置通道用的。漏给 codex / opencode / pi 会被它们当成「用户配了 OpenAI」：
 * 实测 pi 看到 OPENAI_API_KEY 后 `--list-models` 从 2 个变成 43 个（多出一整张内置 openai 目录），
 * 调用也会改走我们的本地网关，而不是用户自己的登录态与额度。
 */
const BRIDGE_ENV_STRIP = ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL', 'AI_LOCAL_AGENT'];
function bridgeChildEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of BRIDGE_ENV_STRIP) delete env[k];
  return env;
}

/**
 * 本地桥接通道：spawn 本机 agent CLI，用用户自己的登录态与额度，**数据不出本机**。
 *
 * 模型发现策略是实测出来的，不要想当然（2026-12-15 在本机验证）：
 *
 *   opencode  ✅ `opencode models` 直接列出模型，格式 `opencode/<model-id>` —— 主路径
 *   codex     ❌ **没有 `codex models` 子命令**（`codex --help` 无此项）
 *               只能退到：① 读 ~/.codex/cc-switch-model-catalog.json（第三方工具写的，不保证存在）
 *                        ② 读 ~/.codex/config.toml 的 [model_providers.*] 拿端点
 *                        ③ 都拿不到 → 返回空，UI 提示手填，不假装能发现
 */
@Injectable()
export class BridgeAdapter implements ModelAdapter {
  readonly mode = 'bridge' as const;
  private readonly logger = new Logger(BridgeAdapter.name);

  constructor(@Optional() private readonly db?: StorageService) {}

  /**
   * 服务端强制：本地 Agent 桥未安装/未启用/授权关闭时拒绝桥接调用（现读现判）。
   * 平台级模型行（owner 为空）查全局开关；无 db（单测直构）时不拦截。
   */
  private assertBridgeEnabled(m: LlmModelRow): void {
    if (!this.db) return;
    const ownerType = (m as any).owner_type || 'user';
    const ownerId = (m as any).owner_user_id || '';
    const gate = checkPluginGate(
      this.db,
      ownerType === 'admin' ? 'admin' : 'user',
      ownerType === 'platform' ? '' : ownerId,
      'local-agent-bridge',
      'local_engine.invoke',
    );
    if (!gate.ok) throw new Error(gate.message);
  }
  private readonly catalogTtlMs = 60 * 60 * 1000; // 目录缓存 1h，抄 DSH 的 pollIntervalMs
  private readonly cache = new Map<string, { at: number; models: DiscoveredModel[] }>();

  providerInfo(m: LlmModelRow) {
    return { id: m.provider || 'bridge', name: m.label };
  }

  /** endpoint 形如 `codex` / `opencode` / `codex@/abs/path` */
  private bin(m: LlmModelRow): { name: string; path: string } {
    const raw = (m.endpoint || m.provider || '').trim();
    const [name, path] = raw.includes('@') ? raw.split('@') : [raw, ''];
    return { name: name || 'codex', path };
  }

  async listModels(m: LlmModelRow, signal?: AbortSignal, force = false): Promise<DiscoveredModel[]> {
    this.assertBridgeEnabled(m);
    const key = `${m.endpoint}|${m.provider}`;
    const hit = this.cache.get(key);
    if (!force && hit && Date.now() - hit.at < this.catalogTtlMs) return hit.models;

    const { name } = this.bin(m);
    if (isEngineDisabled(name, ownerScopeKey((m as any).owner_type || 'user', (m as any).owner_user_id || ''))) throw new Error(`引擎 ${name} 已在本地桥接中禁用，请先启用开关`);
    let models: DiscoveredModel[] = [];
    if (name === 'opencode') models = await this.opencodeModels(m, signal);
    else if (name === 'codex') models = this.codexModels();
    else if (name === 'pi') models = await this.piModels(m, signal);
    // WorkBuddy 桌面应用没有模型目录接口，目录与调用都走同账号的 codebuddy CLI
    else if (name === 'codebuddy' || name === 'workbuddy') models = await this.codebuddyModels(m, signal);

    this.cache.set(key, { at: Date.now(), models });
    return models;
  }

  /**
   * codebuddy 没有 models 子命令；`codebuddy --help` 的 `--model` 选项说明里列了当前支持的模型：
   *   ... Currently supported: (hy4std, hy4flash-free, hy4flash, ...)
   * 从 help 文本里解析这个括号列表（结果走外层 cache，1h）。
   */
  private async codebuddyModels(m: LlmModelRow, signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const { path } = this.bin(m);
    const out = await this.exec(path || 'codebuddy', ['--help'], 20_000, signal);
    const hit = out.match(/Currently supported:\s*\(([^)]+)\)/);
    if (!hit) return [];
    return hit[1]
      .split(',')
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .map((id) => ({ modelId: id, label: id }));
  }

  /**
   * pi：`pi --list-models` 输出一张表（表头 provider/model/context/max-out/thinking/images）。
   * 只取前两列拼 `provider/model`，其余列是展示信息，忽略。
   */
  private async piModels(m: LlmModelRow, signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const { path } = this.bin(m);
    const out = await this.exec(path || 'pi', ['--list-models'], 20_000, signal);
    if (!out) return [];
    const rows = out.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!rows.length) return [];
    const body = rows[0].startsWith('provider') ? rows.slice(1) : rows;
    return body
      .map((l) => l.split(/\s+/))
      .filter((c) => c.length >= 2)
      .map(([provider, model]) => ({ modelId: `${provider}/${model}`, label: `${provider}/${model}` }));
  }

  /** 主路径：`opencode models` 一行一个 `provider/model-id` */
  private async opencodeModels(m: LlmModelRow, signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const { path } = this.bin(m);
    const out = await this.exec(path || 'opencode', ['models'], 20_000, signal);
    if (!out) return [];
    return out
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && l.includes('/'))
      .map((l) => ({ modelId: l, label: l }));
  }

  /**
   * codex 没有官方模型发现接口。两级降级：
   * 1) cc-switch 写的 catalog（含 slug + context_window，最完整，但别的机器不一定有）
   * 2) config.toml 的 [model_providers.*]（只有 provider 名，没有模型 id）
   */
  private codexModels(): DiscoveredModel[] {
    const home = homedir();

    // 1) cc-switch catalog
    const catalog = join(home, '.codex', 'cc-switch-model-catalog.json');
    if (existsSync(catalog)) {
      try {
        const raw = JSON.parse(readFileSync(catalog, 'utf8'));
        const list: any[] = Array.isArray(raw?.models) ? raw.models : [];
        const out = list
          .map((it) => ({
            modelId: String(it?.slug ?? it?.id ?? ''),
            label: String(it?.display_name ?? it?.slug ?? ''),
            contextWindow: it?.context_window ?? undefined,
            maxTokens: it?.auto_compact_token_limit ?? undefined,
          }))
          .filter((it) => it.modelId);
        if (out.length) return out;
      } catch (err) {
        this.logger.warn(`读 codex catalog 失败：${(err as Error).message}`);
      }
    }

    // 2) config.toml 的 provider 段（拿到的是端点不是模型，标出来避免误导）
    const toml = join(home, '.codex', 'config.toml');
    if (existsSync(toml)) {
      try {
        const text = readFileSync(toml, 'utf8');
        const names = Array.from(text.matchAll(/^\[model_providers\.([^\]]+)\]/gm)).map((x) => x[1]);
        return names.map((n) => ({ modelId: `provider:${n}`, label: `provider ${n}（需手填模型 id）` }));
      } catch (err) {
        this.logger.warn(`读 codex config 失败：${(err as Error).message}`);
      }
    }
    return [];
  }

  async chat(m: LlmModelRow, req: ChatRequest): Promise<ChatResult> {
    this.assertBridgeEnabled(m);
    const { name, path } = this.bin(m);
    if (isEngineDisabled(name, ownerScopeKey((m as any).owner_type || 'user', (m as any).owner_user_id || ''))) throw new Error(`引擎 ${name} 已在本地桥接中禁用，请先启用开关`);
    const modelId = m.model_id || '';
    const full = `${req.system}\n\n---\n\n${req.prompt}`;
    const timeoutMs = req.timeoutMs ?? runtimeConfigNumber('model.codex_timeout_ms', 90_000);

    if (name === 'codex') {
      // 复用现有 codex 通道的调用形状：-o 落文件读回，stdin 必须 ignore（否则 codex 挂住等输入）
      const out = await this.codexExec(path || 'codex', full, timeoutMs, modelId);
      return { text: out, modelId: modelId || 'codex:default' };
    }

    // 其余 agent 统一查 BRIDGE_AGENTS 的 chat 配方（claude / gemini / grok / pi / mcode / opencode）
    const spec = BRIDGE_AGENTS.find((a) => a.id === name);
    if (spec?.chat) {
      const text = await this.exec(path || spec.bin, spec.chat(modelId, full), timeoutMs);
      return { text, modelId: modelId || `${spec.id}:default` };
    }

    // 没登记过的 CLI 名：沿用 opencode 的形状兜底（老行为，别断）
    const args = ['run'];
    if (modelId) args.push('--model', modelId);
    args.push(full);
    const text = await this.exec(path || 'opencode', args, timeoutMs);
    return { text, modelId: modelId || 'opencode:default' };
  }

  private async codexExec(bin: string, prompt: string, timeoutMs: number, modelId = ''): Promise<string> {
    const { mkdtemp, readFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(join(tmpdir(), 'metadream-bridge-'));
    const out = join(dir, 'answer.txt');
    try {
      // 自动同步出来的每个 codex 模型行都有自己的 model_id，调用时用 -m 指定；空则用 codex 默认
      const args = ['exec', '--skip-git-repo-check', ...(modelId ? ['-m', modelId] : []), '-o', out, prompt];
      await this.exec(bin, args, timeoutMs, undefined, dir);
      return (await readFile(out, 'utf8')).trim() || '';
    } catch {
      return '';
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** spawn 一次 CLI，返回 stdout（失败/超时一律空串，不抛穿） */
  private exec(
    bin: string,
    args: string[],
    timeoutMs: number,
    signal?: AbortSignal,
    cwd?: string,
  ): Promise<string> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (v: string) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(bin, args, {
          stdio: ['ignore', 'pipe', 'pipe'], // stdin 必须 ignore：codex 检测到可读 stdin 会一直等
          env: bridgeChildEnv(),
          cwd,
        });
      } catch {
        return finish('');
      }
      const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
      const onAbort = () => child.kill('SIGTERM');
      signal?.addEventListener('abort', onAbort, { once: true });

      let out = '';
      child.stdout?.on('data', (d) => {
        out += String(d);
      });
      child.stderr?.on('data', (d) => this.logger.debug(`[${bin}] ${String(d).slice(0, 300)}`));
      child.on('error', () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        finish('');
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        finish(code === 0 ? out.trim() : '');
      });
    });
  }

  async probe(m: LlmModelRow): Promise<ProbeResult> {
    const started = Date.now();
    const { name, path } = this.bin(m);
    // workbuddy 没有同名 CLI，探测的是它接入模型用的 codebuddy
    const bin = path || (name === 'workbuddy' ? 'codebuddy' : name);
    const version = await this.exec(bin, ['--version'], 3000);
    if (!version) {
      return { ok: false, latencyMs: Date.now() - started, detail: `未发现可执行 ${bin}（或 --version 失败）` };
    }
    let models: DiscoveredModel[] = [];
    try {
      models = await this.listModels(m);
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - started, detail: (e as Error).message };
    }
    const latencyMs = Date.now() - started;
    return {
      ok: true,
      latencyMs,
      detail: models.length
        ? `${bin} ${version.split('\n')[0]}，发现 ${models.length} 个模型`
        : `${bin} ${version.split('\n')[0]}，但无法自动发现模型（请手填 model_id）`,
      models,
    };
  }
}
