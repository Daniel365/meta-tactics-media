import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import { RepurposeService } from './repurpose.service';

@Controller('workspaces/:id/repurpose')
export class RepurposeController {
  constructor(private readonly svc: RepurposeService) {}

  @Get()
  list(
    @Param('id') id: string,
    @Query('form') form?: string,
    @Query('platform') platform?: string,
    @Query('status') status?: string,
    @Query('format') format?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('content_id') content_id?: string,
    @Query('source_id') source_id?: string,
  ) { return this.svc.list(id, { form, platform, status, format, limit, offset, content_id, source_id }); }

  // 注意路由顺序：adapters / quote 必须在 :rid 之前，否则被 :rid 吞掉
  @Get('adapters')
  adapters(@Param('id') id: string) { return this.svc.adapters(id); }

  @Post('quote')
  quote(@Param('id') id: string, @Body() body: any) { return this.svc.quoteFor({ ...body, workspaceId: id }); }

  @Post()
  start(@Param('id') id: string, @Body() body: any) { return this.svc.start(id, body); }

  @Get(':rid')
  detail(@Param('id') id: string, @Param('rid') rid: string) { return this.svc.detail(rid, id); }

  @Delete(':rid')
  remove(@Param('id') id: string, @Param('rid') rid: string) { return this.svc.remove(rid, id); }

  @Post(':rid/update')
  update(@Param('id') id: string, @Param('rid') rid: string, @Body() body: any) {
    return this.svc.update(rid, id, body);
  }

  @Post(':rid/render-cards')
  renderCards(@Param('id') id: string, @Param('rid') rid: string, @Body() body: any) {
    return this.svc.renderCards(rid, id, body);
  }

  @Post(':rid/blocks/:index/image')
  blockImage(
    @Param('id') id: string,
    @Param('rid') rid: string,
    @Param('index') index: string,
    @Body() body: any,
  ) { return this.svc.blockImage(rid, id, index, body); }

  @Post(':rid/theme')
  theme(@Param('id') id: string, @Param('rid') rid: string, @Body() body: { theme: string }) {
    return this.svc.saveTheme(rid, body.theme, id);
  }

  @Get(':rid/preview')
  preview(@Param('id') id: string, @Param('rid') rid: string, @Query('theme') theme: string, @Res() res: any) {
    res.type('text/html').send(this.svc.renderHtml(rid, theme, id));
  }
}
