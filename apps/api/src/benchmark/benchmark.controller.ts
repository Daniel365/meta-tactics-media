import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { SectorMapService } from './sector-map.service';
import { AccountMonitorService } from './account-monitor.service';

/**
 * 对标账号（sources → 对标账号）。
 *
 * 六个薄接口，首屏只打两个（sector-summary + monitors），
 * 其余按需：赛道下钻 / 单账号作品切片 / 单账号报告 / 增删同步。
 */
@Controller('workspaces/:id/benchmark')
export class BenchmarkController {
  constructor(
    private readonly sector: SectorMapService,
    private readonly monitors: AccountMonitorService,
  ) {}

  /** A · 赛道聚合（insights 三图 + 01 发现页总览/黑马共用同一份，不重算） */
  @Get('sector-map/summary')
  summary(@Param('id') id: string) { return this.sector.summary(id); }

  /** B · 01 下钻：单主赛道（可带 sub 二级细分）的博主分页 */
  @Get('sector-map/:group/creators')
  creators(@Param('id') id: string, @Param('group') group: string, @Query() q: any) {
    return this.sector.creators(id, group, q);
  }

  /** C · 02 首屏：账号壳，不含作品明细 */
  @Get('account-monitors')
  list(@Param('id') id: string) { return this.monitors.list(id); }

  /** F · 手动添加 */
  @Post('account-monitors')
  add(@Param('id') id: string, @Body() body: any) { return this.monitors.add(id, body); }

  /** 01 博主卡「加入对标并采集」 */
  @Post('account-monitors/follow')
  follow(@Param('id') id: string, @Body() body: any) { return this.monitors.follow(id, body); }

  @Delete('account-monitors/:mid')
  remove(@Param('id') id: string, @Param('mid') mid: string) { return this.monitors.remove(id, mid); }

  /** 单账号同步（仅小红书真同步返回 job_id；抖音/公众号明示 supported=false） */
  @Post('account-monitors/:mid/sync')
  sync(@Param('id') id: string, @Param('mid') mid: string) { return this.monitors.sync(id, mid); }

  /** D · 02 单账号作品切片 */
  @Get('account-monitors/:mid/works')
  works(@Param('id') id: string, @Param('mid') mid: string, @Query() q: any) {
    return this.monitors.works(id, mid, q);
  }

  /** E · 02 对标报告与本轮增量 */
  @Get('account-monitors/:mid/report')
  report(@Param('id') id: string, @Param('mid') mid: string) { return this.monitors.report(id, mid); }
}
