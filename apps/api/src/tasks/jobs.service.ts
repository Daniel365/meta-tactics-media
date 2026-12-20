import { Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { StorageService, DEMO_USER_ID } from '../storage/storage.service';
import { BillingService } from '../billing/billing.service';
import { randomUUID } from 'node:crypto';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

export type JobType =
  | 'writing'
  | 'writing_variants'
  | 'transcription'
  | 'collection'
  | 'knowledge_analysis'
  | 'deep_article'
  | 'cover'
  | 'review';

@Injectable()
export class JobsService implements OnModuleInit {
  private readonly logger = new Logger(JobsService.name);
  constructor(
    private readonly db: StorageService,
    private readonly billing: BillingService,
  ) {}

  /**
   * 启动恢复：任务执行器存在内存 registry 里，进程一重启就没了。
   * 写进 jobs 表但没在本次进程跑完的任务会永远停在 queued/running —— 用户看到的就是
   * 「一直在进行中，点进去也不动」。启动时把这些残留任务统一标成失败并退分，
   * 让进度中心能把它归到「刚刚结束/失败」，而不是无限挂着。
   * （对齐 ProductionService.onModuleInit 的成片恢复策略。）
   */
  onModuleInit() {
    try {
      const stale = this.db.all<any>(
        "SELECT id, payload, credits, refunded, workspace_id FROM jobs WHERE status IN ('queued','running')",
      );
      let marked = 0;
      for (const job of stale) {
        let label = '任务';
        try { label = (JSON.parse(job.payload || '{}').__label as string) || '任务'; } catch { /* 保留默认 */ }
        const shouldRefund = Number(job.credits) > 0 && !job.refunded;
        this.db.tx(() => {
          this.db.run(
            "UPDATE jobs SET status='failed', error=?, refunded=?, finished_at=? WHERE id=? AND status IN ('queued','running')",
            '服务重启时任务中断，请重新发起。',
            shouldRefund ? 1 : Number(job.refunded || 0),
            now(),
            job.id,
          );
          if (shouldRefund) {
            this.billing.refund('refund', `${label} 服务重启中断自动退分`, job.credits, job.id, job.workspace_id);
          }
        });
        marked += 1;
      }
      if (marked) this.logger.warn(`启动恢复：处理了 ${marked} 条残留任务（标失败并退分）`);
    } catch (err) {
      this.logger.error(`启动恢复残留任务失败：${String(err)}`);
    }
  }

  /**
   * 建任务并异步执行。执行前已扣分；失败/取消自动退分。
   */
  enqueue(params: {
    workspaceId: string;
    type: JobType;
    label: string;
    credits: number;
    payload: any;
    run: () => Promise<any> | any;
  }) {
    const id = uid();
    this.db.run(
      'INSERT INTO jobs (id,workspace_id,user_id,type,status,credits,refunded,payload,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id,
      params.workspaceId,
      DEMO_USER_ID,
      params.type,
      'queued',
      params.credits,
      0,
      JSON.stringify({ ...params.payload, __label: params.label }),
      now(),
    );
    const registry = this.registry;
    registry.set(id, params.run);
    setImmediate(() => this.execute(id));
    return { id, credits: params.credits, status: 'queued' };
  }

  private registry = new Map<string, () => Promise<any> | any>();

  private async execute(id: string) {
    const job = this.db.get('SELECT * FROM jobs WHERE id = ?', id);
    if (!job) return;
    this.db.run('UPDATE jobs SET status=? WHERE id=?', 'running', id);
    const run = this.registry.get(id);
    try {
      if (!run) throw new Error('任务执行器缺失');
      const result = await run();
      // 降级交付（如「没取到视频直链，只给了文案」）不算完成承诺的服务，不该收钱。
      // 任务仍标 success——用户确实拿到了东西，前端要能展示；但 credits 退回去。
      const partial = Boolean(result && typeof result === 'object' && (result as any).partial);
      this.db.run(
        'UPDATE jobs SET status=?, result=?, finished_at=? WHERE id=?',
        'success',
        JSON.stringify(result ?? {}),
        now(),
        id,
      );
      if (partial && job.credits > 0) {
        const label = (JSON.parse(job.payload || '{}').__label as string) || '任务';
        try {
          this.db.tx(() => {
            this.db.run('UPDATE jobs SET refunded=1 WHERE id=?', id);
            this.billing.refund('refund', `${label} 降级交付自动退分`, job.credits, id, job.workspace_id);
          });
        } catch (refundErr: any) {
          // 退分失败不能把已经成功的任务改成失败，也不能让异常逃出去
          this.logger.error(`降级退分失败（任务仍是 success）：${refundErr?.message ?? String(refundErr)}`);
        }
      }
    } catch (e: any) {
      const label = (JSON.parse(job.payload || '{}').__label as string) || '任务';
      // 失败处理本身绝不能再抛：内层 tx 若崩（历史上是嵌套 BEGIN），异常逃出 setImmediate
      // 会杀掉整个 API 进程，用户看到的就是「点一下提取，服务直接挂」。
      try {
        this.db.tx(() => {
          this.db.run(
            'UPDATE jobs SET status=?, error=?, refunded=1, finished_at=? WHERE id=?',
            'failed',
            e?.message ?? String(e),
            now(),
            id,
          );
          this.billing.refund('refund', `${label} 失败自动退分`, job.credits, id, job.workspace_id);
        });
      } catch (nested: any) {
        // 退分失败也要把任务标成失败，否则前端会永远轮询 running
        try {
          this.db.run(
            'UPDATE jobs SET status=?, error=?, finished_at=? WHERE id=?',
            'failed',
            `${e?.message ?? String(e)}（退分失败：${nested?.message ?? String(nested)}）`,
            now(),
            id,
          );
        } catch { /* 数据库都不可写时只能放弃，但绝不向上抛 */ }
      }
    } finally {
      this.registry.delete(id);
    }
  }

  cancel(id: string, workspaceId?: string) {
    const job = workspaceId
      ? this.db.get('SELECT * FROM jobs WHERE id = ? AND workspace_id = ?', id, workspaceId)
      : this.db.get('SELECT * FROM jobs WHERE id = ?', id);
    if (!job) throw new NotFoundException('任务不存在');
    if (job.status === 'success' || job.status === 'failed') return this.detail(id, workspaceId);
    const label = (JSON.parse(job.payload || '{}').__label as string) || '任务';
    this.db.tx(() => {
      this.db.run(
        'UPDATE jobs SET status=?, error=?, refunded=1, finished_at=? WHERE id=?',
        'cancelled',
        '用户中断',
        now(),
        id,
      );
      this.billing.refund('refund', `${label} 用户中断退分`, job.credits, id, job.workspace_id);
    });
    return this.detail(id, workspaceId);
  }

  detail(id: string, workspaceId?: string) {
    const job = workspaceId
      ? this.db.get('SELECT * FROM jobs WHERE id = ? AND workspace_id = ?', id, workspaceId)
      : this.db.get('SELECT * FROM jobs WHERE id = ?', id);
    if (!job) throw new NotFoundException('任务不存在');
    return {
      id: job.id,
      type: job.type,
      status: job.status,
      credits: job.credits,
      refunded: !!job.refunded,
      error: job.error,
      payload: JSON.parse(job.payload || '{}'),
      result: job.result ? JSON.parse(job.result) : null,
      created_at: job.created_at,
      finished_at: job.finished_at,
    };
  }

  list(workspaceId: string, type?: string) {
    const rows = type
      ? this.db.all('SELECT * FROM jobs WHERE workspace_id=? AND type=? ORDER BY created_at DESC LIMIT 100', workspaceId, type)
      : this.db.all('SELECT * FROM jobs WHERE workspace_id=? ORDER BY created_at DESC LIMIT 100', workspaceId);
    return rows.map((j) => {
      const payload = JSON.parse(j.payload || '{}');
      return {
        id: j.id,
        type: j.type,
        status: j.status,
        credits: j.credits,
        refunded: !!j.refunded,
        error: j.error,
        label: payload.__label ?? '',
        payload,
        result: j.result ? JSON.parse(j.result) : null,
        created_at: j.created_at,
        finished_at: j.finished_at,
      };
    });
  }
}
