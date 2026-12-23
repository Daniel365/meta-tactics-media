import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { MODELS } from '../common/catalog/catalog';
import {
  ROUTE_KEY_SPEC,
  TEXT_ROUTE_KEYS,
  isTextRouteKey,
  routeKeyCoverageError,
  type ModelKind,
  type TextRouteKey,
} from '../common/catalog/route-keys';
import type { DiscoveredModel, LlmModelGroupRow, LlmModelGroupView, LlmModelRow, LlmModelView, ModelMode } from './models.entity';
import { SecretsService } from './secrets.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { ModelRegistry } from './registry.service';
import { detectBridgeAgents, engineLabel, LOCAL_ENGINE_PLUGIN_ID } from '../plugins/local-engines';
import { MODEL_KINDS, kindAllowed, parseKinds, readKindsInput, serializeKinds } from '../common/catalog/model-kinds';

const now = () => new Date().toISOString();
const uid = () => randomUUID().replace(/-/g, '');
const MODES: ModelMode[] = ['builtin', 'byok', 'bridge'];

/** 本地引擎分组建的模型行的 source 标记 */
const ENGINE_GROUP_SOURCE = 'engine-group';
/** 引擎分组模型的 sort_order：排在预置（10–50）和手建（100 上下）之后 */
const ENGINE_MODEL_SORT = 300;

@Injectable()
export class ModelsService implements OnModuleInit {
  private readonly logger = new Logger(ModelsService.name);

  constructor(
    private readonly db: StorageService,
    private readonly secrets: SecretsService,
    private readonly registry: ModelRegistry,
    // BYOK 功能开关（feature.byok_enabled）读取；Optional 防单测/脚本直构时缺失
    @Optional() private readonly dynCfg?: DynamicConfigService,
  ) {}

  /**
   * BYOK 总开关（边界项 1）：后台配置中心 feature.byok_enabled，默认开。
   * 关闭后禁止新建 BYOK 模型、禁止把存量模型切换为 BYOK；存量 BYOK 不受影响。
   * 后台只管开关与聚合统计，永不读取/展示用户 Key（secret_ref 不出 service）。
   */
  private assertByokEnabled() {
    if (this.dynCfg && !this.dynCfg.getBool('feature.byok_enabled', true)) {
      throw new ForbiddenException('BYOK 自带 Key 功能已由管理员关闭');
    }
  }

  /**
   * BYOK 聚合统计（后台系统运维区段用）：只出次数/工作台数聚合，
   * 绝不返回 secret_ref、endpoint 明细或任何 Key 相关字段。
   * 注：当前无逐次调用计量表，route_refs 为场景路由引用数，非调用次数。
   */
  byokStats() {
    const one = (sql: string) => Number(this.db.get<{ c: number }>(sql)?.c ?? 0);
    const byProvider = this.db.all<{ provider: string; c: number }>(
      `SELECT provider, count(*) c FROM llm_models WHERE mode='byok'
       GROUP BY provider ORDER BY c DESC, provider`,
    );
    return {
      enabled: this.dynCfg ? this.dynCfg.getBool('feature.byok_enabled', true) : true,
      total: one(`SELECT count(*) c FROM llm_models WHERE mode='byok'`),
      enabled_count: one(`SELECT count(*) c FROM llm_models WHERE mode='byok' AND enabled=1`),
      workspace_count: one(
        `SELECT count(DISTINCT workspace_id) c FROM llm_models WHERE mode='byok' AND workspace_id<>''`,
      ),
      global_count: one(`SELECT count(*) c FROM llm_models WHERE mode='byok' AND workspace_id=''`),
      route_refs: one(
        `SELECT count(*) c FROM llm_scene_routes r
         WHERE EXISTS (SELECT 1 FROM llm_models m WHERE m.mode='byok' AND m.key=r.model_key)`,
      ),
      by_provider: byProvider.map((r) => ({ provider: r.provider || '未标注', count: Number(r.c) })),
    };
  }

  onModuleInit() {
    const err = routeKeyCoverageError();
    if (err) this.logger.error(`路由词表不自洽：${err}`);
    this.seedBuiltin();
    this.migrateLegacyGenerationModels();
    this.migrateBridgeAutoGroups();
  }

  /**
   * 旧数据迁移：上一轮「桥接自动同步」平铺写入的行（source='bridge-auto'）
   * → 按 provider 归入引擎分组（llm_model_groups engine:<provider> + llm_models.group_key）。
   * 幂等：没有 bridge-auto 行时直接跳过。
   */
  private migrateBridgeAutoGroups() {
    const providers = this.db.all<{ provider: string }>(
      "SELECT DISTINCT provider FROM llm_models WHERE source='bridge-auto' AND workspace_id=''",
    );
    if (!providers.length) return;
    let moved = 0;
    this.db.tx(() => {
      const ts = now();
      for (const p of providers) {
        const engineId = String(p.provider || '').trim();
        if (!engineId) continue;
        const key = `engine:${engineId}`;
        const exists = this.db.get<{ id: string }>(
          'SELECT id FROM llm_model_groups WHERE workspace_id=? AND key=?',
          '',
          key,
        );
        if (!exists) {
          this.db.run(
            `INSERT INTO llm_model_groups
             (id,key,label,source,provider,plugin_id,workspace_id,sort_order,created_at,updated_at)
             VALUES (?,?,?,'local-engine',?,?,'',?,?,?)`,
            `g_${uid()}`,
            key,
            engineLabel(engineId),
            engineId,
            LOCAL_ENGINE_PLUGIN_ID,
            100,
            ts,
            ts,
          );
        }
        const res = this.db.run(
          "UPDATE llm_models SET group_key=?, source=? WHERE source='bridge-auto' AND provider=? AND workspace_id=''",
          key,
          ENGINE_GROUP_SOURCE,
          engineId,
        );
        moved += Number((res as { changes?: number | bigint })?.changes ?? 0);
      }
    });
    this.logger.log(`migrate: 桥接自动同步行归入引擎分组 ${moved} 个`);
  }

  /**
   * 旧数据迁移：workspace_settings.generation_models 的 JSON blob → llm_models。
   *
   * 幂等（按 key upsert，已有则跳过），跑多次不会重复插入。
   * 旧结构的 `usage` 是 video/image，与新表 `kind` 同义，直接搬。
   * 旧数据没有 endpoint/key，一律按 builtin 落库——它们本来就走即梦固定通道。
   */
  private migrateLegacyGenerationModels() {
    const rows = this.db.all<{ workspace_id: string; generation_models: string }>(
      `SELECT workspace_id, generation_models FROM workspace_settings
       WHERE generation_models IS NOT NULL AND generation_models != '' AND generation_models != '{}'`,
    );
    let moved = 0;
    for (const row of rows) {
      let parsed: any;
      try {
        parsed = JSON.parse(row.generation_models);
      } catch {
        continue; // 坏数据跳过，不阻断启动
      }
      const list: any[] = Array.isArray(parsed?.custom_models) ? parsed.custom_models : [];
      for (const m of list) {
        const key = String(m?.key ?? '').trim();
        if (!key) continue;
        const exists = this.db.get<{ id: string }>(
          'SELECT id FROM llm_models WHERE workspace_id=? AND key=?',
          row.workspace_id,
          key,
        );
        if (exists) continue;
        const kind = m?.usage === 'video' ? 'video' : 'image';
        this.db.run(
          `INSERT INTO llm_models
           (id,key,label,mode,kind,provider,endpoint,model_id,secret_ref,capabilities,
            credit_multiplier,enabled,fallback,workspace_id,sort_order,source,created_at,updated_at)
           VALUES (?,?,?,'builtin',?,?,'','','',?,1,1,'none',?,100,'legacy-migrated',?,?)`,
          uid(),
          key,
          String(m?.label ?? key),
          kind,
          String(m?.provider ?? 'jimeng'),
          JSON.stringify(m?.capabilities ?? {}),
          row.workspace_id,
          now(),
          now(),
        );
        moved += 1;
      }
    }
    if (moved) this.logger.log(`migrate: 旧自定义生成模型迁入 llm_models ${moved} 个`);
  }

  /**
   * 内置即梦模型入库（幂等）：catalog.ts 的 MODELS 是能力真源，这里只镜像成可 CRUD 的行。
   * 用户改过（source != 'builtin-seed'）就不覆盖，避免重启冲掉手工调整。
   */
  private seedBuiltin() {
    // 精简清理：catalog 已移除的内置档位不再保留占位行；场景路由改指同类默认模型。
    const keep = MODELS.map((m) => m.key);
    const ph = keep.map(() => '?').join(',');
    this.db.run(
      `UPDATE llm_scene_routes SET model_key='seedance-2-5'
       WHERE model_key IN (SELECT key FROM llm_models WHERE source='builtin-seed' AND kind='video' AND key NOT IN (${ph}))`,
      ...keep,
    );
    this.db.run(
      `UPDATE llm_scene_routes SET model_key='seedream-5-5'
       WHERE model_key IN (SELECT key FROM llm_models WHERE source='builtin-seed' AND kind='image' AND key NOT IN (${ph}))`,
      ...keep,
    );
    const pruned = this.db.run(
      `DELETE FROM llm_models WHERE source='builtin-seed' AND workspace_id='' AND key NOT IN (${ph})`,
      ...keep,
    );
    if (pruned.changes) this.logger.log(`seed: 精简内置模型，删除占位 ${pruned.changes} 个`);
    let added = 0;
    for (const m of MODELS) {
      const exists = this.db.get<{ id: string }>(
        "SELECT id FROM llm_models WHERE workspace_id='' AND key=?",
        m.key,
      );
      if (exists) continue;
      this.db.run(
        `INSERT INTO llm_models
         (id,key,label,mode,kind,provider,endpoint,model_id,secret_ref,capabilities,
          credit_multiplier,enabled,workspace_id,sort_order,source,created_at,updated_at)
         VALUES (?,?,?,'builtin',?,?,?,?,?,?,1,1,'',?,'builtin-seed',?,?)`,
        uid(),
        m.key,
        m.label,
        m.usage, // video | image 与 ModelKind 对齐
        m.provider,
        '',
        m.key,
        '',
        // 能力表随种子下发（B2）：与 catalog 的 ratios/resolutions 一致，前端可直接消费
        JSON.stringify({ ratios: m.ratios, resolutions: m.resolutions }),
        m.sortOrder,
        now(),
        now(),
      );
      added += 1;
    }
    if (added) this.logger.log(`seed: 内置模型入库 ${added} 个`);
  }

  private row(id: string): LlmModelRow {
    const row = this.db.get<LlmModelRow>('SELECT * FROM llm_models WHERE id=?', id);
    if (!row) throw new NotFoundException(`模型不存在：${id}`);
    return row;
  }

  private toView(row: LlmModelRow): LlmModelView {
    let caps: Record<string, unknown> = {};
    try {
      caps = JSON.parse(row.capabilities || '{}');
    } catch {
      /* 坏数据当空 */
    }
    // 存量内置行 capabilities 可能是旧的 '{}'：读取时用 catalog 能力表补齐，不改数据文件
    const builtinDef = row.source === 'builtin-seed' ? MODELS.find((m) => m.key === row.key) : undefined;
    if (builtinDef) {
      if (!Array.isArray((caps as any).ratios)) (caps as any).ratios = builtinDef.ratios;
      if (!Array.isArray((caps as any).resolutions)) (caps as any).resolutions = builtinDef.resolutions;
    }
    return {
      id: row.id,
      key: row.key,
      label: row.label,
      mode: row.mode,
      kinds: parseKinds(row.kind),
      provider: row.provider,
      endpoint: row.endpoint,
      model_id: row.model_id,
      capabilities: caps,
      credit_multiplier: row.credit_multiplier,
      enabled: !!row.enabled,
      fallback: (row.fallback as 'none' | 'builtin') ?? 'none',
      workspace_id: row.workspace_id,
      sort_order: row.sort_order,
      source: row.source,
      builtin: row.source === 'builtin-seed',
      group_key: row.group_key ?? '',
      // 绝不明文返回：只给末四位
      ...(row.secret_ref ? { secret_hint: this.secrets.hint(row.secret_ref) } : {}),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  list(workspaceId = '', kind?: ModelKind, mode?: ModelMode) {
    let rows = this.registry.listModels(workspaceId);
    if (kind) rows = rows.filter((r) => kindAllowed(r.kind, kind));
    if (mode) rows = rows.filter((r) => r.mode === mode);
    return rows.map((r) => this.toView(r));
  }

  detail(id: string) {
    return this.toView(this.row(id));
  }

  /**
   * 表单/接口的 kind(s)（数组或逗号串，可多选）→ 落库用的逗号串。
   * 不认识的取值、一个都没选 → 400；不传时用 fallback。
   */
  private kindsFromBody(body: any, fallback: ModelKind[]): string {
    const raw = body?.kinds !== undefined ? body.kinds : body?.kind;
    const { kinds, invalid } = readKindsInput(raw ?? fallback);
    if (invalid.length) {
      throw new BadRequestException(`模型类别只能是 ${MODEL_KINDS.join(' / ')}（可多选）`);
    }
    if (!kinds.length) throw new BadRequestException('至少选择一个模型类别');
    return serializeKinds(kinds);
  }

  create(workspaceId: string, body: any) {
    const key = String(body?.key ?? '').trim();
    if (!key) throw new BadRequestException('key 不能为空');
    if (this.registry.findModel(key, workspaceId) && !body?.allow_override) {
      throw new ConflictException(`模型 key 已存在：${key}`);
    }
    const mode = String(body?.mode ?? 'builtin') as ModelMode;
    if (!MODES.includes(mode)) throw new BadRequestException(`mode 必须是 ${MODES.join(' / ')}`);
    const kind = this.kindsFromBody(body, ['text']);
    const label = String(body?.label ?? '').trim();
    if (!label) throw new BadRequestException('label 不能为空');

    // byok 必须给 key；加密不可用就拒绝，不落明文
    let secretRef = '';
    if (mode === 'byok') {
      this.assertByokEnabled();
      const apiKey = String(body?.api_key ?? '').trim();
      if (apiKey) {
        if (!this.secrets.available) {
          throw new BadRequestException(
            '未配置 SECRET_ENCRYPTION_KEY，无法安全存储 API Key；请先设置该环境变量',
          );
        }
        secretRef = this.secrets.put(apiKey);
      } else if (!body?.secret_ref) {
        throw new BadRequestException('byok 模式必须提供 api_key');
      } else {
        secretRef = String(body.secret_ref);
      }
    }

    const id = `m_${uid()}`;
    this.db.run(
      `INSERT INTO llm_models
       (id,key,label,mode,kind,provider,endpoint,model_id,secret_ref,capabilities,
        credit_multiplier,enabled,fallback,workspace_id,sort_order,source,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'manual',?,?)`,
      id,
      key,
      label,
      mode,
      kind,
      String(body?.provider ?? mode),
      String(body?.endpoint ?? ''),
      String(body?.model_id ?? ''),
      secretRef,
      JSON.stringify(body?.capabilities ?? {}),
      Number(body?.credit_multiplier ?? 1) || 1,
      body?.enabled === false ? 0 : 1,
      body?.fallback === 'builtin' ? 'builtin' : 'none',
      workspaceId || '',
      Number(body?.sort_order ?? 100) || 100,
      now(),
      now(),
    );
    return this.detail(id);
  }

  update(id: string, body: any) {
    const cur = this.row(id);
    // 换 key 前先确认没有路由在引用旧 key
    const nextKey = body?.key !== undefined ? String(body.key).trim() : cur.key;
    if (nextKey !== cur.key) {
      const used = this.usages(cur.workspace_id, cur.key);
      if (used.length) {
        throw new ConflictException(
          `模型 ${cur.key} 正被引用（${used.map((u) => u.surface).join('/')}），不能改 key`,
        );
      }
    }
    if (body?.mode !== undefined && String(body.mode) === 'byok' && cur.mode !== 'byok') {
      this.assertByokEnabled();
    }
    let secretRef = cur.secret_ref;
    if (body?.api_key !== undefined) {
      const apiKey = String(body.api_key ?? '').trim();
      if (apiKey) {
        if (!this.secrets.available) {
          throw new BadRequestException('未配置 SECRET_ENCRYPTION_KEY，无法安全存储 API Key');
        }
        const old = secretRef;
        secretRef = this.secrets.put(apiKey);
        if (old) this.secrets.drop(old);
      }
    }
    // 类别可多选：body.kinds 数组或 body.kind 逗号串；都没传就保持原值
    const nextKind =
      body?.kinds !== undefined || body?.kind !== undefined
        ? this.kindsFromBody(body, parseKinds(cur.kind))
        : cur.kind;
    this.db.run(
      `UPDATE llm_models SET key=?,label=?,mode=?,kind=?,provider=?,endpoint=?,model_id=?,
       secret_ref=?,capabilities=?,credit_multiplier=?,enabled=?,fallback=?,sort_order=?,updated_at=? WHERE id=?`,
      nextKey,
      body?.label !== undefined ? String(body.label).trim() || cur.label : cur.label,
      body?.mode !== undefined ? String(body.mode) : cur.mode,
      nextKind,
      body?.provider !== undefined ? String(body.provider) : cur.provider,
      body?.endpoint !== undefined ? String(body.endpoint) : cur.endpoint,
      body?.model_id !== undefined ? String(body.model_id) : cur.model_id,
      secretRef,
      body?.capabilities !== undefined ? JSON.stringify(body.capabilities) : cur.capabilities,
      body?.credit_multiplier !== undefined ? Number(body.credit_multiplier) || 1 : cur.credit_multiplier,
      body?.enabled !== undefined ? (body.enabled ? 1 : 0) : cur.enabled,
      body?.fallback !== undefined ? (body.fallback === 'builtin' ? 'builtin' : 'none') : cur.fallback,
      body?.sort_order !== undefined ? Number(body.sort_order) || 0 : cur.sort_order,
      now(),
      id,
    );
    return this.detail(id);
  }

  remove(id: string) {
    const cur = this.row(id);
    const used = this.usages(cur.workspace_id, cur.key);
    if (used.length) {
      throw new ConflictException(
        `模型 ${cur.key} 正在被使用（${used.map((u) => `${u.surface}/${u.kind}`).join('、')}），请先解除引用`,
      );
    }
    this.db.run('DELETE FROM llm_models WHERE id=?', id);
    if (cur.secret_ref) this.secrets.drop(cur.secret_ref);
    return { deleted: cur.key };
  }

  /** 引用审计：哪些 (surface, kind) 指向这个 key */
  usages(workspaceId: string, key: string) {
    return this.db.all<{ surface: string; kind: string; workspace_id: string }>(
      'SELECT surface,kind,workspace_id FROM llm_scene_routes WHERE model_key=? AND (workspace_id=? OR workspace_id=?)',
      key,
      workspaceId || '',
      '',
    );
  }

  /* ------------------------------ 目录发现 ------------------------------ */

  /** 探测期间临时存一把 key（用完立即 drop，不落长期记录） */
  stashSecret(apiKey: string): string {
    if (!this.secrets.available) {
      throw new BadRequestException('未配置 SECRET_ENCRYPTION_KEY，无法临时存放 API Key');
    }
    return this.secrets.put(apiKey);
  }

  dropSecret(id: string) {
    if (id) this.secrets.drop(id);
  }

  /* --------------------------- 本地引擎模型分组 --------------------------- */

  /**
   * 分组列表：llm_model_groups + 引擎实时状态（插件中心 detectBridgeAgents）+ 组内模型数。
   * 只读，不写库。详见 docs/LOCAL_AGENT_MODEL_GROUP_PLAN.md。
   */
  async groups(workspaceId = ''): Promise<LlmModelGroupView[]> {
    const agents = await detectBridgeAgents();
    const byId = new Map(agents.map((a) => [a.id, a]));
    const rows = this.db.all<LlmModelGroupRow>(
      "SELECT * FROM llm_model_groups WHERE workspace_id='' OR workspace_id=? ORDER BY sort_order, key",
      workspaceId || '',
    );
    return rows.map((g) => {
      const a = byId.get(g.provider);
      const count =
        this.db.get<{ c: number }>('SELECT count(*) c FROM llm_models WHERE group_key=?', g.key)?.c ?? 0;
      return {
        key: g.key,
        label: g.label,
        source: g.source,
        provider: g.provider,
        plugin_id: g.plugin_id,
        workspace_id: g.workspace_id,
        sort_order: g.sort_order,
        installed: a?.installed ?? false,
        enabled: a?.enabled ?? false,
        ...(a?.version ? { version: a.version } : {}),
        chat: a?.chat ?? false,
        model_count: count,
        created_at: g.created_at,
        updated_at: g.updated_at,
      };
    });
  }

  /**
   * 接入一个本地引擎：一次把它的全部模型建好，归入同一个分组（engine:<engineId>）。
   * 幂等——已接入过再调 = 同步（新增补、消失删、已有行不动）。
   */
  /**
   * 接入引擎 = 建分组 + 把目录里的模型写进来。
   * enabledModelIds 传了的话 = 「只开放勾选的模型」：其余模型照样进组但 enabled=0
   * （之后可随时在本地引擎管理面板里再打开）；不传 = 全部开放（兼容旧调用）。
   */
  async attachEngine(engineId: string, workspaceId = '', enabledModelIds?: string[] | null) {
    const engine = await this.requireEngine(engineId);
    const models = await this.listEngineModels(engine.id, engine.label);
    const out = this.applyEngineModels(engine.id, engine.label, models, workspaceId || '', enabledModelIds);
    return this.attachResult(`engine:${engine.id}`, workspaceId || '', out);
  }

  /** 重新拉目录，增量同步一个已有分组 */
  async syncGroup(key: string) {
    const g = this.groupRow(key);
    if (!g) throw new NotFoundException(`分组不存在：${key}`);
    const engine = await this.requireEngine(g.provider);
    const models = await this.listEngineModels(engine.id, engine.label);
    const out = this.applyEngineModels(engine.id, engine.label, models, g.workspace_id);
    return this.attachResult(g.key, g.workspace_id, out);
  }

  private async requireEngine(engineId: string) {
    const agents = await detectBridgeAgents();
    const engine = agents.find((a) => a.id === engineId);
    if (!engine) throw new BadRequestException(`未知引擎：${engineId}`);
    if (!engine.installed) {
      throw new BadRequestException(`引擎 ${engine.label} 未安装，请先到插件中心 → 本地桥接配置`);
    }
    if (!engine.enabled) {
      throw new BadRequestException(`引擎 ${engine.label} 已在插件中心 → 本地桥接中禁用，请先启用开关`);
    }
    if (!engine.chat) throw new BadRequestException(`引擎 ${engine.label} 暂未接入调用`);
    return engine;
  }

  /** 拉引擎的模型目录；没有目录发现接口的引擎 → 一条「（默认模型）」（modelId=''） */
  private async listEngineModels(engineId: string, label: string): Promise<DiscoveredModel[]> {
    const bridge = this.registry.adapterOf('bridge');
    let models: DiscoveredModel[] = [];
    try {
      models = await bridge.listModels(this.engineProbeRow(engineId), undefined, true);
    } catch (e) {
      throw new BadRequestException(`拉取 ${label} 模型目录失败：${(e as Error).message}`);
    }
    return models.length ? models : [{ modelId: '', label: `${label}（默认模型）` }];
  }

  /**
   * 把引擎目录落成「一个分组 + N 个模型」（单事务）。
   *
   * - 已存在的模型行一律不动（保留用户改过的 enabled / fallback / kinds / label）
   * - 组内已有但目录里消失的模型删除（路由指向它的按「模型已不存在」降级）
   * - 同 key 已有手建模型或属于别的组 → 跳过，不覆盖
   */
  private applyEngineModels(
    engineId: string,
    label: string,
    models: DiscoveredModel[],
    workspaceId: string,
    enabledModelIds?: string[] | null,
  ): { added: number; removed: number } {
    const groupKey = `engine:${engineId}`;
    const desired = new Map<string, { label: string; modelId: string; caps: Record<string, unknown> }>();
    for (const m of models) {
      const key = `bridge:${engineId}:${m.modelId}`;
      if (desired.has(key)) continue;
      // opencode 的模型 id 自带引擎前缀（opencode/xxx），展示时去掉避免重复
      const short = m.modelId.startsWith(`${engineId}/`) ? m.modelId.slice(engineId.length + 1) : m.modelId;
      desired.set(key, {
        label: m.modelId ? `${label} · ${short}` : m.label || `${label}（默认模型）`,
        modelId: m.modelId,
        caps: {
          ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
          ...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
          ...(m.supportsImages ? { supportsImages: true } : {}),
        },
      });
    }

    const out = this.db.tx(() => {
      const ts = now();
      const cur = this.db.get<{ id: string }>(
        'SELECT id FROM llm_model_groups WHERE workspace_id=? AND key=?',
        workspaceId,
        groupKey,
      );
      if (cur) {
        // 标签跟随引擎展示名；组 key / provider / 创建时间不动
        this.db.run('UPDATE llm_model_groups SET label=?, updated_at=? WHERE id=?', label, ts, cur.id);
      } else {
        this.db.run(
          `INSERT INTO llm_model_groups
           (id,key,label,source,provider,plugin_id,workspace_id,sort_order,created_at,updated_at)
           VALUES (?,?,?,'local-engine',?,?,?,?,?,?)`,
          `g_${uid()}`,
          groupKey,
          label,
          engineId,
          LOCAL_ENGINE_PLUGIN_ID,
          workspaceId,
          100,
          ts,
          ts,
        );
      }

      let added = 0;
      let removed = 0;
      for (const [key, d] of desired) {
        const exists = this.db.get<{ id: string }>(
          'SELECT id FROM llm_models WHERE workspace_id=? AND key=?',
          workspaceId,
          key,
        );
        if (exists) continue; // 已存在（本组 / 手建 / 别组）：不动
        // 接入时只开放勾选的模型：没勾的照样进组但 enabled=0（之后可随时打开）
        const enabled = !enabledModelIds ? 1 : enabledModelIds.includes(d.modelId) ? 1 : 0;
        this.db.run(
          `INSERT INTO llm_models
           (id,key,label,mode,kind,provider,endpoint,model_id,secret_ref,capabilities,
            credit_multiplier,enabled,fallback,workspace_id,sort_order,source,group_key,created_at,updated_at)
           VALUES (?,?,?,'bridge','text',?,?,?,'',?,1,?,'none',?,?,?,?,?,?)`,
          `m_${uid()}`,
          key,
          d.label,
          engineId,
          engineId,
          d.modelId,
          JSON.stringify(d.caps),
          enabled,
          workspaceId,
          ENGINE_MODEL_SORT,
          ENGINE_GROUP_SOURCE,
          groupKey,
          ts,
          ts,
        );
        added += 1;
      }

      const members = this.db.all<{ id: string; key: string }>(
        'SELECT id,key FROM llm_models WHERE group_key=? AND workspace_id=?',
        groupKey,
        workspaceId,
      );
      for (const r of members) {
        if (desired.has(r.key)) continue;
        this.db.run('DELETE FROM llm_models WHERE id=?', r.id);
        removed += 1;
      }
      return { added, removed };
    });

    if (out.added || out.removed) {
      this.logger.log(`引擎分组 ${groupKey}：新增 ${out.added}，移除 ${out.removed}`);
    }
    return out;
  }

  /** 接入/同步后的统一返回：分组视图 + 增删计数 + 组内模型 */
  private async attachResult(groupKey: string, workspaceId: string, out: { added: number; removed: number }) {
    const group = (await this.groups(workspaceId)).find((g) => g.key === groupKey) ?? null;
    const models = this.db
      .all<LlmModelRow>(
        'SELECT * FROM llm_models WHERE group_key=? AND workspace_id=? ORDER BY sort_order, key',
        groupKey,
        workspaceId,
      )
      .map((r) => this.toView(r));
    return { group, ...out, models };
  }

  /**
   * 移除分组：分组行 + 组内模型行一起删（整组一个动作，不做引用拦截）。
   * 不静默改路由——悬空的 `route` 会按「模型已不存在」降级；key 稳定，重新接入同一引擎即自动恢复。
   * affected_routes = 这些模型 key 当前被多少条路由引用（给确认框提示）。
   */
  removeGroup(key: string) {
    const g = this.groupRow(key);
    if (!g) throw new NotFoundException(`分组不存在：${key}`);
    const rows = this.db.all<{ key: string }>('SELECT key FROM llm_models WHERE group_key=?', g.key);
    let affected = 0;
    if (rows.length) {
      const ph = rows.map(() => '?').join(',');
      affected =
        this.db.get<{ c: number }>(
          `SELECT count(*) c FROM llm_scene_routes WHERE model_key IN (${ph})`,
          ...rows.map((r) => r.key),
        )?.c ?? 0;
    }
    this.db.tx(() => {
      this.db.run('DELETE FROM llm_models WHERE group_key=?', g.key);
      this.db.run('DELETE FROM llm_model_groups WHERE id=?', g.id);
    });
    this.logger.log(`移除引擎分组 ${g.key}：${rows.length} 个模型，${affected} 条路由将降级`);
    return { deleted: g.key, removed_models: rows.length, affected_routes: affected };
  }

  /** 本地 agent 模式关闭（插件停用/卸载）时：删掉该插件建的引擎分组（含组内模型） */
  removeGroupsByPlugin(pluginId: string) {
    const groups = this.db.all<{ key: string }>('SELECT key FROM llm_model_groups WHERE plugin_id=?', pluginId);
    let removedModels = 0;
    for (const g of groups) {
      try {
        removedModels += this.removeGroup(g.key).removed_models;
      } catch (e) {
        this.logger.warn(`按插件移除分组 ${g.key} 失败：${(e as Error).message}`);
      }
    }
    return { removed_groups: groups.length, removed_models: removedModels };
  }

  private groupRow(key: string): LlmModelGroupRow | undefined {
    return this.db.get<LlmModelGroupRow>('SELECT * FROM llm_model_groups WHERE key=? LIMIT 1', key);
  }

  /** 给 BridgeAdapter.listModels 用的临时行：只用到 provider / endpoint（引擎 id） */
  private engineProbeRow(engineId: string): LlmModelRow {
    const ts = new Date(0).toISOString();
    return {
      id: `__engine__${engineId}`,
      key: '__engine__',
      label: engineId,
      mode: 'bridge',
      kind: 'text',
      provider: engineId,
      endpoint: engineId,
      model_id: '',
      secret_ref: '',
      capabilities: '{}',
      credit_multiplier: 1,
      enabled: 1,
      fallback: 'none',
      workspace_id: '',
      sort_order: 0,
      source: 'engine-probe',
      group_key: '',
      created_at: ts,
      updated_at: ts,
    };
  }

  /* ------------------------------ 场景路由 ------------------------------ */

  /** 完整矩阵：每个 (路由键, kind) 的实际命中 + 是否继承 */
  sceneRoutes(workspaceId = '') {
    const out: Array<Record<string, unknown>> = [];
    for (const key of TEXT_ROUTE_KEYS) {
      const spec = ROUTE_KEY_SPEC[key];
      for (const kind of spec.kinds) {
        const r = this.registry.resolveRoute(key, workspaceId, kind);
        out.push({
          surface: key,
          kind,
          label: spec.label,
          model_key: r.row?.key ?? '',
          resolvedFrom: r.resolvedFrom,
          resolvedKey: r.resolvedKey,
          degraded: r.degraded,
          ...(r.degradedReason ? { degradedReason: r.degradedReason } : {}),
          // 命中的不是本键 → 说明在用继承来的模型
          inherited: r.row ? r.resolvedKey !== key : false,
          bridgeBlocked: !spec.allowsBridge,
        });
      }
    }
    return out;
  }

  setSceneRoute(workspaceId: string, surface: string, kind: string, modelKey: string) {
    if (!isTextRouteKey(surface)) throw new BadRequestException(`未知环节：${surface}`);
    if (!MODEL_KINDS.includes(kind as ModelKind)) throw new BadRequestException(`未知类别：${kind}`);
    if (!ROUTE_KEY_SPEC[surface].kinds.includes(kind as ModelKind)) {
      throw new BadRequestException(`${surface} 不需要 ${kind} 模型`);
    }
    if (modelKey) {
      const row = this.registry.findModel(modelKey, workspaceId);
      if (!row) throw new BadRequestException(`模型不存在：${modelKey}`);
      if (!kindAllowed(row.kind, kind as ModelKind)) {
        throw new BadRequestException(
          `模型 ${modelKey} 的类别是 ${parseKinds(row.kind).join('/')}，不能用于 ${kind} 环节`,
        );
      }
      if (row.mode === 'bridge' && !ROUTE_KEY_SPEC[surface].allowsBridge) {
        throw new BadRequestException(`${ROUTE_KEY_SPEC[surface].label}不允许走本地 CLI（冷启动慢）`);
      }
    }
    if (!modelKey) {
      this.db.run(
        'DELETE FROM llm_scene_routes WHERE workspace_id=? AND surface=? AND kind=?',
        workspaceId || '',
        surface,
        kind,
      );
    } else {
      this.db.run(
        `INSERT INTO llm_scene_routes (workspace_id,surface,kind,model_key,updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(workspace_id,surface,kind) DO UPDATE SET model_key=excluded.model_key, updated_at=excluded.updated_at`,
        workspaceId || '',
        surface,
        kind,
        modelKey,
        now(),
      );
    }
    return { ok: true, surface, kind, model_key: modelKey };
  }

  /** 批量：一键把某类模型套到所有允许它的环节（设置页「全用桥接」） */
  batchSetSceneRoutes(workspaceId: string, modelKey: string, opts: { surfaces?: string[] } = {}) {
    const row = this.registry.findModel(modelKey, workspaceId);
    if (!row) throw new BadRequestException(`模型不存在：${modelKey}`);
    const kinds = parseKinds(row.kind);
    const targets = (opts.surfaces?.length ? opts.surfaces : TEXT_ROUTE_KEYS).filter(
      (k) => isTextRouteKey(k) && ROUTE_KEY_SPEC[k].kinds.some((kd) => kinds.includes(kd)),
    );
    const applied: string[] = [];
    const skipped: Array<{ surface: string; reason: string }> = [];
    for (const s of targets) {
      const spec = ROUTE_KEY_SPEC[s as TextRouteKey];
      if (row.mode === 'bridge' && !spec.allowsBridge) {
        skipped.push({ surface: s, reason: '不允许本地 CLI' });
        continue;
      }
      // 一个环节可能有多个类别格（成片=text+video、封面=text+image）：模型支持哪类就铺哪格
      for (const k of spec.kinds.filter((kd) => kinds.includes(kd))) {
        this.setSceneRoute(workspaceId, s, k, modelKey);
      }
      applied.push(s);
    }
    return { applied, skipped };
  }
}
