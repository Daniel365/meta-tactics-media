import { Body, Controller, Delete, Get, Optional, Param, Post, Query, Req, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';
import { ADMIN_COOKIE, AdminService } from '../admin/admin.service';
import { FilesInterceptor } from '@nestjs/platform-express';
import { SkillService } from './skill.service';
import { SkillImportService } from './skill-import.service';
import { CommitImportDto, GithubSearchQueryDto, InstallGithubDto, InstallSkillDto, MountSkillDto } from './dto/skill.dto';

/** 单文件 640KB：给用户留出「超过 512KB」的中文错误，而不是 multer 直接 413 英文。 */
const IMPORT_MULTIPART_LIMIT = 640 * 1024;
const IMPORT_MAX_FILES = 20;

/**
 * Skill 运行时 HTTP 入口，与插件管理独立。全局路由，不绑 workspace。
 *
 * 隔离模型（边界项 2，2026-12-21 核查结论）：
 * - skills 表无 workspace_id/user_id/scope 列（owner 是 GitHub 作者，非归属），
 *   全部技能均为系统技能；不存在「个人技能」实体，前台个人入口是创作页
 *   SkillSelector 的只读勾选（skills[] 随请求注入，不落库、不改系统技能）。
 * - 因此全部写接口（install/import/enable/disable/mount/uninstall）一律
 *   AdminGuard + skills:write，普通用户无任何写路径；后台维护走
 *   /api/admin/skill-center（同权限点 + 审计）。
 * - 读接口保持前台可用（list/context/mounts/market），但 detail 正文
 *   仅管理员（skills:read）可见，非管理员只回元数据 + bodyLength。
 */
@Controller('skills')
export class SkillController {
  constructor(
    private readonly svc: SkillService,
    private readonly imports: SkillImportService,
    @Optional() private readonly adminSvc?: AdminService,
  ) {}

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
  list(@Query('surface') surface?: string) {
    return { skills: this.svc.list(surface) };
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
  context(@Query('surface') surface?: string) {
    return { skills: this.svc.context(surface) };
  }

  /**
   * 调试/验收用：返回「勾选这些技能后，模型 system 末尾实际会收到什么」。
   * 让「技能是否真的生效」从阅读代码变成可断言的事实。
   */
  @Get('inject-preview')
  @UseGuards(AdminGuard)
  @RequirePermission('skills:read')
  injectPreview(@Query('surface') surface?: string, @Query('ids') ids?: string) {
    const picked = String(ids ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const text = this.svc.injectPreview(surface ?? 'writing', picked);
    return { surface: surface ?? 'writing', picked, length: text.length, text };
  }

  @Get('mounts')
  mounts() {
    return { mounts: this.svc.mounts() };
  }

  @Get(':id')
  detail(@Req() req: any, @Param('id') id: string) {
    const skill = this.svc.detail(id);
    if (!skill) return { skill: null };
    // 正文是系统技能的注入内容：非管理员只给元数据，避免未登录直读 SKILL.md 全文
    if (!this.isSkillAdmin(req)) {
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
