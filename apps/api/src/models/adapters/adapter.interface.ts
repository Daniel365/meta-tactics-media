import type { DiscoveredModel, LlmModelRow, ModelMode, ProbeResult } from '../models.entity';

export interface ChatRequest {
  system: string;
  prompt: string;
  temperature?: number;
  /** 超时（毫秒）；缺省由 adapter 决定 */
  timeoutMs?: number;
}

export interface ChatResult {
  text: string;
  /** 实际用到的模型 id，便于日志归因 */
  modelId: string;
  /** 调用失败的真实原因（超时/HTTP/网络）；text 为空时上层据此明示，不再误报「未配置」 */
  error?: string;
}

/** adapter 共用：把 fetch 异常翻成人话，超时单独点名 */
export function describeChatError(err: unknown, timeoutMs?: number): string {
  const e = err as Error;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
    return `调用超时（${Math.round((timeoutMs ?? 60_000) / 1000)} 秒内未返回，母稿较长或模型较慢）`;
  }
  return String(e?.message ?? err ?? '未知错误').slice(0, 200);
}

/**
 * 模型通道适配器。
 *
 * 契约对齐 DeepSeek Harness 的 LlmAdapter，但只保留本项目需要的部分：
 *   providerInfo / listModels / chat / probe。
 * 三种 mode 各一个实现，业务代码只认 ModelRegistry，不认具体通道。
 */
export interface ModelAdapter {
  readonly mode: ModelMode;

  /** 展示元数据 */
  providerInfo(m: LlmModelRow): { id: string; name: string };

  /** 拉模型目录：bridge / byok 需要；builtin 返回空数组表示「不需要发现」。force 跳过缓存（界面点刷新时） */
  listModels(m: LlmModelRow, signal?: AbortSignal, force?: boolean): Promise<DiscoveredModel[]>;

  /** 真正发一次调用 */
  chat(m: LlmModelRow, req: ChatRequest): Promise<ChatResult>;

  /** 连通性探测 */
  probe(m: LlmModelRow): Promise<ProbeResult>;
}

/** adapter 共用：OpenAI-compatible /chat/completions 一次调用 */
export async function openAiChat(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  prompt: string;
  temperature?: number;
  timeoutMs?: number;
  maxTokens?: number;
}): Promise<string> {
  const url = `${opts.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
    body: JSON.stringify({
      model: opts.model,
      messages: [
        { role: 'system', content: opts.system },
        { role: 'user', content: opts.prompt },
      ],
      temperature: opts.temperature ?? 0.8,
      ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
  }
  const json: any = await res.json();
  return json?.choices?.[0]?.message?.content?.trim() ?? '';
}
