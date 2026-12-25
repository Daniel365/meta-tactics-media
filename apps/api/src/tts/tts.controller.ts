import { Body, Controller, Delete, ForbiddenException, Get, Optional, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { AdminService } from '../admin/admin.service';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from '../common/session-cookie';
import { TtsService } from './tts.service';

/**
 * 音色中心。全局路由，与 models 同构：
 * 音色可以是全局的（workspace_id=''），也可以是某工作台私有的。
 *
 * 写保护（边界项 3，2026-12-21）：
 * - 全局条目（workspace_id=''）仅管理员可增删改，权限点 voices:write，
 *   维护入口在后台「音色中心」（/api/admin/voice-center）；普通用户请求 403。
 *   模式对齐 digital-human.controller 的 assertGlobalWritable。
 * - 工作台私有条目保持 owner 校验：改/删必须带与条目一致的 workspace_id
 *   （前台 useTtsVoices 已随请求带当前工作台），管理员可跨工作台维护。
 *   注：workspace_id 为客户端自报，与本项目既有工作台信任模型一致
 *   （WorkspaceGuard 只管 /workspaces/:id 路径）；会话级绑定需另行立项。
 *
 * `default` 这条路由必须放在 `:id` 之前，否则 PUT /tts-voices/default 会被当成 id='default'。
 */
@Controller('tts-voices')
export class TtsController {
  constructor(
    private readonly svc: TtsService,
    @Optional() private readonly adminSvc?: AdminService,
    @Optional() private readonly auth?: AuthService,
  ) {}

  /** 当前请求是否为具备指定权限点的管理员（cookie metadream_admin_sid，与后台同一会话；旧名仅 DB 有效才认） */
  private isAdmin(req: any, permission: string): boolean {
    const admin = this.adminSvc?.resolveSession(sessionCandidates(req, 'admin'));
    return !!admin && !!this.adminSvc?.hasPermission(admin.id, permission);
  }

  /**
   * 写权限判定：
   * - 全局条目（rowWs=''）：必须管理员 voices:write；
   * - 私有条目：管理员放行；普通用户 claimedWs 必须与条目 workspace_id 一致。
   */
  private assertWritable(req: any, rowWs: string, claimedWs: string) {
    if (!rowWs) {
      if (!this.isAdmin(req, 'voices:write')) {
        throw new ForbiddenException('平台音色仅管理员可维护（后台「音色中心」）');
      }
      return;
    }
    if (this.isAdmin(req, 'voices:write')) return;
    if (!claimedWs || claimedWs !== rowWs) {
      throw new ForbiddenException('只能维护本工作台的音色');
    }
  }

  @Get()
  list(@Query('workspace_id') workspaceId?: string) {
    return { voices: this.svc.list(workspaceId ?? '') };
  }

  /* ---- 默认音色：放在 :id 之前 ---- */

  @Get('default')
  getDefault(@Query('workspace_id') workspaceId?: string) {
    return this.svc.resolveDefault(workspaceId ?? '');
  }

  @Put('default')
  setDefault(@Body() body: { workspace_id?: string; key?: string }) {
    return this.svc.setDefault(body?.workspace_id ?? '', body?.key ?? '');
  }

  /**
   * 试听（3100 用户端）：登录校验后按条目 key 本机 say 合成 wav，复用 service.preview，
   * 与后台 voice-center preview 同源、不降级到其他音色、不扣积分。
   * 私有音色只许本工作台试听（claimed workspace_id 须一致），管理员放行。
   */
  @Post(':id/preview')
  preview(@Req() req: any, @Param('id') id: string, @Body() body: any, @Res() res: any) {
    if (!this.auth) throw new ForbiddenException('试听服务未就绪');
    this.auth.requireUserId(sessionCandidates(req, 'user'));
    const ws = this.svc.workspaceOf(id);
    if (ws) {
      const claimed = String(body?.workspace_id ?? '').trim();
      if (claimed !== ws && !this.isAdmin(req, 'voices:read')) {
        throw new ForbiddenException('只能试听本工作台的音色');
      }
    }
    const preview = this.svc.preview(id);
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Content-Length', String(preview.buffer.length));
    res.setHeader('Cache-Control', 'no-store');
    res.end(preview.buffer);
  }

  /* ---- CRUD ---- */

  @Post()
  create(@Req() req: any, @Body() body: any) {
    const ws = String(body?.workspace_id ?? '').trim();
    // ws='' 即新建全局音色 → 管理员；ws 非空为工作台自加，owner 即该工作台
    this.assertWritable(req, ws, ws);
    return this.svc.create(ws, body);
  }

  @Put(':id')
  update(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const ws = this.svc.workspaceOf(id);
    // ws=null 表示条目不存在：跳过判定，让 service 抛 404（与数字人同构）
    if (ws !== null) this.assertWritable(req, ws, String(body?.workspace_id ?? '').trim());
    return this.svc.update(id, body);
  }

  @Delete(':id')
  remove(@Req() req: any, @Param('id') id: string, @Query('workspace_id') workspaceId?: string) {
    const ws = this.svc.workspaceOf(id);
    if (ws !== null) this.assertWritable(req, ws, String(workspaceId ?? '').trim());
    return this.svc.remove(id);
  }
}
