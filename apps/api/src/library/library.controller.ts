import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { SourcesService } from '../sources/sources.service';
import { LibraryService } from './library.service';

/**
 * 素材库接口一律挂在 /workspaces/:id 下：
 * 全局 WorkspaceGuard 按 cookie 用户 + members 表校验工作台归属，
 * 未登录/非成员进不来；每条查询与写入也都带 workspace_id 条件。
 */
@Controller('workspaces/:id/library')
export class LibraryController {
  constructor(
    private readonly svc: LibraryService,
    private readonly sources: SourcesService,
  ) {}

  @Get()
  list(@Param('id') ws: string, @Query() query: any) { return this.svc.list(ws, query); }

  @Get('tasks')
  tasks(@Param('id') ws: string) { return this.svc.tasks(ws); }

  @Post('tasks/:taskId/cancel')
  cancel(@Param('id') ws: string, @Param('taskId') taskId: string) {
    return this.svc.cancelTask(ws, Number(taskId));
  }

  /** 封面代理：限定当前工作台的素材行，服务端补 Referer 并缓存 */
  @Get(':itemId/cover')
  async cover(@Param('id') ws: string, @Param('itemId') itemId: string, @Res() res: Response) {
    const { buffer, type } = await this.sources.cover(ws, itemId);
    res.setHeader('content-type', type);
    res.setHeader('content-length', String(buffer.length));
    res.setHeader('cache-control', 'private, max-age=604800');
    res.end(buffer);
  }

  /**
   * 导入素材。urls 来自批量粘贴；
   * covers 来自资源模块的链接解析（解析出的标题 / 封面 / 作者），带的时候优先用它们。
   */
  @Post('import')
  importUrls(
    @Param('id') ws: string,
    @Body() body: { urls?: string[]; covers?: Array<{ url?: string; cover_url?: string; title?: string; author?: string }> },
  ) {
    return this.svc.importUrls(
      ws,
      Array.isArray(body?.urls) ? body.urls : [],
      Array.isArray(body?.covers) ? body.covers : [],
    );
  }

  /** 素材详情：正文 + 配图，只读当前工作台的行 */
  @Get(':itemId/detail')
  detail(@Param('id') ws: string, @Param('itemId') itemId: string) {
    return this.svc.detail(ws, itemId);
  }

  /** 配图代理：正文配图按序号走稳定地址，服务端补 Referer 并缓存 */
  @Get(':sid/img/:n')
  async image(@Param('id') ws: string, @Param('sid') sid: string, @Param('n') n: string, @Res() res: Response) {
    const { buffer, type } = await this.svc.image(ws, sid, Number(n) || 0);
    res.setHeader('content-type', type);
    res.setHeader('content-length', String(buffer.length));
    res.setHeader('cache-control', 'private, max-age=604800');
    res.end(buffer);
  }

  /** 批量真删除：被流水线/一稿多吃引用的逐条跳过，返回 {deleted, skipped} */
  @Post('batch-delete')
  batchDelete(@Param('id') ws: string, @Body() body: { ids?: string[] }) {
    return this.svc.removeBatch(ws, Array.isArray(body?.ids) ? body.ids : []);
  }

  /** 库内精选（星标）翻转 */
  @Post(':itemId/favorite')
  favorite(@Param('id') ws: string, @Param('itemId') itemId: string) {
    return this.svc.toggleFavorite(ws, itemId);
  }

  @Delete(':itemId')
  remove(@Param('id') ws: string, @Param('itemId') itemId: string) {
    return this.svc.remove(ws, itemId);
  }
}
