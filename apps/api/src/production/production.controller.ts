import {
  Body, Controller, Delete, Get, Param, Post, Query, Req, Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import * as fs from 'node:fs';
import { ProductionService, CreateProductionDto } from './production.service';

@Controller('workspaces/:id/production')
export class ProductionController {
  constructor(private readonly svc: ProductionService) {}

  @Post('jobs')
  create(@Param('id') id: string, @Body() body: CreateProductionDto) {
    return this.svc.create(id, body);
  }

  /** 生成前报价（前端按钮标注积分，与 create 实际扣分同源） */
  @Post('quote')
  quote(@Param('id') id: string, @Body() body: { avatar_id?: string; voice?: string; model?: string; script?: string }) {
    return this.svc.quoteFor(id, body ?? {});
  }

  /** 取消进行中的成片任务：停渲染、状态置 cancelled、积分退回 */
  @Post('jobs/:jobId/cancel')
  cancel(@Param('id') id: string, @Param('jobId') jobId: string) {
    return this.svc.cancel(id, jobId);
  }

  @Get('jobs')
  list(@Param('id') id: string, @Query('content_id') contentId?: string, @Query('thread_id') threadId?: string) {
    return this.svc.list(id, contentId || threadId || undefined);
  }

  @Get('jobs/:jobId')
  detail(@Param('id') id: string, @Param('jobId') jobId: string) {
    return this.svc.detail(id, jobId);
  }

  @Delete('jobs/:jobId')
  remove(@Param('id') id: string, @Param('jobId') jobId: string) {
    return this.svc.remove(id, jobId);
  }

  /** 流式输出 mp4/srt，支持 Range（浏览器可拖动进度条）；路径严格限制在本工作台目录内 */
  @Get('output/:name')
  output(@Param('id') id: string, @Param('name') name: string, @Req() req: Request, @Res() res: Response) {
    const file = this.svc.resolveOutput(id, name);
    const stat = fs.statSync(file);
    const lower = file.toLowerCase();
    const ext = lower.endsWith('.srt') ? 'application/x-subrip'
      : lower.endsWith('.zip') ? 'application/zip'
      : 'video/mp4';
    const range = req.headers.range;
    res.setHeader('accept-ranges', 'bytes');
    res.setHeader('content-type', ext);
    res.setHeader('cache-control', 'no-store');
    if (range) {
      const m = range.match(/bytes=(\d*)-(\d*)/);
      if (m) {
        let start = m[1] ? Number(m[1]) : 0;
        let end = m[2] ? Number(m[2]) : stat.size - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= stat.size) {
          res.status(416).setHeader('content-range', `bytes */${stat.size}`).end();
          return;
        }
        end = Math.min(end, stat.size - 1);
        res.status(206);
        res.setHeader('content-range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('content-length', end - start + 1);
        fs.createReadStream(file, { start, end }).pipe(res);
        return;
      }
    }
    res.status(200);
    res.setHeader('content-length', stat.size);
    fs.createReadStream(file).pipe(res);
  }
}
