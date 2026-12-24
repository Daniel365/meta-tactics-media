import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';

const now = () => new Date().toISOString();
export const ADMIN_COOKIE = 'admin_sid';

/**
 * 旧版种子默认密码（仅用于识别「仍是种子默认密码、尚未初始化」的存量库）。
 * 新部署不再种子默认密码账号：无管理员时走本机 /setup 引导创建首个超管，
 * 或用 ADMIN_INITIAL_PASSWORD 环境变量种子。切勿把此值当作可用凭据宣传。
 */
const SEED_DEFAULT_PASSWORD = 'admin123456';

export type AdminSetupReason = 'no_admin' | 'seed_default_password' | 'initialized';

export interface AdminSetupStatus {
  initialized: boolean;
  needs_setup: boolean;
  reason: AdminSetupReason;
  /** setup 永远只对本机开放，前端据此提示「请在本机浏览器打开」 */
  local_only: true;
}

/** scrypt 密码摘要：salt:hash(64B)，与 api/auth/auth.service.ts 同格式 */
function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored?: string | null): boolean {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hex] = stored.split(':');
  const a = scryptSync(password, salt, 64);
  const b = Buffer.from(hex, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

const ADMIN_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 邮箱归一化：trim + 小写；空返回 null；格式非法抛 400。required 时空也抛。 */
export function normalizeAdminEmail(value: unknown, required = false): string | null {
  const email = String(value ?? '').trim().toLowerCase();
  if (!email) {
    if (required) throw new BadRequestException('管理员邮箱必填');
    return null;
  }
  if (email.length > 254 || !ADMIN_EMAIL_RE.test(email)) {
    throw new BadRequestException('邮箱格式不正确');
  }
  return email;
}

export interface AdminInfo {
  id: string;
  username: string;
  /** 登录邮箱（可空：存量账号未绑定时为 null；绑定后可与用户名二选一登录） */
  email: string | null;
  role_code: string;
  status: string;
  must_change_password: boolean;
  /** 绑定的用户端账号 id（插件中心在后台内以该用户身份操作；模型 owner 仍是该用户） */
  linked_user_id: string | null;
  last_login_at: string | null;
  created_at: string | null;
}

interface AdminRow extends Omit<AdminInfo, 'must_change_password'> {
  password_hash: string;
  must_change_password: number;
}

function presentAdmin(row: AdminRow): AdminInfo {
  return {
    id: row.id,
    username: row.username,
    email: row.email ?? null,
    role_code: row.role_code,
    status: row.status,
    must_change_password: row.must_change_password === 1,
    linked_user_id: (row as any).linked_user_id ?? null,
    last_login_at: row.last_login_at ?? null,
    created_at: row.created_at ?? null,
  };
}

/* ------------------------------ 种子数据 ------------------------------ */

const SEED_ROLES = [
  { code: 'super_admin', name: '超级管理员', description: '全部权限（通配 *）' },
  { code: 'operator', name: '运营', description: '日常运营：除退款、用户调账、佣金结算、权益发布、技能写操作、系统用户管理外全部' },
  { code: 'finance', name: '财务', description: '概览/订单/流水/分佣/支付与配置/审计只读 + 退款与佣金结算' },
];

/**
 * 菜单种子三层：
 * - 页面菜单 type=menu、visible=1、带 path，permission 为该页只读权限点
 *   （授权菜单即授予只读权限，前端按 menus 渲染侧栏）；
 * - 权限点 type=permission、visible=0，写操作等细粒度权限；
 * - 旧目录 type=directory 保留行兼容存量授权，但 visible=0 不再进侧栏
 *   （页面菜单已是扁平一级结构，目录只作权限点归类）。
 * permissionsFor 从已授权行的 permission 汇总，菜单行与权限点行一视同仁。
 */
const SEED_MENUS = [
  // ---- 页面菜单（visible=1） ----
  { id: 'menu_dashboard', parent_id: null, type: 'menu', name: '概览', path: '/', permission: 'dashboard:read', sort_order: 1, visible: 1 },
  { id: 'menu_users', parent_id: null, type: 'menu', name: '用户管理', path: '/users', permission: 'users:read', sort_order: 2, visible: 1 },
  { id: 'menu_products', parent_id: null, type: 'menu', name: '商品套餐', path: '/products', permission: 'products:read', sort_order: 3, visible: 1 },
  { id: 'menu_benefits', parent_id: null, type: 'menu', name: '会员权益', path: '/benefits', permission: 'benefits:read', sort_order: 4, visible: 1 },
  { id: 'menu_feature_prices', parent_id: null, type: 'menu', name: '扣分表', path: '/feature-prices', permission: 'prices:read', sort_order: 5, visible: 1 },
  { id: 'menu_orders', parent_id: null, type: 'menu', name: '订单', path: '/orders', permission: 'orders:read', sort_order: 6, visible: 1 },
  { id: 'menu_ledger', parent_id: null, type: 'menu', name: '积分流水', path: '/ledger', permission: 'ledger:read', sort_order: 7, visible: 1 },
  { id: 'menu_referral', parent_id: null, type: 'menu', name: '邀请分佣', path: '/referral', permission: 'referral:read', sort_order: 8, visible: 1 },
  { id: 'menu_payment', parent_id: null, type: 'menu', name: '支付配置', path: '/payment', permission: 'config:read', sort_order: 9, visible: 1 },
  { id: 'menu_configs', parent_id: null, type: 'menu', name: '配置中心', path: '/configs', permission: 'config:read', sort_order: 10, visible: 1 },
  { id: 'menu_coupons', parent_id: null, type: 'menu', name: '兑换码', path: '/coupons', permission: 'coupons:read', sort_order: 11, visible: 1 },
  { id: 'menu_announcements', parent_id: null, type: 'menu', name: '公告', path: '/announcements', permission: 'announcements:read', sort_order: 12, visible: 1 },
  { id: 'menu_audit', parent_id: null, type: 'menu', name: '审计日志', path: '/audit', permission: 'audit:read', sort_order: 13, visible: 1 },
  { id: 'menu_gateway_assets', parent_id: null, type: 'menu', name: '网关监控', path: '/gateway-assets', permission: 'gateway:read', sort_order: 14, visible: 1 },
  { id: 'menu_user_assets', parent_id: null, type: 'menu', name: '用户资产', path: '/user-assets', permission: 'assets:read', sort_order: 15, visible: 1 },
  { id: 'menu_model_center', parent_id: null, type: 'menu', name: '模型中心', path: '/model-center', permission: 'models:read', sort_order: 16, visible: 1 },
  { id: 'menu_skill_center', parent_id: null, type: 'menu', name: '技能中心', path: '/skill-center', permission: 'skills:read', sort_order: 17, visible: 1 },
  { id: 'menu_system_ops', parent_id: null, type: 'menu', name: '系统运维', path: '/system-ops', permission: 'system:read', sort_order: 18, visible: 1 },
  { id: 'menu_task_center', parent_id: null, type: 'menu', name: '任务中心', path: '/task-center', permission: 'tasks:read', sort_order: 20, visible: 1 },
  { id: 'menu_voice_center', parent_id: null, type: 'menu', name: '音色中心', path: '/voice-center', permission: 'voices:read', sort_order: 21, visible: 1 },
  { id: 'menu_compliance', parent_id: null, type: 'menu', name: '合规规则库', path: '/compliance', permission: 'compliance:read', sort_order: 22, visible: 1 },
  { id: 'menu_help_content', parent_id: null, type: 'menu', name: '帮助手册', path: '/help-content', permission: 'help:read', sort_order: 23, visible: 1 },
  { id: 'menu_storage', parent_id: null, type: 'menu', name: '存储治理', path: '/storage', permission: 'storage:read', sort_order: 24, visible: 1 },
  { id: 'menu_system_users', parent_id: null, type: 'menu', name: '系统用户', path: '/system-users', permission: 'system-users:read', sort_order: 25, visible: 1 },
  { id: 'menu_risk_alerts', parent_id: null, type: 'menu', name: '风控告警', path: '/risk-alerts', permission: 'risk:read', sort_order: 26, visible: 1 },
  { id: 'menu_digital_human_center', parent_id: null, type: 'menu', name: '数字人中心', path: '/digital-human-center', permission: 'gateway:read', sort_order: 27, visible: 1 },
  // 管理端插件（surface=admin）：管理员自己装的管理插件，不是用户插件管控（用户插件中心在 3100）
  { id: 'menu_admin_plugins', parent_id: null, type: 'menu', name: '管理插件', path: '/plugins', permission: 'admin-plugins:read', sort_order: 28, visible: 1 },
  // 插件中心：后台内绑定本人用户账号直接使用（模型 owner 仍是该用户）+ 只读聚合；不管控其他用户插件
  { id: 'menu_plugin_center_entry', parent_id: null, type: 'menu', name: '插件中心', path: '/plugin-center', permission: 'models:read', sort_order: 29, visible: 1 },
  // ---- 旧目录（保留兼容，visible=0） ----
  { id: 'dir_system', parent_id: null, type: 'directory', name: '系统管理', path: null, permission: null, sort_order: 110, visible: 0 },
  { id: 'dir_orders', parent_id: null, type: 'directory', name: '订单管理', path: null, permission: null, sort_order: 120, visible: 0 },
  { id: 'dir_users', parent_id: null, type: 'directory', name: '用户管理', path: null, permission: null, sort_order: 130, visible: 0 },
  { id: 'dir_referral', parent_id: null, type: 'directory', name: '推广分佣', path: null, permission: null, sort_order: 140, visible: 0 },
  // ---- 权限点（visible=0） ----
  { id: 'perm_config_read', parent_id: 'dir_system', type: 'permission', name: '配置查看', path: null, permission: 'config:read', sort_order: 211, visible: 0 },
  { id: 'perm_config_write', parent_id: 'dir_system', type: 'permission', name: '配置修改', path: null, permission: 'config:write', sort_order: 212, visible: 0 },
  { id: 'perm_system_read', parent_id: 'dir_system', type: 'permission', name: '系统查看', path: null, permission: 'system:read', sort_order: 213, visible: 0 },
  { id: 'perm_system_write', parent_id: 'dir_system', type: 'permission', name: '系统修改', path: null, permission: 'system:write', sort_order: 214, visible: 0 },
  { id: 'perm_orders_read', parent_id: 'dir_orders', type: 'permission', name: '订单查看', path: null, permission: 'orders:read', sort_order: 221, visible: 0 },
  { id: 'perm_orders_write', parent_id: 'dir_orders', type: 'permission', name: '订单处理', path: null, permission: 'orders:write', sort_order: 222, visible: 0 },
  { id: 'perm_orders_refund', parent_id: 'dir_orders', type: 'permission', name: '订单退款', path: null, permission: 'orders:refund', sort_order: 223, visible: 0 },
  { id: 'perm_users_read', parent_id: 'dir_users', type: 'permission', name: '用户查看', path: null, permission: 'users:read', sort_order: 231, visible: 0 },
  { id: 'perm_users_adjust', parent_id: 'dir_users', type: 'permission', name: '用户调账', path: null, permission: 'users:adjust', sort_order: 232, visible: 0 },
  { id: 'perm_users_write', parent_id: 'dir_users', type: 'permission', name: '用户维护', path: null, permission: 'users:write', sort_order: 233, visible: 0 },
  { id: 'perm_referral_read', parent_id: 'dir_referral', type: 'permission', name: '分佣查看', path: null, permission: 'referral:read', sort_order: 241, visible: 0 },
  { id: 'perm_referral_write', parent_id: 'dir_referral', type: 'permission', name: '分佣维护', path: null, permission: 'referral:write', sort_order: 242, visible: 0 },
  { id: 'perm_referral_settle', parent_id: 'dir_referral', type: 'permission', name: '佣金结算', path: null, permission: 'referral:settle', sort_order: 243, visible: 0 },
  { id: 'perm_products_write', parent_id: 'dir_system', type: 'permission', name: '商品维护', path: null, permission: 'products:write', sort_order: 251, visible: 0 },
  { id: 'perm_benefits_write', parent_id: 'dir_system', type: 'permission', name: '权益维护', path: null, permission: 'benefits:write', sort_order: 252, visible: 0 },
  { id: 'perm_benefits_publish', parent_id: 'dir_system', type: 'permission', name: '权益发布', path: null, permission: 'benefits:publish', sort_order: 253, visible: 0 },
  { id: 'perm_prices_write', parent_id: 'dir_system', type: 'permission', name: '扣分表维护', path: null, permission: 'prices:write', sort_order: 254, visible: 0 },
  { id: 'perm_coupons_write', parent_id: 'dir_system', type: 'permission', name: '兑换码维护', path: null, permission: 'coupons:write', sort_order: 255, visible: 0 },
  { id: 'perm_announcements_write', parent_id: 'dir_system', type: 'permission', name: '公告维护', path: null, permission: 'announcements:write', sort_order: 256, visible: 0 },
  { id: 'perm_gateway_write', parent_id: 'dir_system', type: 'permission', name: '网关资产维护', path: null, permission: 'gateway:write', sort_order: 257, visible: 0 },
  { id: 'perm_assets_review', parent_id: 'dir_users', type: 'permission', name: '用户资产审核', path: null, permission: 'assets:review', sort_order: 258, visible: 0 },
  { id: 'perm_models_read', parent_id: 'dir_system', type: 'permission', name: '模型查看', path: null, permission: 'models:read', sort_order: 261, visible: 0 },
  { id: 'perm_models_write', parent_id: 'dir_system', type: 'permission', name: '模型维护', path: null, permission: 'models:write', sort_order: 262, visible: 0 },
  { id: 'perm_skills_read', parent_id: 'dir_system', type: 'permission', name: '技能查看', path: null, permission: 'skills:read', sort_order: 263, visible: 0 },
  { id: 'perm_skills_write', parent_id: 'dir_system', type: 'permission', name: '技能维护', path: null, permission: 'skills:write', sort_order: 264, visible: 0 },
  { id: 'perm_tasks_read', parent_id: 'dir_system', type: 'permission', name: '任务查看', path: null, permission: 'tasks:read', sort_order: 267, visible: 0 },
  { id: 'perm_tasks_write', parent_id: 'dir_system', type: 'permission', name: '任务处理', path: null, permission: 'tasks:write', sort_order: 268, visible: 0 },
  { id: 'perm_voices_read', parent_id: 'dir_system', type: 'permission', name: '音色查看', path: null, permission: 'voices:read', sort_order: 269, visible: 0 },
  { id: 'perm_voices_write', parent_id: 'dir_system', type: 'permission', name: '音色维护', path: null, permission: 'voices:write', sort_order: 270, visible: 0 },
  { id: 'perm_compliance_read', parent_id: 'dir_system', type: 'permission', name: '合规规则查看', path: null, permission: 'compliance:read', sort_order: 271, visible: 0 },
  { id: 'perm_compliance_write', parent_id: 'dir_system', type: 'permission', name: '合规规则维护', path: null, permission: 'compliance:write', sort_order: 272, visible: 0 },
  { id: 'perm_help_read', parent_id: 'dir_system', type: 'permission', name: '帮助内容查看', path: null, permission: 'help:read', sort_order: 273, visible: 0 },
  { id: 'perm_help_write', parent_id: 'dir_system', type: 'permission', name: '帮助内容维护', path: null, permission: 'help:write', sort_order: 274, visible: 0 },
  { id: 'perm_storage_read', parent_id: 'dir_system', type: 'permission', name: '存储查看', path: null, permission: 'storage:read', sort_order: 275, visible: 0 },
  { id: 'perm_storage_write', parent_id: 'dir_system', type: 'permission', name: '存储治理', path: null, permission: 'storage:write', sort_order: 276, visible: 0 },
  { id: 'perm_system_users_read', parent_id: 'dir_system', type: 'permission', name: '系统用户查看', path: null, permission: 'system-users:read', sort_order: 277, visible: 0 },
  { id: 'perm_system_users_write', parent_id: 'dir_system', type: 'permission', name: '系统用户维护', path: null, permission: 'system-users:write', sort_order: 278, visible: 0 },
  { id: 'perm_risk_read', parent_id: 'dir_users', type: 'permission', name: '风控告警查看', path: null, permission: 'risk:read', sort_order: 279, visible: 0 },
  { id: 'perm_risk_write', parent_id: 'dir_users', type: 'permission', name: '风控处罚处理', path: null, permission: 'risk:write', sort_order: 280, visible: 0 },
  { id: 'perm_risk_ban', parent_id: 'dir_users', type: 'permission', name: '风控封禁账号', path: null, permission: 'risk:ban', sort_order: 281, visible: 0 },
  { id: 'perm_admin_plugins_read', parent_id: 'dir_system', type: 'permission', name: '管理插件查看', path: null, permission: 'admin-plugins:read', sort_order: 282, visible: 0 },
  { id: 'perm_admin_plugins_write', parent_id: 'dir_system', type: 'permission', name: '管理插件安装与运行', path: null, permission: 'admin-plugins:write', sort_order: 283, visible: 0 },
];

/**
 * 各角色默认授权的菜单 id：
 * - super_admin 全给（另有通配 *）；
 * - operator 除退款 / 用户调账 / 佣金结算 / 权益发布 / 技能写 / 系统用户外全给（含 users:write）；
 * - finance 只给概览/订单/流水/分佣/支付/配置/审计只读 + 退款、结算。
 */
function seedRoleMenus(): Record<string, string[]> {
  const all = SEED_MENUS.map((m) => m.id);
  const operatorDenied = new Set([
    'perm_orders_refund',
    'perm_users_adjust',
    'perm_referral_settle',
    'perm_benefits_publish',
    // 技能可注入指令：写权限只给超管，运营只读（插件归用户端生态，管理端不管）
    'perm_skills_write',
    // 系统用户（后台账号）只给超管：运营不可见不可管；users:write 给运营
    'menu_system_users',
    'perm_system_users_read',
    'perm_system_users_write',
    // 风控封禁账号只给超管：运营可看告警、限流/IP 禁止/忽略，不可封禁
    'perm_risk_ban',
    // 管理插件安装/运行/提议确认只给超管：运营可看列表与结果
    'perm_admin_plugins_write',
  ]);
  return {
    super_admin: all,
    operator: all.filter((id) => !operatorDenied.has(id)),
    finance: [
      'menu_dashboard', 'menu_orders', 'menu_ledger', 'menu_referral',
      'menu_payment', 'menu_configs', 'menu_audit',
      'dir_system', 'dir_orders', 'dir_referral',
      'perm_config_read',
      'perm_orders_read', 'perm_orders_refund',
      'perm_referral_read', 'perm_referral_settle',
    ],
  };
}

/**
 * 管理员体系骨架：账号 / 角色 / 菜单权限点 / 会话 / 审计。
 * 与 C 端用户（users 表）完全分离，cookie 用 admin_sid，与 C 端 sid 互不干扰。
 * 惰性建表 + 种子，模式与 DynamicConfigService / 旧 ConfigService 一致。
 */
@Injectable()
export class AdminService implements OnModuleInit {
  private readonly logger = new Logger(AdminService.name);
  private tableReady = false;
  private seeded = false;

  constructor(
    private readonly db: StorageService,
    @Optional() private readonly config?: DynamicConfigService,
  ) {}

  onModuleInit() {
    if (!this.dbReady) {
      this.logger.warn('StorageService 尚未就绪，admin_* 表延后到首次访问时创建');
      return;
    }
    try {
      this.ensureReady();
    } catch (e) {
      this.logger.warn(`admin_* 初始化失败: ${(e as Error).message}`);
    }
  }

  private get dbReady() {
    try {
      return !!this.db?.db;
    } catch {
      return false;
    }
  }

  /** 惰性建表 + 种子（幂等）：钩子顺序不可控时第一次访问补齐 */
  private ensureReady() {
    if (!this.dbReady) return;
    if (!this.tableReady) {
      this.db.db.exec(`
        CREATE TABLE IF NOT EXISTS admin_users (
          id                   TEXT PRIMARY KEY,
          username             TEXT UNIQUE,
          email                TEXT,
          password_hash        TEXT,
          role_code            TEXT,
          status               TEXT DEFAULT 'active',
          must_change_password INTEGER DEFAULT 0,
          last_login_at        TEXT,
          created_at           TEXT
        );
        CREATE TABLE IF NOT EXISTS admin_roles (
          code        TEXT PRIMARY KEY,
          name        TEXT,
          description TEXT
        );
        CREATE TABLE IF NOT EXISTS admin_menus (
          id         TEXT PRIMARY KEY,
          parent_id  TEXT,
          type       TEXT,
          name       TEXT,
          path       TEXT,
          permission TEXT,
          sort_order INTEGER DEFAULT 0,
          visible    INTEGER DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS admin_role_menus (
          role_code TEXT,
          menu_id   TEXT,
          PRIMARY KEY (role_code, menu_id)
        );
        CREATE TABLE IF NOT EXISTS admin_sessions (
          sid        TEXT PRIMARY KEY,
          admin_id   TEXT,
          created_at TEXT,
          expires_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin ON admin_sessions(admin_id);
        CREATE TABLE IF NOT EXISTS admin_audit_logs (
          id         TEXT PRIMARY KEY,
          admin_id   TEXT,
          action     TEXT,
          target     TEXT,
          detail     TEXT,
          created_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created ON admin_audit_logs(created_at);
      `);
      // 存量库迁移：admin_users 补 email 列（登录邮箱），幂等
      const cols = this.db.all<{ name: string }>('PRAGMA table_info(admin_users)');
      if (!cols.some((c) => c.name === 'email')) {
        this.db.db.exec('ALTER TABLE admin_users ADD COLUMN email TEXT');
      }
      // 存量库迁移：admin_users 补 linked_user_id（后台插件中心绑定的用户端账号），幂等
      if (!cols.some((c) => c.name === 'linked_user_id')) {
        this.db.db.exec('ALTER TABLE admin_users ADD COLUMN linked_user_id TEXT');
      }
      // 未删除账号邮箱唯一（大小写不敏感）；已删除行不占位，可复用邮箱重建
      this.db.db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_users_email
         ON admin_users(email COLLATE NOCASE)
         WHERE email IS NOT NULL AND email != '' AND COALESCE(status,'active') != 'deleted'`,
      );
      this.tableReady = true;
    }
    if (!this.seeded) {
      this.seed();
      this.seeded = true;
    }
  }

  private seed() {
    this.db.tx(() => {
      for (const role of SEED_ROLES) {
        this.db.run(
          'INSERT OR IGNORE INTO admin_roles (code,name,description) VALUES (?,?,?)',
          role.code, role.name, role.description,
        );
      }
      // 菜单 upsert：已种库升级时同步 name/path/visible/permission 等种子字段，
      // 新增菜单直接插入。先记下已存在的 id，供下面判断哪些是本批新菜单。
      const existingMenuIds = new Set(
        this.db.all<{ id: string }>('SELECT id FROM admin_menus').map((r) => r.id),
      );
      for (const menu of SEED_MENUS) {
        this.db.run(
          `INSERT INTO admin_menus (id,parent_id,type,name,path,permission,sort_order,visible)
           VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET
             parent_id=excluded.parent_id, type=excluded.type, name=excluded.name,
             path=excluded.path, permission=excluded.permission,
             sort_order=excluded.sort_order, visible=excluded.visible`,
          menu.id, menu.parent_id, menu.type, menu.name, menu.path, menu.permission, menu.sort_order, menu.visible,
        );
      }
      // 退役菜单清理（2026-12-23 定版）：插件中心回用户端，管理端不管插件。
      // 只删菜单/权限点行与角色授权，插件数据（plugins 表/config）原样保留兼容。
      // 存量库菜单改名同步（种子只插入缺失行）
      this.db.run("UPDATE admin_menus SET name='管理插件' WHERE id='menu_admin_plugins'");
      for (const retiredId of ['menu_plugin_center', 'perm_plugins_read', 'perm_plugins_write']) {
        this.db.run('DELETE FROM admin_role_menus WHERE menu_id = ?', retiredId);
        this.db.run('DELETE FROM admin_menus WHERE id = ?', retiredId);
      }
      // 角色授权「缺失才补」且只补本批新菜单：INSERT OR IGNORE 给已有角色
      // 补上新菜单/新权限点的默认授权，但存量菜单的授权一律不动——管理员
      // 后续在后台撤销/调整的授权重启后不会被种子加回来。取舍：若某新菜单
      // 已被手工插入但未授权，种子不会再补，需后台手工勾选；授权表全空
      // （全新库）时则全量种默认授权。
      const grantCount = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM admin_role_menus')?.n ?? 0;
      const newMenuIds = new Set(
        SEED_MENUS.map((m) => m.id).filter((id) => !existingMenuIds.has(id)),
      );
      for (const [roleCode, menuIds] of Object.entries(seedRoleMenus())) {
        for (const menuId of menuIds) {
          if (grantCount > 0 && !newMenuIds.has(menuId)) continue;
          this.db.run(
            'INSERT OR IGNORE INTO admin_role_menus (role_code,menu_id) VALUES (?,?)',
            roleCode, menuId,
          );
        }
      }
      // 无任何管理员时：仅当显式配置 ADMIN_INITIAL_PASSWORD 才种子初始超管；
      // 否则不创建默认密码账号（避免公开默认凭据被远程抢先登录），
      // 等待本机打开后台 /setup 引导创建首个超管（见 setupStatus/initializeAdmin）。
      // 存量库若仍是旧版种子 admin + 默认密码 + must_change_password=1，
      // setupStatus 会判定为未初始化，可在本机 setup 中直接替换账号/密码；
      // 若直接用种子密码登录，则仍走既有强制改密流程。
      const adminCount = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM admin_users')?.n ?? 0;
      if (adminCount === 0) {
        const initial = process.env.ADMIN_INITIAL_PASSWORD;
        if (initial) {
          this.db.run(
            `INSERT INTO admin_users (id,username,email,password_hash,role_code,status,must_change_password,last_login_at,created_at)
             VALUES (?,?,?,?,?,?,?,?,?)`,
            randomUUID(), 'admin', normalizeAdminEmail(process.env.ADMIN_INITIAL_EMAIL), hashPassword(initial), 'super_admin', 'active',
            0, null, now(),
          );
          this.logger.log('已种子初始管理员 admin（密码取自 ADMIN_INITIAL_PASSWORD）');
        } else {
          this.logger.warn(
            '尚无管理员账号：请在本机浏览器打开后台（3102）完成 /setup 初始化引导，或运行 scripts/init-admin.mjs；setup 仅限本机访问',
          );
        }
      }
    });
  }

  /* --------------------------- 初始化引导 --------------------------- */

  /** setup POST 限频记录（进程内）：ip -> 近期尝试时间戳 */
  private setupAttempts = new Map<string, number[]>();
  /** setup 状态缓存：签名含密码摘要，账号/密码一变即失效，避免每次探测都跑 scrypt */
  private setupCache: { sig: string; reason: AdminSetupReason; seedAdminId: string | null } | null = null;

  /**
   * 未初始化判定（唯一口径）：
   * - no_admin：无任何未删除管理员（新部署未种子默认密码，或管理员全被软删后的本机恢复）；
   * - seed_default_password：仅有 1 个管理员，且是旧版种子 admin（super_admin、active、
   *   must_change_password=1、密码仍为种子默认密码）——尚未被任何人认领；
   * - initialized：其余一切情况（含 ADMIN_INITIAL_PASSWORD 种子、已改密、已有多个管理员、
   *   种子账号被停用）。已初始化后 setup 永久锁定，重复初始化一律 409。
   */
  private setupState(): { reason: AdminSetupReason; seedAdminId: string | null } {
    this.ensureReady();
    const rows = this.db.all<AdminRow>(
      "SELECT * FROM admin_users WHERE COALESCE(status,'active') != 'deleted' ORDER BY created_at, id",
    );
    if (rows.length === 0) return { reason: 'no_admin', seedAdminId: null };
    if (rows.length > 1) return { reason: 'initialized', seedAdminId: null };
    const only = rows[0];
    const sig = [only.id, only.username, only.role_code, only.status, only.must_change_password, only.password_hash].join('|');
    if (this.setupCache?.sig === sig) {
      return { reason: this.setupCache.reason, seedAdminId: this.setupCache.seedAdminId };
    }
    const isSeedDefault =
      only.username?.toLowerCase() === 'admin' &&
      only.role_code === 'super_admin' &&
      only.status === 'active' &&
      only.must_change_password === 1 &&
      verifyPassword(SEED_DEFAULT_PASSWORD, only.password_hash);
    const state = isSeedDefault
      ? { reason: 'seed_default_password' as AdminSetupReason, seedAdminId: only.id }
      : { reason: 'initialized' as AdminSetupReason, seedAdminId: null };
    this.setupCache = { sig, ...state };
    return state;
  }

  /** 初始化状态（公开接口，但仅本机可查：远程不泄露是否未初始化） */
  setupStatus(req: any): AdminSetupStatus {
    this.assertLocalSetupRequest(req);
    if (!this.dbReady) throw new Error('数据库尚未就绪，稍后再试');
    const { reason } = this.setupState();
    return {
      initialized: reason === 'initialized',
      needs_setup: reason !== 'initialized',
      reason,
      local_only: true,
    };
  }

  /**
   * 本机校验：socket 对端必须是 loopback，且 Host 为本机名，Origin/Referer
   * 若携带也必须是本机。防远程抢注与恶意站点借浏览器 CSRF 打本机 setup。
   * 注意 3102 devProxy changeOrigin 会把 Host 改写为 localhost:3101，属本机，放行；
   * X-Forwarded-For 若出现非本机地址（经反代转发的远程请求）直接拒绝。
   */
  private assertLocalSetupRequest(req: any): string {
    const remote = String(
      req?.socket?.remoteAddress ?? req?.connection?.remoteAddress ?? req?.ip ?? '',
    );
    const forwarded = String(req?.headers?.['x-forwarded-for'] ?? '')
      .split(',').map((v: string) => v.trim()).filter(Boolean);
    const host = String(req?.headers?.host ?? '');
    const origin = String(req?.headers?.origin ?? req?.headers?.referer ?? '');
    const ok =
      isLoopbackAddress(remote) &&
      forwarded.every(isLoopbackAddress) &&
      isLocalHostname(hostnameOf(host)) &&
      (!origin || isLocalHostname(hostnameOf(origin)));
    if (!ok) {
      throw new ForbiddenException('管理员初始化仅限在本机访问，请在部署机器的浏览器打开后台完成初始化');
    }
    return remote;
  }

  /** setup POST 限频：同一来源 10 分钟内最多 5 次尝试（成功后清零） */
  private assertSetupRateLimit(ip: string) {
    const cutoff = Date.now() - 10 * 60 * 1000;
    const recent = (this.setupAttempts.get(ip) ?? []).filter((t) => t > cutoff);
    if (recent.length >= 5) {
      this.setupAttempts.set(ip, recent);
      throw new HttpException('初始化尝试过于频繁，请 10 分钟后再试', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(Date.now());
    this.setupAttempts.set(ip, recent);
  }

  /**
   * 创建首个超级管理员（仅未初始化 + 本机，完成后锁定）：
   * - no_admin：新建 super_admin；
   * - seed_default_password：原地替换种子 admin 的用户名/密码并清其会话，
   *   旧默认密码立即失效；
   * 密码由用户自设且强度达标，must_change_password=0，不再二次强制改密；
   * 不直接发会话，完成后跳登录页用新密码登录验证。审计只记用户名/原因/来源，不记密码。
   */
  initializeAdmin(
    req: any,
    body: { username?: string; email?: string; password?: string; confirm_password?: string; confirmPassword?: string },
  ) {
    const ip = this.assertLocalSetupRequest(req);
    if (!this.dbReady) throw new Error('数据库尚未就绪，稍后再试');
    this.assertSetupRateLimit(ip);

    const username = String(body?.username ?? '').trim();
    const email = normalizeAdminEmail(body?.email, true);
    const password = String(body?.password ?? '');
    const confirm = body?.confirm_password ?? body?.confirmPassword;
    if (!/^[A-Za-z0-9_.-]{2,32}$/.test(username)) {
      throw new BadRequestException('用户名需为 2-32 位字母、数字、下划线、点或连字符');
    }
    if (password.length < 10) throw new BadRequestException('管理员密码至少 10 位');
    if (password === SEED_DEFAULT_PASSWORD) {
      throw new BadRequestException('不能使用旧版种子默认密码，请设置自己的密码');
    }
    if (password.toLowerCase() === username.toLowerCase()) {
      throw new BadRequestException('密码不能与用户名相同');
    }
    if (email && password.toLowerCase() === email) {
      throw new BadRequestException('密码不能与邮箱相同');
    }
    if (confirm !== undefined && String(confirm) !== password) {
      throw new BadRequestException('两次输入的密码不一致');
    }

    let reason: AdminSetupReason = 'initialized';
    let adminId = '';
    // BEGIN IMMEDIATE 事务内复查状态，防并发/重复初始化抢注
    this.db.tx(() => {
      const state = this.setupState();
      reason = state.reason;
      if (reason === 'initialized') {
        throw new ConflictException('管理员已初始化，初始化引导已锁定，请直接登录');
      }
      const clash = this.db.get<{ id: string }>(
        'SELECT id FROM admin_users WHERE username = ? COLLATE NOCASE LIMIT 1',
        username,
      );
      if (clash && clash.id !== state.seedAdminId) {
        throw new BadRequestException('该用户名已被占用（可能为已删除账号），请换一个用户名');
      }
      const emailClash = this.db.get<{ id: string }>(
        "SELECT id FROM admin_users WHERE email = ? COLLATE NOCASE AND COALESCE(status,'active') != 'deleted' LIMIT 1",
        email,
      );
      if (emailClash && emailClash.id !== state.seedAdminId) {
        throw new BadRequestException('该邮箱已被其他管理员使用，请换一个邮箱');
      }
      if (reason === 'seed_default_password' && state.seedAdminId) {
        adminId = state.seedAdminId;
        this.db.run(
          `UPDATE admin_users
           SET username = ?, email = ?, password_hash = ?, role_code = 'super_admin',
               status = 'active', must_change_password = 0, last_login_at = NULL
           WHERE id = ?`,
          username, email, hashPassword(password), adminId,
        );
        this.db.run('DELETE FROM admin_sessions WHERE admin_id = ?', adminId);
      } else {
        adminId = randomUUID();
        this.db.run(
          `INSERT INTO admin_users (id,username,email,password_hash,role_code,status,must_change_password,last_login_at,created_at)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          adminId, username, email, hashPassword(password), 'super_admin', 'active', 0, null, now(),
        );
      }
    });
    this.setupCache = null;
    this.setupAttempts.delete(ip);
    this.audit(adminId, 'admin:setup_initialize', username, { reason, ip });
    this.logger.log(`管理员初始化完成：${username}（${reason}），setup 已锁定`);
    return { ok: true, initialized: true, username, email, next: '/login' };
  }

  /* ------------------------------ 会话 ------------------------------ */

  /** 会话时长（小时）：读动态配置 security.admin_session_hours，兜底 12 */
  private sessionHours(): number {
    try {
      const hours = this.config?.getNumber('security.admin_session_hours', 12) ?? 12;
      return Number.isFinite(hours) && hours > 0 ? hours : 12;
    } catch {
      return 12;
    }
  }

  /** 按 sid 解析管理员（供 AdminGuard / me 复用）；无效或过期返回 null 并清掉过期会话 */
  resolveSession(sid?: string): AdminInfo | null {
    if (!sid || !this.dbReady) return null;
    this.ensureReady();
    const session = this.db.get<{ admin_id: string; expires_at: string }>(
      'SELECT admin_id,expires_at FROM admin_sessions WHERE sid = ?',
      sid,
    );
    if (!session) return null;
    if (session.expires_at && session.expires_at <= now()) {
      this.db.run('DELETE FROM admin_sessions WHERE sid = ?', sid);
      return null;
    }
    const row = this.db.get<AdminRow>('SELECT * FROM admin_users WHERE id = ?', session.admin_id);
    if (!row || row.status !== 'active') return null;
    return presentAdmin(row);
  }

  /* ------------------------------ 账号 ------------------------------ */

  /** 登录标识二选一：用户名或邮箱（均大小写不敏感）；含 @ 按邮箱优先匹配 */
  login(identifier: string, password: string, res?: any) {
    if (!this.dbReady) throw new Error('数据库尚未就绪，稍后再试');
    this.ensureReady();
    const name = String(identifier ?? '').trim();
    const row = this.db.get<AdminRow>(
      `SELECT * FROM admin_users
       WHERE username = ? COLLATE NOCASE OR (email IS NOT NULL AND email != '' AND email = ? COLLATE NOCASE)
       ORDER BY CASE WHEN username = ? COLLATE NOCASE THEN 0 ELSE 1 END
       LIMIT 1`,
      name, name, name,
    );
    // 账号不存在与密码错误同一提示，不泄露账号是否存在
    if (!row || !verifyPassword(String(password ?? ''), row.password_hash)) {
      throw new UnauthorizedException('用户名/邮箱或密码不正确');
    }
    if (row.status !== 'active') throw new ForbiddenException('账号已停用，请联系超级管理员');

    const hours = this.sessionHours();
    const sid = randomBytes(32).toString('hex');
    const created = new Date();
    const expires = new Date(created.getTime() + hours * 3600 * 1000);
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO admin_sessions (sid,admin_id,created_at,expires_at) VALUES (?,?,?,?)',
        sid, row.id, created.toISOString(), expires.toISOString(),
      );
      this.db.run('UPDATE admin_users SET last_login_at = ? WHERE id = ?', created.toISOString(), row.id);
    });
    // express cookie maxAge 单位是毫秒
    res?.cookie?.(ADMIN_COOKIE, sid, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: hours * 3600 * 1000,
    });
    this.audit(row.id, 'admin:login', row.username, '');
    const admin = presentAdmin({ ...row, last_login_at: created.toISOString() });
    return { ok: true, admin, permissions: this.permissionsFor(row.id) };
  }

  logout(sid?: string, res?: any) {
    const admin = this.resolveSession(sid);
    if (sid && this.dbReady) {
      this.ensureReady();
      this.db.run('DELETE FROM admin_sessions WHERE sid = ?', sid);
    }
    res?.clearCookie?.(ADMIN_COOKIE, { path: '/' });
    if (admin) this.audit(admin.id, 'admin:logout', admin.username, '');
    return { ok: true };
  }

  me(sid?: string) {
    const admin = this.resolveSession(sid);
    if (!admin) throw new UnauthorizedException('未登录或会话已过期');
    return {
      admin,
      permissions: this.permissionsFor(admin.id),
      menus: this.menusFor(admin.role_code),
    };
  }

  changePassword(sid: string | undefined, oldPassword: string, newPassword: string) {
    const admin = this.resolveSession(sid);
    if (!admin) throw new UnauthorizedException('未登录或会话已过期');
    const next = String(newPassword ?? '');
    if (next.length < 8) throw new BadRequestException('新密码至少 8 位');
    const row = this.db.get<AdminRow>('SELECT * FROM admin_users WHERE id = ?', admin.id);
    if (!row || !verifyPassword(String(oldPassword ?? ''), row.password_hash)) {
      throw new BadRequestException('原密码不正确');
    }
    if (next === String(oldPassword ?? '')) {
      throw new BadRequestException('新密码不能与原密码相同');
    }
    this.db.tx(() => {
      this.db.run(
        'UPDATE admin_users SET password_hash = ?, must_change_password = 0 WHERE id = ?',
        hashPassword(next), admin.id,
      );
      // 改密后踢掉其它会话，当前会话保留
      this.db.run('DELETE FROM admin_sessions WHERE admin_id = ? AND sid != ?', admin.id, sid);
    });
    this.audit(admin.id, 'admin:change_password', admin.username, '');
    return { ok: true, must_change_password: false };
  }

  /* ------------------------------ 权限 ------------------------------ */

  /** 角色已授权的可见菜单（目录树原始行，前端自行组树） */
  private menusFor(roleCode: string) {
    if (!this.dbReady) return [];
    this.ensureReady();
    return this.db.all(
      `SELECT m.id,m.parent_id,m.type,m.name,m.path,m.permission,m.sort_order,m.visible
       FROM admin_menus m
       JOIN admin_role_menus rm ON rm.menu_id = m.id AND rm.role_code = ?
       WHERE m.visible = 1
       ORDER BY m.sort_order, m.id`,
      roleCode,
    );
  }

  /** 管理员的权限点列表；super_admin 额外带通配 * */
  permissionsFor(adminId: string): string[] {
    if (!this.dbReady) return [];
    this.ensureReady();
    const admin = this.db.get<{ role_code: string }>(
      'SELECT role_code FROM admin_users WHERE id = ?',
      adminId,
    );
    if (!admin) return [];
    const rows = this.db.all<{ permission: string }>(
      `SELECT DISTINCT m.permission AS permission
       FROM admin_menus m
       JOIN admin_role_menus rm ON rm.menu_id = m.id AND rm.role_code = ?
       WHERE m.permission IS NOT NULL AND m.permission != ''`,
      admin.role_code,
    );
    const permissions = rows.map((r) => r.permission).sort();
    return admin.role_code === 'super_admin' ? ['*', ...permissions] : permissions;
  }

  /** 支持通配 *（全部）与前缀通配 orders:* */
  hasPermission(adminId: string, permission: string): boolean {
    return this.permissionsFor(adminId).some((granted) => {
      if (granted === '*' || granted === permission) return true;
      if (granted.endsWith(':*')) return permission.startsWith(granted.slice(0, -1));
      return false;
    });
  }

  /* -------------------- 插件中心：绑定用户端账号 -------------------- */

  /** 可绑定的用户端账号（只回 id/邮箱/名称/状态，不回任何凭据）；users 表未建时回空 */
  linkableUsers(): Array<{ id: string; email: string | null; name: string | null; status: string }> {
    this.ensureReady();
    try {
      return this.db.all(
        `SELECT u.id,u.email,u.name,COALESCE(u.status,'active') AS status
         FROM users u
         LEFT JOIN llm_models m ON m.owner_type='user' AND m.owner_user_id=u.id
         WHERE COALESCE(u.status,'active') NOT IN ('disabled','deleted')
         GROUP BY u.id
         ORDER BY COUNT(m.id) DESC, u.created_at, u.id LIMIT 200`,
      );
    } catch {
      return [];
    }
  }

  /** 当前管理员绑定的用户端账号；未绑定或绑定用户已失效回 null（不假装可用） */
  linkedUser(adminId: string): { id: string; email: string | null; name: string | null; status: string } | null {
    this.ensureReady();
    const row = this.db.get<{ linked_user_id: string | null; email: string | null }>(
      'SELECT linked_user_id,email FROM admin_users WHERE id = ?', adminId,
    );
    let uid = row?.linked_user_id ?? null;
    // 管理员邮箱与用户邮箱一致时自动认领绑定（同一人两套账号），记审计
    if (!uid && row?.email) {
      const match = this.linkableUsers().find(
        (u) => u.email && u.email.toLowerCase() === String(row.email).toLowerCase(),
      );
      if (match) {
        this.db.run('UPDATE admin_users SET linked_user_id = ? WHERE id = ?', match.id, adminId);
        this.audit(adminId, 'plugin_center:auto_bind', match.id, { owner_user_id: match.id, via: 'email_match' });
        uid = match.id;
      }
    }
    if (!uid) return null;
    return this.linkableUsers().find((u) => u.id === uid) ?? null;
  }

  /** 绑定/解绑用户端账号（userId 空 = 解绑）；目标必须存在且未禁用 */
  bindLinkedUser(adminId: string, userId: string | null) {
    this.ensureReady();
    const uid = userId ? String(userId).trim() : null;
    if (uid && !this.linkableUsers().some((u) => u.id === uid)) {
      throw new BadRequestException('要绑定的用户账号不存在或已禁用');
    }
    this.db.run('UPDATE admin_users SET linked_user_id = ? WHERE id = ?', uid, adminId);
    this.audit(adminId, uid ? 'plugin_center:bind' : 'plugin_center:unbind', uid ?? '', { owner_user_id: uid });
    return this.linkedUser(adminId);
  }

  /* ------------------------------ 审计 ------------------------------ */

  /** 记审计。失败只告警不抛错——审计不该拖垮主操作；detail 传对象自动 JSON 化 */
  audit(adminId: string, action: string, target = '', detail: unknown = '') {
    try {
      if (!this.dbReady) return;
      this.ensureReady();
      this.db.run(
        'INSERT INTO admin_audit_logs (id,admin_id,action,target,detail,created_at) VALUES (?,?,?,?,?,?)',
        randomUUID(), adminId, action, target ?? '',
        typeof detail === 'string' ? detail : JSON.stringify(detail ?? ''),
        now(),
      );
    } catch (e) {
      this.logger.warn(`审计写入失败 ${action}: ${(e as Error).message}`);
    }
  }
}

/** loopback 地址判定：127.0.0.0/8、::1、IPv4-mapped IPv6 */
function isLoopbackAddress(address: string): boolean {
  const a = String(address ?? '').trim().toLowerCase().replace(/^::ffff:/, '');
  return a === '::1' || a === 'localhost' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a);
}

/** 从 Host 头或 Origin/Referer URL 中取主机名（去端口/括号，失败返回空串） */
function hostnameOf(value: string): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return new URL(raw).hostname.toLowerCase();
  } catch {
    return '';
  }
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end > 0 ? raw.slice(1, end).toLowerCase() : '';
  }
  return raw.split(':')[0].toLowerCase();
}

function isLocalHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || isLoopbackAddress(hostname);
}
