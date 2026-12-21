import { BadRequestException, Body, Controller, Get, Post, Put, Req, UseGuards } from '@nestjs/common';
import { AdminGuard, RequirePermission } from './admin.guard';
import { AdminService, type AdminInfo } from './admin.service';
import { StorageGovernanceService } from './storage-governance.service';

/**
 * 存储治理后台接口（边界项 6，独立新文件，勿并入 admin-ops.controller）。
 * 类级 AdminGuard + storage:read / storage:write 权限点；
 * 写操作必填 reason 并记审计（与 AdminOpsController 约定一致）。
 * 注册方式见 boundary/c/CHANGES.md（AdminModule controllers/providers）。
 */
@Controller('admin/storage')
@UseGuards(AdminGuard)
export class AdminStorageController {
  constructor(
    private readonly adminSvc: AdminService,
    private readonly storage: StorageGovernanceService,
  ) {}

  private admin(req: any): AdminInfo {
    return req.admin as AdminInfo;
  }

  private requireReason(body: any): string {
    const reason = String(body?.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写操作原因（将记入审计日志）');
    return reason;
  }

  @RequirePermission('storage:read')
  @Get()
  overview() {
    return this.storage.overview();
  }

  @RequirePermission('storage:write')
  @Put('quota')
  setQuota(@Req() req: any, @Body() body: any) {
    const reason = this.requireReason(body);
    const result = this.storage.setQuota({
      scope: String(body?.scope ?? ''),
      workspace_id: body?.workspace_id ? String(body.workspace_id) : undefined,
      quota_bytes: Number(body?.quota_bytes),
      updated_by: this.admin(req).id,
    });
    this.adminSvc.audit(this.admin(req).id, 'storage:quota_set', String(body?.scope ?? ''), {
      reason,
      workspace_id: body?.workspace_id ?? null,
      quota_bytes: Number(body?.quota_bytes),
    });
    return result;
  }

  /** dry-run 只预览不删除，storage:read 即可；返回 plan_token 供执行时校验 */
  @RequirePermission('storage:read')
  @Post('cleanup/dry-run')
  cleanupDryRun(@Body() body: any) {
    const days = body?.retention_days === undefined ? undefined : Number(body.retention_days);
    return this.storage.cleanupDryRun(days);
  }

  /**
   * 执行清理：storage:write + reason + confirm=true + dry-run 的 plan_token。
   * 后端只删临时/过期候选（见 StorageGovernanceService），用户产物永不进候选。
   */
  @RequirePermission('storage:write')
  @Post('cleanup')
  cleanup(@Req() req: any, @Body() body: any) {
    const reason = this.requireReason(body);
    if (body?.confirm !== true) {
      throw new BadRequestException('清理需二次确认：请先 dry-run 预览，再带 confirm=true 执行');
    }
    const result = this.storage.cleanupExecute({
      plan_token: String(body?.plan_token ?? ''),
      retention_days: body?.retention_days === undefined ? undefined : Number(body.retention_days),
    });
    this.adminSvc.audit(this.admin(req).id, 'storage:cleanup', 'temp-files', {
      reason,
      retention_days: result.retention_days,
      deleted_files: result.deleted_files,
      deleted_bytes: result.deleted_bytes,
      failures: result.failures.length,
    });
    return result;
  }
}
