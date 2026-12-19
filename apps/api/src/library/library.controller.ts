import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { SourcesService } from '../sources/sources.service';
import { LibraryService } from './library.service';

@Controller('library')
export class LibraryController {
  constructor(
    private readonly svc: LibraryService,
    private readonly sources: SourcesService,
  ) {}

  @Get()
  list(@Query() query: any) { return this.svc.list(query); }

  /**
   * 素材库封面代理。
   * 路径刻意不挂在 /workspaces/:id 下：素材库条目可能引用别的工作台的公开作品，
   * 挂在工作台下会被 WorkspaceGuard 按归属拦成 403，列表整片破图。
   */
  @Get(':id/cover')
  async cover(@Param('id') id: string, @Res() res: Response) {
    const { buffer, type } = await this.sources.coverBySourceId(id);
    res.setHeader('content-type', type);
    res.setHeader('content-length', String(buffer.length));
    res.setHeader('cache-control', 'public, max-age=604800');
    res.end(buffer);
  }

  /**
   * 导入素材。urls 来自批量粘贴；
   * covers 来自资源模块的链接解析（解析出的标题 / 封面 / 作者），带的时候优先用它们。
   */
  @Post('import')
  importUrls(@Body() body: { urls?: string[]; covers?: Array<{ url?: string; cover_url?: string; title?: string; author?: string }> }) {
    return this.svc.importUrls(
      Array.isArray(body?.urls) ? body.urls : [],
      Array.isArray(body?.covers) ? body.covers : [],
    );
  }

  /**
   * 素材详情：正文 + 配图。
   * 和 /cover 一样不挂 /workspaces：素材可能引用别的工作台的公开作品。
   */
  @Get(':id/detail')
  detail(@Param('id') id: string) { return this.svc.detail(Number(id)); }

  /** 配图代理：正文配图按序号走稳定地址，服务端补 Referer 并缓存 */
  @Get(':sid/img/:n')
  async image(@Param('sid') sid: string, @Param('n') n: string, @Res() res: Response) {
    const { buffer, type } = await this.sources.imageBySourceId(sid, Number(n) || 0);
    res.setHeader('content-type', type);
    res.setHeader('content-length', String(buffer.length));
    res.setHeader('cache-control', 'public, max-age=604800');
    res.end(buffer);
  }

  @Get('tasks')
  tasks() { return this.svc.tasks(); }

  @Post('tasks/:id/cancel')
  cancel(@Param('id') id: string) { return this.svc.cancelTask(Number(id)); }

  @Post(':id/favorite')
  favorite(@Param('id') id: string) { return this.svc.toggleFavorite(Number(id)); }

  @Delete(':id')
  remove(@Param('id') id: string) { return this.svc.remove(Number(id)); }
}
