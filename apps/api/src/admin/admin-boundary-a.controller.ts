import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard, RequirePermission } from './admin.guard';
import { AdminService, type AdminInfo } from './admin.service';
import { TtsService } from '../tts/tts.service';
import { ModelsService } from '../models/models.service';

/**
 * 边界项 A 组后台面（/api/admin/*，2026-12-21）：
 * - 音色中心：全局音色（tts_voices workspace_id=''）增删改启停，
 *   权限点 voices:read / voices:write，写操作必填原因并审计。
 *   工作台私有音色不在此维护（前台 owner 自管），本控制器只碰全局条目，
 *   改/删前校验 workspace_id=''，防误伤用户自加音色。
 * - BYOK 聚合：只出次数/工作台数聚合，永不返回 Key/secret_ref/endpoint 明细；
 *   功能开关在配置中心 feature.byok_enabled。
 *
 * 独立新文件而非并入 admin-ops.controller.ts：共享文件由协调者统一集成，
 * 本文件只需在 admin.module.ts controllers 注册（Tts/Models 均为 @Global）。
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class AdminBoundaryAController {
  constructor(
    private readonly adminSvc: AdminService,
    private readonly tts: TtsService,
    private readonly models: ModelsService,
  ) {}

  private admin(req: any): AdminInfo {
    return req.admin as AdminInfo;
  }

  private audit(req: any, action: string, target: string, detail: unknown = '') {
    this.adminSvc.audit(this.admin(req).id, action, target, detail);
  }

  /** 写操作必填原因（与 admin-ops 既有约定一致） */
  private requireReason(body: any): string {
    const reason = String(body?.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写操作原因（将记入审计日志）');
    return reason;
  }

  /* ================= 音色中心（全局音色） ================= */

  @RequirePermission('voices:read')
  @Get('voice-center')
  voiceCenter() {
    const voices = this.tts.listGlobal();
    return {
      voices,
      total: voices.length,
      enabled_count: voices.filter((v) => v.enabled).length,
    };
  }

  /** 试听：按 key 本机 say 合成固定样例 wav，不降级到其他音色 */
  @RequirePermission('voices:read')
  @Post('voice-center/:id/preview')
  previewVoice(@Req() req: any, @Param('id') id: string, @Res() res: any) {
    this.assertGlobal(id);
    const preview = this.tts.preview(id);
    this.audit(req, 'voices:preview', preview.key, { id, label: preview.label });
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Content-Length', String(preview.buffer.length));
    res.setHeader('Cache-Control', 'no-store');
    res.end(preview.buffer);
  }

  @RequirePermission('voices:write')
  @Post('voice-center')
  createVoice(@Req() req: any, @Body() body: any) {
    const reason = this.requireReason(body);
    // 强制全局：忽略/拒绝客户端 workspace_id，后台只建平台音色
    const voice = this.tts.create('', { ...body, workspace_id: '' });
    this.audit(req, 'voices:create', voice.key, { reason, id: voice.id, label: voice.label });
    return { voice };
  }

  @RequirePermission('voices:write')
  @Put('voice-center/:id')
  updateVoice(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const reason = this.requireReason(body);
    this.assertGlobal(id);
    const { reason: _reason, workspace_id: _ws, ...patch } = body ?? {};
    const voice = this.tts.update(id, patch);
    this.audit(req, 'voices:update', voice.key, {
      reason,
      id,
      keys: Object.keys(patch),
      enabled: voice.enabled,
    });
    return { voice };
  }

  @RequirePermission('voices:write')
  @Delete('voice-center/:id')
  removeVoice(@Req() req: any, @Param('id') id: string, @Query('reason') reason?: string) {
    const r = this.requireReason({ reason });
    this.assertGlobal(id);
    const result = this.tts.remove(id);
    this.audit(req, 'voices:delete', result.deleted, { reason: r, id });
    return result;
  }

  /** 只允许维护全局条目；私有条目 403，不存在交 service 抛 404 前先拦 */
  private assertGlobal(id: string) {
    const ws = this.tts.workspaceOf(id);
    if (ws === null) throw new BadRequestException(`音色不存在：${id}`);
    if (ws !== '') throw new ForbiddenException('该音色为工作台私有，后台不维护用户自加音色');
  }

  /* ================= BYOK 聚合统计 ================= */

  @RequirePermission('system:read')
  @Get('byok-stats')
  byokStats() {
    // ModelsService.byokStats 只做 count 聚合，不查 secret_ref
    return this.models.byokStats();
  }
}
