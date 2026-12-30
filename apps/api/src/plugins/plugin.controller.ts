import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  GoneException,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from '../common/session-cookie';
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
 * - 涉及本机状态与个人接入开关的接口要求用户登录（metadream_sid），不再要求管理员；
 * - 旧的服务端代装接口（install-github/upgrade/uninstall/rescan/引擎一键安装）
 *   一律 410 停用并指引自行安装，service 实现保留兼容但不再暴露。
 */
@Controller('plugins')
export class PluginController {
  constructor(
    private readonly svc: PluginService,
    /** @Global 的 ModelsModule 导出：接入/断开本人引擎分组（停用不删组） */
    private readonly models: ModelsService,
    private readonly auth: AuthService,
  ) {}

  /** 用户登录校验：插件是用户端生态，接入状态属于用户自己，不走管理员体系。 */
  private requireUser(req: Request): string {
    const uid = this.auth.userIdForSid(sessionCandidates(req, 'user'));
    if (!uid) throw new UnauthorizedException('请先登录后再使用插件中心');
    return uid;
  }

  /** 服务端代装已停用：统一 410 + 自行安装指引，避免旧前端误以为还能代装。 */
  private gone(): never {
    throw new GoneException(
      '系统不代装插件：请按插件中心页的安装入口自行下载安装到本机/浏览器，装好后回连检测连接状态。',
    );
  }

  /** 校验工作台成员资格（技能 skill 类型按工作台隔离，与技能中心同一口径） */
  private verifiedWorkspace(req: Request, claimed?: string): string {
    const candidates = sessionCandidates(req, 'user');
    if (!candidates.length) return '';
    try {
      const me: any = this.auth.me(candidates, claimed || undefined);
      const wsId = me?.workspace?.id ?? '';
      if (claimed && wsId !== claimed) throw new ForbiddenException('只能访问本工作台的技能');
      return wsId;
    } catch (e) {
      if (e instanceof ForbiddenException) throw e;
      return '';
    }
  }

  /**
   * 统一列表（P1）：内置 + 本人自制 L1。技能与插件分开（George 定版），技能中心独立保留。
   * ?type=connector|tool|... 筛选（workspace_id/include_skills 兼容保留不生效，include_skills 默认 0 不含技能）
   */
  @Get()
  async list(
    @Req() req: Request,
    @Query('workspace_id') workspaceId?: string,
    @Query('type') type?: string,
    @Query('include_skills') includeSkills?: string,
  ) {
    const uid = this.requireUser(req);
    const ws = this.verifiedWorkspace(req, workspaceId);
    return {
      plugins: await this.svc.list(uid, 'user', {
        workspace_id: ws,
        type: type || undefined,
        include_skills: includeSkills === '1', // 默认 0：技能与插件分开，默认不含技能
      }),
    };
  }

  /** 系统能力清单（L1 声明式只能声明清单内能力，逐项授权） */
  @Get('system-capabilities')
  systemCapabilities(@Req() req: Request) {
    this.requireUser(req);
    return { capabilities: this.svc.systemCapabilities() };
  }

  /** 自制模板：连接器/工具（技能与插件分开） */
  @Get('templates')
  templates(@Req() req: Request) {
    this.requireUser(req);
    return { templates: this.svc.templates() };
  }

  /** 审计双视图：?view=user|author&plugin_id=&limit=（不含凭证正文） */
  @Get('audit-logs')
  auditLogs(
    @Req() req: Request,
    @Query('view') view?: string,
    @Query('plugin_id') pluginId?: string,
    @Query('limit') limit?: string,
  ) {
    const uid = this.requireUser(req);
    return { logs: this.svc.auditLogs(uid, 'user', view === 'author' ? 'author' : 'user', pluginId ?? '', Number(limit ?? 100)) };
  }

  /** 水印溯源标记查询：?mark= 精确查本人相关标记 */
  @Get('distribution-marks')
  distributionMarks(@Req() req: Request, @Query('mark') mark?: string) {
    const uid = this.requireUser(req);
    return { marks: this.svc.distributionMarks(uid, 'user', mark ?? '') };
  }

  /** 自制 manifest 校验（不落库）：basic>5/内网地址/冒名/未开放能力逐项报错 */
  @Post('validate')
  validateCustom(@Req() req: Request, @Body() body: any) {
    const uid = this.requireUser(req);
    return this.svc.validateCustomManifest(body, uid, 'user');
  }

  /** 自制 manifest 预览（不落库）：详情派生/价格标识/会员引导/配置分组 */
  @Post('preview')
  previewCustom(@Req() req: Request, @Body() body: any) {
    const uid = this.requireUser(req);
    return this.svc.previewCustomManifest(body, uid, 'user');
  }

  /** 导入自制 manifest 自用（owner 隔离，默认未启用、权限逐项授权） */
  @Post('import')
  async importCustom(@Req() req: Request, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = await this.svc.importCustomManifest(body, uid, 'user');
    if (!result.ok) throw new BadRequestException(result.errors.join('；'));
    return result;
  }

  /** 制作抽屉统一创建：声明配置与脚本同单（script_source 可选），内部分审核档 */
  @Post('custom')
  async createCustom(@Req() req: Request, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = await this.svc.importCustomManifest(body, uid, 'user');
    if (!result.ok) throw new BadRequestException(result.errors.join('；'));
    return result;
  }

  /** 制作抽屉统一更新本人自制插件（脚本原文省略=保留旧版） */
  @Put('custom/:id')
  async updateCustom(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = await this.svc.updateCustomManifest(id, body, uid, 'user');
    if (!result.ok) throw new BadRequestException(result.errors.join('；'));
    return result;
  }

  /** 分享预览：未审核标识 + 权限清单 + 来源哈希（不落库） */
  @Get('shares/:code')
  previewShare(@Req() req: Request, @Param('code') code: string) {
    const uid = this.requireUser(req);
    const result = this.svc.previewShare(code, uid, 'user');
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  /** 导入分享包：{share_code} 或 {share:{manifest,manifest_hash,author}}，篡改拒绝 */
  @Post('shares/import')
  async importShare(@Req() req: Request, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = await this.svc.importShare(body, uid, 'user');
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  /** 删除本人自制插件 */
  @Delete('custom/:id')
  async deleteCustom(@Req() req: Request, @Param('id') id: string) {
    const uid = this.requireUser(req);
    const result = await this.svc.deleteCustomManifest(id, uid, 'user');
    if (!result.ok) throw new NotFoundException(result.message);
    return result;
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

  // ───────────────── P2 插件市场 / 付费生态（开关默认关） ─────────────────

  /** 市场配置：付费开关/主密钥门槛/抽成/退款窗口（开关关明示不可买） */
  /** 前端契约别名：GET /plugins/market（列表+paid_enabled） */
  @Get('market')
  marketRoot(@Req() req: Request, @Query('category') category?: string, @Query('price_type') priceType?: string, @Query('q') q?: string, @Query('sort') sort?: string, @Query('type') type?: string) {
    const uid = this.requireUser(req);
    const r = this.svc.marketList('user', uid, { category, price_type: priceType, q, sort: sort === 'newest' ? 'new' : sort, type });
    return { ...r, paid_enabled: r.market_config.paid_enabled };
  }

  @Get('market/config')
  marketConfig(@Req() req: Request) {
    this.requireUser(req);
    return { market_config: this.svc.marketConfig() };
  }

  /** 市场列表：分类/搜索/价格类型筛选/排行（安装量/评分/新上架后端统计） */
  @Get('market/list')
  marketList(
    @Req() req: Request,
    @Query('q') q?: string,
    @Query('category') category?: string,
    @Query('type') type?: string,
    @Query('price_type') priceType?: string,
    @Query('sort') sort?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const uid = this.requireUser(req);
    return this.svc.marketList('user', uid, {
      q, category, type, price_type: priceType, sort,
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  /** 市场商品详情：权限清单/配置预览/评价/版本/已购与更新状态 */
  @Get('market/:pluginId')
  marketDetail(@Req() req: Request, @Param('pluginId') pluginId: string) {
    const uid = this.requireUser(req);
    const listing = this.svc.marketDetail('user', uid, pluginId);
    if (!listing) throw new NotFoundException(`市场插件不存在：${pluginId}`);
    return { listing, product: listing, paid_enabled: listing.market_config.paid_enabled };
  }

  /** 上架提交：{plugin_id} 或 {manifest, script_source} 一站式；自动校验+人工审核 */
  @Post('market/submit')
  async marketSubmit(@Req() req: Request, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = await this.svc.submitToMarket('user', uid, String(body?.plugin_id ?? ''), body ?? {});
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  /** 我的上架与审核状态 */
  @Get('market/my/submissions')
  mySubmissions(@Req() req: Request) {
    const uid = this.requireUser(req);
    return { submissions: this.svc.myMarketSubmissions('user', uid) };
  }

  /** 市场安装/更新：签名校验+授权校验，新增权限须 confirm_new_permissions */
  @Post('market/:pluginId/install')
  async marketInstall(@Req() req: Request, @Param('pluginId') pluginId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = await this.svc.installFromMarket('user', uid, pluginId, { ...(body ?? {}), confirm_new_permissions: body?.confirm_new_permissions ?? body?.permissions_ack });
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  @Post('market/:pluginId/uninstall')
  marketUninstall(@Req() req: Request, @Param('pluginId') pluginId: string) {
    const uid = this.requireUser(req);
    return this.svc.uninstallFromMarket('user', uid, pluginId);
  }

  /** 评价：限已安装 */
  @Post('market/:pluginId/rate')
  marketRate(@Req() req: Request, @Param('pluginId') pluginId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = this.svc.rateMarketPlugin('user', uid, pluginId, body?.rating, String(body?.comment ?? body?.content ?? ''));
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  /** 举报/侵权投诉：{kind: report|infringement, reason, evidence} */
  @Post('market/:pluginId/report')
  marketReport(@Req() req: Request, @Param('pluginId') pluginId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = this.svc.reportMarketPlugin('user', uid, pluginId, { kind: body?.kind ?? (body?.reason_type === 'copyright' ? 'infringement' : 'report'), reason: body?.reason ?? body?.detail, evidence: body?.evidence ?? body?.proof_ref });
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  /** 作者申诉（侵权临时下架后） */
  @Post('market/reports/:reportId/appeal')
  marketAppeal(@Req() req: Request, @Param('reportId') reportId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = this.svc.appealMarketReport('user', uid, reportId, { response: body?.response ?? body?.detail ?? body?.appeal_text, evidence: body?.evidence ?? body?.proof_ref });
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  @Post('market/:pluginId/purchase')
  marketPurchase(@Req() req: Request, @Param('pluginId') pluginId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = this.svc.marketCheckout('user', uid, { items: [{ plugin_id: pluginId }], idempotency_key: body?.idempotency_key });
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  @Post('market/:pluginId/update')
  async marketUpdate(@Req() req: Request, @Param('pluginId') pluginId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = await this.svc.installFromMarket('user', uid, pluginId, { confirm_new_permissions: body?.permissions_ack ?? body?.confirm_new_permissions });
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  @Get('market/:pluginId/reviews')
  marketReviews(@Req() req: Request, @Param('pluginId') pluginId: string) {
    const uid = this.requireUser(req);
    const detail = this.svc.marketDetail('user', uid, pluginId);
    if (!detail) throw new NotFoundException(`市场插件不存在：${pluginId}`);
    return { items: detail.reviews, rating_avg: detail.rating_avg, rating_count: detail.rating_count, can_review: !!detail.installed, my_review: detail.reviews.find((r: any) => r.mine) ?? null };
  }

  @Post('market/:pluginId/reviews')
  marketReviewPost(@Req() req: Request, @Param('pluginId') pluginId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = this.svc.rateMarketPlugin('user', uid, pluginId, body?.rating, String(body?.content ?? body?.comment ?? ''));
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  @Get('market/my/reports')
  marketMyReports(@Req() req: Request) { return this.svc.marketMyReports('user', this.requireUser(req)); }

  @Get('market/library/mine')
  marketLibraryMine(@Req() req: Request) { return this.svc.ownedLibrary('user', this.requireUser(req)); }

  @Post('market/complaints/:reportId/appeal')
  marketComplaintAppeal(@Req() req: Request, @Param('reportId') reportId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = this.svc.appealMarketReport('user', uid, reportId, { response: body?.detail ?? body?.appeal_text, evidence: body?.proof_ref ?? body?.evidence });
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  @Get('author/mine')
  authorMine(@Req() req: Request) { return this.svc.authorMine('user', this.requireUser(req)); }

  @Post('author/script')
  async authorScriptCreate(@Req() req: Request, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = await this.svc.importCustomManifest({ manifest: body?.manifest, script_source: body?.script?.code ?? body?.script_source }, uid, 'user');
    if (!result.ok) throw new BadRequestException(result.errors.join('；'));
    return result;
  }

  @Put('author/script/:pluginId')
  async authorScriptUpdate(@Req() req: Request, @Param('pluginId') pluginId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const manifest = { ...(body?.manifest ?? {}), id: pluginId };
    const result = await this.svc.importCustomManifest({ manifest, script_source: body?.script?.code ?? body?.script_source }, uid, 'user');
    if (!result.ok) throw new BadRequestException(result.errors.join('；'));
    return result;
  }

  @Post('author/script/:pluginId/debug')
  async authorScriptDebug(@Req() req: Request, @Param('pluginId') pluginId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    let input = body?.input ?? {};
    if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = { text: input }; } }
    const result = await this.svc.debugScript('user', uid, pluginId, input);
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  @Post(':pluginId/submit-review')
  async submitReview(@Req() req: Request, @Param('pluginId') pluginId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = await this.svc.submitToMarket('user', uid, pluginId, { pricing: body?.pricing, changelog: body?.changelog });
    if (!result.ok) throw new BadRequestException(result.message);
    return { ...result, review_status: 'pending' };
  }

  @Get('author/earnings')
  authorEarnings(@Req() req: Request) { return this.svc.authorEarnings('user', this.requireUser(req)); }

  @Get('author/complaints')
  authorComplaints(@Req() req: Request) { return this.svc.authorComplaints('user', this.requireUser(req)); }

  /** 已购库：授权来源/更新提示/会员到期态 */
  @Get('market/my/library')
  myLibrary(@Req() req: Request) {
    const uid = this.requireUser(req);
    return this.svc.ownedLibrary('user', uid);
  }

  /** 购物车报价：逐行后端重算，不信前端价格 */
  @Post('market/checkout/quote')
  marketQuote(@Req() req: Request, @Body() body: any) {
    const uid = this.requireUser(req);
    return { quote: this.svc.marketQuote('user', uid, body?.items ?? []) };
  }

  /** 购买即授权：{items:[{plugin_id,mode?}], idempotency_key}；开关关明示不可买 */
  @Post('market/checkout')
  marketCheckout(@Req() req: Request, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = this.svc.marketCheckout('user', uid, body ?? {});
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  @Get('market/my/orders')
  myOrders(@Req() req: Request) {
    const uid = this.requireUser(req);
    return { orders: this.svc.myPluginOrders('user', uid) };
  }

  /** 退款：7 天未使用可退/已用不退/违规下架可退，冲正幂等 */
  @Post('market/orders/:orderId/refund')
  marketRefund(@Req() req: Request, @Param('orderId') orderId: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = this.svc.refundPluginOrder('user', uid, orderId, String(body?.reason ?? ''));
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  /** 试用开通（每账号每插件一次） */
  @Post('market/:pluginId/trial')
  marketTrial(@Req() req: Request, @Param('pluginId') pluginId: string) {
    const uid = this.requireUser(req);
    const result = this.svc.startPluginTrial('user', uid, pluginId);
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  /** 作者积分账户：待结算/已结算/流水/月结记录 */
  @Get('market/my/author-account')
  myAuthorAccount(@Req() req: Request) {
    const uid = this.requireUser(req);
    return { account: this.svc.authorAccount('user', uid) };
  }

  /** 已停用：不再从 GitHub 代装到服务端，请用户自行下载安装插件本体后回连。 */
  @Post('install-github')
  installGithub() {
    this.gone();
  }

  /** 单插件详情（含 manifest、enabled、config、installed_at）；不存在返回 plugin: null */
  @Get(':id')
  async detail(@Req() req: Request, @Param('id') id: string, @Query('workspace_id') workspaceId?: string) {
    const uid = this.requireUser(req);
    const ws = this.verifiedWorkspace(req, workspaceId);
    return { plugin: await this.svc.detail(id, uid, 'user', ws) };
  }

  /** 会员等级校验与引导（标识派生同源；付费开关关不真扣积分） */
  @Get(':id/member-gate')
  async memberGate(@Req() req: Request, @Param('id') id: string, @Query('workspace_id') workspaceId?: string) {
    const uid = this.requireUser(req);
    const ws = this.verifiedWorkspace(req, workspaceId);
    const plugin: any = await this.svc.detail(id, uid, 'user', ws);
    if (!plugin) throw new NotFoundException(`插件不存在：${id}`);
    return { member_gate: plugin.member_gate, price_types: plugin.price_types, pricing: plugin.pricing };
  }

  /** 生成分享包（仅本人自制）：未审核标识 + 来源哈希 + 水印标记 */
  @Post(':id/share')
  createShare(@Req() req: Request, @Param('id') id: string) {
    const uid = this.requireUser(req);
    const result = this.svc.createShare(id, uid, 'user');
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  /** 插件调用：声明式/脚本沙箱，能力/权限/会员/按次服务端强制，未授权拒绝明示 */
  @Post(':id/invoke')
  async invoke(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const result = await this.svc.invoke(id, String(body?.capability ?? ''), body?.params ?? {}, uid, 'user');
    if (!result.ok) throw new ForbiddenException(result.message);
    return result;
  }

  /**
   * 本地引擎清单（插件中心 → 本地桥接）：本机装了哪些 agent、路径、版本。
   * 真实检测用户本机回连状态；未装明示未安装，不假装已装。插件不存在 → 404。
   */
  @Get(':id/engines')
  async engines(@Req() req: Request, @Param('id') id: string, @Query('refresh') refresh?: string) {
    const uid = this.requireUser(req);
    const engines = await this.svc.engines(id, refresh === '1' || refresh === 'true', uid);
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
    const uid = this.requireUser(req);
    return this.svc.setEngineEnabled(id, engineId, body?.enabled !== false, uid);
  }

  /**
   * 配置一个本地引擎模型展示/隐藏（用户自己的接入偏好，恢复原模型管理的开放开关）：
   * 隐藏后不出现在成稿/成片等模型选择里；已选中的被隐藏时前端保留标注或自动回落，不报错。
   */
  @Post(':id/engines/:engineId/models/:modelRowId/toggle')
  async toggleEngineModel(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('engineId') engineId: string,
    @Param('modelRowId') modelRowId: string,
    @Body() body: { enabled: boolean },
  ) {
    const uid = this.requireUser(req);
    return this.svc.setEngineModelEnabled(id, engineId, modelRowId, body?.enabled !== false, uid);
  }

  /**
   * 接入一个本地引擎的模型分组（插件中心行内「接入模型」）：
   * 引擎已安装且已接入非交互调用时，把它的模型目录建成分组，之后可在行内配置展示/隐藏。
   * 幂等：已接入再调 = 同步目录。本地引擎是用户自己的接入偏好，不走管理员体系。
   */
  @Post(':id/engines/:engineId/attach')
  async attachEngine(@Req() req: Request, @Param('id') id: string, @Param('engineId') engineId: string) {
    const uid = this.requireUser(req);
    // 服务端强制：本地桥未安装/未启用/授权关闭时不接入引擎（不信前端开关）
    const gate = this.svc.isEnabledFor(id, uid, 'user', 'local_engine.invoke');
    if (!gate.ok) throw new ForbiddenException(gate.message);
    const engines = await this.svc.engines(id, false, uid);
    if (engines === null) throw new NotFoundException(`插件不存在：${id}`);
    return this.models.attachEngine(engineId, '', null, uid);
  }

  /** 断开预览：确认框列模型数/影响路由 */
  @Get(':id/engines/:engineId/detach-preview')
  async detachPreview(@Req() req: Request, @Param('id') id: string, @Param('engineId') engineId: string) {
    const uid = this.requireUser(req);
    return this.models.detachPreview(`engine:${engineId}`, uid);
  }

  /** 断开连接：整组级联删本人下级模型（幂等）；不卸载本机 CLI，不动其它引擎组 */
  @Post(':id/engines/:engineId/detach')
  async detachEngine(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('engineId') engineId: string,
    @Body() body: { clear_prefs?: boolean },
  ) {
    const uid = this.requireUser(req);
    return this.models.detachGroup(`engine:${engineId}`, uid, { clearPrefs: !!body?.clear_prefs });
  }

  /** 同步本人引擎组目录 */
  @Post(':id/engines/:engineId/sync')
  async syncEngine(@Req() req: Request, @Param('id') id: string, @Param('engineId') engineId: string) {
    const uid = this.requireUser(req);
    return this.models.syncGroup(`engine:${engineId}`, uid);
  }

  /** 断开全部组（独立危险动作，逐组级联；与停用插件分开） */
  @Post(':id/detach-all')
  async detachAll(@Req() req: Request, @Param('id') id: string) {
    const uid = this.requireUser(req);
    return this.models.removeGroupsByPlugin(id, uid);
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
    const uid = this.requireUser(req);
    return { probe: await this.svc.probe(id, uid) };
  }

  /** 兼容旧的 GET 探测（页面 onMounted 直接探测用） */
  @Get(':id/probe')
  async probe(@Req() req: Request, @Param('id') id: string) {
    const uid = this.requireUser(req);
    return { probe: await this.svc.probe(id, uid) };
  }

  /** 最近事件（probe / scan / toggle / settings），内存环形缓冲，重启清空 */
  @Get(':id/events')
  events(@Req() req: Request, @Param('id') id: string) {
    const uid = this.requireUser(req);
    // 只回本人记录，与管理员独立中心事件互不可见
    return { events: this.svc.events(id, uid, 'user') };
  }

  /** 用户自己的接入开关：启用/停用该插件在本系统的接入（不安装/卸载插件本体）。 */
  @Post(':id/toggle')
  async toggle(@Req() req: Request, @Param('id') id: string, @Body() body: { enabled: boolean; workspace_id?: string }) {
    const uid = this.requireUser(req);
    const enabled = !!body?.enabled;
    const ws = this.verifiedWorkspace(req, body?.workspace_id);
    // 停用 = 真停用（可逆，不删组/模型）；断开整组走 detach / detach-all 独立危险动作
    const plugin = await this.svc.toggle(id, enabled, uid, 'user', ws);
    return { plugin };
  }

  /**
   * 授权即时生效：拨开关即落库（知识插件委托连接器现读现判，
   * 普通插件 permissions_json 落库，调用强制点现读）。body: { permissions: {key: boolean} }
   * 或直接 { key: boolean }。
   */
  @Put(':id/permissions')
  async setPermissions(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    const uid = this.requireUser(req);
    const permissions = (body?.permissions ?? body ?? {}) as Record<string, any>;
    const plugin = await this.svc.setPermissions(id, permissions, uid);
    if (!plugin) throw new NotFoundException(`插件不存在：${id}`);
    return { plugin };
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
    const uid = this.requireUser(req);
    return { plugin: await this.svc.saveConfig(id, body?.config ?? {}, uid) };
  }

  /** 按 manifest.settings 校验后保存；errors 非空时 plugin.config 保持旧值。 */
  @Post(':id/settings')
  async saveSettings(@Req() req: Request, @Param('id') id: string, @Body() body: Record<string, any>) {
    const uid = this.requireUser(req);
    const values = (body?.settings ?? body ?? {}) as Record<string, any>;
    delete (values as any).settings;
    return this.svc.saveSettings(id, values, uid);
  }
}
