import {
  BadRequestException,
  ForbiddenException,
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

export interface AdminInfo {
  id: string;
  username: string;
  role_code: string;
  status: string;
  must_change_password: boolean;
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
    role_code: row.role_code,
    status: row.status,
    must_change_password: row.must_change_password === 1,
    last_login_at: row.last_login_at ?? null,
    created_at: row.created_at ?? null,
  };
}

/* ------------------------------ 种子数据 ------------------------------ */

const SEED_ROLES = [
  { code: 'super_admin', name: '超级管理员', description: '全部权限（通配 *）' },
  { code: 'operator', name: '运营', description: '日常运营：除退款、用户调账、佣金结算、权益发布、插件/技能写操作外全部' },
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
  { id: 'menu_users', parent_id: null, type: 'menu', name: '用户', path: '/users', permission: 'users:read', sort_order: 2, visible: 1 },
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
  { id: 'menu_gateway_assets', parent_id: null, type: 'menu', name: '网关资产', path: '/gateway-assets', permission: 'gateway:read', sort_order: 14, visible: 1 },
  { id: 'menu_user_assets', parent_id: null, type: 'menu', name: '用户资产', path: '/user-assets', permission: 'assets:read', sort_order: 15, visible: 1 },
  { id: 'menu_model_center', parent_id: null, type: 'menu', name: '模型中心', path: '/model-center', permission: 'models:read', sort_order: 16, visible: 1 },
  { id: 'menu_skill_center', parent_id: null, type: 'menu', name: '技能中心', path: '/skill-center', permission: 'skills:read', sort_order: 17, visible: 1 },
  { id: 'menu_system_ops', parent_id: null, type: 'menu', name: '系统运维', path: '/system-ops', permission: 'system:read', sort_order: 18, visible: 1 },
  { id: 'menu_plugin_center', parent_id: null, type: 'menu', name: '插件中心', path: '/plugin-center', permission: 'plugins:read', sort_order: 19, visible: 1 },
  { id: 'menu_task_center', parent_id: null, type: 'menu', name: '任务中心', path: '/task-center', permission: 'tasks:read', sort_order: 20, visible: 1 },
  { id: 'menu_voice_center', parent_id: null, type: 'menu', name: '音色中心', path: '/voice-center', permission: 'voices:read', sort_order: 21, visible: 1 },
  { id: 'menu_compliance', parent_id: null, type: 'menu', name: '合规规则库', path: '/compliance', permission: 'compliance:read', sort_order: 22, visible: 1 },
  { id: 'menu_help_content', parent_id: null, type: 'menu', name: '帮助手册', path: '/help-content', permission: 'help:read', sort_order: 23, visible: 1 },
  { id: 'menu_storage', parent_id: null, type: 'menu', name: '存储治理', path: '/storage', permission: 'storage:read', sort_order: 24, visible: 1 },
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
  { id: 'perm_plugins_read', parent_id: 'dir_system', type: 'permission', name: '插件查看', path: null, permission: 'plugins:read', sort_order: 265, visible: 0 },
  { id: 'perm_plugins_write', parent_id: 'dir_system', type: 'permission', name: '插件维护', path: null, permission: 'plugins:write', sort_order: 266, visible: 0 },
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
];

/**
 * 各角色默认授权的菜单 id：
 * - super_admin 全给（另有通配 *）；
 * - operator 除退款 / 用户调账 / 佣金结算 / 权益发布外全给；
 * - finance 只给概览/订单/流水/分佣/支付/配置/审计只读 + 退款、结算。
 */
function seedRoleMenus(): Record<string, string[]> {
  const all = SEED_MENUS.map((m) => m.id);
  const operatorDenied = new Set([
    'perm_orders_refund',
    'perm_users_adjust',
    'perm_referral_settle',
    'perm_benefits_publish',
    // 插件/技能可注入指令或在本机执行：写权限只给超管，运营只读
    'perm_plugins_write',
    'perm_skills_write',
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
      // 无任何管理员时种初始超管，避免后台无人能进
      const adminCount = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM admin_users')?.n ?? 0;
      if (adminCount === 0) {
        const initial = process.env.ADMIN_INITIAL_PASSWORD;
        const password = initial || 'admin123456';
        this.db.run(
          `INSERT INTO admin_users (id,username,password_hash,role_code,status,must_change_password,last_login_at,created_at)
           VALUES (?,?,?,?,?,?,?,?)`,
          randomUUID(), 'admin', hashPassword(password), 'super_admin', 'active',
          initial ? 0 : 1, null, now(),
        );
        if (initial) {
          this.logger.log('已种子初始管理员 admin（密码取自 ADMIN_INITIAL_PASSWORD）');
        } else {
          this.logger.warn(
            '已种子初始管理员 admin，初始密码为默认 admin123456 且首次登录必须改密；生产请用 ADMIN_INITIAL_PASSWORD 指定',
          );
        }
      }
    });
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

  login(username: string, password: string, res?: any) {
    if (!this.dbReady) throw new Error('数据库尚未就绪，稍后再试');
    this.ensureReady();
    const name = String(username ?? '').trim();
    const row = this.db.get<AdminRow>('SELECT * FROM admin_users WHERE username = ?', name);
    // 账号不存在与密码错误同一提示，不泄露账号是否存在
    if (!row || !verifyPassword(String(password ?? ''), row.password_hash)) {
      throw new UnauthorizedException('用户名或密码不正确');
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
