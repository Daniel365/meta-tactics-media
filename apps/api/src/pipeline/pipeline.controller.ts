import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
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

  /** 轻量摘要（顶栏进度中心每 3s 轮询）；带 threadId/content 时 current 指向指定线 */
  @Get('summary')
  summary(@Param('id') id: string, @Query('threadId') threadId?: string, @Query('content') content?: string) {
    return this.svc.getSummary(id, threadId || content);
  }

  /** 成稿草稿（跨设备同步）：读 */
  @Get(':threadId/draft')
  getDraft(@Param('id') id: string, @Param('threadId') threadId: string) {
    return this.svc.getDraft(id, threadId);
  }

  /** 本流水线稿件版本列表（#11 历史抽屉默认视图）：标题/正文/保存时间/版本号 */
  @Get(':threadId/versions')
  versions(@Param('id') id: string, @Param('threadId') threadId: string) {
    return this.svc.getVersions(id, threadId);
  }

  /** 成稿草稿（跨设备同步）：写，body = { draft: 表单状态, updatedAt } */
  @Put(':threadId/draft')
  putDraft(@Param('id') id: string, @Param('threadId') threadId: string, @Body() body: any) {
    return this.svc.putDraft(id, threadId, body ?? {});
  }

  /** 新建一条空流水线（停在「选题」段）并设为主推 */
  @Post('create')
  create(@Param('id') id: string, @Body() body: { title?: string }) {
    return this.svc.create(id, String(body?.title ?? ''));
  }

  /** 选题页「带入成稿改写 →」：把这条素材/选题立项写进主表并设为主推，选题段据此判 done */
  @Post('complete-source')
  completeSource(
    @Param('id') id: string,
    @Body() body: { threadId?: string; sourceId?: string; title?: string },
  ) {
    return this.svc.completeSource(id, {
      threadId: body?.threadId,
      sourceId: body?.sourceId,
      title: body?.title,
    });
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

  /** 硬删除单条（回收区用） */
  @Post(':threadId/delete')
  remove(@Param('id') id: string, @Param('threadId') threadId: string) {
    return this.svc.remove(id, threadId);
  }

  /** 批量归档 / 恢复 / 删除 */
  @Post('batch')
  batch(@Param('id') id: string, @Body() body: { action?: string; threadIds?: string[] }) {
    const action = String(body?.action ?? '') as 'archive' | 'restore' | 'delete';
    if (!['archive', 'restore', 'delete'].includes(action)) {
      return { ok: false, message: '无效的批量操作' };
    }
    return this.svc.batch(id, action, Array.isArray(body?.threadIds) ? body.threadIds : []);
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
