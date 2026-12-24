import { Injectable, Logger, Optional } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { ConfigService } from '../system/config.service';
import { runtimeConfigString } from '../config-center/runtime-config';
import { ROUTE_KEY_SPEC, routeChain, type ModelKind, type TextRouteKey } from '../common/catalog/route-keys';
import type { LlmModelRow, ModelMode } from './models.entity';
import type { ChatRequest, ChatResult, ModelAdapter } from './adapters/adapter.interface';
import { BuiltinAdapter } from './adapters/builtin.adapter';
import { ByokAdapter } from './adapters/byok.adapter';
import { BridgeAdapter } from './adapters/bridge.adapter';

export interface ResolvedRoute {
  row: LlmModelRow | null;
  adapter: ModelAdapter | null;
  degraded: boolean;
  degradedReason?: string;
  /** 实际命中的层级 */
  resolvedFrom: 'workspace' | 'user' | 'env' | 'template';
  /** 链上实际命中的键（可能是 routeKey 的祖先） */
  resolvedKey: TextRouteKey;
}

export interface ChatOptions extends ChatRequest {
  routeKey: TextRouteKey;
  workspaceId: string;
  ownerUserId?: string;
  /** 显式覆盖（用户在对话里临时切模型），优先于路由 */
  modelKey?: string;
}

/**
 * 模型路由表：业务只认 routeKey，不认具体通道。
 *
 * 解析沿 ROUTE_KEY_SPEC.parent 链走。代码里**不出现 'global' 字面量**——
 * 根是由 `ROUTE_KEY_SPEC.global.parent === null` 这个数据决定的。
 */
@Injectable()
export class ModelRegistry {
  private readonly logger = new Logger(ModelRegistry.name);
  private readonly adapters: Record<ModelMode, ModelAdapter>;

  constructor(
    private readonly db: StorageService,
    builtin: BuiltinAdapter,
    byok: ByokAdapter,
    bridge: BridgeAdapter,
    /** @Optional 只是防御：ConfigService 来自 @Global 的 SystemModule，正常必然注入成功 */
    @Optional() private readonly config?: ConfigService,
  ) {
    this.adapters = { builtin, byok, bridge };
  }

  adapterOf(mode: ModelMode): ModelAdapter {
    return this.adapters[mode] ?? this.adapters.builtin;
  }

  /**
   * 按 key 取模型行：本人行 > 工作台共享行 > 平台行。
   * 无 owner 上下文的旧内部调用：平台行优先；无平台行且该 key 只有一个用户行时回落该行
   * （单用户存量兼容），多用户同 key 时不猜、返回 undefined 防串号。
   */
  findModel(key: string, workspaceId = '', ownerUserId = '', ownerType: 'user' | 'admin' = 'user'): LlmModelRow | undefined {
    if (!key) return undefined;
    if (ownerUserId) {
      const mine = this.db.get<LlmModelRow>(
        'SELECT * FROM llm_models WHERE owner_type=? AND owner_user_id=? AND key=?',
        ownerType, ownerUserId, key,
      );
      if (mine) return mine;
    }
    if (workspaceId && ownerType === 'user') {
      // 工作台共享只认 user/platform 行：管理员资产永不经工作台共享漏到用户端
      const shared = this.db.get<LlmModelRow>(
        "SELECT * FROM llm_models WHERE workspace_id=? AND key=? AND owner_type IN ('user','platform') ORDER BY CASE owner_type WHEN 'user' THEN 0 ELSE 1 END LIMIT 1",
        workspaceId, key,
      );
      if (shared) return shared;
    }
    const platform = this.db.get<LlmModelRow>(
      "SELECT * FROM llm_models WHERE owner_type='platform' AND workspace_id='' AND key=?",
      key,
    );
    if (platform) return platform;
    if (!ownerUserId) {
      const userRows = this.db.all<LlmModelRow>(
        "SELECT * FROM llm_models WHERE owner_type='user' AND key=?", key,
      );
      if (userRows.length === 1) return userRows[0];
    }
    return undefined;
  }

  /** 可见集：平台行 ∪ 本人行 ∪ 共享给我工作台的行；同 key 本人>共享>平台 */
  listModels(workspaceId = '', ownerUserId = '', ownerType: 'user' | 'admin' = 'user'): LlmModelRow[] {
    // 可见集：平台 ∪ 本人（user/admin 各自）∪（仅 user）共享给我工作台的 user 行
    const rows = this.db.all<LlmModelRow>(
      `SELECT * FROM llm_models
       WHERE owner_type='platform'
          OR (?<>'' AND owner_type=? AND owner_user_id=?)
          OR (?='user' AND ?<>'' AND owner_type='user' AND workspace_id=?)
       ORDER BY sort_order, key`,
      ownerUserId || '', ownerType, ownerUserId || '',
      ownerType, workspaceId || '', workspaceId || '',
    );
    const rank = (r: LlmModelRow) =>
      ownerUserId && r.owner_type === ownerType && r.owner_user_id === ownerUserId
        ? 0
        : r.owner_type === 'user'
          ? 1
          : 2;
    const byKey = new Map<string, LlmModelRow>();
    for (const r of rows) {
      const cur = byKey.get(r.key);
      if (!cur || rank(r) < rank(cur)) byKey.set(r.key, r);
    }
    return [...byKey.values()].sort((a, b) => a.sort_order - b.sort_order || a.key.localeCompare(b.key));
  }

  private routeRow(workspaceId: string, surface: TextRouteKey, kind: ModelKind): string {
    const row = this.db.get<{ model_key: string }>(
      // 管理员个人路由（owner_type='admin'）不参与用户端解析
      "SELECT model_key FROM llm_scene_routes WHERE workspace_id=? AND surface=? AND kind=? AND owner_type IN ('platform','user')",
      workspaceId || '',
      surface,
      kind,
    );
    return row?.model_key ?? '';
  }

  /**
   * 按路由键解析模型。
   *
   * 顺序：沿 parent 链，每级先看工作台、再看用户级；
   * 命中但被禁用 → 记 degraded 并继续往下；配了 bridge 但该键不允许 → 跳过继续往下。
   * 链走完 → env 兼容 → 模板兜底。
   */
  resolveRoute(routeKey: TextRouteKey, workspaceId = '', kind: ModelKind = 'text'): ResolvedRoute {
    let degraded = false;
    let degradedReason: string | undefined;

    for (const key of routeChain(routeKey)) {
      const spec = ROUTE_KEY_SPEC[key];
      if (!spec.kinds.includes(kind)) continue;

      for (const [level, wsId] of [
        ['workspace', workspaceId],
        ['user', ''],
      ] as const) {
        if (level === 'workspace' && !workspaceId) continue;
        const modelKey = this.routeRow(wsId, key, kind);
        if (!modelKey) continue;

        const row = this.findModel(modelKey, wsId);
        if (!row) {
          degraded = true;
          degradedReason = `路由指向的模型 ${modelKey} 已不存在`;
          continue;
        }
        // 能力约束：polish 这类键不允许本地 CLI，配了也跳过
        if (row.mode === 'bridge' && !spec.allowsBridge) {
          degraded = true;
          degradedReason = `${spec.label}不允许走本地 CLI（冷启动慢），已跳过 ${row.key}`;
          continue;
        }
        if (!row.enabled) {
          degraded = true;
          degradedReason = `模型 ${row.key} 已停用`;
          continue;
        }
        return {
          row,
          adapter: this.adapterOf(row.mode),
          degraded,
          degradedReason,
          resolvedFrom: level,
          resolvedKey: key,
        };
      }
    }

    // env 兼容：老部署只配了 OPENAI_* 时，行为保持不变
    const envRow = this.envFallbackRow(kind);
    if (envRow) {
      return {
        row: envRow,
        adapter: this.adapters.builtin,
        degraded,
        degradedReason,
        resolvedFrom: 'env',
        resolvedKey: 'global',
      };
    }

    return { row: null, adapter: null, degraded, degradedReason, resolvedFrom: 'template', resolvedKey: routeKey };
  }

  /**
   * 配置读取：ConfigService（DB > env > 默认）优先，ConfigService 不可用时回落 process.env。
   *
   * 改造前这里直接读 process.env，而 AiService / 系统配置页走 ConfigService，
   * 结果就是「页面显示已配置，ai.live 却是 false」——两套源各算各的。
   */
  private cfg(key: string, fallback = ''): string {
    const fromConfig = this.config?.get(key);
    if (fromConfig) return fromConfig;
    return process.env[key] || fallback;
  }

  /**
   * env 兜底行：不代表任何数据库记录，只是把 env 包装成可复用的形状。
   * key 用 `__env__` 前缀，避免和真实模型 key 撞。
   */
  private envFallbackRow(kind: ModelKind): LlmModelRow | null {
    if (kind !== 'text') return null; // env 只覆盖文本；生图走即梦固定通道
    const base = this.cfg('OPENAI_BASE_URL');
    const key = this.cfg('OPENAI_API_KEY');
    const localAgent = runtimeConfigString('model.local_agent');
    const model = this.cfg('OPENAI_MODEL');
    if (!localAgent && !(base && key)) return null;
    const ts = new Date(0).toISOString();
    return {
      id: '__env__',
      key: '__env__',
      label: localAgent ? `本机 ${localAgent}` : `env ${model || 'default'}`,
      mode: 'builtin',
      kind: 'text',
      provider: 'env',
      endpoint: base,
      model_id: model,
      secret_ref: '',
      capabilities: '{}',
      credit_multiplier: 1,
      enabled: 1,
      fallback: 'none',
      workspace_id: '',
      sort_order: 0,
      source: 'env',
      group_key: '',
      owner_type: 'platform',
      owner_user_id: '',
      instance_id: '',
      created_at: ts,
      updated_at: ts,
    };
  }

  /** 业务唯一入口：按 routeKey 选模型并调用 */
  async chat(
    opts: ChatOptions,
  ): Promise<ChatResult & { resolvedFrom: string; resolvedKey: TextRouteKey; degraded: boolean; degradedReason?: string }> {
    const resolved = opts.modelKey
      ? this.resolveExplicit(opts.modelKey, opts.workspaceId, opts.ownerUserId ?? '')
      : this.resolveRoute(opts.routeKey, opts.workspaceId, 'text');

    if (!resolved.row || !resolved.adapter) {
      return {
        text: '',
        modelId: '',
        resolvedFrom: resolved.resolvedFrom,
        resolvedKey: resolved.resolvedKey,
        degraded: resolved.degraded,
        ...(resolved.degradedReason ? { degradedReason: resolved.degradedReason } : {}),
      };
    }

    const req = {
      system: opts.system,
      prompt: opts.prompt,
      temperature: opts.temperature,
      timeoutMs: opts.timeoutMs,
    };
    const result = await resolved.adapter.chat(resolved.row, req);

    // 桥接失败的处理是**显式**的：默认不降级，宁可失败也不把用户内容悄悄发到云端。
    // 只有用户自己把该模型的 fallback 设成 'builtin'，才回落到内置通道。
    if (!result.text && resolved.row.mode === 'bridge') {
      const policy = resolved.row.fallback === 'builtin' ? 'builtin' : 'none';
      if (policy === 'builtin') {
        const envRow = this.envFallbackRow('text');
        if (envRow) {
          const fb = await this.adapters.builtin.chat(envRow, req);
          if (fb.text) {
            return {
              ...fb,
              resolvedFrom: 'env',
              resolvedKey: 'global',
              degraded: true,
              degradedReason: `本机 ${resolved.row.label} 未返回结果，已按设置回落到内置通道`,
            };
          }
        }
        return {
          text: '',
          modelId: resolved.row.model_id || '',
          resolvedFrom: resolved.resolvedFrom,
          resolvedKey: resolved.resolvedKey,
          degraded: true,
          degradedReason: `本机 ${resolved.row.label} 未返回结果，回落内置通道也没有可用模型`,
        };
      }
      // fallback = 'none'：明确告诉上层「本机不可用」，由它走模板兜底
      return {
        text: '',
        modelId: resolved.row.model_id || '',
        resolvedFrom: resolved.resolvedFrom,
        resolvedKey: resolved.resolvedKey,
        degraded: true,
        degradedReason: `本机 ${resolved.row.label} 未返回结果（未开启回落云端，数据未出境）`,
      };
    }

    return {
      ...result,
      resolvedFrom: resolved.resolvedFrom,
      resolvedKey: resolved.resolvedKey,
      degraded: resolved.degraded,
      ...(resolved.degradedReason ? { degradedReason: resolved.degradedReason } : {}),
    };
  }

  /**
   * 计费倍率：某环节当前生效模型的倍率。
   *
   * 内置模型按倍率折算积分；byok / bridge 一律 0——用户已经用自己的账户/额度付过钱，
   * 再扣平台积分是重复收费。报价和执行共用这一个函数，两处不可能漂移。
   */
  multiplierFor(routeKey: TextRouteKey, workspaceId = '', kind: ModelKind = 'text'): {
    multiplier: number;
    mode: ModelMode | null;
    modelKey: string;
  } {
    const r = this.resolveRoute(routeKey, workspaceId, kind);
    if (!r.row) return { multiplier: 1, mode: null, modelKey: '' };
    if (r.row.mode === 'byok' || r.row.mode === 'bridge') {
      return { multiplier: 0, mode: r.row.mode, modelKey: r.row.key };
    }
    return {
      multiplier: Number(r.row.credit_multiplier) || 1,
      mode: r.row.mode,
      modelKey: r.row.key,
    };
  }

  /** 显式指定模型的计费倍率（成稿页选模型）：与 multiplierFor 同口径，byok/bridge 为 0 */
  multiplierForModel(modelKey: string, workspaceId = '', ownerUserId = ''): {
    multiplier: number;
    mode: ModelMode | null;
    modelKey: string;
    valid: boolean;
    reason?: string;
  } {
    const row = this.findModel(modelKey, workspaceId, ownerUserId);
    if (!row) return { multiplier: 1, mode: null, modelKey: '', valid: false, reason: `模型 ${modelKey} 不存在` };
    if (!row.enabled) return { multiplier: 1, mode: row.mode, modelKey: row.key, valid: false, reason: `模型 ${row.label} 已停用` };
    if ((row as any).kind && (row as any).kind !== 'text') {
      return { multiplier: 1, mode: row.mode, modelKey: row.key, valid: false, reason: `模型 ${row.label} 不是文本模型` };
    }
    if (row.mode === 'byok' || row.mode === 'bridge') {
      return { multiplier: 0, mode: row.mode, modelKey: row.key, valid: true };
    }
    return { multiplier: Number(row.credit_multiplier) || 1, mode: row.mode, modelKey: row.key, valid: true };
  }

  /** 显式指定模型（对话内临时切换）：同样受能力约束 */
  resolveExplicit(modelKey: string, workspaceId = '', ownerUserId = ''): ResolvedRoute {
    const row = this.findModel(modelKey, workspaceId, ownerUserId);
    if (!row) {
      return { row: null, adapter: null, degraded: true, degradedReason: `模型 ${modelKey} 不存在`, resolvedFrom: 'template', resolvedKey: 'global' };
    }
    if (!row.enabled) {
      return { row: null, adapter: null, degraded: true, degradedReason: `模型 ${modelKey} 已停用`, resolvedFrom: 'template', resolvedKey: 'global' };
    }
    return {
      row,
      adapter: this.adapterOf(row.mode),
      degraded: false,
      resolvedFrom: row.workspace_id ? 'workspace' : 'user',
      resolvedKey: 'global',
    };
  }
}
