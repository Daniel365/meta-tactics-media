import { Injectable, Logger } from '@nestjs/common';
import type { ChatRequest, ChatResult, ModelAdapter } from './adapter.interface';
import { describeChatError, openAiChat } from './adapter.interface';
import type { DiscoveredModel, LlmModelRow, ProbeResult } from '../models.entity';
import { SecretsService } from '../secrets.service';

/**
 * 自备 Key 通道：用户自己的厂商账户，**不扣积分**（用户已经自己付过钱）。
 *
 * 协议（存模型行 capabilities.protocol，实例 advanced 同步一份）：
 * - openai_chat / volcengine：GET {base}/models + POST {base}/chat/completions，Bearer
 * - openai_responses：GET {base}/models + POST {base}/responses，Bearer
 * - anthropic：GET {base}/v1/models + POST {base}/v1/messages，x-api-key
 * - gemini：GET {base}/v1beta/models + POST {base}/v1beta/models/{model}:generateContent，x-goog-api-key
 *
 * 失败即失败，不回落平台凭据——否则等于拿平台的 key 偷偷替用户跑，是事故不是降级。
 */
export const BYOK_PROTOCOLS = ['openai_chat', 'openai_responses', 'anthropic', 'gemini', 'volcengine'] as const;
export type ByokProtocol = (typeof BYOK_PROTOCOLS)[number];

export function normalizeProtocol(raw: unknown): ByokProtocol {
  const p = String(raw ?? '').trim();
  return (BYOK_PROTOCOLS as readonly string[]).includes(p) ? (p as ByokProtocol) : 'openai_chat';
}

@Injectable()
export class ByokAdapter implements ModelAdapter {
  readonly mode = 'byok' as const;
  private readonly logger = new Logger(ByokAdapter.name);

  constructor(private readonly secrets: SecretsService) {}

  providerInfo(m: LlmModelRow) {
    return { id: m.provider || 'byok', name: m.label };
  }

  private creds(m: LlmModelRow) {
    let caps: any = {};
    try { caps = JSON.parse(m.capabilities || '{}'); } catch { /* ignore */ }
    return {
      base: (m.endpoint || '').replace(/\/+$/, ''),
      key: this.secrets.get(m.secret_ref),
      model: m.model_id || '',
      protocol: normalizeProtocol(caps.protocol),
      maxTokens: Number(caps.maxTokens ?? caps.max_output ?? 0) || 0,
    };
  }

  /** 拉目录。非 2xx 抛错（带状态），调用方据此区分密钥错/端点错/无目录。 */
  async listModels(m: LlmModelRow, signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const { base, key, protocol } = this.creds(m);
    if (!base || !key) throw new Error('API 地址或密钥未填写');
    const sig = signal ?? AbortSignal.timeout(15_000);
    let url: string;
    let headers: Record<string, string>;
    if (protocol === 'anthropic') {
      url = `${base}/v1/models`;
      headers = { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
    } else if (protocol === 'gemini') {
      url = `${base}/v1beta/models`;
      headers = { 'x-goog-api-key': key };
    } else {
      url = `${base}/models`;
      headers = { authorization: `Bearer ${key}` };
    }
    const res = await fetch(url, { headers, signal: sig, redirect: 'manual' });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`获取模型失败 HTTP ${res.status}${body ? `：${body.slice(0, 160)}` : ''}`);
    }
    const json: any = await res.json().catch(() => null);
    const list: any[] = Array.isArray(json?.data) ? json.data
      : Array.isArray(json?.models) ? json.models
      : Array.isArray(json) ? json : [];
    return list
      .map((it) => {
        const rawId = String(it?.id ?? it?.name ?? '');
        const modelId = rawId.replace(/^models\//, '');
        return {
          modelId,
          label: String(it?.display_name ?? it?.displayName ?? modelId),
          contextWindow: it?.context_window ?? it?.contextWindow ?? it?.inputTokenLimit,
          maxTokens: it?.max_tokens ?? it?.maxTokens ?? it?.outputTokenLimit,
        };
      })
      .filter((it) => it.modelId);
  }

  async chat(m: LlmModelRow, req: ChatRequest): Promise<ChatResult> {
    const { base, key, model, protocol, maxTokens } = this.creds(m);
    if (!base || !key || !model) {
      this.logger.warn(`byok 模型 ${m.key} 凭据不完整（base/key/model 有空项）`);
      return { text: '', modelId: model, error: '自备模型凭据不完整（地址/密钥/模型有空项）' };
    }
    const timeoutMs = req.timeoutMs ?? 60_000;
    try {
      let text = '';
      if (protocol === 'anthropic') {
        const res = await fetch(`${base}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({
            model,
            max_tokens: maxTokens || 4096,
            system: req.system,
            messages: [{ role: 'user', content: req.prompt }],
            temperature: req.temperature ?? 0.8,
          }),
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'manual',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
        const json: any = await res.json();
        text = (Array.isArray(json?.content) ? json.content : [])
          .filter((c: any) => c?.type === 'text')
          .map((c: any) => String(c.text ?? ''))
          .join('')
          .trim();
      } else if (protocol === 'gemini') {
        const res = await fetch(`${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: req.system }] },
            contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
            generationConfig: {
              temperature: req.temperature ?? 0.8,
              ...(maxTokens ? { maxOutputTokens: maxTokens } : {}),
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'manual',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
        const json: any = await res.json();
        text = (json?.candidates?.[0]?.content?.parts ?? [])
          .map((p: any) => String(p?.text ?? ''))
          .join('')
          .trim();
      } else if (protocol === 'openai_responses') {
        const res = await fetch(`${base}/responses`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model,
            instructions: req.system,
            input: req.prompt,
            temperature: req.temperature ?? 0.8,
            ...(maxTokens ? { max_output_tokens: maxTokens } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'manual',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
        const json: any = await res.json();
        text = String(
          json?.output_text
          ?? (Array.isArray(json?.output) ? json.output : [])
            .flatMap((o: any) => (Array.isArray(o?.content) ? o.content : []))
            .map((c: any) => String(c?.text ?? ''))
            .join(''),
        ).trim();
      } else {
        text = await openAiChat({
          baseUrl: base,
          apiKey: key,
          model,
          system: req.system,
          prompt: req.prompt,
          temperature: req.temperature,
          timeoutMs,
          maxTokens: maxTokens || undefined,
        });
      }
      return { text, modelId: model };
    } catch (err) {
      this.logger.warn(`byok 调用失败（${m.key}）：${(err as Error).message}`);
      return { text: '', modelId: model, error: describeChatError(err, timeoutMs) };
    }
  }

  async probe(m: LlmModelRow): Promise<ProbeResult> {
    const started = Date.now();
    const { base, key, model } = this.creds(m);
    if (!base) return { ok: false, latencyMs: 0, detail: '未填写 API 地址' };
    if (!key) return { ok: false, latencyMs: 0, detail: '密钥缺失或解密失败，请重新填写 API Key' };
    let models: DiscoveredModel[] = [];
    try {
      models = await this.listModels(m);
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - started, detail: (err as Error).message };
    }
    const latencyMs = Date.now() - started;
    if (!models.length) {
      return { ok: true, latencyMs, detail: `连通，但该端点未提供模型目录；当前模型 ${model || '未设置'}` };
    }
    const hit = model && models.some((x) => x.modelId === model);
    return {
      ok: true,
      latencyMs,
      detail: hit
        ? `连通，目录 ${models.length} 个模型，已含 ${model}`
        : `连通，目录 ${models.length} 个模型；${model || '未设置模型'} 不在其中，请核对 model_id`,
      models,
    };
  }
}
