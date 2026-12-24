/**
 * AI 助手 P2 纯策略自检（node dist/assistant-p2/assistant-p2.spec.js）：
 * manifest 拒绝代码、批量后端报价封顶、定时选题到期、媒体理解未配明示、seq 完整性。
 */
import assert from 'node:assert/strict';
import {
  mediaUnderstandingDecision, quoteBatch, seqIntegrity,
  topicScheduleDue, validatePluginToolManifest,
} from './assistant-p2-policy';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

check('manifest: 拒绝代码字段与跨 surface 权限', () => {
  const badCode = validatePluginToolManifest({
    id: 'x-tool', name: 'x', surface: 'user',
    permissions: ['user.context:read'], risk: 'read', handler: 'user.context', code: 'evil()',
  });
  assert.equal(badCode.ok, false);
  const cross = validatePluginToolManifest({
    id: 'x-tool', name: 'x', surface: 'user',
    permissions: ['admin.inspect:read'], risk: 'read', handler: 'user.context',
  });
  assert.equal(cross.ok, false);
  const good = validatePluginToolManifest({
    id: 'ctx-tool', name: '上下文', surface: 'user',
    permissions: ['user.context:read'], risk: 'read', handler: 'user.context',
  });
  assert.equal(good.ok, true);
});

check('batch: 后端报价、封顶与预算闸门', () => {
  const q = quoteBatch({
    titles: ['选题一', '选题二'], budgetCredits: 100000, capCredits: 100000, maxItems: 20,
  });
  assert.equal(q.ok, true);
  if (q.ok) {
    assert.equal(q.items.length, 2);
    assert.ok(q.totalCredits > 0);
    assert.equal(q.allowed, true);
  }
  const overCap = quoteBatch({
    titles: ['选题一'], budgetCredits: 100000, capCredits: 1, maxItems: 20,
  });
  assert.equal(overCap.ok, true);
  if (overCap.ok) {
    assert.equal(overCap.allowed, false);
    assert.equal(overCap.reason, 'batch_cap_exceeded');
  }
  const noBudget = quoteBatch({ titles: ['选题一'], capCredits: 100000, maxItems: 20 });
  assert.equal(noBudget.ok, true);
  if (noBudget.ok) assert.equal(noBudget.allowed, false);
});

check('topic schedule: 到期/未到/今日已跑/停用', () => {
  const at = (h: number, m: number) => new Date(2026, 11, 25, h, m);
  assert.equal(topicScheduleDue({ enabled: true, time: '08:30', lastRunDate: '', now: at(9, 0) }).due, true);
  assert.equal(topicScheduleDue({ enabled: true, time: '08:30', lastRunDate: '', now: at(8, 0) }).due, false);
  assert.equal(topicScheduleDue({ enabled: true, time: '08:30', lastRunDate: '2026-12-25', now: at(9, 0) }).due, false);
  assert.equal(topicScheduleDue({ enabled: false, time: '08:30', lastRunDate: '', now: at(9, 0) }).due, false);
});

check('media: 未配上游明示不假成功', () => {
  assert.equal(mediaUnderstandingDecision({ kind: 'image', visionModelConfigured: false }).action, 'not_configured');
  assert.equal(mediaUnderstandingDecision({ kind: 'voice', intakeStatus: null, visionModelConfigured: false }).action, 'not_configured');
  assert.equal(mediaUnderstandingDecision({ kind: 'voice', intakeStatus: 'success', visionModelConfigured: false }).action, 'return_transcript');
  assert.equal(mediaUnderstandingDecision({ kind: 'voice', intakeStatus: 'running', visionModelConfigured: false }).action, 'await_transcript');
});

check('trace seq 完整性', () => {
  assert.deepEqual(seqIntegrity([1, 2, 3]), { count: 3, lastSeq: 3, contiguous: true });
  assert.equal(seqIntegrity([1, 3]).contiguous, false);
});

console.log(`assistant-p2 spec: ${passed} passed`);
