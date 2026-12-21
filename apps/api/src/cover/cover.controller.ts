import { Body, Controller, Get, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as fs from 'node:fs';
import { CoverService } from './cover.service';

@Controller('workspaces/:id')
export class CoverController {
  constructor(private readonly svc: CoverService) {}

  @Get('video-covers')
  list(@Param('id') id: string, @Req() req: Request, @Query('content_id') contentId?: string, @Query('thread_id') threadId?: string) {
    const origin = (req.headers.origin as string | undefined) ?? undefined;
    return this.svc.list(id, origin, contentId || threadId || undefined);
  }

  /** 下载封面原图（B7）：附件响应头保证浏览器直接下载，不新开标签、不触发生成 */
  @Get('video-covers/download/:name')
  download(
    @Param('id') id: string,
    @Param('name') name: string,
    @Query('filename') filename: string | undefined,
    @Res() res: Response,
  ) {
    const { file, name: stored, contentType } = this.svc.resolveDownload(id, name);
    const ext = stored.slice(stored.lastIndexOf('.'));
    // 前端可传展示文件名（标题+画幅）；只保留安全字符并强制与原图同扩展名
    const wanted = String(filename ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 80);
    const downloadName = wanted
      ? (wanted.toLowerCase().endsWith(ext.toLowerCase()) ? wanted : `${wanted.replace(/\.[^.]*$/, '')}${ext}`)
      : `cover-${stored}`;
    res.setHeader('Content-Type', contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="cover${ext}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
    );
    res.setHeader('Content-Length', fs.statSync(file).size);
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(file).pipe(res);
  }

  @Post('video-covers/titles')
  titles(@Body() body: any) { return this.svc.titles(body); }

  @Post('video-covers/quote')
  quote(@Param('id') id: string, @Body() body: any) { return this.svc.quoteFor(id, body ?? {}); }

  @Post('video-covers')
  start(@Param('id') id: string, @Req() req: Request, @Body() body: any) {
    const origin = (req.headers.origin as string | undefined) ?? (typeof body?.origin === 'string' ? body.origin : undefined);
    return this.svc.start(id, body, origin);
  }

  @Get('visual-studio/cover-portraits')
  portraits(@Param('id') id: string) { return this.svc.portraits(id); }
}
