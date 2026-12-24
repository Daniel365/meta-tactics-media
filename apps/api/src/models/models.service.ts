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
import type { DiscoveredModel, LlmModelGroupRow, LlmModelGroupView, LlmModelRow, LlmModelView, ModelMode, PersonalOwnerType } from './models.entity';
import { SecretsService } from './secrets.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { ModelRegistry } from './registry.service';
import { detectBridgeAgents, engineLabel, isEngineDisabled, LOCAL_ENGINE_PLUGIN_ID, ownerScopeKey } from '../plugins/local-engines';
import { MODEL_KINDS, kindAllowed, parseKinds, readKindsInput, serializeKinds } from '../common/catalog/model-kinds';
import { normalizeProtocol } from './adapters/byok.adapter';
import { gatewayHeaders } from '../common/gateway-catalog';

/** 自定义供应商可选的内置图标白名单（与 web public/provider-icons 对齐，只存 key 不存 URL） */
const PROVIDER_ICON_KEYS = new Set([
  'volcengine-ark', 'openai', 'anthropic', 'google-gemini', 'deepseek', 'siliconflow',
  'openrouter', 'jimeng', 'meta', 'kimi', 'zai', 'minimax', 'xiaomi-mimo', 'qwen',
  'local-codebuddy', 'local-codex', 'local-opencode', 'local-pi',
]);
const sanitizeIcon = (raw: unknown) => {
  const icon = String(raw ?? '').trim().toLowerCase();
  return PROVIDER_ICON_KEYS.has(icon) ? icon : '';
};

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
      "SELECT DISTINCT provider FROM llm_models WHERE source='bridge-auto' AND workspace_id='' AND owner_type<>'admin'",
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
          "UPDATE llm_models SET group_key=?, source=? WHERE source='bridge-auto' AND provider=? AND workspace_id='' AND owner_type<>'admin'",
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
    // 存量引擎模型 label 带「引擎名 · 」前缀（旧拼接）：展示只留模型名，供应商走 group/provider
    const enginePrefix = row.group_key?.startsWith('engine:')
      ? `${engineLabel(row.group_key.slice('engine:'.length))} · `
      : '';
    return {
      id: row.id,
      key: row.key,
      label: enginePrefix && row.label.startsWith(enginePrefix) ? row.label.slice(enginePrefix.length) : row.label,
      mode: row.mode,
      kinds: parseKinds(row.kind),
      provider: row.provider,
      endpoint: row.endpoint,
      model_id: row.model_id,
      capabilities: caps,
      credit_multiplier: row.credit_multiplier,
      enabled: !!row.enabled,
      // 引擎整体停用（插件中心开关）与单模型展示开关独立：停用引擎的模型不进选择器，
      // 前端 modelsOfKind / 副驾按 engine_enabled 过滤（已选中的保留并标停用）
      engine_enabled: row.group_key?.startsWith('engine:')
        ? !isEngineDisabled(row.group_key.slice('engine:'.length), ownerScopeKey(row.owner_type, row.owner_user_id || ''))
        : true,
      fallback: (row.fallback as 'none' | 'builtin') ?? 'none',
      workspace_id: row.workspace_id,
      sort_order: row.sort_order,
      source: row.source,
      builtin: row.source === 'builtin-seed',
      group_key: row.group_key ?? '',
      owner_type: row.owner_type ?? 'platform',
      instance_id: row.instance_id ?? '',
      // 绝不明文返回：只给末四位
      ...(row.secret_ref ? { secret_hint: this.secrets.hint(row.secret_ref) } : {}),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  list(workspaceId = '', kind?: ModelKind, mode?: ModelMode, ownerUserId = '', ownerType: PersonalOwnerType = 'user') {
    let rows = this.registry.listModels(workspaceId, ownerUserId, ownerType);
    if (kind) rows = rows.filter((r) => kindAllowed(r.kind, kind));
    if (mode) rows = rows.filter((r) => r.mode === mode);
    return rows.map((r) => this.toView(r));
  }

  /** 后台模型中心：只看平台行，用户行只出聚合（安全红线） */
  platformList() {
    return this.db
      .all<LlmModelRow>("SELECT * FROM llm_models WHERE owner_type='platform' ORDER BY sort_order, key")
      .map((r) => this.toView(r));
  }

  /** 只读聚合巡检：不出用户级明细/endpoint/密钥提示 */
  aggregateStats() {
    const one = (sql: string) => Number(this.db.get<{ c: number }>(sql)?.c ?? 0);
    return {
      platform_models: one("SELECT count(*) c FROM llm_models WHERE owner_type='platform'"),
      bridge_models: one("SELECT count(*) c FROM llm_models WHERE mode='bridge' AND owner_type='user'"),
      bridge_groups: one("SELECT count(*) c FROM llm_model_groups WHERE owner_type='user'"),
      bridge_users: one("SELECT count(DISTINCT owner_user_id) c FROM llm_model_groups WHERE owner_type='user' AND owner_user_id<>'legacy'"),
      byok_instances: one("SELECT count(*) c FROM llm_provider_instances WHERE kind='byok'"),
      byok_models: one("SELECT count(*) c FROM llm_models WHERE mode='byok' AND owner_type='user'"),
      byok_users: one("SELECT count(DISTINCT owner_user_id) c FROM llm_provider_instances WHERE kind='byok' AND owner_user_id<>'legacy'"),
      admin_bridge_models: one("SELECT count(*) c FROM llm_models WHERE mode='bridge' AND owner_type='admin'"),
      admin_bridge_groups: one("SELECT count(*) c FROM llm_model_groups WHERE owner_type='admin'"),
      admin_byok_instances: one("SELECT count(*) c FROM llm_provider_instances WHERE kind='byok' AND owner_type='admin'"),
      admin_byok_models: one("SELECT count(*) c FROM llm_models WHERE mode='byok' AND owner_type='admin'"),
      legacy_models: one("SELECT count(*) c FROM llm_models WHERE owner_user_id='legacy'"),
      legacy_groups: one("SELECT count(*) c FROM llm_model_groups WHERE owner_user_id='legacy'"),
    };
  }

  detail(id: string, ownerUserId = '', ownerType: PersonalOwnerType = 'user') {
    const row = this.row(id);
    // 个人资产（user/admin）只对本人可见；平台行两边只读共用
    if (row.owner_type !== 'platform' && !(row.owner_type === ownerType && row.owner_user_id === ownerUserId)) {
      throw new NotFoundException(`模型不存在：${id}`);
    }
    return this.toView(row);
  }

  /** 本人模型展示开关（桥接/BYOK 行）：只动 owner 本人行，平台行只读 */
  setMyModelEnabled(ownerUserId: string, modelRowId: string, enabled: boolean, ownerType: PersonalOwnerType = 'user') {
    const row = this.db.get<{ id: string; label: string }>(
      'SELECT id,label FROM llm_models WHERE id=? AND owner_type=? AND owner_user_id=?',
      modelRowId, ownerType, ownerUserId,
    );
    if (!row) throw new NotFoundException(`模型不存在：${modelRowId}`);
    this.db.run('UPDATE llm_models SET enabled=?, updated_at=? WHERE id=?', enabled ? 1 : 0, now(), row.id);
    return { ok: true, model: { id: row.id, label: row.label, enabled: !!enabled } };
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
    if (mode !== 'builtin') {
      throw new BadRequestException('后台只维护平台供给；BYOK 请到用户端「我的模型」、桥接请到用户端插件中心以本人账号接入');
    }
    const kind = this.kindsFromBody(body, ['text']);
    const label = String(body?.label ?? '').trim();
    if (!label) throw new BadRequestException('label 不能为空');

    const secretRef = '';

    const id = `m_${uid()}`;
    this.db.run(
      `INSERT INTO llm_models
       (id,key,label,mode,kind,provider,endpoint,model_id,secret_ref,capabilities,
        credit_multiplier,enabled,fallback,workspace_id,sort_order,source,owner_type,owner_user_id,instance_id,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'manual','platform','','',?,?)`,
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
    if (cur.owner_type !== 'platform') throw new NotFoundException(`模型不存在：${id}`);
    if (body?.mode !== undefined && String(body.mode) !== 'builtin') {
      throw new BadRequestException('后台只维护平台供给，不能把平台模型改成 BYOK/桥接');
    }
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
    if (cur.owner_type !== 'platform') throw new NotFoundException(`模型不存在：${id}`);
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
      "SELECT surface,kind,workspace_id FROM llm_scene_routes WHERE model_key=? AND owner_type IN ('platform','user') AND (workspace_id=? OR workspace_id=?)",
      key,
      workspaceId || '',
      '',
    );
  }

  /* ------------------------------ 目录发现 ------------------------------ */

  /** 探测期间临时存一把 key（用完立即 drop，不落长期记录） */
  stashSecret(apiKey: string, ownerType: PersonalOwnerType = 'user', ownerId = ''): string {
    if (!this.secrets.available) {
      throw new BadRequestException('未配置 SECRET_ENCRYPTION_KEY，无法临时存放 API Key');
    }
    return this.secrets.put(apiKey, ownerType, ownerId);
  }

  dropSecret(id: string, ownerType: PersonalOwnerType = 'user', ownerId = '') {
    if (id) this.secrets.drop(id, ownerType, ownerId);
  }

  /* --------------------------- 本地引擎模型分组 --------------------------- */

  /**
   * 分组列表：llm_model_groups + 引擎实时状态（插件中心 detectBridgeAgents）+ 组内模型数。
   * 只读，不写库。详见 docs/LOCAL_AGENT_MODEL_GROUP_PLAN.md。
   */
  async groups(workspaceId = '', ownerUserId = '', ownerType: PersonalOwnerType = 'user'): Promise<LlmModelGroupView[]> {
    const agents = await detectBridgeAgents(false, ownerScopeKey(ownerType, ownerUserId));
    const byId = new Map(agents.map((a) => [a.id, a]));
    // 无 owner = 后台视角：用户组一行都不出（只看聚合）
    const rows = ownerUserId
      ? this.db.all<LlmModelGroupRow>(
          'SELECT * FROM llm_model_groups WHERE owner_type=? AND owner_user_id=? ORDER BY sort_order, key',
          ownerType, ownerUserId,
        )
      : [];
    return rows.map((g) => {
      const a = byId.get(g.provider);
      const count =
        this.db.get<{ c: number }>(
          'SELECT count(*) c FROM llm_models WHERE group_key=? AND owner_type=? AND owner_user_id=?', g.key, g.owner_type, g.owner_user_id,
        )?.c ?? 0;
      return {
        key: g.key,
        label: g.label,
        source: g.source,
        provider: g.provider,
        plugin_id: g.plugin_id,
        workspace_id: g.workspace_id,
        owner_type: g.owner_type,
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
  async attachEngine(engineId: string, workspaceId = '', enabledModelIds?: string[] | null, ownerUserId = '', ownerType: PersonalOwnerType = 'user') {
    if (!ownerUserId) throw new BadRequestException('桥接模型必须挂本人账号：请在插件中心以本人身份接入');
    const engine = await this.requireEngine(engineId, ownerUserId, ownerType);
    // WorkBuddy 与 CodeBuddy Code 是同一套 CLI 模型目录：首次接入时沿用 CodeBuddy
    // 已配置的展示清单，避免同一批模型在选择器里以 18 个全量再刷一遍；之后各自独立开关。
    if (engineId === 'workbuddy' && enabledModelIds == null) {
      const shown = this.db.all<{ model_id: string }>(
        "SELECT model_id FROM llm_models WHERE group_key='engine:codebuddy' AND owner_type=? AND owner_user_id=? AND enabled=1",
        ownerType, ownerUserId,
      );
      if (shown.length) enabledModelIds = shown.map((r) => r.model_id);
    }
    if (enabledModelIds == null) {
      const pref = this.db.get<{ shown_model_ids: string }>(
        'SELECT shown_model_ids FROM user_engine_prefs WHERE owner_type=? AND owner_user_id=? AND engine_id=?',
        ownerType, ownerUserId, engine.id,
      );
      if (pref) {
        try { enabledModelIds = JSON.parse(pref.shown_model_ids || '[]'); } catch { enabledModelIds = null; }
      }
    }
    const models = await this.listEngineModels(engine.id, engine.label, ownerUserId, ownerType);
    const out = this.applyEngineModels(engine.id, engine.label, models, '', enabledModelIds, ownerUserId, ownerType);
    return this.attachResult(`engine:${engine.id}`, '', out, ownerUserId, ownerType);
  }

  /** 重新拉目录，增量同步一个已有分组 */
  async syncGroup(key: string, ownerUserId = '', ownerType: PersonalOwnerType = 'user') {
    const g = this.groupRow(key, ownerUserId, ownerType);
    if (!g) throw new NotFoundException(`分组不存在：${key}`);
    const engine = await this.requireEngine(g.provider, ownerUserId, ownerType);
    const models = await this.listEngineModels(engine.id, engine.label, ownerUserId, ownerType);
    const out = this.applyEngineModels(engine.id, engine.label, models, g.workspace_id, null, ownerUserId, ownerType);
    return this.attachResult(g.key, g.workspace_id, out, ownerUserId, ownerType);
  }

  private async requireEngine(engineId: string, ownerUserId = '', ownerType: PersonalOwnerType = 'user') {
    const agents = await detectBridgeAgents(false, ownerScopeKey(ownerType, ownerUserId));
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
  private async listEngineModels(engineId: string, label: string, ownerUserId = '', ownerType: PersonalOwnerType = 'user'): Promise<DiscoveredModel[]> {
    const bridge = this.registry.adapterOf('bridge');
    let models: DiscoveredModel[] = [];
    try {
      models = await bridge.listModels(this.engineProbeRow(engineId, ownerUserId, ownerType), undefined, true);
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
    ownerUserId = '',
    ownerType: PersonalOwnerType = 'user',
  ): { added: number; removed: number } {
    const groupKey = `engine:${engineId}`;
    const desired = new Map<string, { label: string; modelId: string; caps: Record<string, unknown> }>();
    for (const m of models) {
      const key = `bridge:${engineId}:${m.modelId}`;
      if (desired.has(key)) continue;
      // opencode 的模型 id 自带引擎前缀（opencode/xxx），展示时去掉避免重复
      const short = m.modelId.startsWith(`${engineId}/`) ? m.modelId.slice(engineId.length + 1) : m.modelId;
      desired.set(key, {
        // 模型名只写模型本身，不拼「引擎名 · 」前缀；供应商由分组/providerLabel 展示
        label: m.modelId ? short : m.label || `${label}（默认模型）`,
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
        'SELECT id FROM llm_model_groups WHERE owner_type=? AND owner_user_id=? AND workspace_id=? AND key=?',
        ownerType, ownerUserId, workspaceId, groupKey,
      );
      if (cur) {
        // 标签跟随引擎展示名；组 key / provider / 创建时间不动
        this.db.run('UPDATE llm_model_groups SET label=?, updated_at=? WHERE id=?', label, ts, cur.id);
      } else {
        this.db.run(
          `INSERT INTO llm_model_groups
           (id,key,label,source,provider,plugin_id,workspace_id,owner_type,owner_user_id,sort_order,created_at,updated_at)
           VALUES (?,?,?,'local-engine',?,?,?, ?,?,?,?)`,
          `g_${uid()}`,
          groupKey,
          label,
          engineId,
          LOCAL_ENGINE_PLUGIN_ID,
          workspaceId,
          ownerType,
          ownerUserId,
          100,
          ts,
          ts,
        );
      }

      let added = 0;
      let removed = 0;
      for (const [key, d] of desired) {
        const exists = this.db.get<{ id: string; label: string; group_key: string }>(
          'SELECT id,label,group_key FROM llm_models WHERE owner_type=? AND owner_user_id=? AND workspace_id=? AND key=?',
          ownerType, ownerUserId, workspaceId, key,
        );
        if (exists) {
          // 存量本组行去掉旧拼接的「引擎名 · 」前缀；其余字段（enabled 等）不动
          const prefix = `${label} · `;
          if (exists.group_key === groupKey && exists.label.startsWith(prefix)) {
            this.db.run('UPDATE llm_models SET label=?, updated_at=? WHERE id=?', exists.label.slice(prefix.length), ts, exists.id);
          }
          continue;
        }
        // 接入时只开放勾选的模型：没勾的照样进组但 enabled=0（之后可随时打开）
        const enabled = !enabledModelIds ? 1 : enabledModelIds.includes(d.modelId) ? 1 : 0;
        this.db.run(
          `INSERT INTO llm_models
           (id,key,label,mode,kind,provider,endpoint,model_id,secret_ref,capabilities,
            credit_multiplier,enabled,fallback,workspace_id,sort_order,source,group_key,owner_type,owner_user_id,instance_id,created_at,updated_at)
           VALUES (?,?,?,'bridge','text',?,?,?,'',?,1,?,'none',?,?,?,?,?,?,'',?,?)`,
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
          ownerType,
          ownerUserId,
          ts,
          ts,
        );
        added += 1;
      }

      const members = this.db.all<{ id: string; key: string }>(
        'SELECT id,key FROM llm_models WHERE group_key=? AND workspace_id=? AND owner_type=? AND owner_user_id=?',
        groupKey, workspaceId, ownerType, ownerUserId,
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
  private async attachResult(groupKey: string, workspaceId: string, out: { added: number; removed: number }, ownerUserId = '', ownerType: PersonalOwnerType = 'user') {
    const group = (await this.groups(workspaceId, ownerUserId, ownerType)).find((g) => g.key === groupKey) ?? null;
    const models = this.db
      .all<LlmModelRow>(
        'SELECT * FROM llm_models WHERE group_key=? AND workspace_id=? AND owner_type=? AND owner_user_id=? ORDER BY sort_order, key',
        groupKey, workspaceId, ownerType, ownerUserId,
      )
      .map((r) => this.toView(r));
    return { group, ...out, models };
  }

  /** 路由清理作用域：admin 只清自己的个人路由；user 清 user/platform 路由（不碰 admin） */
  private routeScopeSql(ownerType: string): string {
    return ownerType === 'admin' ? "owner_type='admin'" : "owner_type IN ('user','platform')";
  }
  private routesForKeys(keys: string[], ownerType: string, ownerId = '') {
    if (!keys.length) return [] as any[];
    const ph = keys.map(() => '?').join(',');
    return ownerType === 'admin'
      ? this.db.all<any>(
          `SELECT workspace_id,surface,kind,model_key,owner_type,owner_id FROM llm_scene_routes WHERE model_key IN (${ph}) AND owner_type='admin' AND owner_id=?`,
          ...keys, ownerId,
        )
      : this.db.all<any>(
          `SELECT workspace_id,surface,kind,model_key,owner_type,owner_id FROM llm_scene_routes WHERE model_key IN (${ph}) AND ${this.routeScopeSql(ownerType)}`,
          ...keys,
        );
  }
  private deleteRoutesForKeys(keys: string[], ownerType: string, ownerId = '') {
    if (!keys.length) return;
    const ph = keys.map(() => '?').join(',');
    if (ownerType === 'admin') {
      this.db.run(`DELETE FROM llm_scene_routes WHERE model_key IN (${ph}) AND owner_type='admin' AND owner_id=?`, ...keys, ownerId);
    } else {
      this.db.run(`DELETE FROM llm_scene_routes WHERE model_key IN (${ph}) AND ${this.routeScopeSql(ownerType)}`, ...keys);
    }
  }

  /** 断开预览：模型数 + 受影响路由清单（确认框预展示） */
  detachPreview(key: string, ownerUserId = '', ownerType: PersonalOwnerType = 'user') {
    const g = this.groupRow(key, ownerUserId, ownerType);
    if (!g) return { exists: false, key, model_count: 0, affected_routes: [] as any[] };
    const rows = this.db.all<{ key: string; label: string }>(
      'SELECT key,label FROM llm_models WHERE group_key=? AND owner_type=? AND owner_user_id=?', g.key, g.owner_type, g.owner_user_id,
    );
    const routes = this.routesForKeys(rows.map((r) => r.key), g.owner_type, g.owner_user_id);
    return { exists: true, key: g.key, label: g.label, provider: g.provider, model_count: rows.length, affected_routes: routes };
  }

  /**
   * 断开连接（整组级联删）：组行 + 组内全部模型同事务删，指向被删模型的路由同事务清理，
   * 展示偏好存快照（clearPrefs 时连快照删）。幂等：已断开返回 already_deleted。
   * 只删本人的组；WorkBuddy 与 CodeBuddy 两组独立，互不影响，不卸载本机 CLI。
   */
  detachGroup(key: string, ownerUserId = '', opts: { clearPrefs?: boolean } = {}, ownerType: PersonalOwnerType = 'user') {
    const g = this.groupRow(key, ownerUserId, ownerType);
    if (!g) return { deleted: key, already_deleted: true, removed_models: 0, affected_routes: 0, routes: [] as any[] };
    const rows = this.db.all<{ id: string; key: string; model_id: string; enabled: number }>(
      'SELECT id,key,model_id,enabled FROM llm_models WHERE group_key=? AND owner_type=? AND owner_user_id=?', g.key, g.owner_type, g.owner_user_id,
    );
    const routes = this.routesForKeys(rows.map((r) => r.key), g.owner_type, g.owner_user_id);
    this.db.tx(() => {
      if (opts.clearPrefs) {
        this.db.run('DELETE FROM user_engine_prefs WHERE owner_type=? AND owner_user_id=? AND engine_id=?', g.owner_type, g.owner_user_id, g.provider);
      } else {
        const shown = rows.filter((r) => r.enabled).map((r) => r.model_id);
        this.db.run(
          `INSERT INTO user_engine_prefs(owner_type,owner_user_id,engine_id,shown_model_ids,updated_at) VALUES (?,?,?,?,?)
           ON CONFLICT(owner_type,owner_user_id,engine_id) DO UPDATE SET shown_model_ids=excluded.shown_model_ids, updated_at=excluded.updated_at`,
          g.owner_type, g.owner_user_id, g.provider, JSON.stringify(shown), now(),
        );
      }
      this.deleteRoutesForKeys(rows.map((r) => r.key), g.owner_type, g.owner_user_id);
      this.db.run('DELETE FROM llm_models WHERE group_key=? AND owner_type=? AND owner_user_id=?', g.key, g.owner_type, g.owner_user_id);
      this.db.run('DELETE FROM llm_model_groups WHERE id=?', g.id);
    });
    this.logger.log(`断开引擎分组 ${g.key}（owner 隔离）：${rows.length} 个模型，清理路由 ${routes.length} 条`);
    return { deleted: g.key, already_deleted: false, removed_models: rows.length, affected_routes: routes.length, routes };
  }

  /** 旧后台移除分组入口：用户组一律 404（后台不管用户资产）；仅平台组可删 */
  removeGroup(key: string, ownerUserId = '', ownerType: PersonalOwnerType = 'user') {
    if (ownerUserId) return this.detachGroup(key, ownerUserId, {}, ownerType);
    const g = this.db.get<LlmModelGroupRow>(
      "SELECT * FROM llm_model_groups WHERE key=? AND owner_type='platform' LIMIT 1", key,
    );
    if (!g) throw new NotFoundException(`分组不存在：${key}`);
    return this.detachGroup(key, g.owner_user_id);
  }

  /** 断开全部（插件卡独立危险动作）：逐组断开本人的组；停用插件不走这里 */
  removeGroupsByPlugin(pluginId: string, ownerUserId = '', ownerType: PersonalOwnerType = 'user') {
    const groups = this.db.all<{ key: string }>(
      'SELECT key FROM llm_model_groups WHERE plugin_id=? AND owner_type=? AND owner_user_id=?', pluginId, ownerType, ownerUserId,
    );
    let removedModels = 0;
    let affectedRoutes = 0;
    for (const g of groups) {
      const r = this.detachGroup(g.key, ownerUserId, {}, ownerType);
      removedModels += r.removed_models;
      affectedRoutes += r.affected_routes;
    }
    return { removed_groups: groups.length, removed_models: removedModels, affected_routes: affectedRoutes };
  }

  private groupRow(key: string, ownerUserId = '', ownerType: PersonalOwnerType = 'user'): LlmModelGroupRow | undefined {
    if (ownerUserId) {
      return this.db.get<LlmModelGroupRow>(
        'SELECT * FROM llm_model_groups WHERE key=? AND owner_type=? AND owner_user_id=? LIMIT 1',
        key, ownerType, ownerUserId,
      );
    }
    return this.db.get<LlmModelGroupRow>(
      "SELECT * FROM llm_model_groups WHERE key=? AND owner_type='platform' LIMIT 1", key,
    );
  }

  /** 给 BridgeAdapter.listModels 用的临时行 */
  private engineProbeRow(engineId: string, ownerUserId = '', ownerType: PersonalOwnerType = 'user'): LlmModelRow {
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
      owner_type: ownerType,
      owner_user_id: ownerUserId,
      instance_id: '',
      created_at: ts,
      updated_at: ts,
    };
  }

  /* ------------------------------ 我的模型（供应商卡） ------------------------------ */

  /** API 地址校验：https 强制（回环 http 例外）；内网/元数据地址拒绝（SSRF 前置） */
  assertSafeEndpoint(raw: string): string {
    const endpoint = String(raw ?? '').trim().replace(/\/+$/, '');
    if (!endpoint) throw new BadRequestException('API 地址不能为空');
    let u: URL;
    try { u = new URL(endpoint); } catch { throw new BadRequestException('API 地址格式不正确'); }
    const host = u.hostname.toLowerCase();
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (u.protocol !== 'https:' && !(loopback && u.protocol === 'http:')) {
      throw new BadRequestException('API 地址必须使用 https（本地回环地址可用 http）');
    }
    if (u.username || u.password) throw new BadRequestException('API 地址不能内嵌账号密码');
    const privateHost =
      /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^169\.254\./.test(host) || host === 'metadata.google.internal' || host.endsWith('.local') ||
      /^0\./.test(host) || host === '100.100.100.200' ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
      /^(fc|fd)[0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host); 
    if (privateHost && !loopback) throw new BadRequestException('API 地址不能指向内网/元数据地址');
    return endpoint;
  }

  private clampAdvanced(body: any, prev: any = {}) {
    const a = { ...prev, ...(body?.advanced ?? {}) };
    const timeout = Math.min(300000, Math.max(5000, Number(a.timeout_ms ?? 60000) || 60000));
    const retries = Math.min(5, Math.max(0, Math.floor(Number(a.max_retries ?? 2) || 0)));
    const clampTokens = (v: any) => {
      const n = Math.floor(Number(v) || 0);
      return n > 0 ? Math.min(2_000_000, n) : 0;
    };
    return {
      timeout_ms: timeout,
      max_retries: retries,
      retry_backoff: a.retry_backoff === 'fixed' ? 'fixed' : 'exponential',
      fallback: a.fallback === 'builtin' ? 'builtin' : 'none',
      protocol: normalizeProtocol(a.protocol),
      context_window: clampTokens(a.context_window),
      max_output: clampTokens(a.max_output),
    };
  }

  private instanceRow(id: string, ownerUserId: string, ownerType: PersonalOwnerType = 'user') {
    const row = this.db.get<any>(
      'SELECT * FROM llm_provider_instances WHERE id=? AND owner_type=? AND owner_user_id=?',
      id, ownerType, ownerUserId,
    );
    if (!row) throw new NotFoundException(`供应商不存在：${id}`);
    return row;
  }

  private instanceView(row: any) {
    const models = this.db
      .all<LlmModelRow>('SELECT * FROM llm_models WHERE instance_id=? AND owner_type=? AND owner_user_id=? ORDER BY sort_order, key', row.id, row.owner_type, row.owner_user_id)
      .map((r) => this.toView(r));
    let advanced: any = {};
    try { advanced = JSON.parse(row.advanced_json || '{}'); } catch { /* ignore */ }
    return {
      id: row.id, kind: row.kind, template_slug: row.template_slug, name: row.name, icon: row.icon,
      endpoint: row.endpoint, status: row.status, advanced,
      secret_hint: row.secret_ref ? this.secrets.hint(row.secret_ref) : '',
      models, model_count: models.length,
      created_at: row.created_at, updated_at: row.updated_at,
    };
  }

  /** 我的模型三区：BYOK 卡 + 桥接卡 + 平台只读 */
  async myInstances(ownerUserId: string, ownerType: PersonalOwnerType = 'user') {
    const byok = this.db
      .all<any>("SELECT * FROM llm_provider_instances WHERE owner_type=? AND owner_user_id=? AND kind='byok' ORDER BY sort_order, created_at", ownerType, ownerUserId)
      .map((r) => this.instanceView(r));
    const groups = await this.groups('', ownerUserId, ownerType);
    const bridge = groups.map((g) => {
      const models = this.db
        .all<LlmModelRow>('SELECT * FROM llm_models WHERE group_key=? AND owner_type=? AND owner_user_id=? ORDER BY sort_order, key', g.key, ownerType, ownerUserId)
        .map((r) => this.toView(r));
      return { ...g, kind: 'local_engine' as const, models, shown_count: models.filter((m) => m.enabled).length };
    });
    return { byok, bridge, platform: this.platformList(), aggregate: this.aggregateStats() };
  }

  private normalizeInstanceModels(body: any) {
    const list = Array.isArray(body?.models) ? body.models : [];
    const seen = new Set<string>();
    const out: Array<{ model_id: string; label: string; kinds: string; enabled: boolean; contextWindow?: number; maxTokens?: number }> = [];
    for (const m of list) {
      const modelId = String(m?.model_id ?? m?.modelId ?? '').trim();
      if (!modelId) throw new BadRequestException('模型 model_id 不能为空');
      if (seen.has(modelId)) throw new BadRequestException(`模型重复：${modelId}`);
      seen.add(modelId);
      out.push({
        model_id: modelId,
        label: String(m?.label ?? modelId).trim() || modelId,
        kinds: this.kindsFromBody(m, ['text']),
        enabled: m?.enabled !== false,
        contextWindow: Number(m?.contextWindow ?? m?.context_window) || undefined,
        maxTokens: Number(m?.maxTokens ?? m?.max_output) || undefined,
      });
    }
    return out;
  }

  async createMyInstance(ownerUserId: string, body: any, ownerType: PersonalOwnerType = 'user') {
    this.assertByokEnabled();
    const name = String(body?.name ?? '').trim();
    if (!name) throw new BadRequestException('供应商名称不能为空');
    // 内置模板快速添加：端点/协议/图标以网关模板为准，前端传值不作数（防篡改预置）
    const templateSlug = String(body?.template_slug ?? body?.provider ?? 'custom');
    if (templateSlug && templateSlug !== 'custom') {
      const tpl = (await this.providerTemplates().catch(() => ({ items: [] as any[] }))).items
        .find((t: any) => t.slug === templateSlug);
      const ep = tpl?.endpoints?.[0];
      if (tpl && ep) {
        body = {
          ...body,
          endpoint: ep.base_url,
          icon: tpl.icon || templateSlug,
          advanced: { ...(body?.advanced ?? {}), protocol: ep.protocol },
        };
      }
    }
    const endpoint = this.assertSafeEndpoint(body?.endpoint ?? ''); 
    const apiKey = String(body?.api_key ?? '').trim();
    if (!apiKey) throw new BadRequestException('API 密钥不能为空');
    if (!this.secrets.available) throw new BadRequestException('密钥加密不可用，拒绝明文存储');
    const models = this.normalizeInstanceModels(body);
    const advanced = this.clampAdvanced(body);
    // 同 owner 同模板同名防重复（唯一索引兜底，这里给人话 409）
    const dup = this.db.get<any>(
      'SELECT id FROM llm_provider_instances WHERE owner_type=? AND owner_user_id=? AND kind=? AND template_slug=? AND name=?',
      ownerType, ownerUserId, 'byok', String(body?.template_slug ?? body?.provider ?? 'custom'), name,
    );
    if (dup) throw new ConflictException(`供应商已存在：${name}（同模板同名不能重复添加）`);
    const id = `inst_${uid()}`;
    const secretRef = this.secrets.put(apiKey, ownerType, ownerUserId);
    try {
      this.db.tx(() => {
        const ts = now();
        this.db.run(
          `INSERT INTO llm_provider_instances
           (id,owner_type,owner_user_id,workspace_id,kind,template_slug,name,icon,endpoint,secret_ref,advanced_json,status,sort_order,created_at,updated_at)
           VALUES (?,?,?,'','byok',?,?,?,?,?,?, 'enabled',100,?,?)`,
          id, ownerType, ownerUserId, String(body?.template_slug ?? body?.provider ?? 'custom'),
          name, sanitizeIcon(body?.icon), endpoint, secretRef, JSON.stringify(advanced), ts, ts,
        );
        for (const m of models) this.insertInstanceModel(id, ownerUserId, endpoint, secretRef, advanced, m, body, ownerType);
      });
    } catch (e) {
      this.secrets.drop(secretRef, ownerType, ownerUserId);
      throw e;
    }
    return this.instanceView(this.instanceRow(id, ownerUserId, ownerType));
  }

  private insertInstanceModel(instId: string, ownerUserId: string, endpoint: string, secretRef: string, advanced: any, m: any, body: any, ownerType: PersonalOwnerType = 'user') {
    const ts = now();
    this.db.run(
      `INSERT INTO llm_models
       (id,key,label,mode,kind,provider,endpoint,model_id,secret_ref,capabilities,
        credit_multiplier,enabled,fallback,workspace_id,sort_order,source,group_key,owner_type,owner_user_id,instance_id,created_at,updated_at)
       VALUES (?,?,?,'byok',?,?,?,?,?,?,1,?,?,'',200,'byok-instance','',?,?,?,?)`,
      `m_${uid()}`, `byok:${instId}:${m.model_id}`, m.label, m.kinds,
      String(body?.template_slug ?? body?.provider ?? 'custom'), endpoint, m.model_id, secretRef,
      JSON.stringify({
        protocol: normalizeProtocol(advanced.protocol),
        contextWindow: m.contextWindow || advanced.context_window || undefined,
        maxTokens: m.maxTokens || advanced.max_output || undefined,
      }),
      m.enabled ? 1 : 0, advanced.fallback === 'builtin' ? 'builtin' : 'none',
      ownerType, ownerUserId, instId, ts, ts,
    );
  }

  updateMyInstance(ownerUserId: string, id: string, body: any, ownerType: PersonalOwnerType = 'user') {
    const cur = this.instanceRow(id, ownerUserId, ownerType);
    const name = body?.name !== undefined ? String(body.name).trim() || cur.name : cur.name;
    const endpoint = body?.endpoint !== undefined ? this.assertSafeEndpoint(body.endpoint) : cur.endpoint;
    let prevAdvanced: any = {};
    try { prevAdvanced = JSON.parse(cur.advanced_json || '{}'); } catch { /* ignore */ }
    const advanced = this.clampAdvanced(body, prevAdvanced);
    const models = body?.models !== undefined ? this.normalizeInstanceModels(body) : null;
    let secretRef = cur.secret_ref;
    let oldSecret = '';
    const apiKey = String(body?.api_key ?? '').trim();
    if (apiKey) {
      if (!this.secrets.available) throw new BadRequestException('密钥加密不可用，拒绝明文存储');
      oldSecret = secretRef;
      secretRef = this.secrets.put(apiKey, ownerType, ownerUserId);
    }
    try {
      this.db.tx(() => {
        const ts = now();
        this.db.run(
          `UPDATE llm_provider_instances SET name=?,template_slug=?,icon=?,endpoint=?,secret_ref=?,advanced_json=?,status=?,updated_at=? WHERE id=?`,
          name,
          body?.template_slug !== undefined ? String(body.template_slug) : cur.template_slug,
          body?.icon !== undefined ? sanitizeIcon(body.icon) : cur.icon,
          endpoint, secretRef, JSON.stringify(advanced),
          body?.status === 'disabled' ? 'disabled' : 'enabled', ts, id,
        );
        if (models) {
          const existing = this.db.all<LlmModelRow>('SELECT * FROM llm_models WHERE instance_id=? AND owner_type=? AND owner_user_id=?', id, ownerType, ownerUserId);
          const keep = new Set(models.map((m) => m.model_id));
          const removedKeys = existing.filter((r) => !keep.has(r.model_id)).map((r) => r.key);
          this.deleteRoutesForKeys(removedKeys, ownerType, ownerUserId);
          this.db.run('DELETE FROM llm_models WHERE instance_id=? AND owner_type=? AND owner_user_id=?', id, ownerType, ownerUserId);
          for (const m of models) this.insertInstanceModel(id, ownerUserId, endpoint, secretRef, advanced, m, { ...body, template_slug: body?.template_slug ?? cur.template_slug }, ownerType);
        } else {
          this.db.run('UPDATE llm_models SET endpoint=?,secret_ref=?,fallback=?,updated_at=? WHERE instance_id=? AND owner_type=? AND owner_user_id=?',
            endpoint, secretRef, advanced.fallback === 'builtin' ? 'builtin' : 'none', ts, id, ownerType, ownerUserId);
          for (const r of this.db.all<LlmModelRow>('SELECT * FROM llm_models WHERE instance_id=? AND owner_type=? AND owner_user_id=?', id, ownerType, ownerUserId)) {
            let caps: any = {};
            try { caps = JSON.parse(r.capabilities || '{}'); } catch { /* ignore */ }
            caps.protocol = normalizeProtocol(advanced.protocol);
            if (advanced.max_output) caps.maxTokens = advanced.max_output;
            if (advanced.context_window) caps.contextWindow = advanced.context_window;
            this.db.run('UPDATE llm_models SET capabilities=? WHERE id=?', JSON.stringify(caps), r.id);
          }
        }
      });
    } catch (e) {
      if (apiKey && secretRef !== cur.secret_ref) this.secrets.drop(secretRef, ownerType, ownerUserId);
      throw e;
    }
    if (oldSecret && oldSecret !== secretRef) this.secrets.drop(oldSecret, ownerType, ownerUserId);
    return this.instanceView(this.instanceRow(id, ownerUserId, ownerType));
  }

  myInstanceDeletePreview(ownerUserId: string, id: string, ownerType: PersonalOwnerType = 'user') {
    const cur = this.instanceRow(id, ownerUserId, ownerType);
    const rows = this.db.all<{ key: string }>('SELECT key FROM llm_models WHERE instance_id=? AND owner_type=? AND owner_user_id=?', id, ownerType, ownerUserId);
    const routes = this.routesForKeys(rows.map((r) => r.key), ownerType, ownerUserId);
    return { id, name: cur.name, model_count: rows.length, affected_routes: routes, secret_destroyed: !!cur.secret_ref };
  }

  /** 删除供应商：实例+模型+密钥级联，幂等 */
  deleteMyInstance(ownerUserId: string, id: string, ownerType: PersonalOwnerType = 'user') {
    const cur = this.db.get<any>(
      'SELECT * FROM llm_provider_instances WHERE id=? AND owner_type=? AND owner_user_id=?', id, ownerType, ownerUserId,
    );
    if (!cur) return { deleted: id, already_deleted: true, removed_models: 0, affected_routes: 0 };
    const preview = this.myInstanceDeletePreview(ownerUserId, id, ownerType);
    const secretRef = cur.secret_ref;
    this.db.tx(() => {
      const rows = this.db.all<{ key: string }>('SELECT key FROM llm_models WHERE instance_id=? AND owner_type=? AND owner_user_id=?', id, ownerType, ownerUserId);
      this.deleteRoutesForKeys(rows.map((r) => r.key), ownerType, ownerUserId);
      this.db.run('DELETE FROM llm_models WHERE instance_id=? AND owner_type=? AND owner_user_id=?', id, ownerType, ownerUserId);
      this.db.run('DELETE FROM llm_provider_instances WHERE id=? AND owner_type=? AND owner_user_id=?', id, ownerType, ownerUserId);
    });
    if (secretRef) this.secrets.drop(secretRef, ownerType, ownerUserId);
    return { deleted: id, already_deleted: false, removed_models: preview.model_count, affected_routes: preview.affected_routes.length, routes: preview.affected_routes };
  }

  private templateCache: { at: number; items: any[] } | null = null;

  /**
   * 内置供应商模板目录：代理网关只读接口（internal key 只进请求头，不出服务端）。
   * 5 分钟缓存；网关不可达回落上次缓存/空目录，自定义添加不受影响。
   */
  async providerTemplates() {
    if (this.templateCache && Date.now() - this.templateCache.at < 5 * 60_000) {
      return { items: this.templateCache.items, source: 'cache' };
    }
    const baseUrl = (this.dynCfg?.getString('gateway.base_url') ?? '').trim().replace(/\/+$/, '')
      || (process.env.GATEWAY_URL ?? 'http://127.0.0.1:3301/api').replace(/\/+$/, '');
    const apiKey = (this.dynCfg?.getString('gateway.api_key') ?? '').trim() || (process.env.GATEWAY_KEY ?? '');
    if (!apiKey) return { items: this.templateCache?.items ?? [], source: 'unconfigured' };
    try {
      const res = await fetch(`${baseUrl}/v1/provider-templates`, {
        headers: gatewayHeaders(apiKey),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: any = await res.json();
      const items = Array.isArray(json?.items) ? json.items : [];
      this.templateCache = { at: Date.now(), items };
      return { items, source: 'gateway' };
    } catch (e) {
      this.logger.warn(`拉取网关供应商模板失败：${(e as Error).message}`);
      return { items: this.templateCache?.items ?? [], source: 'stale' };
    }
  }

  private fakeByokRow(ownerUserId: string, body: any, endpoint: string, secretRef: string, ownerType: PersonalOwnerType = 'user'): LlmModelRow {
    return {
      id: '__probe__', key: '__probe__', label: 'probe', mode: 'byok', kind: 'text',
      provider: String(body?.template_slug ?? body?.provider ?? 'custom'), endpoint,
      model_id: String(body?.model_id ?? ''), secret_ref: secretRef,
      capabilities: JSON.stringify({ protocol: normalizeProtocol(body?.protocol ?? body?.advanced?.protocol), maxTokens: 16 }),
      credit_multiplier: 1, enabled: 1, fallback: 'none', workspace_id: '',
      sort_order: 0, source: 'probe', group_key: '', owner_type: ownerType, owner_user_id: ownerUserId,
      instance_id: '', created_at: '', updated_at: '',
    } as LlmModelRow;
  }

  private async withTempSecret<T>(ownerUserId: string, body: any, fn: (secretRef: string) => Promise<T>, ownerType: PersonalOwnerType = 'user'): Promise<T> {
    const apiKey = String(body?.api_key ?? '').trim();
    if (apiKey) {
      const ref = this.stashSecret(apiKey, ownerType, ownerUserId);
      try { return await fn(ref); } finally { this.dropSecret(ref, ownerType, ownerUserId); }
    }
    if (body?.instance_id) return fn(this.instanceRow(String(body.instance_id), ownerUserId, ownerType).secret_ref);
    throw new BadRequestException('请填写 API 密钥或选择已有供应商');
  }

  /** 检测协议：同一端点依次按 Anthropic/Gemini/OpenAI 兼容探模型目录，首个成功即判定 */
  async detectProtocol(ownerUserId: string, body: any, ownerType: PersonalOwnerType = 'user') {
    this.assertByokEnabled();
    const endpoint = this.assertSafeEndpoint(body?.endpoint ?? '');
    return this.withTempSecret(ownerUserId, body, async (secretRef) => {
      const errors: string[] = [];
      for (const protocol of ['anthropic', 'gemini', 'openai_chat'] as const) {
        try {
          const models = await this.registry.adapterOf('byok')
            .listModels(this.fakeByokRow(ownerUserId, { ...body, protocol }, endpoint, secretRef, ownerType));
          return { protocol, model_count: models.length, models: models.slice(0, 50) };
        } catch (e) {
          errors.push(`${protocol}: ${(e as Error).message}`);
        }
      }
      return { protocol: '', model_count: 0, models: [], error: `未能识别协议（${errors.join('；')}）` };
    }, ownerType);
  }

  /** 保存前测试：先拉目录；给了 model_id 再发一条极短对话（消耗用户自己的额度，手动触发） */
  async testMyProvider(ownerUserId: string, body: any, ownerType: PersonalOwnerType = 'user') {
    this.assertByokEnabled();
    const endpoint = this.assertSafeEndpoint(body?.endpoint ?? '');
    const started = Date.now();
    return this.withTempSecret(ownerUserId, body, async (secretRef) => {
      const row = this.fakeByokRow(ownerUserId, body, endpoint, secretRef, ownerType);
      let models: DiscoveredModel[] = [];
      try {
        models = await this.registry.adapterOf('byok').listModels(row);
      } catch (e) {
        return { ok: false, latency_ms: Date.now() - started, detail: (e as Error).message, models: [] };
      }
      const modelId = String(body?.model_id ?? '').trim();
      if (!modelId) {
        return { ok: true, latency_ms: Date.now() - started, detail: `连通，获取到 ${models.length} 个模型`, models };
      }
      const chat = await this.registry.adapterOf('byok').chat(row, {
        system: 'You are a connectivity test. Reply with OK only.', prompt: 'ping', temperature: 0, timeoutMs: 30_000,
      });
      return {
        ok: !!chat.text, latency_ms: Date.now() - started, models,
        detail: chat.text ? `模型 ${modelId} 调用成功` : `模型 ${modelId} 调用无返回，请核对协议与模型 ID`,
      };
    }, ownerType);
  }

  /** 获取可用模型：新密钥临时存放用完即删；或用已存实例密钥（不出服务端） */
  async discoverMy(ownerUserId: string, body: any, ownerType: PersonalOwnerType = 'user') {
    this.assertByokEnabled(); 
    const endpoint = this.assertSafeEndpoint(body?.endpoint ?? '');
    let secretRef = '';
    let temp = false;
    const apiKey = String(body?.api_key ?? '').trim();
    if (apiKey) { secretRef = this.stashSecret(apiKey, ownerType, ownerUserId); temp = true; }
    else if (body?.instance_id) secretRef = this.instanceRow(String(body.instance_id), ownerUserId, ownerType).secret_ref;
    else throw new BadRequestException('请填写 API 密钥或选择已有供应商');
    const fake: LlmModelRow = {
      id: '__discover__', key: '__discover__', label: 'discover', mode: 'byok', kind: 'text',
      provider: String(body?.template_slug ?? body?.provider ?? 'custom'), endpoint, model_id: '',
      secret_ref: secretRef,
      capabilities: JSON.stringify({ protocol: normalizeProtocol(body?.protocol ?? body?.advanced?.protocol) }),
      credit_multiplier: 1, enabled: 1, fallback: 'none',
      workspace_id: '', sort_order: 0, source: 'discover', group_key: '',
      owner_type: ownerType, owner_user_id: ownerUserId, instance_id: '', created_at: '', updated_at: '',
    };
    try {
      const models = await this.registry.adapterOf('byok').listModels(fake);
      return { models };
    } catch (e) {
      return { models: [], error: (e as Error).message };
    } finally {
      if (temp) this.dropSecret(secretRef, ownerType, ownerUserId);
    }
  }

  async probeMyInstance(ownerUserId: string, id: string, ownerType: PersonalOwnerType = 'user') {
    const cur = this.instanceRow(id, ownerUserId, ownerType);
    this.assertSafeEndpoint(cur.endpoint);
    const first = this.db.get<LlmModelRow>('SELECT * FROM llm_models WHERE instance_id=? AND owner_type=? AND owner_user_id=? LIMIT 1', id, ownerType, ownerUserId);
    const row: LlmModelRow = first ?? {
      id: '__probe__', key: '__probe__', label: cur.name, mode: 'byok', kind: 'text',
      provider: cur.template_slug, endpoint: cur.endpoint, model_id: '', secret_ref: cur.secret_ref,
      capabilities: '{}', credit_multiplier: 1, enabled: 1, fallback: 'none', workspace_id: '',
      sort_order: 0, source: 'probe', group_key: '', owner_type: ownerType, owner_user_id: ownerUserId,
      instance_id: id, created_at: '', updated_at: '',
    };
    const probe = await this.registry.adapterOf('byok').probe(row);
    this.db.run('UPDATE llm_provider_instances SET status=?,updated_at=? WHERE id=?', probe.ok ? 'enabled' : cur.status, now(), id);
    return { probe };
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

  /** 管理员个人场景路由（只存自己的，不参与用户端解析） */
  adminSceneRoutes(adminId: string) {
    return this.db.all<any>(
      "SELECT surface,kind,model_key,updated_at FROM llm_scene_routes WHERE owner_type='admin' AND owner_id=? ORDER BY surface,kind",
      adminId,
    );
  }

  setSceneRoute(
    workspaceId: string,
    surface: string,
    kind: string,
    modelKey: string,
    owner?: { ownerType: PersonalOwnerType; ownerId: string },
  ) {
    if (!isTextRouteKey(surface)) throw new BadRequestException(`未知环节：${surface}`);
    if (!MODEL_KINDS.includes(kind as ModelKind)) throw new BadRequestException(`未知类别：${kind}`);
    if (!ROUTE_KEY_SPEC[surface].kinds.includes(kind as ModelKind)) {
      throw new BadRequestException(`${surface} 不需要 ${kind} 模型`);
    }
    if (modelKey) {
      const row = owner
        ? this.registry.findModel(modelKey, '', owner.ownerId, owner.ownerType)
        : this.registry.findModel(modelKey, workspaceId);
      if (!row) throw new BadRequestException(`模型不存在：${modelKey}`);
      if (!kindAllowed(row.kind, kind as ModelKind)) {
        throw new BadRequestException(
          `模型 ${modelKey} 的类别是 ${parseKinds(row.kind).join('/')}，不能用于 ${kind} 环节`,
        );
      }
      if (row.mode === 'bridge' && !ROUTE_KEY_SPEC[surface].allowsBridge) {
        throw new BadRequestException(`${ROUTE_KEY_SPEC[surface].label}不允许走本地 CLI（冷启动慢）`);
      }
      if (!owner && !workspaceId && row.owner_type !== 'platform') {
        throw new BadRequestException('平台默认路由不能指向个人模型（桥接/BYOK 只属本人）');
      }
      if (owner && row.owner_type !== 'platform' && !(row.owner_type === owner.ownerType && row.owner_user_id === owner.ownerId)) {
        throw new BadRequestException('个人路由只能指向平台供给或本人模型');
      }
    }
    const routeOwnerType = owner ? owner.ownerType : workspaceId ? 'user' : 'platform';
    const routeOwnerId = owner ? owner.ownerId : '';
    const routeWs = owner ? '' : workspaceId || '';
    if (!modelKey) {
      this.db.run(
        'DELETE FROM llm_scene_routes WHERE owner_type=? AND owner_id=? AND workspace_id=? AND surface=? AND kind=?',
        routeOwnerType, routeOwnerId, routeWs, surface, kind,
      );
    } else {
      this.db.run(
        `INSERT INTO llm_scene_routes (owner_type,owner_id,workspace_id,surface,kind,model_key,updated_at) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(owner_type,owner_id,workspace_id,surface,kind) DO UPDATE SET model_key=excluded.model_key, updated_at=excluded.updated_at`,
        routeOwnerType, routeOwnerId, routeWs, surface, kind, modelKey, now(),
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
