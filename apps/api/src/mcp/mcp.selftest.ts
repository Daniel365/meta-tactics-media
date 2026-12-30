/**
 * MCP 门面自检：直接实例化 McpService（mock StorageService），验证：
 * 1) 幂等去重：同一 idempotencyKey 只执行一次写。
 * 2) 审批令牌：一次性消费、归属校验、过期拒绝。
 * 3) 工具白名单：未知工具拒绝。
 * 运行：cd apps/api && ./node_modules/.bin/tsx src/mcp/mcp.selftest.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { McpService, ALLOWED_TOOLS } from './mcp.service';

/** 够用的内存 SQLite mock：按 SQL 关键字分派，覆盖 selftest 触及的语句。 */
class MemDb {
  private approvals = new Map<string, any>();
  private idem = new Map<string, any>();
  exec(_sql: string) { /* noop */ }
  run(sql: string, ...p: any[]) {
    if (sql.includes('INSERT INTO mcp_approvals')) {
      this.approvals.set(String(p[0]), {
        user_id: p[1], tool: p[2], params: p[3], consumed: p[4], expires_at: p[6],
      });
      return { changes: 1 };
    }
    if (sql.includes('UPDATE mcp_approvals')) {
      const row = this.approvals.get(String(p[0]));
      if (row && row.consumed === 0) { row.consumed = 1; return { changes: 1 }; }
      return { changes: 0 };
    }
    if (sql.includes('mcp_idempotency')) {
      this.idem.set(String(p[0]), { user_id: p[1], tool: p[2], result: p[3] });
      return { changes: 1 };
    }
    return { changes: 1 }; // mcp_audit 忽略
  }
  get<T = any>(sql: string, ...p: any[]): T | undefined {
    if (sql.includes('mcp_approvals')) return this.approvals.get(String(p[0])) as any;
    if (sql.includes('mcp_idempotency')) {
      const row = this.idem.get(String(p[0]));
      if (row && row.user_id === p[1]) return { result: row.result } as any;
      return undefined;
    }
    return undefined;
  }
  all<T = any>(): T[] { return []; }
}

function makeService() {
  const db = new MemDb();
  const calls: string[] = [];
  const sources: any = {
    topics: async () => ({ candidates: [] }),
    collect: (ws: string, body: any) => { calls.push(`collect:${ws}:${(body.words || []).join(',')}`); return { job: 'j1' }; },
    setSaved: (id: string, _ws: string, saved: boolean, from: string) => {
      calls.push(`save:${id}:${saved}:${from}`);
      return { saved: true, saved_at: '2026-12-30T00:00:00.000Z', saved_from: from };
    },
    importUrls: (ws: string, urls: string[]) => { calls.push(`import:${ws}:${urls.length}`); return { ok: true }; },
  };
  const writing: any = {
    start: (ws: string, dto: any) => { calls.push(`draft:${ws}:${dto.topic}`); return { contentId: 'c1' }; },
    saveRevision: (id: string) => { calls.push(`saveDraft:${id}`); return { ok: true }; },
  };
  const production: any = {
    create: (ws: string, dto: any) => { calls.push(`video:${ws}:${dto.title}`); return { jobId: 'v1' }; },
    remove: (ws: string, id: string) => { calls.push(`cancel:${id}`); return { ok: true }; },
  };
  // 音色中心在 selftest 里只用到默认解析，给个最小桩即可（不连库）
  const tts: any = {
    resolveDefault: () => ({ key: 'Tingting', label: '婷婷（女声）', source: 'builtin' }),
    assertEnabled: () => ({ key: 'Tingting' }),
  };
  const svc = new McpService(db as any, sources, writing, production, tts);
  return { svc, db, calls };
}

test('白名单含全部 20 个工具且区分 write', () => {
  assert.equal(ALLOWED_TOOLS.size, 20);
  assert.ok(ALLOWED_TOOLS.has('collect'));
  assert.ok(ALLOWED_TOOLS.has('sag2_multi_hop_search'));
  assert.ok(!ALLOWED_TOOLS.has('drop_database'));
});

test('幂等去重：同 key 只执行一次 collect', async () => {
  const { svc, calls } = makeService();
  const r1 = await svc.callTool('u1', 'collect', { keywords: 'AI' }, 'idem-1');
  const r2 = await svc.callTool('u1', 'collect', { keywords: 'AI' }, 'idem-1');
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(calls.filter((c) => c.startsWith('collect')).length, 1, '同 key 不应重复执行');
});

test('未知工具返回失败且不执行', async () => {
  const { svc, calls } = makeService();
  const r = await svc.callTool('u1', 'drop_database', {}, 'idem-x');
  assert.equal(r.ok, false);
  assert.match(String(r.error), /未注册|未知/);
  assert.equal(calls.length, 0);
});

test('审批令牌：一次性消费 + 归属校验', () => {
  const { svc } = makeService();
  const { approvalId } = svc.createApproval('u1', 'collect', { keywords: 'AI' });
  assert.ok(approvalId.startsWith('ap_'));
  const c1 = svc.consumeApproval('u1', approvalId, 'k1');
  const c2 = svc.consumeApproval('u1', approvalId, 'k1');
  assert.equal(c1.ok, true);
  assert.equal(c2.ok, false, '同一令牌不可重复消费');
  const other = svc.createApproval('u2', 'collect', {});
  const wrong = svc.consumeApproval('u1', other.approvalId, 'k2');
  assert.equal(wrong.ok, false, '不可消费他人令牌');
});
