import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { ConfigService } from '../system/config.service';
import { RealtimeService } from '../realtime/realtime.service';
import { JobsService } from '../tasks/jobs.service';
import { SourcesService } from './sources.service';

const nowIso = () => new Date().toISOString();
const ts = (v: unknown): number | null => {
  const t = new Date(String(v ?? '')).getTime();
  return Number.isFinite(t) ? t : null;
};

/**
 * 选题定时采集三层节奏（梦媒侧调度）：
 *  ① 每 interval 分钟一轮轻量检查：热词检查 + 赛道趋势增量（mode=incremental，
 *     网关侧 hash 未变应直接跳过、0 成本；真抓受网关缓存 TTL 限频）。
 *  ② 距上次全量 >= full_interval 小时才跑付费关键词全量（mode=rules，
 *     与手动按规则采集同一入口、同一套已保存规则，参数逐轮固定、不带 force/时间戳）。
 *  ③ 日预算（COLLECT_DAILY_BUDGET）超限时全量降级为增量：只跑 hot_check+gxai_radar
 *     两层（天然免费），不跑 keyword_full 付费层，
 *     且不推进 last_full_ok，预算恢复后下一轮再补全量。
 *
 * 状态（last_ok / last_full_ok / retry_at）落 system_settings，重启不重新计时；
 * 首次启用时从 collect_runs 历史批次播种，避免刚手动采过又立刻付费全量。
 * 调度注册进 Scheduler Registry，3102 任务中心可见/启停/立即跑；
 * 注册间隔固定 60s 只做到期检查，真实节奏由配置中心分钟数决定，改配置不用重启。
 * 系统身份记账：userId=system:topic-schedule 透传网关风控归属，不绕限流。
 */

export interface TopicCollectDecision {
  due: boolean;
  mode: 'incremental' | 'rules';
  reason: string;
  full_due: boolean;
  budget_downgraded: boolean;
}

export function decideTopicCollect(input: {
  now_ms: number;
  last_ok_at: string | null;
  last_full_ok_at: string | null;
  retry_at: string | null;
  interval_minutes: number;
  full_interval_hours: number;
  budget_exceeded: boolean;
  force?: boolean;
}): TopicCollectDecision {
  const retry = ts(input.retry_at);
  const lastOk = ts(input.last_ok_at);
  const lastFull = ts(input.last_full_ok_at);
  const fullDue = lastFull == null
    || input.now_ms - lastFull >= input.full_interval_hours * 3600_000;
  const mode = fullDue && !input.budget_exceeded ? 'rules' : 'incremental';
  const base = { mode, full_due: fullDue, budget_downgraded: fullDue && input.budget_exceeded } as const;
  if (input.force) return { ...base, due: true, reason: 'manual_force' };
  if (retry != null && input.now_ms < retry) return { ...base, due: false, reason: 'retry_gate' };
  if (lastOk != null && input.now_ms - lastOk < input.interval_minutes * 60_000) {
    return { ...base, due: false, reason: 'not_due' };
  }
  return { ...base, due: true, reason: fullDue ? 'full_due' : 'interval_due' };
}

export function parseWorkspaceList(raw: string): string[] {
  return String(raw ?? '').split(/[,，\s]/).map((s) => s.trim()).filter(Boolean);
}

export function nextSyncAt(input: {
  enabled: boolean;
  now_ms: number;
  last_ok_at: string | null;
  retry_at: string | null;
  interval_minutes: number;
}): string | null {
  if (!input.enabled) return null;
  const retry = ts(input.retry_at);
  if (retry != null && retry > input.now_ms) return new Date(retry).toISOString();
  const lastOk = ts(input.last_ok_at);
  if (lastOk == null) return new Date(input.now_ms).toISOString();
  return new Date(Math.max(input.now_ms, lastOk + input.interval_minutes * 60_000)).toISOString();
}

@Injectable()
export class TopicCollectScheduleService implements OnModuleInit {
  private readonly logger = new Logger(TopicCollectScheduleService.name);
  private running = false;

  constructor(
    private readonly db: StorageService,
    private readonly config: ConfigService,
    private readonly sources: SourcesService,
    private readonly jobs: JobsService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  onModuleInit() {
    this.realtime?.registerTask({
      id: 'topic-collect',
      title: '选题定时采集（热词/趋势增量 · 全量按配置间隔）',
      intervalMs: 60_000,
      run: (trigger) => this.tick(trigger),
    });
    this.logger.log(
      `选题定时采集已注册 · 开关 ${this.enabled() ? 'on' : 'off'} · 增量每 ${this.intervalMinutes()} 分钟 · 全量每 ${this.fullIntervalHours()} 小时`,
    );
  }

  // ── 配置（3102 配置中心，env 仅部署默认回落） ──────────────

  enabled() { return this.config.getBool('TOPIC_COLLECT_ENABLED', true); }

  intervalMinutes() {
    const n = this.config.getNumber('TOPIC_COLLECT_INTERVAL_MINUTES', 30);
    return Math.max(5, Math.min(1440, Math.round(n)));
  }

  fullIntervalHours() {
    const n = this.config.getNumber('TOPIC_COLLECT_FULL_INTERVAL_HOURS', 12);
    return Math.max(1, Math.min(168, Math.round(n)));
  }

  /** 日预算（元）：0 = 不限；未配置回落注册表默认 20 */
  dailyBudgetYuan() {
    const raw = String(this.config.get('COLLECT_DAILY_BUDGET') ?? '').trim();
    const n = Number(raw);
    return raw !== '' && Number.isFinite(n) && n >= 0 ? n : 20;
  }

  /** 今日网关成本（分）：读 collect_usage_log 记账，与风控/成本账同源 */
  spentTodayFen(): number {
    try {
      const dayStart = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
      const row = this.db.get(
        'SELECT COALESCE(SUM(cost_fen),0) AS n FROM collect_usage_log WHERE created_at >= ?',
        dayStart,
      ) as any;
      return Math.max(0, Math.round(Number(row?.n ?? 0)) || 0);
    } catch { return 0; }
  }

  budgetExceeded() {
    const budget = this.dailyBudgetYuan();
    return budget > 0 && this.spentTodayFen() >= budget * 100;
  }

  // ── 目标工作台：空 = 只跑主工作台（选题素材最多的非演示台） ──

  targetWorkspaces(): Array<{ id: string; name: string }> {
    let all: Array<{ id: string; name: string; n: number; owner_id: string; collect_rules: string }> = [];
    try {
      all = this.db.all(
        `SELECT w.id, w.name, w.owner_id, ws.collect_rules, COUNT(s.id) AS n
           FROM workspaces w
           LEFT JOIN sources s ON s.workspace_id = w.id
           LEFT JOIN workspace_settings ws ON ws.workspace_id = w.id
          WHERE w.id NOT LIKE 'demo%'
          GROUP BY w.id ORDER BY n DESC, w.created_at ASC`,
      ) as any[];
    } catch { return []; }
    const configured = parseWorkspaceList(String(this.config.get('TOPIC_COLLECT_WORKSPACES') ?? ''));
    if (configured.length) {
      const picked = all.filter((w) => configured.some((c) => w.id === c || w.id.startsWith(c)));
      if (picked.length) return picked.map((w) => ({ id: w.id, name: w.name }));
      this.logger.warn('TOPIC_COLLECT_WORKSPACES 未匹配到任何工作台，回退到主工作台');
    }
    // 主工作台 = 非演示账号、已保存采集关键词、选题素材最多的台。
    // 只按素材数选会选到演示种子台（素材多但没关键词，定时跑只会每轮报错）。
    const eligible = all.filter((w) => {
      if (String(w.owner_id ?? '').includes('demo')) return false;
      try {
        const rules = JSON.parse(w.collect_rules || '{}');
        return Array.isArray(rules.keywords) && rules.keywords.some((k: any) => String(k ?? '').trim());
      } catch { return false; }
    });
    return (eligible.length ? eligible : all).slice(0, 1).map((w) => ({ id: w.id, name: w.name }));
  }

  // ── 状态落 DB（system_settings，逐工作台） ─────────────────

  private meta(workspaceId: string, key: string): string {
    try {
      this.config.ensureTable();
      const row = this.db.db.prepare('SELECT value FROM system_settings WHERE key=?')
        .get(`topic_collect_${key}:${workspaceId}`) as { value: string } | undefined;
      return row?.value ?? '';
    } catch { return ''; }
  }

  private setMeta(workspaceId: string, key: string, value: string) {
    try {
      this.config.ensureTable();
      this.db.db.prepare(
        `INSERT INTO system_settings (key,value,is_secret,updated_at) VALUES (?,?,0,?)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
      ).run(`topic_collect_${key}:${workspaceId}`, value, nowIso());
    } catch (e) {
      this.logger.warn(`选题定时状态落库失败：${(e as Error).message}`);
    }
  }

  private clearMeta(workspaceId: string, key: string) {
    try {
      this.db.db.prepare('DELETE FROM system_settings WHERE key=?')
        .run(`topic_collect_${key}:${workspaceId}`);
    } catch { /* 状态清理失败不影响采集本身 */ }
  }

  /** last_ok：元数据优先；首次启用从历史成功批次播种，重启/刚手动采过不立刻重跑 */
  private lastOkAt(workspaceId: string): string | null {
    const meta = this.meta(workspaceId, 'last_ok_at');
    if (meta) return meta;
    try {
      const row = this.db.get(
        `SELECT MAX(finished_at) AS at FROM collect_runs
          WHERE workspace_id = ? AND degraded = 0`,
        workspaceId,
      ) as any;
      return row?.at ? String(row.at) : null;
    } catch { return null; }
  }

  private lastFullOkAt(workspaceId: string): string | null {
    const meta = this.meta(workspaceId, 'last_full_ok_at');
    if (meta) return meta;
    try {
      const row = this.db.get(
        `SELECT MAX(finished_at) AS at FROM collect_runs
          WHERE workspace_id = ? AND mode = 'rules' AND degraded = 0`,
        workspaceId,
      ) as any;
      return row?.at ? String(row.at) : null;
    } catch { return null; }
  }

  private runningCollectionJob(workspaceId: string): string | null {
    try {
      const row = this.db.get(
        `SELECT id FROM jobs WHERE workspace_id = ? AND type = 'collection'
          AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1`,
        workspaceId,
      ) as any;
      return row?.id ? String(row.id) : null;
    } catch { return null; }
  }

  /** 给选题页看的同步状态（全下划线；不做实时假象，上次/下次都明示） */
  status(workspaceId: string) {
    const targets = this.targetWorkspaces();
    const isTarget = targets.some((w) => w.id === workspaceId);
    const lastOk = this.lastOkAt(workspaceId);
    const lastFull = this.lastFullOkAt(workspaceId);
    const retryAt = this.meta(workspaceId, 'retry_at') || null;
    const enabled = this.enabled() && isTarget;
    const lastFullTs = ts(lastFull);
    return {
      enabled,
      configured_enabled: this.enabled(),
      is_target_workspace: isTarget,
      interval_minutes: this.intervalMinutes(),
      full_interval_hours: this.fullIntervalHours(),
      last_sync_at: lastOk,
      last_full_sync_at: lastFull,
      next_sync_at: nextSyncAt({
        enabled, now_ms: Date.now(), last_ok_at: lastOk, retry_at: retryAt,
        interval_minutes: this.intervalMinutes(),
      }),
      next_full_sync_at: enabled
        ? new Date(Math.max(Date.now(), (lastFullTs ?? Date.now()) + this.fullIntervalHours() * 3600_000)).toISOString()
        : null,
      retry_at: retryAt && ts(retryAt) != null && ts(retryAt)! > Date.now() ? retryAt : null,
      running: this.running || !!this.runningCollectionJob(workspaceId),
      daily_budget_yuan: this.dailyBudgetYuan(),
      budget_exceeded: this.budgetExceeded(),
      workspaces: targets.map((w) => ({ id: w.id, name: w.name })),
    };
  }

  // ── 调度执行 ──────────────────────────────────────────────

  async tick(trigger: 'schedule' | 'manual' = 'schedule') {
    if (this.running) return { ok: true, skipped: true, reason: 'already_running' };
    if (trigger === 'schedule' && !this.enabled()) {
      return { ok: true, skipped: true, reason: 'disabled' };
    }
    this.running = true;
    try {
      const results: any[] = [];
      for (const ws of this.targetWorkspaces()) {
        results.push(await this.runWorkspace(ws.id, trigger));
      }
      const failed = results.filter((r) => r && r.ok === false);
      return { ok: failed.length === 0, trigger, results };
    } finally {
      this.running = false;
    }
  }

  private async runWorkspace(workspaceId: string, trigger: 'schedule' | 'manual') {
    const decision = decideTopicCollect({
      now_ms: Date.now(),
      last_ok_at: this.lastOkAt(workspaceId),
      last_full_ok_at: this.lastFullOkAt(workspaceId),
      retry_at: this.meta(workspaceId, 'retry_at') || null,
      interval_minutes: this.intervalMinutes(),
      full_interval_hours: this.fullIntervalHours(),
      budget_exceeded: this.budgetExceeded(),
      force: trigger === 'manual',
    });
    if (!decision.due) return { ok: true, workspace_id: workspaceId, skipped: true, reason: decision.reason };

    const runningJob = this.runningCollectionJob(workspaceId);
    if (runningJob) {
      return { ok: true, workspace_id: workspaceId, skipped: true, reason: 'collection_running', job_id: runningJob };
    }

    const startedAt = nowIso();
    this.setMeta(workspaceId, 'last_run_at', startedAt);
    try {
      const out: any = this.sources.collect(workspaceId, { mode: decision.mode }, {
        ip: '',
        userId: 'system:topic-schedule',
        trigger,
        budget_downgraded: decision.budget_downgraded,
      });
      if (out?.already_running) {
        return { ok: true, workspace_id: workspaceId, skipped: true, reason: 'collection_running', job_id: out.job_id };
      }
      const job = await this.waitJob(workspaceId, String(out?.job_id ?? ''));
      const result = job?.result ?? {};
      const ok = job?.status === 'success' && !result.degraded;
      const finishedAt = nowIso();
      const summary = {
        trigger, mode: decision.mode, reason: decision.reason,
        budget_downgraded: decision.budget_downgraded,
        started_at: startedAt, finished_at: finishedAt, job_id: out?.job_id ?? null,
        added: Number(result.added ?? 0), updated: Number(result.updated ?? 0),
        fetched: Number(result.fetched ?? 0), degraded: Boolean(result.degraded),
        backoff_calls: Number(result.backoff_calls ?? 0),
        unchanged_calls: Number(result.unchanged_calls ?? 0),
        cost_fen: Number(result.cost_fen ?? 0),
        status: ok ? 'done' : 'error',
        error: job?.status !== 'success' ? String(job?.error ?? '采集任务失败') : (result.reason ?? ''),
      };
      this.setMeta(workspaceId, 'last_result', JSON.stringify(summary));
      if (ok) {
        this.clearMeta(workspaceId, 'retry_at');
        this.setMeta(workspaceId, 'last_ok_at', finishedAt);
        // 全量轮全部命中退避跳过：不计失败，但全量没真跑完，不推进 last_full_ok，退避后补跑
        if (decision.mode === 'rules' && !result.backoff_skipped) this.setMeta(workspaceId, 'last_full_ok_at', finishedAt);
        this.logger.log(
          `选题定时采集完成（${workspaceId} ${decision.mode}）：新增 ${summary.added} 更新 ${summary.updated} 返回 ${summary.fetched}`,
        );
      } else {
        // 失败不推进 last_ok/last_full_ok；重试闸门 = 一个增量间隔，避免每分钟撞上游
        const retryAt = new Date(Date.now() + this.intervalMinutes() * 60_000).toISOString();
        this.setMeta(workspaceId, 'retry_at', retryAt);
        this.logger.warn(`选题定时采集失败（${workspaceId} ${decision.mode}），${retryAt} 后重试：${summary.error}`);
      }
      return { ok, workspace_id: workspaceId, ...summary };
    } catch (e) {
      const retryAt = new Date(Date.now() + this.intervalMinutes() * 60_000).toISOString();
      this.setMeta(workspaceId, 'retry_at', retryAt);
      this.setMeta(workspaceId, 'last_result', JSON.stringify({
        trigger, mode: decision.mode, started_at: startedAt, finished_at: nowIso(),
        status: 'error', error: (e as Error).message,
      }));
      this.logger.warn(`选题定时采集异常（${workspaceId} ${decision.mode}）：${(e as Error).message}`);
      return { ok: false, workspace_id: workspaceId, mode: decision.mode, error: (e as Error).message, retry_at: retryAt };
    }
  }

  /** 等采集 job 到终态（最长 30 分钟）；超时不推进计时，下一轮闸门后重试 */
  private async waitJob(workspaceId: string, jobId: string) {
    if (!jobId) throw new Error('采集任务未创建');
    const deadline = Date.now() + 30 * 60_000;
    for (;;) {
      const job: any = this.jobs.detail(jobId, workspaceId);
      if (['success', 'failed', 'cancelled'].includes(String(job?.status))) return job;
      if (Date.now() > deadline) throw new Error('采集任务超时（30 分钟未完成）');
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}
