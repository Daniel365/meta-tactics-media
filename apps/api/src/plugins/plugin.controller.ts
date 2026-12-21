import { Body, Controller, Get, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';
import { PluginService } from './plugin.service';
import { ModelsService } from '../models/models.service';

/** 插件运行时 HTTP 入口。全局路由，不绑 workspace id（工作台规则由前端 slot 自己判断）。 */
@Controller('plugins')
export class PluginController {
  constructor(
    private readonly svc: PluginService,
    /** @Global 的 ModelsModule 导出：插件启停联动引擎分组（停用本地 agent 模式 → 删组） */
    private readonly models: ModelsService,
  ) {}

  @Get()
  async list() {
    return { plugins: await this.svc.list() };
  }

  /** 侧栏聚合：?section=flow|studio|resources，缺省返回全部 */
  @Get('ui-slots')
  uiSlots() {
    return { slots: this.svc.uiSlots() };
  }

  @Get('capabilities')
  capabilities() {
    return { capabilities: this.svc.capabilities() };
  }

  /** 重新扫描本地插件目录（放新插件后无需重启）。放在 :id 路由之前，避免被当成 id。 */
  @Post('rescan')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:write')
  async rescan() {
    this.svc.scan();
    return { plugins: await this.svc.list() };
  }

  /** P0 真市场：registry 目录 + 本地安装状态。?q=&tag= 过滤。 */
  @Get('market/search')
  async marketSearch(@Query('q') q?: string, @Query('tag') tag?: string) {
    return this.svc.marketSearch(q, tag);
  }

  /** P0 真安装：从 GitHub raw 拉 manifest.json，sha256 校验后落盘。失败返回 ok:false。 */
  @Post('install-github')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:write')
  async installGithub(
    @Body() body: { repo: string; ref?: string; path?: string; sha256?: string },
  ) {
    return this.svc.installFromGithub(body ?? ({} as any));
  }

  /** 单插件详情（含 manifest、enabled、config、installed_at）；不存在返回 plugin: null */
  @Get(':id')
  async detail(@Param('id') id: string) {
    return { plugin: await this.svc.detail(id) };
  }

  /**
   * 本地引擎清单（插件中心 → 本地桥接）：本机装了哪些 agent、路径、版本。
   * 模型管理的「接入本地引擎」只消费这份清单，不自己检测。插件不存在 → 404。
   */
  @Get(':id/engines')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:read')
  async engines(@Param('id') id: string, @Query('refresh') refresh?: string) {
    const engines = await this.svc.engines(id, refresh === '1' || refresh === 'true');
    if (engines === null) throw new NotFoundException(`插件不存在：${id}`);
    return { engines, observedAt: new Date().toISOString() };
  }

  /**
   * 探测桥接：返回 { probe: { ok, online, latencyMs, detail, url?, agents?, observedAt } }。
   * ok/online 同义（online 为兼容旧前端保留）；插件不存在返回 probe: null。
   * 失败一律 ok:false，不抛 5xx。
   */
  /**
   * 启用/禁用一个本地引擎（已安装但不想用）。
   * 返回 { ok, engine, enabled } 或 { ok:false, error }；禁用后该引擎从「本机可用」与模型接入里消失。
   */
  @Post(':id/engines/:engineId/toggle')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:write')
  async toggleEngine(@Param('id') id: string, @Param('engineId') engineId: string, @Body() body: { enabled: boolean }) {
    return this.svc.setEngineEnabled(id, engineId, body?.enabled !== false);
  }

  /**
   * 一键安装本地引擎：后端在本机执行该引擎在服务端白名单里的安装命令。
   * 立即返回 { ok, job, alreadyInstalled }，安装过程异步执行，前端轮询 GET 同一路径拿进度/结果。
   */
  @Post(':id/engines/:engineId/install')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:write')
  async installEngine(@Param('id') id: string, @Param('engineId') engineId: string) {
    return this.svc.installEngine(id, engineId);
  }

  /** 查询本地引擎安装任务状态：{ ok, job: { status, startedAt, finishedAt, exitCode, output, error } } */
  @Get(':id/engines/:engineId/install')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:read')
  async installEngineState(@Param('id') id: string, @Param('engineId') engineId: string) {
    return this.svc.getEngineInstall(id, engineId);
  }

  @Post(':id/probe')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:read')
  async probePost(@Param('id') id: string) {
    return { probe: await this.svc.probe(id) };
  }

  /** 兼容旧的 GET 探测（页面 onMounted 直接探测用） */
  @Get(':id/probe')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:read')
  async probe(@Param('id') id: string) {
    return { probe: await this.svc.probe(id) };
  }

  /** 最近事件（probe / scan / toggle / settings），内存环形缓冲，重启清空 */
  @Get(':id/events')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:read')
  events(@Param('id') id: string) {
    return { events: this.svc.events(id) };
  }

  @Post(':id/toggle')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:write')
  async toggle(@Param('id') id: string, @Body() body: { enabled: boolean }) {
    const enabled = !!body?.enabled;
    const plugin = await this.svc.toggle(id, enabled);
    // 「本地 agent 模式」= local-agent-bridge 启停；关闭 → 该插件建的引擎分组（含组内模型）一起去掉。
    // 见 docs/LOCAL_AGENT_MODEL_GROUP_PLAN.md §8。
    const cleaned = enabled ? null : this.models.removeGroupsByPlugin(id);
    return {
      plugin,
      ...(cleaned ? { removed_groups: cleaned.removed_groups, removed_models: cleaned.removed_models } : {}),
    };
  }

  /** P0 在线升级：仅 GitHub 来源插件；远端版本更高才覆盖 manifest，config 保留。body.sha256 可选（registry 新版本期望值）。 */
  @Post(':id/upgrade')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:write')
  async upgrade(@Param('id') id: string, @Body() body?: { sha256?: string }) {
    return this.svc.upgrade(id, body?.sha256);
  }

  /** P0 卸载：删外部插件目录 + sqlite 行，内置插件拒绝。 */
  @Post(':id/uninstall')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:write')
  async uninstall(@Param('id') id: string) {
    return this.svc.uninstall(id);
  }

  /** 原样保存 config（不校验），保留给桥接 host/port 这类非 schema 字段 */
  @Post(':id/config')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:write')
  async saveConfig(@Param('id') id: string, @Body() body: { config: Record<string, any> }) {
    return { plugin: await this.svc.saveConfig(id, body?.config ?? {}) };
  }

  /**
   * 按 manifest.settings 校验后保存：body { settings: {...} } 或直接扁平 { key: value }。
   * 返回 { plugin, errors }；errors 非空时 plugin.config 保持旧值。
   */
  @Post(':id/settings')
  @UseGuards(AdminGuard)
  @RequirePermission('plugins:write')
  async saveSettings(@Param('id') id: string, @Body() body: Record<string, any>) {
    const values = (body?.settings ?? body ?? {}) as Record<string, any>;
    delete (values as any).settings;
    return this.svc.saveSettings(id, values);
  }
}
