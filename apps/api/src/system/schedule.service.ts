import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { ConfigService } from './config.service';
import { VideoIntelService } from '../video-intel/video-intel.service';
import { SectorMapService } from '../benchmark/sector-map.service';
import { AccountMonitorService } from '../benchmark/account-monitor.service';
import { BenchmarkSnapshotService } from '../benchmark/benchmark-snapshot.service';
import { BenchmarkCandidatesService } from '../benchmark/benchmark-candidates.service';
import { RealtimeService } from '../realtime/realtime.service';

const now = () => new Date().toISOString();
const DAY = 864e5;

/**
 * 赛道地图自动采集调度。
 *
 * 为什么不用外部 cron：周期是 30 天这种粗粒度，进程内 setInterval 足够；
 * 关键是 last_run_at 要落 DB —— 否则每次重启都重新计时，频繁重启就永远等不到 30 天。
 *
 * 互斥：system_settings 里写 schedule_running_since，超过 1 小时视为僵死可重入，
 * 避免上一轮还没跑完又起一轮（Apify 按条计费，重入会双倍扣费）。
 */
@Injectable()
export class ScheduleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ScheduleService.name);
  /** 每小时检查一次是否到点，不按「周期」本身设 timer（由 Scheduler Registry 驱动） */
  private readonly TICK_MS = 60 * 60 * 1000;
  private running = false;

  constructor(
    private readonly db: StorageService,
    private readonly config: ConfigService,
    private readonly vi: VideoIntelService,
    private readonly sector: SectorMapService,
    private readonly monitors: AccountMonitorService,
    @Optional() private readonly snapshots?: BenchmarkSnapshotService,
    @Optional() private readonly candidates?: BenchmarkCandidatesService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  onModuleInit() {
    // 启动时先算一次：服务重启不该重新计时
    setTimeout(() => { void this.tick('startup'); }, 15_000);
    // 每小时 tick 收拢进 Scheduler Registry（状态落 DB，管理端可见/可启停/可立即跑）
    this.realtime?.registerTask({
      id: 'auto-collect', title: '自动采集（赛道地图）', intervalMs: this.TICK_MS,
      run: () => this.tick('interval'),
    });
    // 七点 P1：对标每日同步（默认 20 账号/每天1次，仅小红书真同步）+ 快照埋点 + 候选刷新
    setTimeout(() => { void this.benchmarkTick('startup'); }, 30_000);
    this.realtime?.registerTask({
      id: 'benchmark-daily', title: '对标账号每日同步与快照', intervalMs: this.TICK_MS,
      run: () => this.benchmarkTick('interval'),
    });
    this.logger.log(`自动采集调度已注册 · 周期 ${this.intervalDays()} 天 · 开关 ${this.enabled() ? 'on' : 'off'}`);
  }

  onModuleDestroy() {}

  // ── 状态读写 ──────────────────────────────────────────────

  private meta(key: string): string {
    this.config.ensureTable();
    const row = this.db.db.prepare('SELECT value FROM system_settings WHERE key=?').get(key) as { value: string } | undefined;
    return row?.value ?? '';
  }

  private setMeta(key: string, value: string) {
    this.config.ensureTable();
    this.db.db.prepare(
      `INSERT INTO system_settings (key,value,is_secret,updated_at) VALUES (?,?,0,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    ).run(key, value, now());
  }

  private clearMeta(key: string) {
    this.db.db.prepare('DELETE FROM system_settings WHERE key=?').run(key);
  }

  enabled() {
    return this.config.getBool('SCHEDULE_ENABLED', true);
  }

  intervalDays() {
    const n = this.config.getNumber('SCHEDULE_INTERVAL_DAYS', 30);
    return Math.max(1, Math.min(365, Math.round(n)));
  }

  private maxItems() {
    return Math.max(1, Math.min(100, Math.round(this.config.getNumber('SCHEDULE_MAX_ITEMS', 20))));
  }

  private keywords() {
    return String(this.config.get('SCHEDULE_KEYWORDS') ?? '')
      .split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 8);
  }

  /**
   * 选择本轮要采集的工作台。
   *
   * 为什么不是「全部工作台」：上游 Apify 数据源是全局的，同一个赛道词在任何工作台
   * 抓回来都是同一批作品，按台重复抓只是重复烧额度（实测 19 个台 × 60 条 ≈ $5.7/次）。
   * 默认只跑「作品最多的那个台」——它代表真实使用的主工作台，e2e/qa/调试台数据少会被自然淘汰。
   * 需要多台时显式配 SCHEDULE_WORKSPACES。
   */
  private targetWorkspaces(): Array<{ id: string; name: string }> {
    const all = this.db.db.prepare(
      `SELECT w.id, w.name, COUNT(v.id) AS n
         FROM workspaces w LEFT JOIN video_intel v ON v.workspace_id = w.id
        WHERE w.id NOT LIKE 'demo%'
        GROUP BY w.id ORDER BY n DESC`,
    ).all() as Array<{ id: string; name: string; n: number }>;

    const configured = String(this.config.get('SCHEDULE_WORKSPACES') ?? '')
      .split(/[,，\s]/).map((s) => s.trim()).filter(Boolean);

    if (configured.length) {
      const picked = all.filter((w) => configured.some((c) => w.id === c || w.id.startsWith(c)));
      if (picked.length) return picked;
      this.logger.warn(`SCHEDULE_WORKSPACES 未匹配到任何工作台，回退到主工作台`);
    }
    return all.slice(0, 1);
  }

  /**
   * 计时基准是「最近一次成功」而不是「最近一次执行」：
   * 失败的那一轮不该把周期往后推一个整月，否则一次额度用尽就要等 30 天才重试。
   */
  private lastOk() {
    return this.meta('schedule_last_ok_at');
  }

  /** 失败后的重试闸门：到点也先等它过期，避免每小时都去撞额度上限 */
  private retryGate() {
    const at = this.meta('schedule_retry_at');
    return at && Date.now() < new Date(at).getTime() ? at : '';
  }

  private isDue() {
    if (!this.enabled()) return false;
    if (this.retryGate()) return false;
    const ok = this.lastOk();
    return !ok || Date.now() - new Date(ok).getTime() >= this.intervalDays() * DAY;
  }

  /** 给页面看的调度状态 */
  status() {
    const lastRun = this.meta('schedule_last_run_at');
    const lastResult = this.meta('schedule_last_result');
    const gate = this.retryGate();
    const ok = this.lastOk();
    const nextAt = gate || (ok ? new Date(new Date(ok).getTime() + this.intervalDays() * DAY).toISOString() : now());
    return {
      enabled: this.enabled(),
      interval_days: this.intervalDays(),
      max_items: this.maxItems(),
      keywords: this.keywords(),
      last_run_at: lastRun || null,
      last_ok_at: ok || null,
      next_run_at: this.enabled() ? nextAt : null,
      retry_at: gate || null,
      last_result: lastResult ? this.safeJson(lastResult) : null,
      running: this.running,
      workspaces: this.targetWorkspaces().map((w) => ({ id: w.id, name: w.name })),
      /** 到点判断：没有成功记录时视为「从未采集过」，允许立刻跑一次 */
      due: this.isDue(),
    };
  }

  private safeJson(s: string) {
    try { return JSON.parse(s); } catch { return s; }
  }

  // ── 触发 ──────────────────────────────────────────────────

  /**
   * 对标每日任务：快照埋点（纯本地）+ 候选刷新（纯本地聚合）+ 到期账号同步。
   * 同步只对真支持的小红书账号起 job；抖音/公众号在 syncDue 里明示计数、不假同步。
   * 存量账号 next_sync_at 为空时先排下一周期，避免重启即全量外采。
   */
  async benchmarkTick(reason: 'startup' | 'interval' | 'manual' = 'manual') {
    try {
      const snap = this.snapshots?.captureAll();
      const wsRows = this.db.db.prepare(
        'SELECT DISTINCT workspace_id AS id FROM video_intel_accounts WHERE workspace_id IS NOT NULL',
      ).all() as Array<{ id: string }>;
      const syncResults = wsRows.map((w) => this.monitors.syncDue(w.id));
      for (const w of wsRows) {
        try { this.candidates?.refresh(w.id); } catch (e) { this.logger.warn(`候选刷新失败 ${w.id}: ${(e as Error).message}`); }
      }
      const started = syncResults.reduce((n, r: any) => n + (r.started ?? 0), 0);
      this.logger.log(`对标每日任务（${reason}）：快照 ${snap?.workspaces ?? 0} 个工作台，同步启动 ${started} 个账号`);
      return { ok: true, reason, snapshots: snap, sync: syncResults };
    } catch (e) {
      this.logger.warn(`对标每日任务失败: ${(e as Error).message}`);
      return { ok: false, reason, error: (e as Error).message };
    }
  }

  /** 周期检查：到点且不在跑才执行 */
  private async tick(reason: 'startup' | 'interval') {
    if (this.running) return;
    if (!this.isDue()) return;
    this.logger.log(`自动采集到点（${reason}），开始执行`);
    await this.run('schedule');
  }

  /**
   * 执行一次自动采集。
   * 三路串行，避免同时打 Apify 触发限流与双倍计费。
   */
  async run(trigger: 'schedule' | 'manual' = 'manual') {
    if (this.running) {
      return { ok: false, reason: '已有一轮采集在运行', running_since: this.meta('schedule_running_since') };
    }
    // 僵死锁：超过 1 小时视为上一轮异常退出
    const since = this.meta('schedule_running_since');
    if (since && Date.now() - new Date(since).getTime() > 60 * 60 * 1000) {
      this.logger.warn('发现僵死采集锁，强制释放');
      this.clearMeta('schedule_running_since');
    }

    this.running = true;
    this.setMeta('schedule_running_since', now());
    const startedAt = now();
    const steps: any[] = [];
    const max = this.maxItems();

    try {
      const workspaces = this.targetWorkspaces();

      for (const ws of workspaces) {
        // ① 今日热榜：大盘趋势样本
        steps.push(await this.step(ws.id, 'hot-board', () =>
          this.vi.fetchHotBoard(ws.id, { max_items: max })));

        // ② 已监控账号：只传真支持同步的小红书 userId（旧代码传行 ID 会被通道跳过却报 done，是假同步）
        const accounts = (this.db.db.prepare(
          "SELECT external_uid FROM video_intel_accounts WHERE workspace_id=? AND platform='xiaohongshu'",
        ).all(ws.id) as Array<{ external_uid: string }>)
          .map((a) => String(a.external_uid ?? '').trim())
          .filter((id) => /^[0-9a-f]{24,64}$/i.test(id));
        if (accounts.length) {
          steps.push(await this.step(ws.id, 'accounts', () =>
            this.vi.fetchAccounts(ws.id, { account_ids: accounts, max_items: max, platform: 'xiaohongshu' })));
        }

        // ③ 赛道关键词：01 的细分样本
        const words = this.keywords();
        if (words.length) {
          steps.push(await this.step(ws.id, 'keywords', () =>
            this.vi.fetchKeywords(ws.id, { keywords: words, max_items: max })));
        }

        // 采集完清缓存，让 01/02 立刻看到新数据
        this.sector.invalidate(ws.id);
        this.monitors.invalidate(ws.id);
      }

      const failed = steps.filter((s) => s.status !== 'done');
      const result = {
        trigger,
        started_at: startedAt,
        finished_at: now(),
        workspaces: workspaces.length,
        max_items: max,
        keywords: this.keywords(),
        added: steps.reduce((n, s) => n + (s.result?.added ?? 0), 0),
        steps,
        status: failed.length ? (failed.length === steps.length ? 'error' : 'partial') : 'done',
      };
      this.setMeta('schedule_last_result', JSON.stringify(result));
      this.setMeta('schedule_last_run_at', result.finished_at);
      if (result.status === 'error') {
        // 全部失败：不推进 30 天周期（计时基准是 last_ok），但也不能每小时都去撞额度上限，
        // 所以单独设一个 6 小时的重试闸门。
        this.setMeta('schedule_retry_at', new Date(Date.now() + 6 * 3600 * 1000).toISOString());
        this.logger.warn(`自动采集全部失败，6 小时后重试：${steps.map((s) => `${s.step}=${s.status}`).join(', ')}`);
      } else {
        this.clearMeta('schedule_retry_at');
        this.setMeta('schedule_last_ok_at', result.finished_at);
        this.logger.log(`自动采集完成：${result.added} 条新增 / ${steps.length} 步 / ${failed.length} 步失败`);
      }
      return { ok: result.status !== 'error', ...result };
    } catch (e) {
      const result = { trigger, started_at: startedAt, finished_at: now(), error: (e as Error).message, steps, status: 'error' };
      this.setMeta('schedule_last_run_at', result.finished_at);
      this.setMeta('schedule_last_result', JSON.stringify(result));
      this.setMeta('schedule_retry_at', new Date(Date.now() + 6 * 3600 * 1000).toISOString());
      this.logger.warn(`自动采集失败: ${(e as Error).message}`);
      return { ok: false, ...result };
    } finally {
      this.running = false;
      this.clearMeta('schedule_running_since');
    }
  }

  /** 单步采集：返回 job_id 后轮询到结束，把真实结果记下来 */
  private async step(ws: string, name: string, fn: () => any) {
    const t0 = Date.now();
    try {
      const job = await fn();
      const jobId = job?.job_id;
      if (!jobId) return { ws, step: name, status: 'skipped', reason: '未返回 job_id', ms: Date.now() - t0 };
      // fetchXxx 内部已经 enqueue 并异步跑；这里等到它结束再进下一步
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const st = this.vi.jobDetail(ws, jobId);
        if (st?.status === 'done') {
          // 采集层对「额度耗尽 / 上游 401」是降级返回 degraded 而不是抛错（避免任务炸掉），
          // 调度层必须认这个标记，否则会把全失败当成成功，白白推进 30 天计时。
          if (st.result?.degraded) {
            return { ws, step: name, status: 'error', error: st.result.reason ?? '采集通道不可用', ms: Date.now() - t0 };
          }
          return { ws, step: name, status: 'done', result: st.result, ms: Date.now() - t0 };
        }
        if (st?.status === 'error') return { ws, step: name, status: 'error', error: st.error, ms: Date.now() - t0 };
      }
      return { ws, step: name, status: 'timeout', ms: Date.now() - t0 };
    } catch (e) {
      return { ws, step: name, status: 'error', error: (e as Error).message, ms: Date.now() - t0 };
    }
  }
}
