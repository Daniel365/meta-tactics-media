import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger,
  NotFoundException, OnModuleInit, Optional,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { DynamicConfigService, maskValue } from '../config-center/dynamic-config.service';
import { CONFIG_COMPONENT_LABELS, CONFIG_SCHEMA_MAP } from '../config-center/config-schemas';
import { RealtimeService } from '../realtime/realtime.service';
import { AdminService, type AdminInfo } from './admin.service';

/**
 * AI 助手 P1 管理端后端（与 P0 assistant.service 并行共存，不改其状态机）：
 * 1) 配置变更提议：dry-run 只生成 diff（旧值/新值/影响/风险/参数哈希），不改配置；
 *    super_admin 经等价 CAS 接口确认后宿主才写配置中心、回读验证、审计；
 *    回滚恢复变更前有效值并回读审计，重复回滚幂等；敏感/密钥类禁止经助手改；
 *    operator 只读（创建/确认/回滚均卡 super_admin，不只靠 config:write 权限点，
 *    因为 operator 默认也有 config:write）。
 * 2) 定时巡检晨报：Scheduler Registry 注册 assistant-admin-patrol，
 *    每分钟检查一次、按配置中心 assistant.patrol_enabled / assistant.patrol_time
 *    每日只跑一轮；只读巡检服务/任务/同步/成本/提议，生成晨报记录 +
 *    管理员通知 + admin socket 事件，永不自动执行高风险写。
 * 参数哈希绑定：提议参数不可变，确认时可带 expected argsHash/version 核对；
 * 确认执行前回读当前值，与提议快照不一致（期间已被改）即失效拒绝（409）。
 */
const now = () => new Date().toISOString();
const uid = () => randomUUID().replace(/-/g, '');

/** 稳定序列化（对象键排序），参数哈希与值相等判定共用，避免键序误判 */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as any)[k])}`).join(',')}}`;
}
export const argsHashOf = (v: unknown) =>
  createHash('sha256').update(stableStringify(v)).digest('hex');
const valueEq = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);

/** 密钥类键名兜底：schema 未标 secret 但键名像密钥的，同样禁止经助手改 */
const SECRET_KEY_RE = /(secret|password|passwd|private_key|api_key|access_key|credential|token)/i;

export type ConfigRiskLevel = 'low' | 'medium' | 'high';

/** 影响范围文案：按组件给人话说明，未登记组件回落 schema.desc */
const IMPACT_BY_COMPONENT: Record<string, string> = {
  'payment.wechat': '微信支付下单/回调验签全链路',
  'payment.alipay': '支付宝下单/回调验签全链路',
  payment: '支付订单超时/退款审核/模拟支付',
  referral: '邀请分佣比例、冻结与结算、邀请奖励发放',
  site: '站点对外地址/展示文案（回调与分享链接拼接）',
  credits: '积分兑换展示与单次生成封顶（后端权威重算）',
  membership: '会员权益/数字人/TTS 月额度判定',
  billing: '计费展示文案（不参与实际扣费）',
  feature: '对应功能入口显隐与下单可用性',
  security: '管理员会话/兑换限频/内部通道校验',
  gateway: '网关目录同步与供给调用地址/开关',
  risk: '风控处罚接收、限流与封禁拦截生效范围',
  model: '文本模型运行时调用（超时/本机 Agent）',
  agent: 'AI Agent 编排运行时（harness 开关/地址/超时）',
  assistant: '管理助手巡检晨报开关与每日时间',
  collect: '采集运行时（启动自动采集/种子数据）',
  transcribe: '转写服务（解释器/模型/超时/worker）',
  publish: '发布链路媒体签名与前台端口拼接',
  digital_human: '数字人驱动（云驱动/口型服务地址）',
  skill: '技能导入运行时',
  system: '系统运行时（Python/yt-dlp/插件目录）',
  mail: '邮件发送与找回密码链路',
  realtime: 'Socket.IO 连接上限/Origin 白名单/多实例 adapter',
};

export function riskLevelOf(key: string): ConfigRiskLevel {
  const schema = CONFIG_SCHEMA_MAP.get(key);
  if (!schema) return 'high';
  if (schema.restartRequired) return 'high';
  const highPrefixes = ['payment.', 'security.', 'credits.', 'membership.', 'gateway.base_url', 'risk.'];
  if (highPrefixes.some((p) => key.startsWith(p))) return 'high';
  if (key.startsWith('referral.') && /rate|freeze|settlement/.test(key)) return 'high';
  if (key.startsWith('feature.') && key.endsWith('_enabled')) return 'high';
  const lowPrefixes = ['site.name', 'site.customer_service', 'billing.', 'assistant.'];
  if (lowPrefixes.some((p) => key.startsWith(p))) return 'low';
  return 'medium';
}

function safeJson(v: unknown): any {
  try { return typeof v === 'string' ? JSON.parse(v || 'null') : (v ?? null); } catch { return null; }
}

@Injectable()
export class AdminAssistantP1Service implements OnModuleInit {
  private readonly logger = new Logger(AdminAssistantP1Service.name);
  private tableReady = false;

  constructor(
    private readonly db: StorageService,
    private readonly config: DynamicConfigService,
    private readonly adminService: AdminService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  onModuleInit() {
    this.ensureTables();
    // Scheduler Registry：每分钟检查，run 内按配置中心开关/时间决定是否真跑晨报；
    // 启停也可在管理端调度页按 task id 操作（落库覆盖 enabled）。
    this.realtime?.registerTask({
      id: 'assistant-admin-patrol',
      title: '管理助手巡检晨报（只读）',
      intervalMs: 60_000,
      enabled: true,
      run: (trigger) => this.patrolTick(trigger),
    });
  }

  ensureTables() {
    if (this.tableReady) return;
    try {
      this.db.db.exec(`
        CREATE TABLE IF NOT EXISTS assistant_config_proposals (
          id TEXT PRIMARY KEY,
          config_key TEXT NOT NULL,
          old_value_json TEXT DEFAULT 'null',
          new_value_json TEXT DEFAULT 'null',
          reason TEXT DEFAULT '',
          risk_level TEXT DEFAULT 'medium',
          impact_json TEXT DEFAULT '{}',
          args_hash TEXT NOT NULL,
          status TEXT DEFAULT 'pending',
          version INTEGER DEFAULT 1,
          created_by TEXT DEFAULT '',
          decided_by TEXT DEFAULT '',
          decided_at TEXT,
          executed_at TEXT,
          config_version_before INTEGER,
          config_version_after INTEGER,
          readback_json TEXT DEFAULT 'null',
          rollback_by TEXT DEFAULT '',
          rolled_back_at TEXT,
          rollback_readback_json TEXT DEFAULT 'null',
          error TEXT DEFAULT '',
          expires_at TEXT,
          created_at TEXT,
          updated_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_assistant_config_proposals_status
          ON assistant_config_proposals(status, created_at DESC);
        CREATE TABLE IF NOT EXISTS assistant_patrol_reports (
          id TEXT PRIMARY KEY,
          trigger_type TEXT DEFAULT 'schedule',
          report_date TEXT DEFAULT '',
          level TEXT DEFAULT 'info',
          summary TEXT DEFAULT '',
          findings_json TEXT DEFAULT '[]',
          metrics_json TEXT DEFAULT '{}',
          created_by TEXT DEFAULT '',
          created_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_assistant_patrol_reports_date
          ON assistant_patrol_reports(report_date, created_at DESC);
      `);
      this.tableReady = true;
    } catch { /* DB 未就绪时下次调用重试（同 assistant.service 口径） */ }
  }

  private tableExists(name: string): boolean {
    try {
      return !!this.db.get("SELECT name FROM sqlite_master WHERE type='table' AND name=?", name);
    } catch { return false; }
  }
  private countSafe(sql: string, ...args: any[]): number {
    try { return Number(this.db.get<any>(sql, ...args)?.n ?? 0); } catch { return 0; }
  }
  private audit(adminId: string, action: string, target: string, detail: unknown) {
    try { this.adminService.audit(adminId, action, target, detail); } catch { /* 审计失败不拖垮主操作 */ }
  }

  /** operator 只读：配置提议的创建/确认/回滚只许 super_admin（角色硬卡，不只靠权限点） */
  private assertSuperAdmin(admin: AdminInfo) {
    if (!admin?.id) throw new ForbiddenException('未登录或会话已过期');
    if (admin.role_code !== 'super_admin') {
      throw new ForbiddenException('仅超级管理员可经助手提议/确认/回滚配置变更（operator 只读）');
    }
  }

  /* ---------------- 配置变更提议（dry-run） ---------------- */

  createConfigProposal(admin: AdminInfo, body: any = {}) {
    this.ensureTables();
    this.assertSuperAdmin(admin);
    const key = String(body?.key ?? '').trim();
    if (!key) throw new BadRequestException('key 必填');
    if (!('value' in (body ?? {}))) throw new BadRequestException('value 必填');
    const schema = CONFIG_SCHEMA_MAP.get(key);
    if (!schema) throw new BadRequestException(`未知配置项：${key}`);
    if (schema.secret || SECRET_KEY_RE.test(key)) {
      // 敏感配置禁止经助手改：不生成提议、不回显明文，请去配置中心页面填写
      throw new BadRequestException(
        `敏感配置 ${key} 禁止经助手修改，请在配置中心页面填写（助手不接触密钥明文）`);
    }
    const reason = String(body?.reason ?? '').trim().slice(0, 500);
    // 类型校验 + 规范化（不写库）；类型不对直接 400，不生成无效提议
    const newValue = this.config.parseValue(key, body.value);
    const snap = this.config.snapshot(key);
    const oldValue = snap.value;
    if (valueEq(oldValue, newValue)) {
      throw new BadRequestException(`配置 ${key} 新值与当前值相同，无需变更`);
    }
    const riskLevel = riskLevelOf(key);
    const impact = {
      component: schema.component,
      componentLabel: CONFIG_COMPONENT_LABELS[schema.component] ?? schema.component,
      label: schema.label,
      desc: schema.desc,
      scope: IMPACT_BY_COMPONENT[schema.component] ?? schema.desc,
      restartRequired: !!schema.restartRequired,
      source: snap.source,
      note: schema.restartRequired
        ? '改后需重启进程才生效，确认执行只写配置中心不自动重启'
        : '确认执行后热生效（配置中心变更事件通知订阅者）',
    };
    const argsHash = argsHashOf({ key, oldValue, newValue, reason });
    const ttlHours = Math.min(168, Math.max(1,
      Number(this.config.getNumber('assistant.config_proposal_ttl_hours', 24)) || 24));
    const id = uid();
    const ts = now();
    this.db.run(
      `INSERT INTO assistant_config_proposals
       (id,config_key,old_value_json,new_value_json,reason,risk_level,impact_json,args_hash,
        status,version,created_by,expires_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'pending',1,?,?,?,?)`,
      id, key, JSON.stringify(oldValue ?? null), JSON.stringify(newValue ?? null),
      reason, riskLevel, JSON.stringify(impact), argsHash, admin.id,
      new Date(Date.now() + ttlHours * 3600_000).toISOString(), ts, ts,
    );
    this.audit(admin.id, 'assistant:config_proposal_create', key, {
      proposalId: id, riskLevel, argsHash,
      oldValue, newValue, reason,
    });
    this.realtime?.broadcastSurface('admin', 'assistant:config-proposal', {
      proposalId: id, key, status: 'pending', riskLevel,
    });
    // dry-run：只回 diff，不改配置（调用方回读配置中心应仍是旧值）
    return { dryRun: true, proposal: this.presentProposal(this.getProposalRow(id)) };
  }

  private getProposalRow(id: string): any {
    this.ensureTables();
    const row: any = this.db.get('SELECT * FROM assistant_config_proposals WHERE id=?', id);
    if (!row) throw new NotFoundException('配置提议不存在');
    return row;
  }

  presentProposal(row: any) {
    if (!row) return null;
    const schema = CONFIG_SCHEMA_MAP.get(row.config_key);
    const presentValue = (v: unknown) =>
      schema?.secret ? maskValue(String(v ?? '')) : v;
    return {
      id: row.id,
      key: row.config_key,
      label: schema?.label ?? row.config_key,
      component: schema?.component ?? '',
      oldValue: presentValue(safeJson(row.old_value_json)),
      newValue: presentValue(safeJson(row.new_value_json)),
      reason: row.reason ?? '',
      riskLevel: row.risk_level,
      impact: safeJson(row.impact_json) ?? {},
      argsHash: row.args_hash,
      status: row.status,
      version: row.version,
      createdBy: row.created_by,
      decidedBy: row.decided_by || null,
      decidedAt: row.decided_at,
      executedAt: row.executed_at,
      configVersionBefore: row.config_version_before,
      configVersionAfter: row.config_version_after,
      readback: safeJson(row.readback_json),
      rollbackBy: row.rollback_by || null,
      rolledBackAt: row.rolled_back_at,
      rollbackReadback: safeJson(row.rollback_readback_json),
      error: row.error || '',
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listConfigProposals(status = '') {
    this.ensureTables();
    const rows = status
      ? this.db.all<any>(
        'SELECT * FROM assistant_config_proposals WHERE status=? ORDER BY created_at DESC LIMIT 100', status)
      : this.db.all<any>(
        'SELECT * FROM assistant_config_proposals ORDER BY created_at DESC LIMIT 100');
    return { proposals: rows.map((r) => this.presentProposal(r)) };
  }

  getConfigProposal(id: string) {
    return { proposal: this.presentProposal(this.getProposalRow(id)) };
  }

  /**
   * 确认/驳回（等价 CAS 接口）：body { approved, version?, argsHash? }。
   * - version/argsHash 带了就必须与提议一致，不一致 409（参数已变失效）；
   * - CAS 抢占 pending→approved/rejected，先到先得，重复确认回 alreadyDecided；
   * - 批准后宿主执行：执行前回读当前值，与快照不一致即失效不执行；
   *   写入配置中心后回读验证 + 审计，验证不过标 failed 明示。
   */
  decideConfigProposal(admin: AdminInfo, id: string, body: any = {}) {
    this.ensureTables();
    this.assertSuperAdmin(admin);
    const row = this.getProposalRow(id);
    const approved = body?.approved === true;
    if (body?.argsHash !== undefined && String(body.argsHash) !== row.args_hash) {
      throw new ConflictException('参数哈希不一致，提议参数已变化，确认失效，请重新生成提议');
    }
    if (body?.version !== undefined && Number(body.version) !== Number(row.version)) {
      throw new ConflictException('提议版本已变化，确认失效，请刷新后重试');
    }
    if (row.status !== 'pending') {
      return { ok: false, alreadyDecided: true, proposal: this.presentProposal(row) };
    }
    if (row.expires_at && row.expires_at <= now()) {
      this.db.run(
        "UPDATE assistant_config_proposals SET status='expired',version=version+1,updated_at=? WHERE id=? AND status='pending'",
        now(), id);
      throw new ConflictException('提议已过期，请重新生成提议');
    }
    const key = row.config_key;
    const oldValue = safeJson(row.old_value_json);
    const newValue = safeJson(row.new_value_json);
    // 参数哈希复核：库内参数被改过（哈希对不上）一律拒绝执行
    if (argsHashOf({ key, oldValue, newValue, reason: row.reason ?? '' }) !== row.args_hash) {
      throw new ConflictException('提议参数哈希校验失败，确认失效，请重新生成提议');
    }
    if (approved) {
      // 执行前回读：当前值已不是提议时的旧值，说明期间有人改过，失效不覆盖
      const current = this.config.snapshot(key);
      if (!valueEq(current.value, oldValue)) {
        this.db.run(
          "UPDATE assistant_config_proposals SET status='expired',error=?,version=version+1,updated_at=? WHERE id=? AND status='pending'",
          '确认时当前值已变化，提议失效', now(), id);
        this.audit(admin.id, 'assistant:config_proposal_stale', key, { proposalId: id });
        throw new ConflictException('当前配置值已变化（与提议快照不一致），提议失效，请重新生成提议');
      }
    }
    const cas: any = this.db.run(
      `UPDATE assistant_config_proposals
       SET status=?,decided_by=?,decided_at=?,version=version+1,updated_at=?
       WHERE id=? AND status='pending' AND version=?`,
      approved ? 'approved' : 'rejected', admin.id, now(), now(), id, row.version);
    if (!cas?.changes) {
      return { ok: false, alreadyDecided: true, proposal: this.presentProposal(this.getProposalRow(id)) };
    }
    if (!approved) {
      this.audit(admin.id, 'assistant:config_proposal_reject', key, { proposalId: id });
      this.realtime?.broadcastSurface('admin', 'assistant:config-proposal', {
        proposalId: id, key, status: 'rejected',
      });
      return { ok: true, executed: false, proposal: this.presentProposal(this.getProposalRow(id)) };
    }
    // 宿主执行：写配置中心（版本历史/加密/变更事件都在 DynamicConfigService 内）
    const versionBefore = this.config.snapshot(key).version;
    try {
      const written = this.config.set(key, newValue, `assistant:${admin.id}`,
        `AI助手配置提议 ${id.slice(0, 8)}${row.reason ? `：${row.reason}` : ''}`);
      const readbackSnap = this.config.snapshot(key);
      const verified = valueEq(readbackSnap.value, newValue);
      const readback = {
        value: readbackSnap.value, source: readbackSnap.source,
        version: readbackSnap.version, verified,
      };
      this.db.run(
        `UPDATE assistant_config_proposals
         SET status=?,executed_at=?,config_version_before=?,config_version_after=?,
             readback_json=?,error=?,version=version+1,updated_at=? WHERE id=?`,
        verified ? 'executed' : 'failed', now(), versionBefore,
        written.version, JSON.stringify(readback),
        verified ? '' : '回读验证失败：写入后生效值与提议新值不一致', now(), id);
      this.audit(admin.id, 'assistant:config_proposal_execute', key, {
        proposalId: id, oldValue, newValue, verified,
        configVersionBefore: versionBefore, configVersionAfter: written.version,
      });
      this.realtime?.broadcastSurface('admin', 'assistant:config-proposal', {
        proposalId: id, key, status: verified ? 'executed' : 'failed',
      });
      if (!verified) {
        throw new ConflictException('配置已写入但回读验证失败，请到配置中心核对');
      }
      return { ok: true, executed: true, verified, proposal: this.presentProposal(this.getProposalRow(id)) };
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      const message = (e as Error).message ?? String(e);
      this.db.run(
        "UPDATE assistant_config_proposals SET status='failed',error=?,version=version+1,updated_at=? WHERE id=?",
        message.slice(0, 500), now(), id);
      this.audit(admin.id, 'assistant:config_proposal_execute_failed', key, {
        proposalId: id, error: message,
      });
      throw e;
    }
  }

  /**
   * 回滚已执行提议：恢复变更前有效值，回读 + 审计。
   * - 重复回滚幂等：已 rolled_back 直接回现状，不重复写配置；
   * - 当前值已等于旧值（人工已恢复）：标记 rolled_back 幂等收口；
   * - 当前值既不是新值也不是旧值（期间又被改）：409 不覆盖他人变更。
   */
  rollbackConfigProposal(admin: AdminInfo, id: string) {
    this.ensureTables();
    this.assertSuperAdmin(admin);
    const row = this.getProposalRow(id);
    if (row.status === 'rolled_back') {
      return { ok: true, alreadyRolledBack: true, proposal: this.presentProposal(row) };
    }
    if (row.status !== 'executed') {
      throw new BadRequestException(`提议状态为 ${row.status}，只有已执行的提议可回滚`);
    }
    const key = row.config_key;
    const oldValue = safeJson(row.old_value_json);
    const newValue = safeJson(row.new_value_json);
    const current = this.config.snapshot(key);
    if (valueEq(current.value, oldValue)) {
      this.db.run(
        `UPDATE assistant_config_proposals
         SET status='rolled_back',rollback_by=?,rolled_back_at=?,rollback_readback_json=?,
             version=version+1,updated_at=? WHERE id=? AND status='executed'`,
        admin.id, now(),
        JSON.stringify({ value: current.value, source: current.source, version: current.version, verified: true, note: '当前值已是变更前值，幂等收口未重复写入' }),
        now(), id);
      this.audit(admin.id, 'assistant:config_proposal_rollback', key, {
        proposalId: id, restoredValue: oldValue, alreadyRestored: true,
      });
      return { ok: true, alreadyRolledBack: true, proposal: this.presentProposal(this.getProposalRow(id)) };
    }
    if (!valueEq(current.value, newValue)) {
      throw new ConflictException('当前配置值已被再次修改（既不是提议新值也不是变更前值），回滚会覆盖他人变更，已拒绝；请重新生成提议');
    }
    const written = this.config.set(key, oldValue, `assistant:${admin.id}`,
      `AI助手配置提议 ${id.slice(0, 8)} 回滚`);
    const readbackSnap = this.config.snapshot(key);
    const verified = valueEq(readbackSnap.value, oldValue);
    this.db.run(
      `UPDATE assistant_config_proposals
       SET status=?,rollback_by=?,rolled_back_at=?,rollback_readback_json=?,error=?,
           version=version+1,updated_at=? WHERE id=? AND status='executed'`,
      verified ? 'rolled_back' : 'failed', admin.id, now(),
      JSON.stringify({ value: readbackSnap.value, source: readbackSnap.source, version: readbackSnap.version, verified }),
      verified ? '' : '回滚回读验证失败', now(), id);
    this.audit(admin.id, 'assistant:config_proposal_rollback', key, {
      proposalId: id, restoredValue: oldValue, verified, configVersionAfter: written.version,
    });
    this.realtime?.broadcastSurface('admin', 'assistant:config-proposal', {
      proposalId: id, key, status: verified ? 'rolled_back' : 'failed',
    });
    if (!verified) throw new ConflictException('回滚已写入但回读验证失败，请到配置中心核对');
    return { ok: true, alreadyRolledBack: false, verified, proposal: this.presentProposal(this.getProposalRow(id)) };
  }

  /* ---------------- 定时巡检晨报（只读） ---------------- */

  private patrolConfig() {
    let enabled = true;
    let time = '08:30';
    try { enabled = this.config.getBool('assistant.patrol_enabled', true); } catch { /* 默认开 */ }
    try { time = this.config.getString('assistant.patrol_time', '08:30') || '08:30'; } catch { /* 默认 */ }
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time.trim());
    return { enabled, time: m ? time.trim() : '08:30', timeValid: !!m };
  }

  /** 本地日期 YYYY-MM-DD（晨报按服务器本地日界，配置时间同为本地时间） */
  private localDate(d = new Date()): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  patrolStatus() {
    this.ensureTables();
    const cfg = this.patrolConfig();
    const task = this.realtime?.listTasks().find((t: any) => t.id === 'assistant-admin-patrol') ?? null;
    const latest: any = this.db.get(
      'SELECT * FROM assistant_patrol_reports ORDER BY created_at DESC LIMIT 1');
    const todayScheduled = this.countSafe(
      "SELECT COUNT(*) AS n FROM assistant_patrol_reports WHERE report_date=? AND trigger_type='schedule'",
      this.localDate());
    // 下次/上次巡检按「每日晨报」口径算，不用调度 tick 的时间冒充：
    // tick 每分钟醒一次，未到点只是 skipped——拿 tick 的 next_run_at/last_status
    // 展示会变成「下次巡检 1 分钟后、上次正常完成但暂无晨报」的假状态。
    const nowDate = new Date();
    const [hh, mm] = cfg.time.split(':').map(Number);
    const todayAt = new Date(nowDate); todayAt.setHours(hh, mm, 0, 0);
    let nextRunAt = '';
    if (cfg.enabled) {
      if (todayScheduled > 0) {
        const t = new Date(todayAt); t.setDate(t.getDate() + 1); nextRunAt = t.toISOString();
      } else if (nowDate < todayAt) {
        nextRunAt = todayAt.toISOString();
      } else {
        nextRunAt = nowDate.toISOString(); // 已到点未跑：下一分钟 tick 即跑
      }
    }
    return {
      taskId: 'assistant-admin-patrol',
      enabled: cfg.enabled,
      time: cfg.time,
      timeValid: cfg.timeValid,
      schedule: `每日 ${cfg.time}`,
      nextRunAt,
      lastRunAt: latest?.created_at ?? '',
      lastStatus: latest ? 'completed' : '',
      running: task?.running === true,
      scheduler: task,
      ranToday: todayScheduled > 0,
      latestReport: latest ? this.presentReport(latest) : null,
      note: '只读巡检：生成晨报+通知/提议计数，永不自动执行高风险写；开关/时间在配置中心 assistant.patrol_enabled / assistant.patrol_time',
    };
  }

  private presentReport(row: any) {
    return {
      id: row.id,
      trigger: row.trigger_type,
      reportDate: row.report_date,
      level: row.level,
      summary: row.summary,
      findings: safeJson(row.findings_json) ?? [],
      metrics: safeJson(row.metrics_json) ?? {},
      createdBy: row.created_by || null,
      createdAt: row.created_at,
    };
  }

  /** 调度 tick：每分钟被 Scheduler Registry 叫醒，到点且今日未跑才真跑 */
  patrolTick(trigger: 'schedule' | 'manual') {
    if (trigger === 'manual') return this.runPatrol('manual', '');
    const cfg = this.patrolConfig();
    if (!cfg.enabled) return { skipped: true, reason: 'patrol_disabled' };
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    const hhmm = `${p(d.getHours())}:${p(d.getMinutes())}`;
    if (hhmm < cfg.time) return { skipped: true, reason: 'not_due', time: cfg.time };
    this.ensureTables();
    const already = this.countSafe(
      "SELECT COUNT(*) AS n FROM assistant_patrol_reports WHERE report_date=? AND trigger_type='schedule'",
      this.localDate(d));
    if (already > 0) return { skipped: true, reason: 'already_ran_today' };
    return this.runPatrol('schedule', '');
  }

  /**
   * 手动触发（只读）：super_admin/operator 均可（同调度手动跑口径），
   * finance 等只读角色不可。手动跑不受开关/时间限制，但同样只读。
   */
  runPatrolNow(admin: AdminInfo) {
    if (!admin?.id) throw new ForbiddenException('未登录或会话已过期');
    if (!['super_admin', 'operator'].includes(admin.role_code)) {
      throw new ForbiddenException('仅超级管理员/运营可手动触发巡检晨报');
    }
    const report = this.runPatrol('manual', admin.id);
    this.audit(admin.id, 'assistant:patrol_run_now', 'assistant-admin-patrol', {
      reportId: (report as any)?.id,
    });
    return report;
  }

  /**
   * 只读巡检本体：服务/任务/同步/成本/提议聚合 → 晨报记录 + 通知。
   * 只写 assistant_patrol_reports 与 notifications（晨报本身），
   * 不改任何业务数据、不执行提议、不重试任务。
   */
  runPatrol(trigger: 'schedule' | 'manual', createdBy = '') {
    this.ensureTables();
    const findings: Array<{ level: string; code: string; message: string }> = [];
    const add = (level: string, code: string, message: string) =>
      findings.push({ level, code, message });

    const schedulerTasks = (() => {
      try { return this.realtime?.listTasks() ?? []; } catch { return []; }
    })();
    const schedulerErrors = schedulerTasks.filter((t: any) => t.last_status === 'error');
    if (schedulerErrors.length) {
      add('warn', 'scheduler_error',
        `${schedulerErrors.length} 个调度任务最近运行失败：${schedulerErrors.map((t: any) => t.id).join('、')}`);
    }

    const metrics: Record<string, any> = {
      service: {
        uptimeSeconds: Math.floor(process.uptime()),
        nodeVersion: process.version,
        memoryRssMb: Math.round(process.memoryUsage().rss / 1048576),
        schedulerTasks: schedulerTasks.length,
        schedulerErrors: schedulerErrors.map((t: any) => t.id),
      },
      jobs: this.tableExists('jobs') ? {
        running: this.countSafe("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')"),
        failed24h: this.countSafe(
          "SELECT COUNT(*) AS n FROM jobs WHERE status='failed' AND created_at>=datetime('now','-1 day')"),
        failed7dByType: (() => {
          try {
            return this.db.all(
              `SELECT type,COUNT(*) AS n FROM jobs
               WHERE status='failed' AND created_at>=datetime('now','-7 day')
               GROUP BY type ORDER BY n DESC LIMIT 10`);
          } catch { return []; }
        })(),
      } : null,
      sync: {
        gatewaySyncEnabled: (() => { try { return this.config.getBool('gateway.sync_enabled', false); } catch { return null; } })(),
        gatewaySyncIntervalMinutes: (() => { try { return this.config.getNumber('gateway.sync_interval_minutes', 5); } catch { return null; } })(),
        riskSyncEnabled: (() => { try { return this.config.getBool('risk.sync_enabled', true); } catch { return null; } })(),
      },
      cost: this.tableExists('ledger') ? {
        creditsConsumed24h: this.countSafe(
          "SELECT COALESCE(-SUM(delta),0) AS n FROM ledger WHERE delta<0 AND created_at>=datetime('now','-1 day')"),
        creditsRefunded24h: this.countSafe(
          "SELECT COALESCE(SUM(delta),0) AS n FROM ledger WHERE kind='refund' AND created_at>=datetime('now','-1 day')"),
        paidOrders24h: this.tableExists('orders') ? this.countSafe(
          "SELECT COUNT(*) AS n FROM orders WHERE status IN ('paid','fulfilled') AND COALESCE(paid_at,created_at)>=datetime('now','-1 day')") : null,
      } : null,
      proposals: {
        adminPluginPending: this.tableExists('admin_plugin_proposals')
          ? this.countSafe("SELECT COUNT(*) AS n FROM admin_plugin_proposals WHERE status='pending'") : 0,
        assistantConfirmationPending: this.tableExists('assistant_confirmations')
          ? this.countSafe("SELECT COUNT(*) AS n FROM assistant_confirmations WHERE status='pending' AND surface='admin'") : 0,
        configProposalPending: this.countSafe(
          "SELECT COUNT(*) AS n FROM assistant_config_proposals WHERE status='pending'"),
      },
      users: this.tableExists('users') ? this.countSafe('SELECT COUNT(*) AS n FROM users') : null,
    };

    if (metrics.jobs?.failed24h > 0) {
      add(metrics.jobs.failed24h >= 10 ? 'error' : 'warn', 'jobs_failed_24h',
        `近 24 小时失败任务 ${metrics.jobs.failed24h} 个，请到任务中心/管理助手失败研判查看`);
    }
    if (metrics.jobs?.running > 50) {
      add('warn', 'jobs_backlog', `排队/运行中任务 ${metrics.jobs.running} 个，可能积压`);
    }
    if (metrics.proposals.adminPluginPending > 0) {
      add('warn', 'proposals_pending',
        `运维插件待确认提议 ${metrics.proposals.adminPluginPending} 条（只提醒，不自动执行）`);
    }
    if (metrics.proposals.configProposalPending > 0) {
      add('info', 'config_proposals_pending',
        `配置变更提议待确认 ${metrics.proposals.configProposalPending} 条`);
    }
    if (metrics.sync.gatewaySyncEnabled === false) {
      add('info', 'gateway_sync_off', '网关资产定时同步未开启（gateway.sync_enabled=false），目录靠手动同步');
    }
    if (!findings.length) add('info', 'all_clear', '巡检未发现异常');

    const level = findings.some((f) => f.level === 'error') ? 'error'
      : findings.some((f) => f.level === 'warn') ? 'warn' : 'info';
    const summary =
      `巡检晨报：失败任务24h ${metrics.jobs?.failed24h ?? '-'}、运行中 ${metrics.jobs?.running ?? '-'}、` +
      `待确认提议 ${metrics.proposals.adminPluginPending + metrics.proposals.configProposalPending}、` +
      `积分消耗24h ${metrics.cost?.creditsConsumed24h ?? '-'}；${findings[0].message}`;
    const id = uid();
    const ts = now();
    this.db.run(
      `INSERT INTO assistant_patrol_reports
       (id,trigger_type,report_date,level,summary,findings_json,metrics_json,created_by,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      id, trigger, this.localDate(), level, summary,
      JSON.stringify(findings), JSON.stringify(metrics), createdBy, ts);
    const report = this.presentReport(this.db.get(
      'SELECT * FROM assistant_patrol_reports WHERE id=?', id));
    // 通知落库 + admin socket 事件（bus 可用时）；离线靠通知中心补拉
    try {
      this.realtime?.notifyAllAdmins({
        level: level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info',
        title: '管理助手巡检晨报',
        body: summary,
        refType: 'assistant_patrol',
        refId: id,
      });
      this.realtime?.broadcastSurface('admin', 'assistant:patrol', {
        reportId: id, level, trigger, summary,
      });
    } catch (e) {
      this.logger.warn(`巡检晨报通知投递失败：${(e as Error).message}`);
    }
    return report;
  }
}
