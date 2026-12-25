import { Body, Controller, Delete, Get, GoneException, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from '../common/session-cookie';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';
import { ModelsService } from './models.service';
import { ModelRegistry } from './registry.service';
import type { ModelKind, ModelMode } from './models.entity';

/**
 * 模型中心。全局路由，不绑 workspace id：
 * 模型本身可以是全局的（workspace_id=''），也可以是某工作台私有的。
 * 工作台视角的入口仍在 /workspaces/:id/models（兼容旧前端）。
 *
 * 本地引擎的检测/配置在插件中心（插件中心 → 本地桥接）；这里只管「接入引擎 → 分组」，
 * 见 docs/LOCAL_AGENT_MODEL_GROUP_PLAN.md。
 */
@Controller('models')
export class ModelsController {
  constructor(
    private readonly svc: ModelsService,
    private readonly registry: ModelRegistry,
    private readonly auth: AuthService,
  ) {}

  private uid(req: Request): string {
    return this.auth.userIdForSid(sessionCandidates(req, 'user')) ?? '';
  }

  /** 模型清单（纯读，无副作用）。本地引擎模型由「接入引擎」显式建组写入。 */
  @Get()
  list(
    @Req() req: Request,
    @Query('workspace_id') workspaceId?: string,
    @Query('kind') kind?: ModelKind,
    @Query('mode') mode?: ModelMode,
  ) {
    // 可见集服务端推导：平台 ∪ 本人 ∪ 共享给工作台；未登录只看平台
    return { models: this.svc.list(workspaceId ?? '', kind, mode, this.uid(req)) };
  }

  /* ---- 场景路由：放在 :id 之前，避免被当成模型 id ---- */

  @Get('scene-routes')
  sceneRoutes(@Query('workspace_id') workspaceId?: string) {
    return { routes: this.svc.sceneRoutes(workspaceId ?? '') };
  }

  @Put('scene-routes')
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  setSceneRoute(
    @Body() body: { workspace_id?: string; surface: string; kind: string; model_key: string },
  ) {
    return this.svc.setSceneRoute(body?.workspace_id ?? '', body?.surface, body?.kind, body?.model_key ?? '');
  }

  @Delete('scene-routes/:surface/:kind')
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  clearSceneRoute(
    @Param('surface') surface: string,
    @Param('kind') kind: string,
    @Query('workspace_id') workspaceId?: string,
  ) {
    return this.svc.setSceneRoute(workspaceId ?? '', surface, kind, '');
  }

  @Post('scene-routes/batch')
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  batch(@Body() body: { workspace_id?: string; model_key: string; surfaces?: string[] }) {
    return this.svc.batchSetSceneRoutes(body?.workspace_id ?? '', body?.model_key, {
      surfaces: body?.surfaces,
    });
  }

  /* ---- 本地引擎模型分组：一个引擎接入 = 一组模型 ---- */

  /** 分组列表（含引擎实时状态：已安装/版本 + 组内模型数） */
  @Get('groups')
  async groups(@Req() req: Request, @Query('workspace_id') workspaceId?: string) {
    return { groups: await this.svc.groups(workspaceId ?? '', this.uid(req)) };
  }

  /**
   * 接入引擎：建分组 + 把引擎模型写进来（幂等：已接入再调 = 同步）。
   * body.models 可选：只开放勾选的 modelId（其余进组但停用）；不传 = 全部开放。
   */
  @Post('groups')
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  attach() {
    throw new GoneException('桥接组属用户本人：请到用户端插件中心以本人账号接入，后台不管用户插件/模型组');
  }

  /** 重新拉目录，增量同步（:key 形如 engine:codex） */
  @Post('groups/:key/sync')
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  syncGroup() {
    throw new GoneException('桥接组属用户本人：请到用户端插件中心/我的模型同步');
  }

  /** 移除分组：分组行 + 组内模型一起删（引用的路由会降级；key 稳定，重新接入即恢复） */
  @Delete('groups/:key')
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  removeGroup() {
    throw new GoneException('桥接组属用户本人：断开请到用户端插件中心/我的模型，后台不删用户组');
  }

  /* ---- 模型 CRUD ---- */

  @Get(':id')
  detail(@Req() req: Request, @Param('id') id: string) {
    return this.svc.detail(id, this.uid(req));
  }

  @Get(':id/usage')
  usage(@Req() req: Request, @Param('id') id: string) {
    const m = this.svc.detail(id, this.uid(req));
    return { usages: this.svc.usages(m.workspace_id, m.key) };
  }

  @Post()
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  create(@Body() body: any) {
    return this.svc.create(String(body?.workspace_id ?? ''), body);
  }

  @Put(':id')
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  update(@Param('id') id: string, @Body() body: any) {
    return this.svc.update(id, body);
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  remove(@Param('id') id: string) {
    return this.svc.remove(id);
  }

  /** 连通性探测 + （bridge/byok）顺带返回发现到的模型目录 */
  @Post(':id/probe')
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  async probe(@Param('id') id: string) {
    const resolved = this.registry.findModel(this.svc.detail(id).key, this.svc.detail(id).workspace_id);
    if (!resolved) return { probe: { ok: false, latencyMs: 0, detail: '模型不存在' } };
    const adapter = this.registry.adapterOf(resolved.mode);
    return { probe: await adapter.probe(resolved) };
  }

  /**
   * 拉目录：给「新增桥接模型」时填充候选列表用，不落库。
   * body: { mode: 'bridge'|'byok', endpoint?, provider?, api_key? }
   */
  @Post('discover')
  @UseGuards(AdminGuard)
  @RequirePermission('models:write')
  async discover(@Body() body: { mode?: string; endpoint?: string; provider?: string; api_key?: string }) {
    const mode = (body?.mode === 'byok' ? 'byok' : 'bridge') as 'bridge' | 'byok';
    const fake = {
      id: '__discover__',
      key: '__discover__',
      label: 'discover',
      mode,
      kind: 'text' as const,
      provider: String(body?.provider ?? ''),
      endpoint: String(body?.endpoint ?? ''),
      model_id: '',
      secret_ref: '',
      capabilities: '{}',
      credit_multiplier: 1,
      enabled: 1,
      workspace_id: '',
      sort_order: 0,
      source: 'discover',
      group_key: '',
      owner_type: 'platform',
      owner_user_id: '',
      instance_id: '',
      created_at: '',
      updated_at: '',
    };
    // byok 需要临时密钥：存一把一次性的，用完立即删
    if (mode === 'byok' && body?.api_key) {
      let tempId = '';
      try {
        tempId = this.svc.stashSecret(body.api_key);
        fake.secret_ref = tempId;
        const adapter = this.registry.adapterOf('byok');
        return { models: await adapter.listModels(fake as any) };
      } catch (e) {
        return { models: [], error: (e as Error).message };
      } finally {
        this.svc.dropSecret(tempId);
      }
    }
    const adapter = this.registry.adapterOf(mode);
    return { models: await adapter.listModels(fake as any) };
  }
}
