import { Body, Controller, Delete, Get, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ResourcesService } from './resources.service';

/**
 * 资源模块（侧栏「资源」）：解析作品链接 → 去水印原片 → 下载到本机。
 *
 * 路径不挂 /workspaces/:id：资源解析与下载记录和具体工作台无关，
 * 挂在工作台下会被 WorkspaceGuard 按归属拦掉，跨台复用同一批原片就 403。
 * 记录里仍存 workspace_id，列表按当前工作台过滤。
 */
@Controller('resources')
export class ResourcesController {
  constructor(private readonly svc: ResourcesService) {}

  @Get('platforms')
  platforms() { return { items: this.svc.platforms() }; }

  @Post('resolve')
  resolve(@Body() body: any) { return this.svc.resolve(body?.url, body?.workspace_id); }

  /**
   * 主页采集：抖音主页链接 → 账号资料，并写进 video_intel_accounts，
   * 与对标账号 02（已监控账号）共用同一份账号库。
   */
  @Post('profile')
  profile(@Body() body: any) {
    return this.svc.resolveProfile(body?.url, body?.workspace_id, body?.monitor !== false);
  }

  @Get('resolves')
  resolves(@Query('workspace_id') ws?: string, @Query('limit') limit?: string) {
    return { items: this.svc.listResolves(ws, Math.min(100, Number(limit) || 30)) };
  }

  @Delete('resolves/:id')
  removeResolve(@Param('id') id: string) { return this.svc.removeResolve(id); }

  @Post('download')
  download(@Body() body: any) { return this.svc.startDownload(body, body?.workspace_id); }

  @Get('downloads')
  downloads(@Query('workspace_id') ws?: string, @Query('limit') limit?: string) {
    return { items: this.svc.list(ws, Math.min(200, Number(limit) || 50)) };
  }

  @Get('downloads/:id')
  status(@Param('id') id: string) { return this.svc.status(id); }

  @Delete('downloads/:id')
  remove(@Param('id') id: string) { return this.svc.remove(id); }

  /** 本地封面缓存：下载成功时落盘，签名过期后列表照样出图 */
  @Get('downloads/:id/cover')
  cover(@Param('id') id: string, @Res() res: Response) { return this.svc.cover(id, res); }

  /** 内置播放：Range 分片 */
  @Get('downloads/:id/stream')
  stream(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.svc.stream(id, req, res);
  }

  /** 另存为：带 content-disposition 的整文件下载 */
  @Get('downloads/:id/file')
  file(@Param('id') id: string, @Res() res: Response) { return this.svc.serve(id, res); }
}
