import { BadRequestException, Body, Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { AdminGuard, RequirePermission } from '../admin/admin.guard';
import { AdminService, type AdminInfo } from '../admin/admin.service';
import { ConfigService } from '../system/config.service';
import { FingerprintService, type FingerprintVendor } from './fingerprint.service';

/**
 * 指纹浏览器「平台配置」后台接口（边界项 4 拆分，独立新文件）。
 *
 * 拆分边界：
 * - 引擎与平台配置归后台：三家本地 API 地址 + MoreLogin 凭据的查看/修改/
 *   连通性探测，只走本控制器（AdminGuard + plugins:read/write，与插件
 *   中心页同权限面），写操作必填 reason 并记审计，密钥只回掩码。
 * - 用户发布账号绑定留前台：publish_accounts 的绑定/解绑、环境列表与
 *   启停仍走 PublishController 的 /workspaces/:id/publish/*，本批不动。
 *
 * 配置存储不另起炉灶：仍写旧 ConfigService 的 publish 组
 * （system_settings 表，FingerprintService 每次现读，改完即时生效）。
 * 此前该组也能在后台「系统运维」里改（system:write）；本控制器是插件
 * 中心的专用入口，同一份存储、不会分叉。是否收掉系统运维里的 publish
 * 组由协调者决定（见 CHANGES.md）。
 *
 * 注册：PublishModule controllers 加本类（FingerprintService 同模块、
 * ConfigService/AdminService 均为 @Global，无需改 exports）。
 */

const VENDORS: Array<{ vendor: FingerprintVendor; label: string; baseKey: string }> = [
  { vendor: 'adspower', label: 'AdsPower', baseKey: 'ADSPOWER_API_BASE' },
  { vendor: 'bitbrowser', label: '比特浏览器', baseKey: 'BITBROWSER_API_BASE' },
  { vendor: 'morelogin', label: 'MoreLogin', baseKey: 'MORELOGIN_API_BASE' },
];

/** 平台配置白名单：只允许改这 5 项，防借道改其它系统配置 */
const ALLOWED_KEYS = new Set([
  'ADSPOWER_API_BASE',
  'BITBROWSER_API_BASE',
  'MORELOGIN_API_BASE',
  'MORELOGIN_API_ID',
  'MORELOGIN_API_KEY',
]);

@Controller('admin/fingerprint')
@UseGuards(AdminGuard)
export class AdminFingerprintController {
  constructor(
    private readonly adminSvc: AdminService,
    private readonly config: ConfigService,
    private readonly fingerprint: FingerprintService,
  ) {}

  private admin(req: any): AdminInfo {
    return req.admin as AdminInfo;
  }

  private requireReason(body: any): string {
    const reason = String(body?.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写操作原因（将记入审计日志）');
    return reason;
  }

  @RequirePermission('plugins:read')
  @Get()
  overview() {
    const publishGroup = this.config.effective().groups.find((g: any) => g.key === 'publish');
    const items = (publishGroup?.items ?? []).filter((i: any) => ALLOWED_KEYS.has(i.key));
    return {
      vendors: VENDORS.map((v) => ({
        vendor: v.vendor,
        label: v.label,
        base_url: this.fingerprint.baseUrl(v.vendor),
        base_key: v.baseKey,
      })),
      // ConfigService.present 已对 secret 项掩码，这里原样透传，绝不回明文
      config_items: items,
      note: '用户发布账号绑定与环境启停在前台发布页，本页只管引擎与平台配置。',
    };
  }

  @RequirePermission('plugins:write')
  @Post('config')
  saveConfig(@Req() req: any, @Body() body: any) {
    const reason = this.requireReason(body);
    const rawPatch: Record<string, unknown> = { ...(body?.patch ?? {}) };
    const patch: Record<string, string> = {};
    const rejected: string[] = [];
    const skippedMasked: string[] = [];
    for (const [key, value] of Object.entries(rawPatch)) {
      if (!ALLOWED_KEYS.has(key)) {
        rejected.push(key);
        continue;
      }
      const v = String(value ?? '');
      // 掩码占位（****1234）不是真值：回传掩码直接跳过，防覆盖密钥（同 AdminOps 约定）
      if (key === 'MORELOGIN_API_KEY' && /^\*{4,}/.test(v)) {
        skippedMasked.push(key);
        continue;
      }
      if (key.endsWith('_API_BASE') && v.trim()) {
        let u: URL;
        try {
          u = new URL(v.trim());
        } catch {
          throw new BadRequestException(`${key} 不是合法地址`);
        }
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          throw new BadRequestException(`${key} 只允许 http/https 地址`);
        }
      }
      patch[key] = v;
    }
    if (rejected.length) {
      throw new BadRequestException(`不允许修改的配置项：${rejected.join(', ')}`);
    }
    const result = this.config.setMany(patch);
    this.adminSvc.audit(this.admin(req).id, 'fingerprint:config_save', Object.keys(patch).join(','), {
      reason,
      skipped_masked: skippedMasked,
    });
    return { ...result, skipped_masked: skippedMasked, overview: this.overview() };
  }

  /**
   * 连通性探测：调对应厂商本地 API 读环境列表，只回 ok/数量/运行数，
   * 不回环境名、IP、备注等用户侧信息（那些留在前台发布页）。
   */
  @RequirePermission('plugins:read')
  @Post(':vendor/probe')
  async probe(@Req() req: any, @Param('vendor') vendor: string) {
    const result = await this.fingerprint.profiles(vendor);
    this.adminSvc.audit(this.admin(req).id, 'fingerprint:probe', result.vendor, {
      ok: result.ok,
      profiles: result.profiles.length,
    });
    return {
      vendor: result.vendor,
      ok: result.ok,
      base_url: result.base_url,
      message: result.message,
      profile_count: result.profiles.length,
      running_count: result.profiles.filter((p) => p.running).length,
    };
  }
}
