import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ComplianceService } from './compliance.service';
import { COMPLIANCE_PLATFORMS, PLATFORM_LABEL } from './compliance.rules';

/**
 * 违禁词检测（前台只读面）：只展示检测结果与整改提示。
 * 规则库维护已迁后台（/api/admin/compliance/rules，AdminGuard + compliance:read/write + 审计）：
 * 原 GET compliance/rules（规则清单含正则）、POST/DELETE workspaces/:id/compliance/rules
 * （无鉴权写规则）已移除，前台不再有规则编辑入口。
 */
@Controller()
export class ComplianceController {
  constructor(private readonly svc: ComplianceService) {}

  /** 平台清单 + 词库规模，给前端渲染筛选项 */
  @Get('compliance/meta')
  meta() {
    return {
      platforms: COMPLIANCE_PLATFORMS.map((p) => ({ key: p, label: PLATFORM_LABEL[p] ?? p })),
      rules: this.svc.rules().length,
      words: this.svc.rules().reduce((n, r) => n + (r.words?.length ?? 0), 0),
    };
  }

  /** 检测正文。platforms 逗号分隔；不传则按全平台取并集 */
  @Post('workspaces/:id/compliance/check')
  check(@Param('id') id: string, @Body() body: any) {
    const platforms = String(body?.platforms ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return this.svc.check(id, String(body?.text ?? ''), {
      platforms,
      contentId: body?.content_id,
    });
  }

  /** 对已保存稿件检测（发布前复核） */
  @Post('workspaces/:id/compliance/check-content/:cid')
  checkContent(@Param('id') id: string, @Param('cid') cid: string, @Body() body: any) {
    const platforms = String(body?.platforms ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return this.svc.checkContent(id, cid, platforms, String(body?.text ?? ''));
  }

  @Get('workspaces/:id/compliance/stats')
  stats(@Param('id') id: string) {
    return this.svc.stats(id);
  }
}
