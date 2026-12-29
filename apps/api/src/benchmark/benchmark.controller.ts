import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { SectorMapService } from './sector-map.service';
import { AccountMonitorService } from './account-monitor.service';
import { BenchmarkCandidatesService } from './benchmark-candidates.service';
import { BenchmarkSnapshotService } from './benchmark-snapshot.service';
import { BenchmarkIdentityService } from './benchmark-identity.service';

/**
 * 对标账号（sources → 对标账号）。七点 P1 增：候选提取/确认/忽略、
 * 自己添加粘贴识别、定时同步设置、快照埋点汇总。字段全下划线。
 */
@Controller('workspaces/:id/benchmark')
export class BenchmarkController {
  constructor(
    private readonly sector: SectorMapService,
    private readonly monitors: AccountMonitorService,
    private readonly candidates: BenchmarkCandidatesService,
    private readonly snapshots: BenchmarkSnapshotService,
    private readonly identities: BenchmarkIdentityService,
  ) {}

  @Get('sector-map/summary')
  summary(@Param('id') id: string) { return this.sector.summary(id); }

  @Get('sector-map/:group/creators')
  creators(@Param('id') id: string, @Param('group') group: string, @Query() q: any) {
    return this.sector.creators(id, group, q);
  }

  /** 系统推荐候选：选题作者聚合四类理由，重新提取后返回待确认名单 */
  @Get('candidates')
  candidateList(@Param('id') id: string) { return this.candidates.refresh(id); }

  @Post('candidates/:cid/accept')
  candidateAccept(@Param('id') id: string, @Param('cid') cid: string) { return this.candidates.accept(id, cid); }

  @Post('candidates/:cid/ignore')
  candidateIgnore(@Param('id') id: string, @Param('cid') cid: string) { return this.candidates.ignore(id, cid); }

  @Get('account-monitors')
  list(@Param('id') id: string, @Query() q: any) { return this.monitors.list(id, q); }

  /** 跨账号动态：最新作品 / 爆款动态 */
  @Get('monitor-feed')
  feed(@Param('id') id: string, @Query() q: any) { return this.monitors.feed(id, q); }

  @Get('sync-settings')
  syncSettings(@Param('id') id: string) { return this.monitors.syncSettings(id); }

  /** 自己添加：粘贴主页链接/抖音号/小红书 userId/公众号名，后端识别平台 */
  @Post('account-monitors')
  add(@Param('id') id: string, @Body() body: any) { return this.monitors.add(id, body); }

  @Post('account-monitors/follow')
  follow(@Param('id') id: string, @Body() body: any) { return this.monitors.follow(id, body); }

  @Delete('account-monitors/:mid')
  remove(@Param('id') id: string, @Param('mid') mid: string) { return this.monitors.remove(id, mid); }

  @Post('account-monitors/:mid/sync')
  sync(@Param('id') id: string, @Param('mid') mid: string) { return this.monitors.sync(id, mid); }

  @Get('account-monitors/:mid/works')
  works(@Param('id') id: string, @Param('mid') mid: string, @Query() q: any) {
    return this.monitors.works(id, mid, q);
  }

  @Get('account-monitors/:mid/report')
  report(@Param('id') id: string, @Param('mid') mid: string, @Query() q: any) {
    return this.monitors.report(id, mid, q);
  }

  /** 博主详情五段（与 report 同数据，语义入口） */
  @Get('account-monitors/:mid/detail')
  detail(@Param('id') id: string, @Param('mid') mid: string, @Query() q: any) {
    return this.monitors.detail(id, mid, q);
  }

  @Post('account-monitors/:mid/pause')
  pause(@Param('id') id: string, @Param('mid') mid: string) { return this.monitors.pause(id, mid); }

  @Post('account-monitors/:mid/resume')
  resume(@Param('id') id: string, @Param('mid') mid: string) { return this.monitors.resume(id, mid); }

  /** P2 跨平台同人：疑似/已确认/已拒绝三组，人工确认才合并 */
  @Get('identities')
  identityList(@Param('id') id: string) { return this.identities.list(id); }

  @Post('identities/confirm')
  identityConfirm(@Param('id') id: string, @Body() body: any) {
    return this.identities.confirm(id, String(body?.name_key ?? ''));
  }

  @Post('identities/reject')
  identityReject(@Param('id') id: string, @Body() body: any) {
    return this.identities.reject(id, String(body?.name_key ?? ''));
  }

  @Post('identities/reset')
  identityReset(@Param('id') id: string, @Body() body: any) {
    return this.identities.reset(id, String(body?.name_key ?? ''));
  }

  @Post('identities/:iid/split')
  identitySplit(@Param('id') id: string, @Param('iid') iid: string, @Body() body: any) {
    return this.identities.split(id, iid, body?.member_key ? String(body.member_key) : undefined);
  }

  /** P2 拆解进流水线/一稿多吃：后端重算角度、带来源标记建线 */
  @Post('account-monitors/:mid/to-pipeline')
  toPipeline(@Param('id') id: string, @Param('mid') mid: string, @Body() body: any) {
    return this.monitors.toPipeline(id, mid, body ?? {});
  }

  /** 快照埋点汇总（池子每日/指标天数），积累后才有真趋势 */
  @Get('snapshots')
  snapshotSummary(@Param('id') id: string) { return this.snapshots.summary(id); }

  @Post('snapshots/capture')
  snapshotCapture(@Param('id') id: string) { return this.snapshots.captureWorkspace(id); }
}
