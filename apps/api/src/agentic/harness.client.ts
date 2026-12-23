import { Injectable, Logger } from '@nestjs/common';
import { signRequest, signUserTicket } from '../security';
import { TraceService } from '../trace';
import { runtimeConfigBool, runtimeConfigString } from '../config-center/runtime-config';

/**
 * Python AI Agent（FastAPI）无状态决策客户端。
 *
 * NestJS 侧 run() 把「规划/推理」委托给 Python /ai/harness/decide：
 * - Python 内部跑 tool calling 编排 + SAG2 检索，读写工具经 MCP 门面回呼 NestJS（双鉴权）。
 * - NestJS 只负责：构造视图、发起带双签名的决策请求、把 StepTrace 转成 Saga 可展示的 tool_calls。
 * - 未配置或未启用时优雅降级回本地 AiService 规划（P0 规则兜底仍在）。
 *
 * 契约镜像：apps/agent/app/schemas/agentic.py::HarnessDecideRequest / Envelope
 */
export interface HarnessStepTrace {
  tool_call_id: string;
  name: string;
  ok: boolean;
  arguments?: Record<string, unknown>;
  data?: unknown;
  error?: string;
  error_kind?: string;
  need_confirm?: boolean;
  approval_id?: string;
  ms?: number;
}

export interface HarnessDecision {
  planId: string;
  toolCalls: HarnessStepTrace[];
  answer: string;
  stopReason: string;
  pendingApprovalId: string;
}

const DEFAULT_PY_BASE = 'http://127.0.0.1:8899';
const DEFAULT_PY_PREFIX = '/api';
const TICKET_TTL = 120;

@Injectable()
export class HarnessClient {
  private readonly logger = new Logger(HarnessClient.name);
  constructor(private readonly trace: TraceService) {}

  // 配置中心现读（DB > env 回落 > 默认），后台改完热生效，不再构造期冻结
  private get base(): string {
    return runtimeConfigString('agent.base_url', DEFAULT_PY_BASE).replace(/\/$/, '');
  }
  private get prefix(): string {
    return runtimeConfigString('agent.api_prefix', DEFAULT_PY_PREFIX).replace(/\/$/, '') || DEFAULT_PY_PREFIX;
  }
  private get apiKey(): string {
    return runtimeConfigString('security.backend_api_key').trim();
  }
  private get ticketSecret(): string {
    return runtimeConfigString('security.ticket_secret').trim();
  }
  private get enabled(): boolean {
    // 显式开关或 env 显式给 base 才启用；默认关，避免没起 Python 时 Copilot 卡 6s。
    return runtimeConfigBool('agent.harness_enabled') || !!process.env.AI_AGENT_BASE_URL;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * 请求 Python 单步决策。返回 null 表示未启用/失败，调用方应降级到本地规划。
   */
  async decide(input: {
    planId: string;
    userId: string;
    view: Record<string, unknown>;
    goal: string;
    history: Array<{ role: string; content: string }>;
    traceparent?: string;
  }): Promise<HarnessDecision | null> {
    if (!this.enabled) return null;

    const path = `${this.prefix}/ai/harness/decide`;
    const body = JSON.stringify({
      planId: input.planId,
      userId: input.userId,
      view: input.view ?? {},
      goal: input.goal ?? '',
      history: input.history ?? [],
    });
    const bodyBuf = Buffer.from(body, 'utf8');

    // 出站双签：服务签名覆盖原始 body 字节 + 用户票据（120s）。
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) {
      const sig = signRequest({ secret: this.apiKey, method: 'POST', path, body: bodyBuf });
      Object.assign(headers, sig);
    }
    if (this.ticketSecret && input.userId) {
      const ticket = signUserTicket(input.userId, this.ticketSecret, TICKET_TTL);
      if (ticket) headers['Authorization'] = `Bearer ${ticket}`;
    }
    // W3C Trace Context：延续入站链路，生成子 span（无入站则新建）
    Object.assign(headers, this.trace.childHeaders(input.traceparent));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const resp = await fetch(`${this.base}${path}`, {
        method: 'POST',
        headers,
        body: bodyBuf,
        signal: controller.signal,
      });
      if (!resp.ok) {
        this.logger.warn(`harness/decide HTTP ${resp.status}`);
        return null;
      }
      const env = (await resp.json()) as { success?: boolean; data?: HarnessDecision; message?: string };
      if (!env?.success || !env?.data) {
        this.logger.warn(`harness/decide 返回失败：${env?.message ?? '无 data'}`);
        return null;
      }
      return env.data;
    } catch (err) {
      this.logger.warn(`harness/decide 调用失败（降级本地）：${err instanceof Error ? err.message : String(err)}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
