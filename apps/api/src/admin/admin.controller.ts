import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AdminService, type AdminInfo } from './admin.service';
import { sessionCandidates } from '../common/session-cookie';
import { AdminGuard, AdminPublic, RequirePermission } from './admin.guard';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { CONFIG_SCHEMAS, type ConfigSchemaItem } from '../config-center/config-schemas';

/** 支付配置 JSON 导入/导出（v1.0.0，三端统一规格：梦媒 app_code=metadream） */
const PAYMENT_JSON_VERSION = 1;
const PAYMENT_APP_CODE = 'metadream';
/** 密钥导出一律此掩码占位，绝不明文；导入遇掩码/空串保留原密钥 */
const PAYMENT_SECRET_MASK = '********';

interface PaymentJsonEntry {
  key: string;
  label: string;
  secret: boolean;
  action: 'update' | 'keep' | 'unchanged';
  current: unknown;
  next: unknown;
  /** 待落库值（仅后端内部，预览响应剥离，密钥不回前端） */
  value?: unknown;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 掩码占位判定：空串 / 纯星号 / 含导出占位串，均视为保留原密钥 */
function isMaskedSecret(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const t = v.trim();
  return t === '' || /^\*+$/.test(t) || t.includes(PAYMENT_SECRET_MASK);
}

/**
 * 管理员后台接口（全局前缀 api 之下，即 /api/admin/*）。
 * 类级 AdminGuard 全覆盖：除登录公开外，每个接口必须显式标注权限，
 * 未标注默认 403（见 admin.guard.ts）。
 */
@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly config: DynamicConfigService,
  ) {}

  /**
   * 初始化状态（未登录可查，但 service 内限本机 loopback + 本机 Host/Origin，
   * 远程返回 403，不泄露是否未初始化）。登录页据此自动引导到 /setup。
   */
  @AdminPublic()
  @Get('setup/status')
  setupStatus(@Req() req: any) {
    return this.adminService.setupStatus(req);
  }

  /**
   * 初始化首个超级管理员：仅未初始化 + 本机开放，完成后锁定（重复 409），
   * 限频与审计在 service 内。成功后不发会话，前端跳登录页用新密码登录。
   */
  @AdminPublic()
  @Post('setup')
  initializeAdmin(
    @Req() req: any,
    @Body() body: { username?: string; email?: string; password?: string; confirm_password?: string; confirmPassword?: string },
  ) {
    return this.adminService.initializeAdmin(req, body ?? {});
  }

  /** 管理员登录：写 httpOnly cookie metadream_admin_sid */
  @AdminPublic()
  @Post('auth/login')
  login(
    @Body() body: { username?: string; email?: string; identifier?: string; password?: string },
    @Res({ passthrough: true }) res: any,
  ) {
    // 登录标识兼容三字段：identifier 优先，其次 username（可填邮箱），再 email
    const identifier = body?.identifier ?? body?.username ?? body?.email ?? '';
    return this.adminService.login(identifier, body?.password ?? '', res);
  }

  @RequirePermission()
  @Post('auth/logout')
  logout(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.adminService.logout(sessionCandidates(req, 'admin'), res);
  }

  /** 当前管理员 + 权限点 + 可见菜单（初始密码未改时也可访问，供前端引导改密） */
  @RequirePermission()
  @Get('auth/me')
  me(@Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.adminService.me(sessionCandidates(req, 'admin'), res);
  }

  @RequirePermission()
  @Post('auth/password')
  changePassword(
    @Req() req: any,
    @Body() body: { old_password?: string; new_password?: string; oldPassword?: string; newPassword?: string },
  ) {
    return this.adminService.changePassword(
      sessionCandidates(req, 'admin'),
      body?.old_password ?? body?.oldPassword ?? '',
      body?.new_password ?? body?.newPassword ?? '',
    );
  }

  /* --------------------------- 动态配置中心 --------------------------- */

  /** 全量配置（分组、敏感脱敏、configured / 来源标记） */
  @RequirePermission('config:read')
  @Get('configs')
  listConfigs() {
    return this.config.listForAdmin();
  }

  /** 写一项配置，body {value, reason}；key 含点分命名空间，路由 param 原样传入 */
  @RequirePermission('config:write')
  @Put('configs/:key')
  setConfig(
    @Req() req: any,
    @Param('key') key: string,
    @Body() body: { value?: unknown; reason?: string },
  ) {
    if (!body || !('value' in body)) throw new BadRequestException('缺少 value');
    const admin = req.admin as AdminInfo;
    const result = this.config.set(key, body.value, admin.username, body.reason ?? '');
    // result.value 对敏感项已是掩码，可安全进审计
    this.adminService.audit(admin.id, 'config:update', key, {
      reason: body.reason ?? '',
      value: result.value,
      version: result.version,
    });
    return { ok: true, ...result };
  }

  @RequirePermission('config:read')
  @Get('configs/:key/versions')
  configVersions(@Param('key') key: string) {
    return this.config.versions(key);
  }

  /** 回滚到指定版本，body {version}；敏感项不可回滚（版本表只存掩码） */
  @RequirePermission('config:write')
  @Post('configs/:key/rollback')
  rollbackConfig(
    @Req() req: any,
    @Param('key') key: string,
    @Body() body: { version?: number; reason?: string },
  ) {
    const admin = req.admin as AdminInfo;
    const result = this.config.rollback(key, Number(body?.version), admin.username);
    this.adminService.audit(admin.id, 'config:rollback', key, {
      to_version: Number(body?.version),
      reason: body?.reason ?? '',
      version: result.version,
    });
    return { ok: true, ...result };
  }

  /* ----------------- 支付配置 JSON 导入 / 导出（/payment 专页） ----------------- */

  /** payment.* schema → JSON 路径：channels.wechat/alipay.<字段> 与 general.<字段> */
  private paymentJsonPath(schema: ConfigSchemaItem): { section: string; channel?: string; field: string } {
    if (schema.component === 'payment') {
      return { section: 'general', field: schema.key.slice('payment.'.length) };
    }
    const channel = schema.component.slice('payment.'.length);
    return { section: 'channels', channel, field: schema.key.slice(`payment.${channel}.`.length) };
  }

  private paymentSchemas(): ConfigSchemaItem[] {
    return CONFIG_SCHEMAS.filter((s) => s.component === 'payment' || s.component.startsWith('payment.'));
  }

  /** 导出当前支付配置：非密钥回生效值，密钥一律掩码占位（未配置为空串），绝不明文 */
  @RequirePermission('config:read')
  @Get('payment/config-json')
  exportPaymentConfigJson(@Req() req: any) {
    const admin = req.admin as AdminInfo;
    const channels: Record<string, Record<string, unknown>> = { wechat: {}, alipay: {} };
    const general: Record<string, unknown> = {};
    for (const schema of this.paymentSchemas()) {
      const snap = this.config.snapshot(schema.key);
      const value = schema.secret ? (snap.configured ? PAYMENT_SECRET_MASK : '') : snap.value;
      const p = this.paymentJsonPath(schema);
      if (p.section === 'general') general[p.field] = value;
      else (channels[p.channel!] ??= {})[p.field] = value;
    }
    this.adminService.audit(admin.id, 'payment:config-json-export', 'payment', {
      app_code: PAYMENT_APP_CODE,
      version: PAYMENT_JSON_VERSION,
    });
    return {
      ok: true,
      data: { version: PAYMENT_JSON_VERSION, app_code: PAYMENT_APP_CODE, channels, general },
    };
  }

  /**
   * 导入白名单校验（后端再校验，不信任前端）：
   * 顶层只认 version/app_code/channels/general；渠道与字段只认 payment.* schema，
   * 未知键全部收集后明示拒绝；类型经 DynamicConfigService.parseValue 规范化；
   * 密钥掩码/空串 → keep（保留原密钥），非掩码 → update（值只留后端内部）。
   */
  private parsePaymentConfigJson(data: unknown): PaymentJsonEntry[] {
    if (!isPlainObject(data)) throw new BadRequestException('导入内容必须是 JSON 对象');
    const unknown: string[] = [];
    for (const k of Object.keys(data)) {
      if (!['version', 'app_code', 'channels', 'general'].includes(k)) unknown.push(k);
    }
    if (data.version !== PAYMENT_JSON_VERSION) {
      throw new BadRequestException(`version 必须是 ${PAYMENT_JSON_VERSION}，收到：${JSON.stringify(data.version ?? null)}`);
    }
    if (data.app_code !== PAYMENT_APP_CODE) {
      throw new BadRequestException(`app_code 必须是 ${PAYMENT_APP_CODE}，收到：${JSON.stringify(data.app_code ?? null)}（疑似其他项目的配置文件，已拒绝）`);
    }
    if (data.channels !== undefined && !isPlainObject(data.channels)) {
      throw new BadRequestException('channels 必须是对象');
    }
    if (data.general !== undefined && !isPlainObject(data.general)) {
      throw new BadRequestException('general 必须是对象');
    }

    const byPath = new Map<string, ConfigSchemaItem>();
    for (const schema of this.paymentSchemas()) {
      const p = this.paymentJsonPath(schema);
      byPath.set(p.section === 'general' ? `general.${p.field}` : `channels.${p.channel}.${p.field}`, schema);
    }

    const entries: PaymentJsonEntry[] = [];
    const collect = (sectionObj: Record<string, unknown>, prefix: string) => {
      for (const [field, raw] of Object.entries(sectionObj)) {
        const path = `${prefix}.${field}`;
        const schema = byPath.get(path);
        if (!schema) {
          unknown.push(path);
          continue;
        }
        const snap = this.config.snapshot(schema.key);
        if (schema.secret) {
          if (isMaskedSecret(raw)) {
            entries.push({
              key: schema.key, label: schema.label, secret: true, action: 'keep',
              current: snap.configured ? '已配置（掩码）' : '未配置', next: '保留原密钥',
            });
          } else {
            if (typeof raw !== 'string') throw new BadRequestException(`${path}（${schema.label}）必须是字符串`);
            entries.push({
              key: schema.key, label: schema.label, secret: true, action: 'update',
              current: snap.configured ? '已配置（掩码）' : '未配置', next: '将更新密钥',
              value: this.config.parseValue(schema.key, raw),
            });
          }
        } else {
          const parsed = this.config.parseValue(schema.key, raw);
          entries.push({
            key: schema.key, label: schema.label, secret: false,
            action: parsed === snap.value ? 'unchanged' : 'update',
            current: snap.value, next: parsed, value: parsed,
          });
        }
      }
    };

    const channels = (data.channels ?? {}) as Record<string, unknown>;
    for (const [channel, obj] of Object.entries(channels)) {
      if (!['wechat', 'alipay'].includes(channel)) {
        unknown.push(`channels.${channel}`);
        continue;
      }
      if (!isPlainObject(obj)) throw new BadRequestException(`channels.${channel} 必须是对象`);
      collect(obj, `channels.${channel}`);
    }
    if (isPlainObject(data.general)) collect(data.general, 'general');

    if (unknown.length) {
      throw new BadRequestException(`存在未知键，已拒绝导入：${unknown.join('、')}`);
    }
    if (!entries.length) throw new BadRequestException('导入内容没有任何支付配置项');
    return entries;
  }

  private paymentJsonSummary(entries: PaymentJsonEntry[]) {
    return {
      update: entries.filter((e) => e.action === 'update').length,
      keep: entries.filter((e) => e.action === 'keep').length,
      unchanged: entries.filter((e) => e.action === 'unchanged').length,
    };
  }

  /** 导入预览 diff：密钥只显示将更新/保留，绝不回值 */
  @RequirePermission('config:write')
  @Post('payment/config-json/preview')
  previewPaymentConfigJson(@Body() body: { data?: unknown }) {
    const entries = this.parsePaymentConfigJson(body?.data);
    return {
      ok: true,
      summary: this.paymentJsonSummary(entries),
      entries: entries.map(({ value: _value, ...rest }) => rest),
    };
  }

  /** 确认导入：全量校验通过后逐项走配置中心 set（加密/脱敏/版本/热生效），审计只记键与动作 */
  @RequirePermission('config:write')
  @Post('payment/config-json/import')
  importPaymentConfigJson(@Req() req: any, @Body() body: { data?: unknown; reason?: string }) {
    const reason = String(body?.reason ?? '').trim();
    if (!reason) throw new BadRequestException('导入原因必填（将记入审计）');
    const admin = req.admin as AdminInfo;
    const entries = this.parsePaymentConfigJson(body?.data);
    const applied: string[] = [];
    for (const e of entries) {
      if (e.action !== 'update') continue;
      this.config.set(e.key, e.value, admin.username, reason);
      applied.push(e.key);
    }
    const summary = this.paymentJsonSummary(entries);
    this.adminService.audit(admin.id, 'payment:config-json-import', 'payment', {
      reason,
      applied,
      kept_secrets: entries.filter((e) => e.action === 'keep').map((e) => e.key),
      unchanged: entries.filter((e) => e.action === 'unchanged').map((e) => e.key),
      summary,
    });
    return { ok: true, applied, summary };
  }
}
