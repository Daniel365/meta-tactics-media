/**
 * 个人 Agent 纯策略自检（node dist/assistant/agent-policy.spec.js）：
 * 预算自授修复、自主三级、Planner 规则、模型 JSON 解析、定时/免打扰、批量聚合、client 验真分级。
 */
import assert from 'node:assert/strict';
import {
  aggregateBatchStatus, authorizationDecision, clientVerificationKind, fallbackPlan,
  goalProgress, inQuietHours, nextRunAt, normalizeAutonomyLevel, parseModelPlan,
  parseScheduleSpeech, rulePlan, scheduleDue, scheduleTemplatePlan,
  stepNeedsConfirmation, verifyRunOutcome, verifyStepOutcome,
} from './agent-policy';
import { toolContract, toolFor } from './assistant-policy';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

check('预算自授修复：无服务端授权不放行，命中封顶才放行', () => {
  const none = authorizationDecision({
    rules: [], action_type: 'run_pipeline', total_credits: 10,
    spent_today_credits: 0, autonomy_level: 'semi_auto',
  });
  assert.equal(none.allowed, false);
  const rule = {
    id: 'a1', action_type: 'run_pipeline', budget_cap_credits: 50,
    daily_cap_credits: 100, autonomy_level: 'semi_auto', enabled: true,
  };
  assert.equal(authorizationDecision({
    rules: [rule], action_type: 'run_pipeline', total_credits: 30,
    spent_today_credits: 60, autonomy_level: 'semi_auto',
  }).allowed, true);
  assert.equal(authorizationDecision({
    rules: [rule], action_type: 'run_pipeline', total_credits: 30,
    spent_today_credits: 80, autonomy_level: 'semi_auto',
  }).allowed, false); // 单日封顶
  assert.equal(authorizationDecision({
    rules: [rule], action_type: 'run_pipeline', total_credits: 60,
    spent_today_credits: 0, autonomy_level: 'semi_auto',
  }).allowed, false); // 单 run 封顶
  assert.equal(authorizationDecision({
    rules: [{ ...rule, action_type: 'publish', autonomy_level: 'full_auto' }],
    action_type: 'publish', total_credits: 0,
    spent_today_credits: 0, autonomy_level: 'full_auto',
  }).allowed, false); // 发布永不默认全自动
  assert.equal(authorizationDecision({
    rules: [{ ...rule, revoked_at: new Date().toISOString() }],
    action_type: 'run_pipeline', total_credits: 10,
    spent_today_credits: 0, autonomy_level: 'semi_auto',
  }).allowed, false);
});

check('自主三级：陪跑逐阶段、半自动超阈值停、发布永远停', () => {
  assert.equal(normalizeAutonomyLevel(undefined, 'one_shot'), 'semi_auto');
  assert.equal(stepNeedsConfirmation({
    autonomy_level: 'companion', tool: 'user.draft', risk: 'medium',
    credits: 4, semi_auto_threshold_credits: 20,
  }).stop, true);
  assert.equal(stepNeedsConfirmation({
    autonomy_level: 'semi_auto', tool: 'user.draft', risk: 'medium',
    credits: 4, semi_auto_threshold_credits: 20,
  }).stop, false);
  assert.equal(stepNeedsConfirmation({
    autonomy_level: 'semi_auto', tool: 'user.production', risk: 'medium',
    credits: 30, semi_auto_threshold_credits: 20,
  }).stop, true);
  assert.equal(stepNeedsConfirmation({
    autonomy_level: 'full_auto', tool: 'user.publish', risk: 'high',
    credits: 0, semi_auto_threshold_credits: 20,
  }).stop, true);
});

check('Planner 规则：半自动委托到待发布不含发布步', () => {
  const plan = rulePlan('半自动把 AI 工具避坑从选题跑到待发布');
  assert.ok(plan);
  assert.equal(plan!.plan_source, 'rule_pipeline');
  assert.deepEqual(plan!.steps.map((s) => s.tool), [
    'user.topics', 'user.draft', 'user.production', 'user.cover', 'user.publish_preview',
  ]);
  const video = rulePlan('DeepSeek 新模型来了，听说很强，做成视频');
  assert.equal(video!.plan_source, 'rule_one_shot_video');
  const q = rulePlan('你能做什么？');
  assert.equal(q!.steps.length, 0);
  assert.ok(q!.answer);
  assert.equal(rulePlan('随便聊聊天气'), null);
  // 热点分析意图：跳 /insights 带范围，不吞进选题
  const hot = rulePlan('看看这周热点');
  assert.equal(hot!.plan_source, 'rule_hotspot');
  assert.equal(hot!.steps[0].tool, 'client.navigate');
  assert.equal((hot!.steps[0].args as any).path, '/insights?days=7');
  const hotDy = rulePlan('看看今天抖音热点怎么样');
  assert.equal((hotDy!.steps[0].args as any).path, '/insights?days=1&platforms=douyin');
  const hot30 = rulePlan('热点分析看近30天小红书');
  assert.equal((hot30!.steps[0].args as any).path, '/insights?days=30&platforms=xiaohongshu');
  assert.ok(fallbackPlan('某个主题').steps.length >= 5);
});

check('模型 JSON 解析：steps 与 tool_calls 两种形态', () => {
  const a = parseModelPlan('{"goal":"x","steps":[{"tool":"user.draft","args":{"title":"x"}}]}');
  assert.equal(a!.steps[0].tool, 'user.draft');
  const b = parseModelPlan('```json\n{"tool_calls":[{"function":{"name":"user.topics","arguments":"{\\"keyword\\":\\"ai\\"}"}}]}\n```');
  assert.equal(b!.steps[0].tool, 'user.topics');
  assert.equal(parseModelPlan('不是 JSON'), null);
});

check('定时委托与免打扰', () => {
  const at = (h: number, m: number) => new Date(2026, 11, 28, h, m); // 周一
  assert.equal(scheduleDue({
    enabled: true, cadence: 'daily', time: '08:30', last_run_date: '', now: at(9, 0),
  }).due, true);
  assert.equal(scheduleDue({
    enabled: true, cadence: 'daily', time: '08:30', last_run_date: '2026-12-28', now: at(9, 0),
  }).due, false);
  assert.equal(inQuietHours(at(23, 30), '23:00', '08:00'), true);
  assert.equal(inQuietHours(at(9, 0), '23:00', '08:00'), false);
  assert.equal(scheduleDue({
    enabled: true, cadence: 'daily', time: '23:30', last_run_date: '',
    quiet_start: '23:00', quiet_end: '08:00', now: at(23, 45),
  }).reason, 'quiet_hours');
  assert.ok(scheduleTemplatePlan('daily_briefing').steps.length >= 1);
  assert.ok(scheduleTemplatePlan('scheduled_draft', '主题').steps
    .some((s) => s.tool === 'user.publish_preview'));
});

check('批量聚合修假 completed + 目标进度 + client 验真分级', () => {
  assert.equal(aggregateBatchStatus(['awaiting_step_confirmation', 'running']), 'awaiting_confirmation');
  assert.equal(aggregateBatchStatus(['completed', 'completed']), 'completed');
  assert.equal(aggregateBatchStatus(['completed', 'failed']), 'partial');
  assert.equal(aggregateBatchStatus(['failed', 'failed']), 'failed');
  assert.equal(goalProgress({ target_count: 4, current_count: 1 }).remaining, 3);
  assert.equal(clientVerificationKind('client.navigate'), 'self_report');
  assert.equal(clientVerificationKind('client.save_topic'), 'verify_write');
});

check('工具注册表四类契约字段齐全', () => {
  for (const name of ['user.draft', 'client.navigate', 'expert.topic_planner', 'proposal.memory_candidate']) {
    const tool = toolFor('user', name);
    assert.ok(tool, name);
    const c = toolContract(tool!);
    assert.ok(c.tool_kind && c.input_schema && c.output_schema && c.idempotency
      && c.timeout_ms > 0 && c.failure_semantics, name);
  }
  assert.equal(toolContract(toolFor('user', 'client.navigate')!).tool_kind, 'client');
  assert.equal(toolContract(toolFor('user', 'expert.topic_planner')!).tool_kind, 'expert');
});

check('验收：产物不全不报完成，降级/部分/跳过不抹平', () => {
  assert.equal(verifyStepOutcome('user.cover', { images: [] }).ok, false);
  assert.equal(verifyStepOutcome('user.cover', { images: ['a.png'] }).ok, true);
  assert.equal(verifyStepOutcome('user.repurpose', { output_id: 'o1', format: 'wechat' }).ok, false);
  assert.equal(verifyStepOutcome('user.repurpose',
    { output_id: 'o1', format: 'wechat', summary: '摘要', cover_prompt: '封面词' }).ok, true);
  assert.equal(verifyStepOutcome('user.publish', { published: true, partial: true }).ok, false);
  assert.equal(verifyStepOutcome('user.topics', { degraded: true }).level, 'degraded');
  const run = verifyRunOutcome([
    { tool: 'user.draft', status: 'succeeded', result: { content_id: 'c1', title: 't', body: 'x'.repeat(30) } },
    { tool: 'user.cover', status: 'skipped', result: {} },
  ]);
  assert.equal(run.level, 'partial');
});

check('定时话术：对话建/停/列与下次运行', () => {
  const create = parseScheduleSpeech('每天早上8点半给我10个健身选题，预算20');
  assert.equal(create?.action, 'create');
  assert.equal(create?.time, '08:30');
  assert.equal(create?.budget_credits, 20);
  const weekly = parseScheduleSpeech('每周一 09:30 做复盘');
  assert.equal(weekly?.cadence, 'weekly');
  assert.equal(weekly?.weekday, 1);
  assert.equal(weekly?.template, 'weekly_review');
  assert.equal(parseScheduleSpeech('停掉晨间选题定时')?.action, 'stop');
  assert.equal(parseScheduleSpeech('我有哪些定时')?.action, 'list');
  assert.equal(parseScheduleSpeech('帮我写一篇稿'), null);
  const now = new Date(2026, 11, 28, 9, 0); // 周一
  assert.ok(nextRunAt({ cadence: 'daily', time: '08:30', now })?.startsWith('2026-12-29'));
});

console.log(`agent-policy spec: ${passed} passed`);
