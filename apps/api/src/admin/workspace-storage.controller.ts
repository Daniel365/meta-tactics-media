import { Controller, Get, Param } from '@nestjs/common';
import { StorageGovernanceService } from './storage-governance.service';

/**
 * 前台只读用量（边界项 6）：用户只看自己工作台的存储用量与配额。
 * 路径 /api/workspaces/:id/storage-usage，由全局 WorkspaceGuard 校验
 * 成员身份（与 PublishController 同模式）；不挂 AdminGuard、不提供任何
 * 写/清理入口——治理动作只在后台 /api/admin/storage。
 * 放在 admin/ 目录是为复用 StorageGovernanceService 的 DI 注册，
 * 注册方式见 boundary/c/CHANGES.md。
 */
@Controller('workspaces/:id/storage-usage')
export class WorkspaceStorageController {
  constructor(private readonly storage: StorageGovernanceService) {}

  @Get()
  usage(@Param('id') id: string) {
    return this.storage.workspaceUsage(id);
  }
}
