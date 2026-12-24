/**
 * AI 助手 P1 eval（用户侧后端）：发布本次预授权、项目记忆隔离、子 agent-as-tools。
 * 运行：cd apps/api && npx tsx src/assistant/assistant-p1-eval.ts
 * （文件所有权仅 assistant/*，故新用例放此处；P0 eval 仍在 eval/assistant-eval.ts）
 */
import assert from 'node:assert';
import {
  ASSISTANT_SUBAGENTS, autoExecuteDecision, canManageMemory, effectivePublishArgs,
  expertToolViolation, memoryVisibleTo, normalizeMemoryInput, normalizePublishPreauth,
  publishPreauthDecision, toolFor, validateToolCall,
  type AssistantMemoryRecord,
} from './assistant-policy';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed++; console.log(`ok - ${name}`); };

const publishTool = toolFor('user', 'user.publish')!;
const now = Date.now();
const windowStart = new Date(now - 3600_000).toISOString();
const windowEnd = new Date(now + 3600_000).toISOString();
const preauth = normalizePublishPreauth(
  { platforms: ['douyin'], accountIds: ['acc1'], windowStart, windowEnd, runId: 'forged', grantedBy: 'forged' },
  'run1', 'user1',
)!;

/* ---- 发布预授权：默认无、归一化、跨 run/过期无效 ---- */
check('publish preauth: default is none (not pre-checked)', () => {
  assert.equal(normalizePublishPreauth(undefined, 'run1', 'user1'), null);
  assert.equal(normalizePublishPreauth(null, 'run1', 'user1'), null);
});
check('publish preauth: runId/grantedBy only from backend, client forgery ignored', () => {
  assert.equal(preauth.runId, 'run1');
  assert.equal(preauth.grantedBy, 'user1');
});
check('publish preauth: incomplete preauth rejected loudly, not half-granted', () => {
  assert.throws(() => normalizePublishPreauth({ platforms: ['douyin'] }, 'run1', 'user1'));
  assert.throws(() => normalizePublishPreauth(
    { platforms: ['douyin'], accountIds: ['a'], windowStart: windowEnd, windowEnd: windowStart }, 'run1', 'user1'));
  assert.throws(() => normalizePublishPreauth(
    { platforms: ['douyin'], accountIds: ['a'], windowStart, windowEnd: new Date(now + 8 * 86400_000).toISOString() }, 'run1', 'user1'));
});

/* ---- 发布判定：无预授权必停、不匹配必停、匹配才放行 ---- */
const decide = (over: Partial<Parameters<typeof publishPreauthDecision>[0]> = {}) =>
  publishPreauthDecision({
    preauth, runId: 'run1', platforms: ['douyin'], accountIds: ['acc1'], nowMs: now, ...over,
  });
check('publish: no preauth must stop for confirmation', () => {
  const d = publishPreauthDecision({ preauth: null, runId: 'run1', platforms: ['douyin'], accountIds: ['acc1'] });
  assert.equal(d.allowed, false);
  assert.equal(d.reason, 'publish_no_preauth');
  const auto = autoExecuteDecision({
    mode: 'one_shot', tool: publishTool, budgetApproved: true, withinBudget: true, publishPreauth: d,
  });
  assert.equal(auto.auto, false);
});
check('publish: platform/account mismatch must stop', () => {
  assert.equal(decide({ platforms: ['xiaohongshu'] }).reason, 'publish_preauth_platform_mismatch');
  assert.equal(decide({ accountIds: ['acc2'] }).reason, 'publish_preauth_account_mismatch');
  assert.equal(decide({ platforms: [] }).allowed, false);
  assert.equal(decide({ accountIds: [] }).allowed, false);
  for (const d of [decide({ platforms: ['xiaohongshu'] }), decide({ accountIds: ['acc2'] })]) {
    assert.equal(autoExecuteDecision({
      mode: 'one_shot', tool: publishTool, budgetApproved: true, withinBudget: true, publishPreauth: d,
    }).auto, false);
  }
});
check('publish: expired / not-started / cross-run preauth invalid', () => {
  assert.equal(decide({ nowMs: now + 2 * 3600_000 }).reason, 'publish_preauth_expired');
  assert.equal(decide({ nowMs: now - 2 * 3600_000 }).reason, 'publish_preauth_window_not_started');
  assert.equal(decide({ runId: 'run2' }).reason, 'publish_preauth_cross_run');
  assert.equal(decide({ scheduledAt: new Date(now + 2 * 3600_000).toISOString() }).allowed, false);
});
check('publish: full match (platform+account+window, this run) is the only auto path', () => {
  const d = decide();
  assert.equal(d.allowed, true);
  // 陪跑模式下预授权同样免二次确认（预授权本身即本次确认）
  assert.equal(autoExecuteDecision({
    mode: 'companion', tool: publishTool, budgetApproved: false, withinBudget: false, publishPreauth: d,
  }).auto, true);
  // 显式要求确认时仍停
  assert.equal(autoExecuteDecision({
    mode: 'one_shot', tool: publishTool, budgetApproved: true, withinBudget: true,
    publishPreauth: d, args: { requireConfirmation: true },
  }).auto, false);
});
check('publish: step omitting platform/account inherits preauth limits exactly', () => {
  const eff = effectivePublishArgs({}, preauth);
  assert.deepEqual(eff.platforms, ['douyin']);
  assert.deepEqual(eff.accountIds, ['acc1']);
  assert.equal(publishPreauthDecision({ preauth, runId: 'run1', ...eff, nowMs: now }).allowed, true);
});

/* ---- 项目记忆：显式写入、不偷学、跨 owner 不可见/不可删 ---- */
const memory: AssistantMemoryRecord = {
  id: 'm1', surface: 'user', ownerId: 'user1', workspaceId: 'ws1', scope: 'project',
  key: 'banned_words', value: ['绝对'], source: 'explicit',
  expiresAt: null, createdAt: '', updatedAt: '',
};
check('memory: cross-owner invisible and undeletable, cross-surface too', () => {
  assert.equal(memoryVisibleTo(memory, { surface: 'user', id: 'user1' }, 'ws1'), true);
  assert.equal(memoryVisibleTo(memory, { surface: 'user', id: 'user2' }, 'ws1'), false);
  assert.equal(memoryVisibleTo(memory, { surface: 'admin', id: 'user1' }, 'ws1'), false);
  assert.equal(canManageMemory(memory, { surface: 'user', id: 'user2' }), false);
  assert.equal(canManageMemory(memory, { surface: 'user', id: 'user1' }), true);
});
check('memory: other workspace hidden, expired hidden but owner can still delete', () => {
  assert.equal(memoryVisibleTo(memory, { surface: 'user', id: 'user1' }, 'ws2'), false);
  const expired = { ...memory, expiresAt: new Date(now - 1000).toISOString() };
  assert.equal(memoryVisibleTo(expired, { surface: 'user', id: 'user1' }, 'ws1', now), false);
  assert.equal(canManageMemory(expired, { surface: 'user', id: 'user1' }), true);
});
check('memory: only explicit/confirmation sources writable (no silent learning)', () => {
  assert.equal(normalizeMemoryInput({ scope: 'project', key: 'audience', value: '宝妈' }).source, 'explicit');
  // 前端自由文本契约 {scope,content}：value=content、key 内容哈希派生（同文幂等、异文不覆盖）
  const noteA = normalizeMemoryInput({ scope: 'project', content: '账号定位是 AI 工具实测' });
  assert.equal(noteA.value, '账号定位是 AI 工具实测');
  assert.equal(noteA.key, normalizeMemoryInput({ scope: 'project', content: '账号定位是 AI 工具实测' }).key);
  assert.notEqual(noteA.key, normalizeMemoryInput({ scope: 'project', content: '受众是独立开发者' }).key);
  assert.throws(() => normalizeMemoryInput({ scope: 'project', content: '  ' }));
  assert.throws(() => normalizeMemoryInput({ key: 'x', value: 1, source: 'collection' }));
  assert.throws(() => normalizeMemoryInput({ key: 'x', value: 1, source: 'draft' }));
  assert.throws(() => normalizeMemoryInput({ scope: 'global', key: 'x', value: 1 }));
  assert.throws(() => normalizeMemoryInput({ key: 'x', value: 1, expiresAt: new Date(now - 1000).toISOString() }));
});

/* ---- 子 agent-as-tools：五专家、只读零成本、越权拒绝 ---- */
check('subagents: five experts listed, read-only, zero cost, structured io', () => {
  assert.deepEqual(ASSISTANT_SUBAGENTS.map((x) => x.role),
    ['选题策划', '编剧', '视觉导演', '分发运营', '复盘分析']);
  for (const x of ASSISTANT_SUBAGENTS) {
    assert.equal(x.readOnly, true);
    assert.equal(x.costCredits, 0);
    assert.ok(Object.keys(x.inputSchema).length > 0);
    assert.ok(Object.keys(x.outputSchema).length > 0);
    const tool = toolFor('user', x.tool)!;
    assert.equal(tool.confirmRequired, false);
    assert.equal(tool.risk, 'read');
  }
});
check('subagents: expert cannot call admin/write/publish tools or cross surface', () => {
  assert.ok(expertToolViolation({ tool: 'admin.refund_execute' }));
  assert.ok(expertToolViolation({ requestedTool: 'user.publish' }));
  assert.ok(expertToolViolation({ tool: 'user.draft' }));
  assert.ok(expertToolViolation({ surface: 'admin' }));
  assert.equal(expertToolViolation({ keyword: 'AI' }), null);
  // 注册表 surface 隔离：管理端调专家、用户端调管理员工具一律拒绝
  assert.equal(validateToolCall('admin', 'expert.topic_planner', {}).ok, false);
  assert.equal(validateToolCall('user', 'admin.refund_execute', { proposalId: 'x' }).ok, false);
  assert.equal(validateToolCall('admin', 'user.publish', {}).ok, false);
});

console.log(`assistant-p1-eval: ${passed} passed`);
