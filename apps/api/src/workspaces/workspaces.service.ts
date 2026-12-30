import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { StorageService, DEMO_USER_ID } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import { getTemplate, rulesFromTemplate, TEMPLATES, WorkspaceTemplate } from './templates';
import { MODELS, RATIOS, RESOLUTIONS, SCENE_CONFIG, allowedModelsForScene, effectiveScene, modelAllowsRatioFor, modelAllowsResolutionFor, normalizePlatform, normalizePlatformConfig, resolutionLabel, resolveModelDef, type CustomModelDef, type EffectiveScene, type RatioKey, type ResolutionKey, type SceneKey, type WorkspacePlatformConfig } from '../common/catalog/catalog';
import { parseKinds } from '../common/catalog/model-kinds';
import { engineLabel, isEngineDisabled, ownerScopeKey } from '../plugins/local-engines';
import { runtimeConfigString } from '../config-center/runtime-config';

const uid = () => Math.random().toString(16).slice(2) + Date.now().toString(16);
const now = () => new Date().toISOString();

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
  ) {}

  /** 工作台列表：带统计与模板，供切换器与建台向导使用。按真实登录用户过滤，未登录回落演示账号 */
  list(userId: string = DEMO_USER_ID) {
    return this.db
      .all(
        `SELECT w.id, w.name, w.track, w.theme, w.created_at, m.role,
                s.template, s.stage_enabled
           FROM workspaces w
           JOIN members m ON m.workspace_id = w.id
           LEFT JOIN workspace_settings s ON s.workspace_id = w.id
          WHERE m.user_id = ?
          ORDER BY w.created_at`,
        userId,
      )
      .map((w) => ({
        id: w.id,
        name: w.name,
        role: w.role,
        track: w.track ?? '',
        theme: w.theme ?? 'plum',
        template: w.template ?? 'general',
        template_label: getTemplate(w.template).label,
        created_at: w.created_at,
        stages: this.parseJson(w.stage_enabled, {}),
        counts: this.counts(w.id),
      }));
  }

  templates() {
    return TEMPLATES.map((t) => ({
      key: t.key,
      label: t.label,
      summary: t.summary,
      hint: t.hint,
      stages: t.stages,
      stages_count: Object.values(t.stages).filter(Boolean).length,
    }));
  }

  private parseJson(raw: string | null | undefined, fallback: any) {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  /** 工作台内数据量：切换器、设置页、概览都要用 */
  counts(id: string) {
    const n = (sql: string) => {
      try {
        return (this.db.get(sql, id) as any)?.n ?? 0;
      } catch {
        return 0;
      }
    };
    const artifacts = this.content.countWorkspaceArtifacts(id);
    return {
      sources: n('SELECT COUNT(*) n FROM sources WHERE workspace_id = ?'),
      contents: artifacts.contents,
      jobs: n('SELECT COUNT(*) n FROM jobs WHERE workspace_id = ?'),
      covers: artifacts.covers,
      repurpose: artifacts.repurposes,
      videos: n('SELECT COUNT(*) n FROM video_intel WHERE workspace_id = ?'),
    };
  }

  /** 新建工作台：按模板一次性铺好规则，这就是「一份新的工具台」 */
  create(name: string, templateKey?: string, options: { theme?: string; track?: string; userId?: string } = {}) {
    const ownerId = options.userId || DEMO_USER_ID;
    const clean = String(name ?? '').trim();
    if (!clean) throw new BadRequestException('请填写工作台名称');
    const tpl: WorkspaceTemplate = getTemplate(templateKey);
    const track = String(options.track ?? '').trim() || tpl.label;
    const id = uid();
    const ts = now();
    const rules = rulesFromTemplate(tpl);
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO workspaces (id,name,track,theme,owner_id,created_at) VALUES (?,?,?,?,?,?)',
        id,
        clean,
        track,
        options.theme ?? tpl.repurpose.theme ?? 'plum',
        ownerId,
        ts,
      );
      this.db.run(
        'INSERT INTO members (id,workspace_id,user_id,role) VALUES (?,?,?,?)',
        uid(),
        id,
        ownerId,
        'owner',
      );
      this.db.run(
        'INSERT INTO profiles (workspace_id, track, theme, keywords, minimum, days) VALUES (?,?,?,?,?,?)',
        id,
        track,
        options.theme ?? tpl.repurpose.theme ?? 'plum',
        JSON.stringify(tpl.collect.keywords),
        tpl.collect.low_fans_min_likes,
        tpl.collect.days,
      );
      this.db.run('INSERT INTO editorial_profiles (workspace_id) VALUES (?)', id);
      this.db.run(
        `INSERT INTO workspace_settings
           (workspace_id,template,stage_enabled,collect_rules,writing_rules,cover_rules,repurpose_rules,review_rules,display_rules,platform_config,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        tpl.key,
        JSON.stringify(rules.stage_enabled),
        JSON.stringify(rules.collect_rules),
        JSON.stringify(rules.writing_rules),
        JSON.stringify(rules.cover_rules),
        JSON.stringify(rules.repurpose_rules),
        JSON.stringify(rules.review_rules),
        JSON.stringify(rules.display_rules),
        JSON.stringify(rules.platform_config),
        ts,
      );
    });
    return { id, name: clean, role: 'owner', template: tpl.key, template_label: tpl.label, counts: this.counts(id) };
  }

  /** 完整规则快照：前端拿它渲染每个阶段的规则条与设置面板 */
  settings(id: string) {
    const ws = this.assert(id);
    const row = this.db.get('SELECT * FROM workspace_settings WHERE workspace_id = ?', id);
    const tpl = getTemplate(row?.template);
    const defaults = rulesFromTemplate(tpl);
    const collect = this.parseJson(row?.collect_rules, defaults.collect_rules);
    const repurpose = this.parseJson(row?.repurpose_rules, defaults.repurpose_rules);
    const rawPlatformConfig = this.platformConfigOf(row, collect, repurpose, defaults.platform_config);
    const rawCover = this.parseJson(row?.cover_rules, defaults.cover_rules);
    // 存量纠正（读取时，不改数据文件）：默认比例/清晰度与默认模型不兼容时回落可生成值，
    // 如旧工作台封面默认 4:5 + Seedream 5.5 → 3:4，前端不再触发自动纠正提示。
    const corrected = this.correctStoredDefaults(rawPlatformConfig, rawCover, this.getCustomModels(id));
    const platformConfig = corrected.platform_config;
    return {
      workspace_id: id,
      name: ws.name,
      template: row?.template ?? tpl.key,
      template_label: tpl.label,
      template_summary: tpl.summary,
      stages: this.parseJson(row?.stage_enabled, defaults.stage_enabled),
      collect,
      writing: this.parseJson(row?.writing_rules, defaults.writing_rules),
      cover: corrected.cover,
      repurpose,
      review: this.parseJson(row?.review_rules, defaults.review_rules),
      display: { ...defaults.display_rules, ...this.parseJson(row?.display_rules, {}) },
      platform_config: platformConfig,
      updated_at: row?.updated_at ?? null,
      counts: this.counts(id),
    };
  }

  /** 读取时纠正存量默认值：scene defaults 与 cover 规则都对齐到默认模型真正支持的组合 */
  private correctStoredDefaults(
    pc: WorkspacePlatformConfig,
    cover: any,
    customModels: CustomModelDef[],
  ): { platform_config: WorkspacePlatformConfig; cover: any } {
    const outPc: WorkspacePlatformConfig = { ...pc, scene: pc.scene ? { ...pc.scene } : undefined };
    for (const scene of ['video', 'cover', 'image'] as const) {
      const ov = outPc.scene?.[scene];
      if (!ov?.defaults) continue;
      const eff = effectiveScene(scene, pc, customModels);
      outPc.scene![scene] = { ...ov, defaults: { ...ov.defaults, ...eff.defaults } };
    }
    const coverEff = effectiveScene('cover', outPc, customModels);
    const nextCover = { ...(cover ?? {}) };
    const coverModelKey = nextCover.model && coverEff.models.includes(nextCover.model)
      ? nextCover.model : coverEff.defaults.model;
    const coverDef = resolveModelDef(coverModelKey, customModels);
    if (Array.isArray(nextCover.ratios) && coverDef) {
      nextCover.ratios = Array.from(new Set(nextCover.ratios.map((r: any) =>
        modelAllowsRatioFor(coverDef, String(r) as RatioKey, 'cover') ? String(r) : coverEff.defaults.ratio,
      )));
    }
    if (nextCover.model && !coverEff.models.includes(nextCover.model)) nextCover.model = coverEff.defaults.model;
    if (nextCover.resolution && coverDef
      && !modelAllowsResolutionFor(coverDef, String(nextCover.resolution) as ResolutionKey, 'cover')) {
      nextCover.resolution = coverEff.defaults.resolution;
    }
    return { platform_config: outPc, cover: nextCover };
  }

  /**
   * 保存时兼容校验（B1/B2）：默认比例/清晰度必须与所选模型兼容，不兼容不落库。
   * 错误用用户语言，不暴露内部字段名。
   */
  private assertSceneDefaults(scene: SceneKey, defaults: any, customModels: CustomModelDef[]) {
    if (!defaults || typeof defaults !== 'object') return;
    const base = SCENE_CONFIG[scene];
    const modelKey = String(defaults.model ?? base.defaults.model);
    if (defaults.model !== undefined && !allowedModelsForScene(scene, customModels).includes(modelKey)) {
      throw new BadRequestException(`所选模型暂不可用于${base.label}，请重新选择模型`);
    }
    const def = resolveModelDef(modelKey, customModels);
    if (!def) throw new BadRequestException(`所选模型暂不可用于${base.label}，请重新选择模型`);
    if (defaults.ratio !== undefined && defaults.ratio !== null && String(defaults.ratio) !== '') {
      const ratio = String(defaults.ratio) as RatioKey;
      const allowed = base.ratios.filter((r) => modelAllowsRatioFor(def, r, scene));
      if (!allowed.includes(ratio)) {
        throw new BadRequestException(
          `当前模型不支持 ${ratio} 画幅，请改选 ${allowed.join(' / ')}，或先切换模型`,
        );
      }
    }
    if (defaults.resolution !== undefined && defaults.resolution !== null && String(defaults.resolution) !== '') {
      const res = String(defaults.resolution).toLowerCase() as ResolutionKey;
      const pool = Array.from(new Set([
        ...(base.resolutions.video ?? []), ...(base.resolutions.image ?? []),
      ]));
      const allowed = pool.filter((r) => modelAllowsResolutionFor(def, r, scene));
      if (!allowed.includes(res)) {
        throw new BadRequestException(
          `当前模型不支持 ${resolutionLabel(res)} 清晰度，请改选 ${allowed.map((r) => resolutionLabel(r)).join(' / ')}，或先切换模型`,
        );
      }
    }
  }

  /** 读取 platform_config；老库没有该列 / 空对象时由 collect ∪ repurpose 派生 */
  private platformConfigOf(row: any, collect: any, repurpose: any, fallback?: WorkspacePlatformConfig): WorkspacePlatformConfig {
    const stored = this.parseJson(row?.platform_config, {});
    const hasEnabled = !!stored && typeof stored === 'object' && Array.isArray(stored.enabledPlatforms) && stored.enabledPlatforms.length > 0;
    if (hasEnabled) return normalizePlatformConfig({ platform_config: stored, collect, repurpose });
    // 空数组是用户显式「一个平台都不开」的语义？老库默认 '{}' 解析后无字段，走派生
    if (stored && Array.isArray(stored.enabledPlatforms) && stored.enabledPlatforms.length === 0) {
      return { ...fallback, ...stored, enabledPlatforms: [] };
    }
    return normalizePlatformConfig({ platform_config: stored, collect, repurpose });
  }

  /** 把统一平台清单回填到 collect.platforms 与 repurpose.formats，保证三处一致 */
  private syncPlatforms(collect: any, repurpose: any, enabled: string[]) {
    const keys = enabled.map((k) => normalizePlatform(k));
    return {
      collect: { ...collect, platforms: keys },
      repurpose: { ...repurpose, formats: keys },
    };
  }

  /** 局部保存：只覆盖传进来的分组，未传的保持原样 */
  saveSettings(id: string, body: any) {
    this.assert(id);
    const row = this.db.get('SELECT * FROM workspace_settings WHERE workspace_id = ?', id);
    const tpl = getTemplate(row?.template ?? body.template);
    const defaults = rulesFromTemplate(tpl);
    const currentCollect = this.parseJson(row?.collect_rules, defaults.collect_rules);
    const currentRepurpose = this.parseJson(row?.repurpose_rules, defaults.repurpose_rules);
    const current = {
      template: row?.template ?? tpl.key,
      stage_enabled: this.parseJson(row?.stage_enabled, defaults.stage_enabled),
      collect_rules: currentCollect,
      writing_rules: this.parseJson(row?.writing_rules, defaults.writing_rules),
      cover_rules: this.parseJson(row?.cover_rules, defaults.cover_rules),
      repurpose_rules: currentRepurpose,
      review_rules: this.parseJson(row?.review_rules, defaults.review_rules),
      display_rules: { ...defaults.display_rules, ...this.parseJson(row?.display_rules, {}) },
      platform_config: this.platformConfigOf(row, currentCollect, currentRepurpose, defaults.platform_config),
    };
    let next = {
      template: body.template ?? current.template,
      stage_enabled: body.stages ? { ...current.stage_enabled, ...body.stages } : current.stage_enabled,
      collect_rules: body.collect ? { ...current.collect_rules, ...body.collect } : current.collect_rules,
      writing_rules: body.writing ? { ...current.writing_rules, ...body.writing } : current.writing_rules,
      cover_rules: body.cover ? { ...current.cover_rules, ...body.cover } : current.cover_rules,
      repurpose_rules: body.repurpose ? { ...current.repurpose_rules, ...body.repurpose } : current.repurpose_rules,
      review_rules: body.review ? { ...current.review_rules, ...body.review } : current.review_rules,
      display_rules: body.display ? { ...current.display_rules, ...body.display } : current.display_rules,
      platform_config: body.platform_config ? { ...current.platform_config, ...body.platform_config } : current.platform_config,
    };
    // 统一平台派生：platform_config 或 collect / repurpose 任一变更，都回填三处一致。
    const platformTouched = !!(body.platform_config || body.collect || body.repurpose);
    if (platformTouched) {
      const hasExplicitEnabled = !!body.platform_config && Array.isArray((body.platform_config as any).enabledPlatforms);
      const derived = normalizePlatformConfig({
        platform_config: hasExplicitEnabled ? next.platform_config : undefined,
        collect: next.collect_rules,
        repurpose: next.repurpose_rules,
      });
      // 显式传空数组：保留空数组语义，同时 collect/repurpose 也同步为空
      const enabled = derived.enabledPlatforms;
      const synced = this.syncPlatforms(next.collect_rules, next.repurpose_rules, enabled);
      next = {
        ...next,
        platform_config: { ...next.platform_config, ...derived, enabledPlatforms: enabled },
        collect_rules: synced.collect,
        repurpose_rules: synced.repurpose,
      };
    }
    // 保存前兼容校验：只校验本次提交涉及的场景/封面规则，未涉及的存量值走读取时纠正
    const customModels = this.getCustomModels(id);
    if (body.platform_config?.scene && typeof body.platform_config.scene === 'object') {
      for (const scene of Object.keys(body.platform_config.scene)) {
        if (scene === 'video' || scene === 'cover' || scene === 'image') {
          this.assertSceneDefaults(scene, next.platform_config.scene?.[scene]?.defaults, customModels);
        }
      }
    }
    if (body.cover && (body.cover.ratios !== undefined || body.cover.model !== undefined || body.cover.resolution !== undefined)) {
      const coverModel = next.cover_rules.model
        ?? next.platform_config.scene?.cover?.defaults?.model
        ?? SCENE_CONFIG.cover.defaults.model;
      const ratios = Array.isArray(next.cover_rules.ratios) && next.cover_rules.ratios.length
        ? next.cover_rules.ratios : [undefined];
      for (const ratio of ratios) {
        this.assertSceneDefaults('cover', {
          model: coverModel, ratio, resolution: next.cover_rules.resolution,
        }, customModels);
      }
    }
    this.db.run(
      `INSERT INTO workspace_settings
         (workspace_id,template,stage_enabled,collect_rules,writing_rules,cover_rules,repurpose_rules,review_rules,display_rules,platform_config,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(workspace_id) DO UPDATE SET
         template=excluded.template, stage_enabled=excluded.stage_enabled, collect_rules=excluded.collect_rules,
         writing_rules=excluded.writing_rules, cover_rules=excluded.cover_rules,
         repurpose_rules=excluded.repurpose_rules, review_rules=excluded.review_rules,
         display_rules=excluded.display_rules, platform_config=excluded.platform_config, updated_at=excluded.updated_at`,
      id,
      next.template,
      JSON.stringify(next.stage_enabled),
      JSON.stringify(next.collect_rules),
      JSON.stringify(next.writing_rules),
      JSON.stringify(next.cover_rules),
      JSON.stringify(next.repurpose_rules),
      JSON.stringify(next.review_rules),
      JSON.stringify(next.display_rules),
      JSON.stringify(next.platform_config),
      now(),
    );
    return this.settings(id);
  }

  /** 用另一套模板重置规则（不动数据） */
  applyTemplate(id: string, templateKey: string) {
    this.assert(id);
    const tpl = getTemplate(templateKey);
    const rules = rulesFromTemplate(tpl);
    this.db.run(
      `UPDATE workspace_settings SET template=?, stage_enabled=?, collect_rules=?, writing_rules=?,
         cover_rules=?, repurpose_rules=?, review_rules=?, display_rules=?, platform_config=?, updated_at=? WHERE workspace_id=?`,
      tpl.key,
      JSON.stringify(rules.stage_enabled),
      JSON.stringify(rules.collect_rules),
      JSON.stringify(rules.writing_rules),
      JSON.stringify(rules.cover_rules),
      JSON.stringify(rules.repurpose_rules),
      JSON.stringify(rules.review_rules),
      JSON.stringify(rules.display_rules),
      JSON.stringify(rules.platform_config),
      now(),
      id,
    );
    this.db.run('UPDATE profiles SET track=?, theme=? WHERE workspace_id=?', tpl.label, tpl.repurpose.theme, id);
    return this.settings(id);
  }

  /** 复制工作台：规则 + 素材/稿件可选，方便「同赛道再来一个」 */
  duplicate(id: string, name?: string, withData = false, options: { track?: string; userId?: string } = {}) {
    const src = this.assert(id);
    const ownerId = options.userId || DEMO_USER_ID;
    const s = this.settings(id);
    const newName = String(name ?? `${src.name} 副本`).trim();
    const newTrack = String(options.track ?? '').trim() || src.track || s.template_label;
    const nid = uid();
    const ts = now();
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO workspaces (id,name,track,theme,owner_id,created_at) VALUES (?,?,?,?,?,?)',
        nid,
        newName,
        newTrack,
        src.theme ?? 'plum',
        ownerId,
        ts,
      );
      this.db.run('INSERT INTO members (id,workspace_id,user_id,role) VALUES (?,?,?,?)', uid(), nid, ownerId, 'owner');
      this.db.run(
        'INSERT INTO profiles (workspace_id,track,theme,keywords,minimum,days) VALUES (?,?,?,?,?,?)',
        nid,
        newTrack,
        src.theme ?? 'plum',
        JSON.stringify(s.collect.keywords ?? []),
        s.collect.low_fans_min_likes ?? 1000,
        s.collect.days ?? 7,
      );
      this.db.run('INSERT INTO editorial_profiles (workspace_id) VALUES (?)', nid);
      const ep = this.db.get('SELECT * FROM editorial_profiles WHERE workspace_id = ?', id);
      if (ep) {
        this.db.run(
          `UPDATE editorial_profiles SET account_id=?, positioning=?, conversion=?, audience=?, goals=?, voice=?, cta=?, limits=?
             WHERE workspace_id=?`,
          ep.account_id ?? '',
          ep.positioning ?? '',
          ep.conversion ?? '',
          ep.audience ?? '',
          ep.goals ?? '',
          ep.voice ?? '',
          ep.cta ?? '',
          ep.limits ?? '',
          nid,
        );
      }
      this.db.run(
        `INSERT INTO workspace_settings
           (workspace_id,template,stage_enabled,collect_rules,writing_rules,cover_rules,repurpose_rules,review_rules,display_rules,platform_config,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        nid,
        s.template,
        JSON.stringify(s.stages),
        JSON.stringify(s.collect),
        JSON.stringify(s.writing),
        JSON.stringify(s.cover),
        JSON.stringify(s.repurpose),
        JSON.stringify(s.review),
        JSON.stringify(s.display),
        JSON.stringify(s.platform_config),
        ts,
      );
      if (withData) {
        const srcs = this.db.all('SELECT * FROM sources WHERE workspace_id = ?', id);
        for (const r of srcs as any[]) {
          this.db.run(
            'INSERT INTO sources (id,workspace_id,platform,title,author,url,kind,fans,likes,published_at,fulltext,saved,saved_at,saved_from,library_favorite,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            uid(), nid, r.platform, r.title, r.author, r.url, r.kind, r.fans, r.likes, r.published_at, r.fulltext, r.saved,
            r.saved ? (r.saved_at ?? r.created_at) : null, r.saved ? (r.saved_from ?? 'migration') : null,
            r.library_favorite ?? 0, r.created_at,
          );
        }
      }
    });
    return { id: nid, name: newName, role: 'owner', template: s.template, template_label: s.template_label, counts: this.counts(nid) };
  }

  /** 删除工作台：连同该工作台的全部数据，至少保留一个 */
  remove(id: string, userId: string = DEMO_USER_ID) {
    const ws = this.assert(id);
    const total = this.db
      .all('SELECT w.id FROM workspaces w JOIN members m ON m.workspace_id = w.id WHERE m.user_id = ?', userId)
      .length;
    if (total <= 1) throw new BadRequestException('至少保留一个工作台');
    // 统一流水线：内容域全部收口到 content_threads/content_progress，其余旧表已删。
    this.content.deleteWorkspaceThreads(id);
    const tables = [
      'sources', 'jobs', 'review_accounts', 'ip_materials', 'video_intel', 'video_intel_keywords',
      'video_intel_accounts', 'video_intel_jobs', 'workspace_settings', 'profiles',
      'editorial_profiles', 'members', 'ledger',
      'publish_accounts',
    ];
    this.db.tx(() => {
      for (const t of tables) {
        try {
          this.db.run(`DELETE FROM ${t} WHERE workspace_id = ?`, id);
        } catch {
          /* 表可能不存在，忽略 */
        }
      }
      this.db.run('DELETE FROM workspaces WHERE id = ?', id);
    });
    return { ok: true, removed: ws.name };
  }

  private assert(id: string) {
    const ws = this.db.get('SELECT * FROM workspaces WHERE id = ?', id);
    if (!ws) throw new NotFoundException('工作台不存在');
    return ws;
  }

  profile(id: string) {
    this.assert(id);
    const p = this.db.get('SELECT * FROM profiles WHERE workspace_id = ?', id);
    return {
      configured: !!p?.configured,
      days: p?.days ?? 7,
      exclude: JSON.parse(p?.exclude ?? '[]'),
      keywords: JSON.parse(p?.keywords ?? '[]'),
      minimum: p?.minimum ?? 1000,
      requirements: p?.requirements ?? '',
      theme: p?.theme ?? 'plum',
      track: p?.track ?? 'AI自媒体',
      x_accounts: JSON.parse(p?.x_accounts ?? '[]'),
    };
  }

  saveProfile(id: string, body: any) {
    this.assert(id);
    this.db.run(
      `UPDATE profiles SET configured=?, days=?, exclude=?, keywords=?, minimum=?, requirements=?, theme=?, track=?, x_accounts=? WHERE workspace_id=?`,
      body.configured === undefined ? 0 : body.configured ? 1 : 0,
      body.days ?? 7,
      JSON.stringify(body.exclude ?? []),
      JSON.stringify(body.keywords ?? []),
      body.minimum ?? 1000,
      body.requirements ?? '',
      body.theme ?? 'plum',
      body.track ?? 'AI自媒体',
      JSON.stringify(body.x_accounts ?? []),
      id,
    );
    if (body.name || body.track || body.theme) {
      const ws = this.assert(id);
      this.db.run(
        'UPDATE workspaces SET name=?, track=?, theme=? WHERE id=?',
        body.name ?? ws.name,
        body.track ?? ws.track,
        body.theme ?? ws.theme,
        id,
      );
    }
    return this.profile(id);
  }

  editorial(id: string) {
    this.assert(id);
    const p = this.db.get('SELECT * FROM editorial_profiles WHERE workspace_id = ?', id);
    return {
      account_id: p?.account_id ?? '',
      revision: p?.revision ?? '',
      fields: {
        positioning: p?.positioning ?? '',
        conversion: p?.conversion ?? '',
        audience: p?.audience ?? '',
        goals: p?.goals ?? '',
        voice: p?.voice ?? '',
        cta: p?.cta ?? '',
        limits: p?.limits ?? '',
      },
    };
  }

  saveEditorial(id: string, body: any) {
    this.assert(id);
    const f = body.fields ?? {};
    this.db.run(
      `INSERT INTO editorial_profiles (workspace_id, account_id, revision, positioning, conversion, audience, goals, voice, cta, limits)
       VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(workspace_id) DO UPDATE SET account_id=excluded.account_id, revision=excluded.revision,
         positioning=excluded.positioning, conversion=excluded.conversion, audience=excluded.audience,
         goals=excluded.goals, voice=excluded.voice, cta=excluded.cta, limits=excluded.limits`,
      id,
      body.account_id ?? '',
      String(Date.now()),
      f.positioning ?? '',
      f.conversion ?? '',
      f.audience ?? '',
      f.goals ?? '',
      f.voice ?? '',
      f.cta ?? '',
      f.limits ?? '',
    );
    return this.editorial(id);
  }

  members(id: string) {
    this.assert(id);
    return this.db.all(
      `SELECT m.id, u.email, u.name, m.role FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?`,
      id,
    );
  }

  upsertMember(id: string, body: { email: string; role?: string }) {
    this.assert(id);
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!email) throw new BadRequestException('请填写成员邮箱');
    let user: any = this.db.get('SELECT * FROM users WHERE lower(email) = ?', email);
    if (!user) {
      const userId = Math.random().toString(16).slice(2) + Date.now().toString(16);
      this.db.run('INSERT INTO users (id,email,name,created_at) VALUES (?,?,?,?)', userId, email, email.split('@')[0], new Date().toISOString());
      user = this.db.get('SELECT * FROM users WHERE id = ?', userId);
    }
    const existing = this.db.get('SELECT * FROM members WHERE workspace_id = ? AND user_id = ?', id, user.id);
    if (existing) {
      this.db.run('UPDATE members SET role = ? WHERE id = ?', body.role ?? 'editor', existing.id);
    } else {
      this.db.run(
        'INSERT INTO members (id,workspace_id,user_id,role) VALUES (?,?,?,?)',
        Math.random().toString(16).slice(2) + Date.now().toString(16),
        id,
        user.id,
        body.role ?? 'editor',
      );
    }
    return this.members(id);
  }

  removeMember(id: string, mid: string) {
    this.assert(id);
    const row: any = this.db.get('SELECT * FROM members WHERE id = ? AND workspace_id = ?', mid, id);
    if (row?.role === 'owner') throw new BadRequestException('空间拥有者不可移除');
    this.db.run('DELETE FROM members WHERE id = ?', mid);
    return this.members(id);
  }

  private parseModel(row: any) {
    let saved: any = {};
    try { saved = JSON.parse(row?.model_config || '{}'); } catch { /* 坏数据兜底 */ }
    const localAgent = runtimeConfigString('model.local_agent');
    return {
      configured: !!saved.base_url || !!localAgent,
      managed: !saved.base_url && !localAgent,
      base_url: saved.base_url ?? '',
      api_key_set: !!saved.api_key,
      model: saved.model ?? 'doubao-seed-2-1-pro-260915',
      // 本机 Agent 通道状态：enabled 时写稿/拆解等由用户本机 codex 真实产出
      local_agent: localAgent || 'none',
    };
  }

  model(id: string) {
    this.assert(id);
    const row = this.db.get('SELECT model_config FROM workspace_settings WHERE workspace_id=?', id);
    return this.parseModel(row);
  }

  saveModel(id: string, body: any) {
    this.assert(id);
    const clean = {
      base_url: String(body?.base_url ?? '').trim(),
      api_key: String(body?.api_key ?? ''),
      model: String(body?.model ?? 'doubao-seed-2-1-pro-260915').trim(),
    };
    this.db.run(
      `INSERT INTO workspace_settings (workspace_id, model_config, updated_at) VALUES (?,?,?)
       ON CONFLICT(workspace_id) DO UPDATE SET model_config=excluded.model_config, updated_at=excluded.updated_at`,
      id,
      JSON.stringify(clean),
      now(),
    );
    return this.parseModel({ model_config: JSON.stringify(clean) });
  }

  /* ------------------------- 生成模型管理（内置 + 自定义） ------------------------- */

  private customModelsOf(id: string): CustomModelDef[] {
    const row: any = this.db.get('SELECT generation_models FROM workspace_settings WHERE workspace_id=?', id);
    const parsed = this.parseJson(row?.generation_models, {});
    return Array.isArray(parsed?.custom_models) ? parsed.custom_models : [];
  }

  /**
   * 模型管理里可用的「自定义生成模型」：工作台自建（workspace_settings.generation_models）
   * + 模型管理里 enabled 的 BYOK / 本地引擎模型（llm_models）。
   *
   * 以前这一步只读工作台自建，导致 /models 里配好的桥接/引擎模型在成片/封面/图卡的下拉
   * 与后端校验里都看不到（下拉读 listGenerationModels、校验读 effectiveScene/getCustomModels）。
   * 两边在这里缝成同一个 CustomModelDef 形状（builtin:false → 前端按「引擎分组 / 自定义」渲染）。
   * 与内置 / 工作台自建 key 撞名的跳过（已有优先）。
   *
   * - 本地引擎分组模型（group_key 非空）：文本模型 → usage='text'，成片 / 封面 / 图卡都可选；
   *   带 group = 引擎分组展示名（Codex CLI / OpenCode / CodeBuddy Code …），前端下拉按它分组
   * - 其它 BYOK / 桥接模型：按 kind 映射 image → 'image'、video → 'video'（多类别各出一条）
   */
  getCustomModels(id: string): CustomModelDef[] {
    const custom = this.customModelsOf(id);
    if (!id) return custom;
    const seen = new Set([...MODELS.map((m) => m.key), ...custom.map((m) => m.key)]);
    const groupLabels = new Map(
      this.db
        .all<{ key: string; label: string }>('SELECT key,label FROM llm_model_groups')
        .map((g) => [g.key, g.label] as const),
    );
    // 归属：只出工作台 owner 本人的桥接/BYOK + 共享给本工作台的行，不再全站同一份
    const wsOwner = (this.db.get<{ owner_id: string }>('SELECT owner_id FROM workspaces WHERE id=?', id)?.owner_id) ?? '';
    const rows = this.db.all<{
      key: string; label: string; kind: string; provider: string;
      capabilities: string; created_at: string; group_key: string; owner_user_id: string;
    }>(
      `SELECT key,label,kind,provider,capabilities,created_at,group_key,owner_user_id FROM llm_models
       WHERE enabled = 1 AND mode <> 'builtin' AND owner_type='user'
         AND (owner_user_id = ? OR workspace_id = ?)
       ORDER BY sort_order, created_at`,
      wsOwner, id,
    );
    const bridged: CustomModelDef[] = [];
    for (const r of rows) {
      // 引擎整体停用（插件中心开关）→ 其模型不进成片/封面/图卡/规则的模型选择；
      // 与单模型展示开关（enabled=1 才进上面 SQL）是两层，任一关掉都不出现
      if (r.group_key?.startsWith('engine:') && isEngineDisabled(r.group_key.slice('engine:'.length), ownerScopeKey('user', r.owner_user_id || ''))) continue;
      if (seen.has(r.key)) continue;
      seen.add(r.key);
      let caps: any = {};
      try { caps = JSON.parse(r.capabilities || '{}'); } catch { caps = {}; }
      const base = {
        key: r.key,
        label: r.label,
        provider: r.provider || 'bridge',
        capabilities: {
          ratios: Array.isArray(caps.ratios) ? caps.ratios : [],
          resolutions: Array.isArray(caps.resolutions) ? caps.resolutions : [],
        },
        builtin: false as const,
        created_at: r.created_at,
      };
      if (r.group_key) {
        // 本地引擎分组模型是文本模型：不是视频/生图模型，但三个生成场景都能选它
        const group = groupLabels.get(r.group_key) || engineLabel(r.provider) || r.group_key;
        // 存量 label 带旧拼接的「引擎名 · 」前缀：只留模型名，供应商由 group 展示
        const prefix = `${group} · `;
        const label = base.label.startsWith(prefix) ? base.label.slice(prefix.length) : base.label;
        bridged.push({ ...base, label, usage: 'text', group });
        continue;
      }
      const kinds = parseKinds(r.kind);
      for (const usage of ['image', 'video'] as const) {
        if (kinds.includes(usage)) bridged.push({ ...base, usage });
      }
    }
    return [...custom, ...bridged];
  }

  /** 某工作台某场景的有效配置：platform_config.scene 收窄后的范围 + 默认值（校验与缺省共用） */
  effectiveScene(id: string, scene: SceneKey): EffectiveScene {
    const pc = this.settings(id).platform_config;
    return effectiveScene(scene, pc, this.getCustomModels(id));
  }

  private saveCustomModels(id: string, list: CustomModelDef[]) {
    this.db.run(
      `INSERT INTO workspace_settings (workspace_id, generation_models, updated_at) VALUES (?,?,?)
       ON CONFLICT(workspace_id) DO UPDATE SET generation_models=excluded.generation_models, updated_at=excluded.updated_at`,
      id, JSON.stringify({ custom_models: list }), now(),
    );
  }

  /** 生成模型清单 = 目录内置 + 工作台自建 + 模型管理里可用的 BYOK / 本地引擎模型 */
  listGenerationModels(id: string) {
    this.assert(id);
    return { builtin: MODELS, custom: this.getCustomModels(id) };
  }

  private normalizeCaps(body: any): { ratios: RatioKey[]; resolutions: ResolutionKey[] } {
    const ratios = Array.isArray(body?.capabilities?.ratios) ? body.capabilities.ratios.map((x: any) => String(x)) : [];
    const resolutions = Array.isArray(body?.capabilities?.resolutions) ? body.capabilities.resolutions.map((x: any) => String(x)) : [];
    const badRatio = ratios.find((r: string) => !RATIOS.some((x) => x.key === r));
    if (badRatio) throw new BadRequestException(`不支持 ${badRatio} 这个画幅，请从可选画幅中选择`);
    const badRes = resolutions.find((r: string) => !RESOLUTIONS.some((x) => x.key === r));
    if (badRes) throw new BadRequestException(`不支持 ${badRes} 这个清晰度，请从可选清晰度中选择`);
    return { ratios, resolutions };
  }

  createGenerationModel(id: string, body: any) {
    this.assert(id);
    const key = String(body?.key ?? '').trim();
    if (!key || !key.startsWith('custom:')) throw new BadRequestException('key 必须以 custom: 开头');
    if (MODELS.some((m) => m.key === key)) throw new BadRequestException(`model key 与内置模型冲突：${key}`);
    const label = String(body?.label ?? '').trim();
    if (!label) throw new BadRequestException('label 不能为空');
    const usage = String(body?.usage ?? '').trim();
    if (usage !== 'video' && usage !== 'image') throw new BadRequestException('usage 必须是 video 或 image');
    const provider = String(body?.provider ?? '').trim();
    const list = this.customModelsOf(id);
    if (list.some((m) => m.key === key)) throw new ConflictException(`自定义模型已存在：${key}`);
    const rec: CustomModelDef = {
      key, label, usage: usage as any, provider,
      capabilities: this.normalizeCaps(body),
      builtin: false,
      created_at: now(),
    };
    list.push(rec);
    this.saveCustomModels(id, list);
    return rec;
  }

  updateGenerationModel(id: string, key: string, body: any) {
    this.assert(id);
    const list = this.customModelsOf(id);
    const idx = list.findIndex((m) => m.key === key);
    if (idx < 0) throw new NotFoundException(`自定义模型不存在：${key}`);
    const cur = list[idx];
    const next: CustomModelDef = {
      ...cur,
      label: body?.label !== undefined ? String(body.label).trim() || cur.label : cur.label,
      provider: body?.provider !== undefined ? String(body.provider).trim() : cur.provider,
      capabilities: body?.capabilities !== undefined ? this.normalizeCaps(body) : cur.capabilities,
    };
    list[idx] = next;
    this.saveCustomModels(id, list);
    return next;
  }

  deleteGenerationModel(id: string, key: string) {
    this.assert(id);
    const list = this.customModelsOf(id);
    if (!list.some((m) => m.key === key)) throw new NotFoundException(`自定义模型不存在：${key}`);
    const s = this.settings(id);
    const used: string[] = [];
    const scene = s.platform_config?.scene ?? {};
    for (const sc of ['video', 'cover', 'image'] as const) {
      if ((scene as any)[sc]?.models?.includes(key)) used.push(sc);
    }
    if (s.cover?.model === key) used.push('cover');
    if (s.repurpose?.model === key) used.push('repurpose');
    if (used.length) throw new ConflictException(`模型 ${key} 正在被使用（${used.join('/')}），请先解除引用`);
    this.saveCustomModels(id, list.filter((m) => m.key !== key));
    return { deleted: key };
  }

  receipts(id: string) {
    this.assert(id);
    return this.db.all(
      'SELECT id, type, status, credits, created_at FROM jobs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50',
      id,
    );
  }

}
