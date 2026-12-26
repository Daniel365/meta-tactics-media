import { Injectable, Logger, Optional } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../../system/config.service';
import { runtimeConfigNumber, runtimeConfigString } from '../../config-center/runtime-config';
import type { ChatRequest, ChatResult, ModelAdapter } from './adapter.interface';
import { describeChatError, openAiChat } from './adapter.interface';
import type { DiscoveredModel, LlmModelRow, ProbeResult } from '../models.entity';

/**
 * 内置通道：平台自己的凭据，按积分计费。
 *
 * 兼容策略（P1 硬要求：行为与改造前完全一致）：
 * - 云端：endpoint / model_id 为空时回落到 env 的 OPENAI_BASE_URL / OPENAI_MODEL；
 * - 本地 Agent：环境变量 AI_LOCAL_AGENT=codex 时，**先**走 codex CLI，失败再走云端。
 *   这个顺序和改造前一致，改动它会让现有用户的行为静默变化。
 */
@Injectable()
export class BuiltinAdapter implements ModelAdapter {
  readonly mode = 'builtin' as const;
  private readonly logger = new Logger(BuiltinAdapter.name);

  constructor(@Optional() private readonly config?: ConfigService) {}

  providerInfo(m: LlmModelRow) {
    return { id: m.provider || 'builtin', name: m.label };
  }

  async listModels(): Promise<DiscoveredModel[]> {
    return [];
  }

  /**
   * 配置读取：ConfigService（DB > env > 默认）优先，保留 process.env 兜底——
   * ConfigService 拿不到（单测里手动 new、模块未加载）时行为不变，不会崩。
   *
   * 改造前这里直接读 process.env，和 AiService 的 `config.get() ?? process.env` 是两套源，
   * 页面改了 OPENAI_BASE_URL 之后这条链路仍用旧值。
   */
  private cfg(key: string, fallback = ''): string {
    const fromConfig = this.config?.get(key);
    if (fromConfig) return fromConfig;
    return process.env[key] || fallback;
  }

  private env() {
    return {
      base: this.cfg('OPENAI_BASE_URL'),
      key: this.cfg('OPENAI_API_KEY'),
      model: this.cfg('OPENAI_MODEL', 'doubao-seed-2-1-pro-260915'),
      localAgent: runtimeConfigString('model.local_agent'),
      codexBin: runtimeConfigString('model.codex_bin', 'codex'),
      codexTimeout: runtimeConfigNumber('model.codex_timeout_ms', 90_000),
    };
  }

  /** 本机 Codex CLI 非交互执行：用户自己的账户/配置，产物是真实模型输出而非模板 */
  private async codexComplete(prompt: string, system: string): Promise<string> {
    const { codexBin, codexTimeout } = this.env();
    const dir = await mkdtemp(join(tmpdir(), 'metadream-ai-'));
    const out = join(dir, 'answer.txt');
    const full = `${system}\n\n---\n\n${prompt}`;
    try {
      return await new Promise<string>((resolve) => {
        // 用 spawn + stdin:'ignore'：codex 检测到可读 stdin 会一直等待额外输入，
        // execFile 的 pipe stdin 会卡住（实测挂死）。别改成 pipe。
        const child = spawn(codexBin, ['exec', '--skip-git-repo-check', '-o', out, full], {
          cwd: dir,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env },
        });
        let settled = false;
        const finish = (v: string) => {
          if (!settled) {
            settled = true;
            resolve(v);
          }
        };
        const timer = setTimeout(() => child.kill('SIGTERM'), codexTimeout);
        child.on('error', () => {
          clearTimeout(timer);
          finish('');
        });
        child.on('close', async (code) => {
          clearTimeout(timer);
          if (code !== 0) return finish('');
          try {
            finish((await readFile(out, 'utf8')).trim() || '');
          } catch {
            finish('');
          }
        });
      });
    } catch {
      return '';
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async chat(m: LlmModelRow, req: ChatRequest): Promise<ChatResult> {
    const e = this.env();

    // 1) 本地 Agent 优先（保持改造前的顺序）
    if (e.localAgent === 'codex') {
      const out = await this.codexComplete(req.prompt, req.system);
      if (out) return { text: out, modelId: `codex:${m.key}` };
      // 本地 Agent 失败则继续尝试云端 provider
    }

    // 2) 云端 OpenAI-compatible
    const base = m.endpoint || e.base;
    const key = e.key;
    const model = m.model_id || e.model;
    if (!base || !key) return { text: '', modelId: model, error: '内置通道未配置模型地址或密钥' };

    try {
      const text = await openAiChat({
        baseUrl: base,
        apiKey: key,
        model,
        system: req.system,
        prompt: req.prompt,
        temperature: req.temperature,
        timeoutMs: req.timeoutMs,
      });
      return { text, modelId: model };
    } catch (err) {
      this.logger.warn(`builtin 调用失败：${(err as Error).message}`);
      return { text: '', modelId: model, error: describeChatError(err, req.timeoutMs) };
    }
  }

  async probe(m: LlmModelRow): Promise<ProbeResult> {
    const started = Date.now();
    const e = this.env();
    const base = m.endpoint || e.base;
    if (e.localAgent === 'codex') {
      const has = await this.whichBin(e.codexBin);
      return {
        ok: has,
        latencyMs: Date.now() - started,
        detail: has ? `本机 ${e.codexBin} 可用` : `未发现 ${e.codexBin}，且云端未配置`,
      };
    }
    if (!base || !e.key) {
      return { ok: false, latencyMs: Date.now() - started, detail: '未配置 OPENAI_BASE_URL / OPENAI_API_KEY' };
    }
    return { ok: true, latencyMs: Date.now() - started, detail: `云端 ${base}（未实际请求）` };
  }

  private whichBin(bin: string): Promise<boolean> {
    return new Promise((resolve) => {
      const child = spawn(bin, ['--version'], { stdio: 'ignore' });
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        resolve(false);
      }, 3000);
      child.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });
  }
}
