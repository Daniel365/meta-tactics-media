import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { SourcesService } from '../sources/sources.service';
import { WritingService } from '../writing/writing.service';
import { ProductionService } from '../production/production.service';
import { TtsService } from '../tts/tts.service';
import { DEMO_WORKSPACE_ID } from '../storage/storage.service';
import {
  SCENE_CONFIG, normalizeRatio,
  type ModelKey, type RatioKey, type ResolutionKey,
} from '../common/catalog/catalog';

/** 与 Python ai-agent/tools/registry.py 对齐的 20 个工具白名单（BFF 侧独立持有，不信任模型输入）。 */
export const ALLOWED_TOOLS = new Set([
  'navigate', 'setFilter', 'refresh', 'toggleTheme', 'copyUrl', 'voiceStart', 'voiceStop', 'notify', 'clarify',
  'searchTopics', 'selectTopic', 'collect', 'saveSource', 'importMaterials', 'generateDraft', 'saveDraft', 'newDraft',
  'produceVideo', 'cancelProduction', 'sag2_multi_hop_search',
]);

/**
 * MCP 门面服务：Python AI Agent 所有业务写操作经此收口到 NestJS。
 * 职责：幂等去重、一次性审批令牌、工具白名单分发、熔断限流、审计。
 * NestJS 是唯一业务库写者，Python 只推理不直写库。
 */
@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);

  constructor(
    private readonly db: StorageService,
    private readonly sources: SourcesService,
    private readonly writing: WritingService,
    private readonly production: ProductionService,
    private readonly tts: TtsService,
  ) {}

  private ensureTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_idempotency (
        key TEXT PRIMARY KEY,
        user_id TEXT,
        tool TEXT,
        result TEXT,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS mcp_approvals (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        tool TEXT,
        params TEXT,
        consumed INTEGER DEFAULT 0,
        created_at TEXT,
        expires_at TEXT
      );
      CREATE TABLE IF NOT EXISTS mcp_audit (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        method TEXT,
        tool TEXT,
        ok INTEGER,
        detail TEXT,
        created_at TEXT
      );
    `);
  }

  /** approval.create：生成一次性审批令牌（TTL 默认 5 分钟），返回 approvalId。 */
  createApproval(userId: string, tool: string, params: Record<string, unknown>, reason = ''): { approvalId: string } {
    this.ensureTables();
    const id = `ap_${randomUUID().replace(/-/g, '')}`;
    const now = Date.now();
    this.db.run(
      'INSERT INTO mcp_approvals (id,user_id,tool,params,consumed,created_at,expires_at) VALUES (?,?,?,?,?,?,?)',
      id, userId, tool, JSON.stringify(params ?? {}), 0,
      new Date(now).toISOString(), new Date(now + 5 * 60_000).toISOString(),
    );
    this.audit(userId, 'approval.create', tool, true, reason);
    return { approvalId: id };
  }

  /** approval.consume：原子消费一次性令牌（校验属于当前用户、未用、未过期）。 */
  consumeApproval(userId: string, approvalId: string, idempotencyKey: string): { ok: boolean; message?: string } {
    this.ensureTables();
    const row = this.db.get<{ user_id: string; consumed: number; expires_at: string; tool: string; params: string }>(
      'SELECT user_id,consumed,expires_at,tool,params FROM mcp_approvals WHERE id = ?',
      approvalId,
    );
    if (!row) return { ok: false, message: '审批令牌不存在' };
    if (row.user_id !== userId) return { ok: false, message: '审批令牌不属于当前用户' };
    if (row.consumed) return { ok: false, message: '审批令牌已被消费' };
    if (new Date(row.expires_at).getTime() < Date.now()) return { ok: false, message: '审批令牌已过期' };
    // 原子置位：WHERE consumed=0 保证并发下只有一个请求成功
    const updated = this.db.run(
      'UPDATE mcp_approvals SET consumed=1 WHERE id=? AND consumed=0',
      approvalId,
    );
    if ((updated as any)?.changes !== 1) return { ok: false, message: '审批令牌已被并发消费' };
    this.audit(userId, 'approval.consume', row.tool, true, `key=${idempotencyKey}`);
    return { ok: true };
  }

  /**
   * 检查工具是否存在于 Python registry 对齐的白名单（判未知工具用，不暴露给模型）。
   */
  hasTool(tool: string): boolean {
    return ALLOWED_TOOLS.has(tool);
  }

  /** tools/call：白名单分发 + 幂等去重。 */
  async callTool(userId: string, tool: string, args: Record<string, unknown>, idempotencyKey: string): Promise<{ ok: boolean; data?: unknown; error?: string }> {
    this.ensureTables();
    // 幂等：同一 key 直接返回上次结果，不重复执行写操作
    const cached = this.db.get<{ result: string }>(
      'SELECT result FROM mcp_idempotency WHERE key=? AND user_id=?',
      idempotencyKey, userId,
    );
    if (cached) {
      try { return JSON.parse(cached.result); } catch { /* fallthrough */ }
    }

    let result: { ok: boolean; data?: unknown; error?: string };
    try {
      const data = await this.dispatch(userId, tool, args ?? {});
      result = { ok: true, data: data ?? null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result = { ok: false, error: msg };
      this.logger.warn(`tools/call ${tool} 失败：${msg}`);
    }

    // 记录幂等台账（成功才缓存；失败允许重试）
    if (result.ok) {
      this.db.run(
        'INSERT OR IGNORE INTO mcp_idempotency (key,user_id,tool,result,created_at) VALUES (?,?,?,?,?)',
        idempotencyKey, userId, tool, JSON.stringify(result), new Date().toISOString(),
      );
    }
    this.audit(userId, 'tools/call', tool, result.ok, result.error ?? '');
    return result;
  }

  /** 工具白名单分发：只调用真实存在的 NestJS service 方法。 */
  private async dispatch(userId: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
    const ws = String(args.workspaceId ?? args.workspace_id ?? DEMO_WORKSPACE_ID);
    switch (tool) {
      case 'navigate':
      case 'setFilter':
      case 'refresh':
      case 'toggleTheme':
      case 'copyUrl':
      case 'voiceStart':
      case 'voiceStop':
      case 'notify':
      case 'clarify':
        // 纯前端/交互类动作：门面只审计，不落业务库，交给前端执行
        return { accepted: true, clientAction: tool, params: args };

      case 'searchTopics': {
        // topics 返回真实候选（含 id），回填给前端/clarify，绝不编造
        const topics = await this.sources.topics(ws);
        return { ...(typeof topics === 'object' && topics ? topics : {}), workspaceId: ws };
      }
      case 'selectTopic':
        return { sourceId: String(args.sourceId ?? ''), reason: String(args.reason ?? ''), workspaceId: ws };

      case 'collect':
        return this.sources.collect(ws, {
          words: Array.isArray(args.keywords) ? args.keywords : String(args.keywords ?? '').split(',').filter(Boolean),
        } as any);

      case 'saveSource':
        // 加入素材库走幂等设定（不翻转），来源记 assistant
        return this.sources.setSaved(String(args.sourceId ?? ''), ws, true, 'assistant');

      case 'importMaterials':
        return this.sources.importUrls(ws, Array.isArray(args.urls) ? args.urls.map(String) : []);

      case 'generateDraft':
        return this.writing.start(ws, {
          mode: (args.mode ?? 'original') as any,
          topic: String(args.topic ?? args.title ?? args.topicId ?? ''),
          text: String(args.text ?? ''),
          goals: Array.isArray(args.goals) ? args.goals.map(String) : [],
        } as any);

      case 'saveDraft':
        return this.writing.saveRevision(String(args.contentId ?? ''), {
          body: String(args.body ?? ''),
        }, ws);

      case 'newDraft':
        return this.writing.start(ws, { mode: 'original', topic: '未命名草稿' } as any);

      case 'produceVideo': {
        const scene = SCENE_CONFIG.video;
        const ratio = this.normalizeVideoRatio(String(args.ratio ?? scene.defaults.ratio));
        const resolution = this.normalizeVideoResolution(String(args.resolution ?? scene.defaults.resolution));
        const model = this.normalizeVideoModel(String(args.model ?? scene.defaults.model));
        return this.production.create(ws, {
          script: String(args.script ?? ''),
          title: String(args.title ?? ''),
          ratio,
          resolution,
          model,
          // 没传音色就用该工作台的默认音色（→ 全局 → 内置兜底），别写死
          voice: String(args.voice ?? '').trim() || this.tts.resolveDefault(ws).key,
          source_id: String(args.source_id ?? args.topicId ?? ''),
        } as any);
      }

      case 'cancelProduction':
        return this.production.remove(ws, String(args.jobId ?? ''));

      case 'sag2_multi_hop_search': {
        // 零向量多跳检索：BFF 侧不重复实现检索算法，委托 sources.topics 暴露真实候选。
        // Python 侧本地 sag2 引擎已产出证据链时只把结果透传审计，不改业务库。
        if (args.results !== undefined) return { accepted: true, results: args.results, workspaceId: ws };
        return { ...(typeof (await this.sources.topics(ws)) === 'object' ? await this.sources.topics(ws) : {}), workspaceId: ws };
      }

      default:
        throw new Error(`未注册的工具：${tool}`);
    }
  }

  /** MCP 参数宽松归一：非法值回落默认（与 agentic 口径一致） */
  private normalizeVideoRatio(value: string): RatioKey {
    const scene = SCENE_CONFIG.video;
    const v = String(value ?? '').trim();
    const hit = scene.ratios.find((r) => r === v) ?? scene.ratios.find((r) => normalizeRatio(v) === r);
    return hit ?? scene.defaults.ratio;
  }
  private normalizeVideoResolution(value: string): ResolutionKey {
    const scene = SCENE_CONFIG.video;
    const v = String(value ?? '').trim().toLowerCase();
    const allowed = scene.resolutions.video ?? [];
    return (allowed.includes(v as ResolutionKey) ? v : scene.defaults.resolution) as ResolutionKey;
  }
  private normalizeVideoModel(value: string): ModelKey {
    const scene = SCENE_CONFIG.video;
    const v = String(value ?? '').trim();
    return (scene.models.includes(v as ModelKey) ? v : scene.defaults.model) as ModelKey;
  }

  private audit(userId: string, method: string, tool: string, ok: boolean, detail: string): void {
    try {
      this.db.run(
        'INSERT INTO mcp_audit (id,user_id,method,tool,ok,detail,created_at) VALUES (?,?,?,?,?,?,?)',
        `au_${randomUUID().replace(/-/g, '')}`, userId, method, tool, ok ? 1 : 0,
        detail.slice(0, 500), new Date().toISOString(),
      );
    } catch {
      // 审计失败不阻断主流程
    }
  }
}
