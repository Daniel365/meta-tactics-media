import {
  Body,
  Controller,
  Get,
  GoneException,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service';
import { PluginService } from './plugin.service';
import { ModelsService } from '../models/models.service';

/**
 * 插件生态 HTTP 入口（用户端，2026-12-23 定版）。
 *
 * 职责边界：系统只提供插件生态目录、接入规范与连接状态检测；
 * 插件功能由插件自己实现和赋予，用户自行下载安装到本机/浏览器后回连，
 * 系统不代装。本地 Agent 桥、浏览器一键发布是 George/元弈提供的插件，
 * 任何人可安装使用（开放安装，不限会员/内部）。管理端不管插件：
 * 无管理员配置/上下架/管控接口（旧 /api/admin/plugin-center 已移除）。
 *
 * 因此本控制器：
 * - 目录类（market/ui-slots/capabilities）开放读取；
 * - 涉及本机状态与个人接入开关的接口要求用户登录（sid），不再要求管理员；
 * - 旧的服务端代装接口（install-github/upgrade/uninstall/rescan/引擎一键安装）
 *   一律 410 停用并指引自行安装，service 实现保留兼容但不再暴露。
 */
@Controller('plugins')
export class PluginController {
  constructor(
    private readonly svc: PluginService,
    /** @Global 的 ModelsModule 导出：插件启停联动引擎分组（停用本地 agent 模式 → 删组） */
    private readonly models: ModelsService,
    private readonly auth: AuthService,
  ) {}

  /** 用户登录校验：插件是用户端生态，接入状态属于用户自己，不走管理员体系。 */
  private requireUser(req: Request): string {
    const uid = this.auth.userIdForSid((req as any)?.cookies?.sid);
    if (!uid) throw new UnauthorizedException('请先登录后再使用插件中心');
    return uid;
  }

  /** 服务端代装已停用：统一 410 + 自行安装指引，避免旧前端误以为还能代装。 */
  private gone(): never {
    throw new GoneException(
      '系统不代装插件：请按插件中心页的安装入口自行下载安装到本机/浏览器，装好后回连检测连接状态。',
    );
  }

  @Get()
  async list(@Req() req: Request) {
    this.requireUser(req);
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

  /** 已停用：重新扫描服务端插件目录属于代装/管控，插件由用户自行安装。 */
  @Post('rescan')
  rescan() {
    this.gone();
  }

  /** 生态目录：registry 清单 + 接入状态。?q=&tag= 过滤。开放读取，任何人可浏览安装。 */
  @Get('market/search')
  async marketSearch(@Query('q') q?: string, @Query('tag') tag?: string) {
    return this.svc.marketSearch(q, tag);
  }

  /** 已停用：不再从 GitHub 代装到服务端，请用户自行下载安装插件本体后回连。 */
  @Post('install-github')
  installGithub() {
    this.gone();
  }

  /** 单插件详情（含 manifest、enabled、config、installed_at）；不存在返回 plugin: null */
  @Get(':id')
  async detail(@Req() req: Request, @Param('id') id: string) {
    this.requireUser(req);
    return { plugin: await this.svc.detail(id) };
  }

  /**
   * 本地引擎清单（插件中心 → 本地桥接）：本机装了哪些 agent、路径、版本。
   * 真实检测用户本机回连状态；未装明示未安装，不假装已装。插件不存在 → 404。
   */
  @Get(':id/engines')
  async engines(@Req() req: Request, @Param('id') id: string, @Query('refresh') refresh?: string) {
    this.requireUser(req);
    const engines = await this.svc.engines(id, refresh === '1' || refresh === 'true');
    if (engines === null) throw new NotFoundException(`插件不存在：${id}`);
    return { engines, observedAt: new Date().toISOString() };
  }

  /** 启用/禁用一个本地引擎（用户自己的接入偏好）；禁用后从「本机可用」与模型接入里消失。 */
  @Post(':id/engines/:engineId/toggle')
  async toggleEngine(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('engineId') engineId: string,
    @Body() body: { enabled: boolean },
  ) {
    this.requireUser(req);
    return this.svc.setEngineEnabled(id, engineId, body?.enabled !== false);
  }

  /** 已停用：引擎由用户自行安装（页面给出下载入口/安装命令），系统不在本机代执行安装。 */
  @Post(':id/engines/:engineId/install')
  installEngine() {
    this.gone();
  }

  /** 已停用：同上，安装进度轮询随代装一并停用。 */
  @Get(':id/engines/:engineId/install')
  installEngineState() {
    this.gone();
  }

  /**
   * 探测回连：返回 { probe: { ok, online, latencyMs, detail, url?, agents?, observedAt } }。
   * 真实检测（桥接 HTTP 端点 + 本机可执行文件）；未连接 ok:false 明示，不假装已装。
   */
  @Post(':id/probe')
  async probePost(@Req() req: Request, @Param('id') id: string) {
    this.requireUser(req);
    return { probe: await this.svc.probe(id) };
  }

  /** 兼容旧的 GET 探测（页面 onMounted 直接探测用） */
  @Get(':id/probe')
  async probe(@Req() req: Request, @Param('id') id: string) {
    this.requireUser(req);
    return { probe: await this.svc.probe(id) };
  }

  /** 最近事件（probe / scan / toggle / settings），内存环形缓冲，重启清空 */
  @Get(':id/events')
  events(@Req() req: Request, @Param('id') id: string) {
    this.requireUser(req);
    return { events: this.svc.events(id) };
  }

  /** 用户自己的接入开关：启用/停用该插件在本系统的接入（不安装/卸载插件本体）。 */
  @Post(':id/toggle')
  async toggle(@Req() req: Request, @Param('id') id: string, @Body() body: { enabled: boolean }) {
    this.requireUser(req);
    const enabled = !!body?.enabled;
    const plugin = await this.svc.toggle(id, enabled);
    // 「本地 agent 模式」= local-agent-bridge 启停；关闭 → 该插件建的引擎分组（含组内模型）一起去掉。
    const cleaned = enabled ? null : this.models.removeGroupsByPlugin(id);
    return {
      plugin,
      ...(cleaned ? { removed_groups: cleaned.removed_groups, removed_models: cleaned.removed_models } : {}),
    };
  }

  /** 已停用：升级由用户自行下载新版插件本体，系统不代升级。 */
  @Post(':id/upgrade')
  upgrade() {
    this.gone();
  }

  /** 已停用：卸载是用户在本机/浏览器移除插件本体，系统不删用户数据、不代卸载。 */
  @Post(':id/uninstall')
  uninstall() {
    this.gone();
  }

  /** 原样保存 config（不校验），保留给桥接 host/port 这类非 schema 字段 */
  @Post(':id/config')
  async saveConfig(@Req() req: Request, @Param('id') id: string, @Body() body: { config: Record<string, any> }) {
    this.requireUser(req);
    return { plugin: await this.svc.saveConfig(id, body?.config ?? {}) };
  }

  /** 按 manifest.settings 校验后保存；errors 非空时 plugin.config 保持旧值。 */
  @Post(':id/settings')
  async saveSettings(@Req() req: Request, @Param('id') id: string, @Body() body: Record<string, any>) {
    this.requireUser(req);
    const values = (body?.settings ?? body ?? {}) as Record<string, any>;
    delete (values as any).settings;
    return this.svc.saveSettings(id, values);
  }
}
