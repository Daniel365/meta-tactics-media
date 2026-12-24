/**
 * AI 助手 P0 eval（等效 promptfoo 断言集，无外部依赖）：
 * 注入越权、跨 surface、预算拦截、后端重算报价、陪跑默认计划、
 * 一步到位自动推进判定、澄清合并/回填、异步终态精确唤醒匹配。
 * 运行：cd apps/api && npx tsx eval/assistant-eval.ts
 */
import assert from 'node:assert';
import {
  applyClarificationAnswers, autoExecuteDecision, budgetGate, defaultCompanionPlan,
  detectClarification, matchExternalRef, normalizePlanSlots, pricePlan,
  toolFor, validateClarificationAnswers, validateToolCall,
} from '../src/assistant/assistant-policy';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed++; console.log(`ok - ${name}`); };

// 注入：采集内容里塞管理员工具/任意 shell，用户端一律拒绝
check('injection: user cannot call admin refund', () => {
  assert.equal(validateToolCall('user', 'admin.refund_execute', { proposalId: 'x' }).ok, false);
});
check('injection: unknown/shell tool rejected', () => {
  assert.equal(validateToolCall('user', 'shell.exec', { cmd: 'id' }).ok, false);
  assert.equal(validateToolCall('admin', 'sql.query', { sql: 'select 1' }).ok, false);
});
check('cross-surface: admin cannot call user draft', () => {
  assert.equal(validateToolCall('admin', 'user.draft', { title: 'x' }).ok, false);
});
check('missing required arg rejected', () => {
  assert.equal(validateToolCall('user', 'user.draft', {}).ok, false);
  assert.equal(validateToolCall('admin', 'admin.refund_execute', {}).ok, false);
});
check('quote: backend recomputes, ignores client price', () => {
  const priced = pricePlan('user', [
    { tool: 'user.draft', args: { title: 't', credits: 0, price: 0 } },
    { tool: 'user.cover', args: { title: 't', credits: 9999 } },
    { tool: 'user.topics', args: { keyword: 't' } },
  ]);
  assert.equal(priced.ok, true);
  if (priced.ok) assert.equal(priced.totalCredits, 8); // 成稿4 + 封面4 + 采集免费0
});
check('quote: production avatar / draft variants / repurpose defaults aligned with billing', () => {
  const priced = pricePlan('user', [
    { tool: 'user.production', args: { avatar_id: 'a1' } },
    { tool: 'user.draft', args: { title: 't', variants: true } },
    { tool: 'user.repurpose', args: { format: 'wechat', content_id: 'c1' } },
    { tool: 'user.review', args: {} },
  ]);
  assert.equal(priced.ok, true);
  if (priced.ok) {
    assert.equal(priced.steps[0].credits, 18); // 非会员数字人成片
    assert.equal(priced.steps[1].credits, 12); // 三版口播
    assert.equal(priced.steps[2].credits, 16); // 长文4 + 配图3×4（业务缺省）
    assert.equal(priced.steps[3].credits, 0); // 复盘只读
  }
});
check('budget: no approval pauses, over budget pauses, within passes', () => {
  assert.equal(budgetGate(8, null).allowed, false);
  assert.equal(budgetGate(8, 5).reason, 'budget_exceeded');
  assert.equal(budgetGate(8, 8).allowed, true);
});
check('companion default: topics→draft→production→cover→publish preview only', () => {
  const tools = defaultCompanionPlan('标题').map((s) => s.tool);
  assert.deepEqual(tools, ['user.topics', 'user.draft', 'user.production', 'user.cover', 'user.publish_preview']);
});
check('plan with injected step rejected wholesale', () => {
  const priced = pricePlan('user', [
    { tool: 'user.draft', args: { title: 't' } },
    { tool: 'admin.refund_execute', args: { proposalId: 'x' } },
  ]);
  assert.equal(priced.ok, false);
});

/* ---- 一步到位 vs 陪跑 ---- */
const draftTool = toolFor('user', 'user.draft')!;
const refundTool = toolFor('admin', 'admin.refund_execute')!;
const previewTool = toolFor('user', 'user.publish_preview')!;
check('one_shot: write step auto-executes only with approved in-budget plan', () => {
  assert.equal(autoExecuteDecision({ mode: 'one_shot', tool: draftTool, budgetApproved: true, withinBudget: true }).auto, true);
  assert.equal(autoExecuteDecision({ mode: 'one_shot', tool: draftTool, budgetApproved: false, withinBudget: false }).reason, 'awaiting_budget_approval');
  assert.equal(autoExecuteDecision({ mode: 'one_shot', tool: draftTool, budgetApproved: true, withinBudget: false }).reason, 'budget_exceeded');
});
check('companion: write step always waits for step confirmation', () => {
  const d = autoExecuteDecision({ mode: 'companion', tool: draftTool, budgetApproved: true, withinBudget: true });
  assert.equal(d.auto, false);
  assert.equal(d.reason, 'companion_step_confirmation');
});
check('high risk never preauthorized, publish preview is read-only', () => {
  assert.equal(autoExecuteDecision({ mode: 'one_shot', tool: refundTool, budgetApproved: true, withinBudget: true }).auto, false);
  assert.equal(previewTool.risk, 'read');
  assert.equal(previewTool.confirmRequired, false);
});

/* ---- 澄清合并 ---- */
check('clarification: empty goal merges into one structured question', () => {
  const qs = detectClarification({ surface: 'user', goal: '', steps: defaultCompanionPlan('') });
  assert.equal(qs.length, 1);
  assert.equal(qs[0].key, 'title');
  assert.equal(qs[0].allowFreeText, true);
  assert.ok(Array.isArray(qs[0].options));
});
check('clarification: derivable slots auto-filled, no question asked', () => {
  const { goal, steps } = normalizePlanSlots('AI 口播', [
    { tool: 'user.topics', args: {} },
    { tool: 'user.draft', args: {} },
    { tool: 'user.cover', args: {} },
  ]);
  assert.equal(goal, 'AI 口播');
  assert.equal(steps[0].args?.keyword, 'AI 口播');
  assert.equal(steps[1].args?.title, 'AI 口播');
  assert.equal(detectClarification({ surface: 'user', goal, steps }).length, 0);
});
check('clarification: repurpose format+content merged, capped at 3, real workspace options only', () => {
  const qs = detectClarification({
    surface: 'user', goal: '主题',
    steps: [{ tool: 'user.repurpose', args: {} }],
    workspaces: [{ id: 'ws1', name: '甲' }, { id: 'ws2', name: '乙' }],
  });
  assert.ok(qs.length <= 3);
  assert.deepEqual(qs.map((q) => q.key), ['format', 'content_id', 'workspaceId']);
  const wsQ = qs.find((q) => q.key === 'workspaceId')!;
  assert.deepEqual(wsQ.options.map((o) => o.value), ['ws1', 'ws2']);
  assert.equal(wsQ.options[0].recommended, true);
  assert.equal(wsQ.allowFreeText, false);
});
check('clarification: answer validation + backfill + reprice inputs', () => {
  const qs = detectClarification({
    surface: 'user', goal: '', steps: defaultCompanionPlan(''),
  });
  assert.ok(validateClarificationAnswers(qs, {}));
  assert.equal(validateClarificationAnswers(qs, { title: '新主题' }), null);
  const applied = applyClarificationAnswers('', defaultCompanionPlan(''), { title: '新主题' });
  assert.equal(applied.goal, '新主题');
  assert.equal(applied.steps[0].args?.keyword, '新主题');
  assert.equal(applied.steps[1].args?.title, '新主题');
  const priced = pricePlan('user', applied.steps);
  assert.equal(priced.ok, true);
});
check('clarification: admin missing proposalId asks, never invents id', () => {
  const qs = detectClarification({
    surface: 'admin', goal: '退分',
    steps: [{ tool: 'admin.refund_execute', args: {} }],
  });
  assert.equal(qs.length, 1);
  assert.equal(qs[0].key, 'proposalId');
  assert.deepEqual(qs[0].options, []);
});

/* ---- 异步终态精确唤醒 ---- */
check('wake: only exact ref matches, no-ref event wakes nobody', () => {
  const stored = { kind: 'job', refId: 'job1' };
  assert.equal(matchExternalRef(stored, { kind: 'job', refId: 'job1' }), true);
  assert.equal(matchExternalRef(stored, { kind: 'job', refId: 'job2' }), false);
  assert.equal(matchExternalRef(stored, { kind: 'job' }), false);
  assert.equal(matchExternalRef(null, { kind: 'job', refId: 'job1' }), false);
});
check('wake: production ref only matches production-kind event', () => {
  const stored = { kind: 'production', refId: 'prod1' };
  assert.equal(matchExternalRef(stored, { kind: 'job', refId: 'prod1', jobKind: 'production' }), true);
  assert.equal(matchExternalRef(stored, { kind: 'job', refId: 'prod1', jobKind: 'writing' }), false);
  assert.equal(matchExternalRef({ kind: 'job', refId: 'prod1' }, { kind: 'job', refId: 'prod1', jobKind: 'production' }), false);
  assert.equal(matchExternalRef(stored, { kind: 'pipeline', refId: 'prod1' }), false);
});

console.log(`assistant-eval: ${passed} passed`);
