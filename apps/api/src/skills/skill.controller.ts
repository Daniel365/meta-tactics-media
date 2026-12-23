import { Body, Controller, Delete, ForbiddenException, Get, Optional, Param, Post, Query, Req, UnauthorizedException, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';
import { ADMIN_COOKIE, AdminService } from '../admin/admin.service';
import { FilesInterceptor } from '@nestjs/platform-express';
import { SkillService } from './skill.service';
import { SkillImportService } from './skill-import.service';
import { CommitImportDto, CreateUserSkillDto, GithubSearchQueryDto, InstallGithubDto, InstallSkillDto, MountSkillDto, RenameSkillDto, UpdateSkillDto } from './dto/skill.dto';
import { AuthService } from '../auth/auth.service';

/** 单文件 640KB：给用户留出「超过 512KB」的中文错误，而不是 multer 直接 413 英文。 */
const IMPORT_MULTIPART_LIMIT = 640 * 1024;
const IMPORT_MAX_FILES = 20;

/**
 * Skill 运行时 HTTP 入口，与插件管理独立。全局路由，不绑 workspace。
 *
 * 定位同音色/数字人：管理端提供平台内置技能（owner_workspace_id 空），
 * 用户在自己工作台新增私有技能（owner_workspace_id=工作台），隔离可见/可写。
 * - 平台技能写接口一律 AdminGuard + skills:write，后台维护走 /api/admin/skill-center。
 * - 用户技能走 /skills/mine*，必须登录且为该工作台成员，只能动本工作台技能。
 * - 读接口返回平台 + 本工作台；detail 正文仅管理员或技能所属工作台可见。
 */
@Controller('skills')
export class SkillController {
  constructor(
    private readonly svc: SkillService,
    private readonly imports: SkillImportService,
    @Optional() private readonly adminSvc?: AdminService,
    @Optional() private readonly auth?: AuthService,
  ) {}

  private sid(req: any): string {
    if (req?.cookies?.sid) return req.cookies.sid;
    for (const part of String(req?.headers?.cookie ?? '').split(';')) {
      const [name, ...rest] = part.trim().split('=');
      if (name === 'sid') return decodeURIComponent(rest.join('='));
    }
    return '';
  }

  /** 校验登录用户对工作台的成员资格；claimed 为空取其默认工作台，未登录返回 '' */
  private verifiedWorkspace(req: any, claimed?: string): string {
    const sid = this.sid(req);
    if (!sid || !this.auth) return '';
    try {
      const me = this.auth.me(sid, claimed || undefined);
      const wsId = me?.workspace?.id ?? '';
      if (claimed && wsId !== claimed) throw new ForbiddenException('只能访问本工作台的技能');
      return wsId;
    } catch (e) {
      if (e instanceof ForbiddenException) throw e;
      return '';
    }
  }

  private requireWorkspace(req: any, claimed?: string): string {
    const ws = this.verifiedWorkspace(req, claimed);
    if (!ws) throw new UnauthorizedException('请先登录并选择工作台');
    return ws;
  }

  /** 当前请求是否为具备 skills:read 的管理员（cookie admin_sid） */
  private isSkillAdmin(req: any): boolean {
    const header = String(req?.headers?.cookie ?? '');
    let sid: string | undefined = req?.cookies?.[ADMIN_COOKIE];
    if (!sid) {
      for (const part of header.split(';')) {
        const [name, ...rest] = part.trim().split('=');
        if (name === ADMIN_COOKIE) sid = decodeURIComponent(rest.join('='));
      }
    }
    const admin = this.adminSvc?.resolveSession(sid);
    return !!admin && !!this.adminSvc?.hasPermission(admin.id, 'skills:read');
  }

  /** ?surface=writing 时只返回该环节可用（已启用 + 已挂载，含 global）的技能 */
  @Get()
  list(@Req() req: any, @Query('surface') surface?: string, @Query('workspace_id') workspaceId?: string) {
    return { skills: this.svc.list(surface, this.verifiedWorkspace(req, workspaceId)) };
  }

  /* ---- 用户自加技能（本工作台隔离） ---- */

  @Post('mine')
  createMine(@Req() req: any, @Body() dto: CreateUserSkillDto) {
    const ws = this.requireWorkspace(req, dto?.workspace_id);
    return { skill: this.svc.createWorkspaceSkill(ws, dto) };
  }

  @Post('mine/:id/update')
  updateMine(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const ws = this.requireWorkspace(req, body?.workspace_id);
    return { skill: this.svc.update(id, body ?? {}, ws) };
  }

  @Post('mine/:id/enable')
  enableMine(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const ws = this.requireWorkspace(req, body?.workspace_id);
    return { skill: this.svc.setEnabled(id, true, ws) };
  }

  @Post('mine/:id/disable')
  disableMine(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const ws = this.requireWorkspace(req, body?.workspace_id);
    return { skill: this.svc.setEnabled(id, false, ws) };
  }

  @Post('mine/:id/mount')
  mountMine(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const ws = this.requireWorkspace(req, body?.workspace_id);
    return { skill: this.svc.setMount(id, body?.surface, body?.enabled !== false, ws) };
  }

  @Delete('mine/:id')
  removeMine(@Req() req: any, @Param('id') id: string, @Query('workspace_id') workspaceId?: string) {
    const ws = this.requireWorkspace(req, workspaceId);
    return { skill: this.svc.remove(id, ws) };
  }

  /** 人工精选目录（curated: true）。实时搜索走 GET /skills/github/search。 */
  @Get('market')
  market() {
    return { items: this.svc.market() };
  }

  /**
   * GitHub 仓库搜索（不引入新依赖，服务端 fetch + 60s 缓存）。
   * 失败返回 { items: [], error }，绝不抛 500。
   */
  @Get('github/search')
  async githubSearch(@Query() query: GithubSearchQueryDto) {
    return this.svc.searchGithub(query?.q, query?.sort === 'updated' ? 'updated' : 'stars', Number(query?.page ?? 1));
  }

  /** ai.service.ts 注入用：?surface=writing 返回 name+description 摘要 */
  @Get('context')
  context(@Req() req: any, @Query('surface') surface?: string, @Query('workspace_id') workspaceId?: string) {
    return { skills: this.svc.context(surface, this.verifiedWorkspace(req, workspaceId)) };
  }

  /**
   * 调试/验收用：返回「勾选这些技能后，模型 system 末尾实际会收到什么」。
   * 让「技能是否真的生效」从阅读代码变成可断言的事实。
   */
  @Get('inject-preview')
  injectPreview(@Req() req: any, @Query('surface') surface?: string, @Query('ids') ids?: string, @Query('workspace_id') workspaceId?: string) {
    const ws = this.verifiedWorkspace(req, workspaceId);
    if (!ws && !this.isSkillAdmin(req)) throw new UnauthorizedException('请先登录');
    const picked = String(ids ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const text = this.svc.injectPreview(surface ?? 'writing', picked, ws);
    return { surface: surface ?? 'writing', picked, length: text.length, text };
  }

  @Get('mounts')
  mounts(@Req() req: any, @Query('workspace_id') workspaceId?: string) {
    const ws = this.verifiedWorkspace(req, workspaceId);
    const visibleIds = new Set(this.svc.list(undefined, ws).map((s) => s.id));
    return { mounts: this.svc.mounts().filter((m) => visibleIds.has(m.skillId)) };
  }

  @Get(':id')
  detail(@Req() req: any, @Param('id') id: string, @Query('workspace_id') workspaceId?: string) {
    const ws = this.verifiedWorkspace(req, workspaceId);
    const skill = this.svc.detail(id, ws);
    if (!skill) return { skill: null };
    // 平台技能正文仅管理员；本工作台技能正文所属成员可见
    const ownBody = !!skill.ownerWorkspaceId && skill.ownerWorkspaceId === ws;
    if (!this.isSkillAdmin(req) && !ownBody) {
      const { body, ...meta } = skill as typeof skill & { body?: string };
      return { skill: { ...meta, bodyLength: (body ?? '').length } };
    }
    return { skill };
  }

  /**
   * 本地导入第一段：multipart 解析预览，不落库、不写盘。
   * multer 只挡「明显超限」（单文件 640KB / 20 个），512KB 与逐条规则在 service 里判中文错误。
   */
  @Post('import/preview')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:write')
  @UseInterceptors(FilesInterceptor('files', IMPORT_MAX_FILES, { limits: { fileSize: IMPORT_MULTIPART_LIMIT } }))
  importPreview(@UploadedFiles() files: Array<{ originalname: string; buffer: Buffer; size: number }>) {
    return this.imports.preview(files ?? []);
  }

  /** 本地导入第二段：token 一次性提交，逐条落库。 */
  @Post('import')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:write')
  importCommit(@Body() dto: CommitImportDto) {
    return this.imports.commit(dto);
  }

  /** 模拟安装（保持原行为，不联网）：旧调用方继续可用。 */
  @Post('install')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:write')
  install(@Body() dto: InstallSkillDto) {
    return { skill: this.svc.install(dto) };
  }

  /** 真实安装：从 raw.githubusercontent.com 拉 SKILL.md 并落 sha256。失败返回 ok:false。 */
  @Post('install-github')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:write')
  installGithub(@Body() dto: InstallGithubDto) {
    return this.svc.installFromGithub(dto);
  }

  @Post(':id/rename')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:write')
  rename(@Param('id') id: string, @Body() dto: RenameSkillDto) {
    return { skill: this.svc.rename(id, dto?.displayName) };
  }

  @Post(':id/update')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:write')
  update(@Param('id') id: string, @Body() dto: UpdateSkillDto) {
    return { skill: this.svc.update(id, dto ?? {}) };
  }

  @Post(':id/enable')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:write')
  enable(@Param('id') id: string) {
    return { skill: this.svc.setEnabled(id, true) };
  }

  @Post(':id/disable')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:write')
  disable(@Param('id') id: string) {
    return { skill: this.svc.setEnabled(id, false) };
  }

  @Post(':id/mount')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:write')
  mount(@Param('id') id: string, @Body() dto: MountSkillDto) {
    return { skill: this.svc.setMount(id, dto?.surface, dto?.enabled !== false) };
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:write')
  uninstall(@Param('id') id: string) {
    return { skill: this.svc.remove(id) };
  }
}
