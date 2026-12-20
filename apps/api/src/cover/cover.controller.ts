import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CoverService } from './cover.service';

@Controller('workspaces/:id')
export class CoverController {
  constructor(private readonly svc: CoverService) {}

  @Get('video-covers')
  list(@Param('id') id: string, @Req() req: Request, @Query('content_id') contentId?: string, @Query('thread_id') threadId?: string) {
    const origin = (req.headers.origin as string | undefined) ?? undefined;
    return this.svc.list(id, origin, contentId || threadId || undefined);
  }

  @Post('video-covers/titles')
  titles(@Body() body: any) { return this.svc.titles(body); }

  @Post('video-covers/quote')
  quote() { return this.svc.quoteFor(); }

  @Post('video-covers')
  start(@Param('id') id: string, @Req() req: Request, @Body() body: any) {
    const origin = (req.headers.origin as string | undefined) ?? (typeof body?.origin === 'string' ? body.origin : undefined);
    return this.svc.start(id, body, origin);
  }

  @Get('visual-studio/cover-portraits')
  portraits(@Param('id') id: string) { return this.svc.portraits(id); }
}
