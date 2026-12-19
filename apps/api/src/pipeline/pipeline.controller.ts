import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { PipelineService } from './pipeline.service';

@Controller('workspaces/:id/pipeline')
export class PipelineController {
  constructor(private readonly svc: PipelineService) {}

  /** 全量流水线（/today 主视图） */
  @Get()
  threads(@Param('id') id: string, @Query('include') include?: string, @Query('limit') limit?: string) {
    return this.svc.getThreads(id, {
      includeReview: include?.includes('review'),
      archived: include?.includes('archived'),
      limit: limit ? Number(limit) : 50,
    });
  }

  /** 轻量摘要（顶栏进度中心每 3s 轮询） */
  @Get('summary')
  summary(@Param('id') id: string) {
    return this.svc.getSummary(id);
  }

  /** 钉住主推线 */
  @Post('focus')
  focus(@Param('id') id: string, @Body() body: { threadId?: string }) {
    return this.svc.setFocus(id, String(body?.threadId ?? ''));
  }

  /** 可选段跳过 / 取消跳过 */
  @Post(':threadId/skip')
  skip(@Param('id') id: string, @Param('threadId') threadId: string, @Body() body: { stage?: string }) {
    return this.svc.skip(id, threadId, String(body?.stage ?? '') as any);
  }

  @Post(':threadId/archive')
  archive(@Param('id') id: string, @Param('threadId') threadId: string) {
    return this.svc.archive(id, threadId);
  }

  @Post(':threadId/restore')
  restore(@Param('id') id: string, @Param('threadId') threadId: string) {
    return this.svc.restore(id, threadId);
  }

  /** 按主表重算进度表，修正漂移 */
  @Post('reconcile')
  reconcile(@Param('id') id: string) {
    return this.svc.reconcile(id);
  }

  /** 健康检查：content_progress 相对主表的漂移条数（只读） */
  @Get('health')
  health(@Param('id') id: string) {
    return this.svc.health(id);
  }
}
