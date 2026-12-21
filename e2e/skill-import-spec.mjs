/**
 * 技能「导入 → 预览 → 确认 → 启用 → 注入」全链路契约（宿主机 nodejs 直跑）。
 * 说明：ego 的 nodejs 运行时对 127.0.0.1 的 fetch 会挂住，归档在 node runner。
 * 用法：node e2e/skill-import-spec.mjs
 */
const API = (process.env.API_BASE || 'http://127.0.0.1:3101').replace(/\/$/, '');
const results = [];
const STAMP = Date.now().toString(36);
const SKILL_NAME = `E2E导入测试-${STAMP}`;
const BODY = `---\nname: ${SKILL_NAME}\ndescription: 单元验证技能导入链路\n---\n\n# ${SKILL_NAME}\n\n这是一段用于验证注入效果的正文。E2E_UNIQUE_TOKEN_${STAMP}\n`;
let createdId = '';

async function run(id, title, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${id} ${title}`);
    results.push({ id, title, status: 'PASS' });
  } catch (e) {
    console.log(`  [FAIL] ${id} ${title} :: ${e?.message ?? e}`);
    results.push({ id, title, status: 'FAIL', detail: String(e?.message ?? e) });
  }
}
const json = async (path, init) => {
  const r = await fetch(`${API}${path}`, init);
  let body = null;
  try { body = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, body };
};
const post = (path, data) => json(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });

await run('SK-1', '预览：解析 frontmatter 并给出候选与建议环节', async () => {
  const fd = new FormData();
  fd.append('files', new Blob([BODY], { type: 'text/markdown' }), 'SKILL.md');
  fd.append('files', new Blob(['不是 markdown'], { type: 'text/plain' }), 'bad.txt');
  const r = await json('/api/skills/import/preview', { method: 'POST', body: fd });
  if (r.status !== 201 && r.status !== 200) throw new Error(`http=${r.status} ${JSON.stringify(r.body)}`);
  if (!r.body?.token) throw new Error('preview 未返回 token');
  const ok = r.body.candidates.find((c) => c.status === 'ok');
  if (!ok) throw new Error(`没有合法候选：${JSON.stringify(r.body.candidates)}`);
  if (ok.parsed?.name !== SKILL_NAME) throw new Error(`name 解析错：${ok.parsed?.name}`);
  if (!ok.parsed?.description) throw new Error('description 未解析');
  const bad = r.body.candidates.find((c) => c.status === 'invalid');
  if (!bad || !/只支持 .md/.test(bad.reason ?? '')) throw new Error('非法扩展名未给出中文原因');
  globalThis.__SKILL_PREVIEW__ = r.body;
  console.log(`     candidates=${r.body.candidates.length} parsed=${ok.parsed.name} suggested=${ok.suggestedSurfaces.join(',')}`);
});

await run('SK-2', '提交：默认停用 + 挂载 writing，正文原样落库', async () => {
  const preview = globalThis.__SKILL_PREVIEW__;
  if (!preview?.token) throw new Error('SK-1 未拿到预览 token');
  const ok = preview.candidates.find((c) => c.status === 'ok');
  const r = await post('/api/skills/import', {
    token: preview.token,
    items: [{ candidateId: ok.candidateId, action: 'create', enable: false, mounts: ['writing'] }],
  });
  if (r.status !== 201 && r.status !== 200) throw new Error(`http=${r.status} ${JSON.stringify(r.body)}`);
  const created = r.body.results.find((x) => x.outcome === 'created');
  if (!created?.id) throw new Error(`没有 created 结果：${JSON.stringify(r.body)}`);
  createdId = created.id;
  const d = await json(`/api/skills/${createdId}`);
  if (d.status !== 200) throw new Error(`detail http=${d.status}`);
  const skill = d.body.skill;
  if (skill.enabled !== false) throw new Error(`导入后应默认停用，实际 enabled=${skill.enabled}`);
  if (!skill.mountedSurfaces?.includes('writing')) throw new Error(`未挂载 writing：${JSON.stringify(skill.mountedSurfaces)}`);
  if (!String(skill.body ?? '').includes(`E2E_UNIQUE_TOKEN_${STAMP}`)) throw new Error('正文未原样落库');
  console.log(`     id=${createdId} enabled=${skill.enabled} mounts=${skill.mountedSurfaces.join(',')}`);
});

await run('SK-3', '停用时不出现在环节上下文，启用后可被模型看到', async () => {
  if (!createdId) throw new Error('SK-2 未拿到 id');
  const before = await json('/api/skills/context?surface=writing');
  if (before.body.skills.some((s) => s.name === SKILL_NAME)) throw new Error('停用技能仍出现在 writing 上下文');
  const en = await post(`/api/skills/${createdId}/enable`, {});
  if (en.status !== 201 && en.status !== 200) throw new Error(`enable http=${en.status}`);
  const after = await json('/api/skills/context?surface=writing');
  const hit = after.body.skills.find((s) => s.name === SKILL_NAME);
  if (!hit) throw new Error('启用后技能仍不出现在 writing 上下文');
  if (!hit.description) throw new Error('context 应带 description 摘要供渐进披露');
  console.log(`     context skills=${after.body.skills.length}`);
});

await run('SK-4', '注入预览返回真实正文，不是摘要', async () => {
  if (!createdId) throw new Error('SK-2 未拿到 id');
  const r = await json(`/api/skills/inject-preview?surface=writing&ids=${createdId}`);
  if (r.status !== 200) throw new Error(`http=${r.status}`);
  if (!String(r.body.text ?? '').includes(`E2E_UNIQUE_TOKEN_${STAMP}`)) throw new Error(`注入预览无正文：${JSON.stringify(r.body).slice(0, 200)}`);
  console.log(`     inject-preview length=${r.body.length}`);
});

await run('SK-5', '提交 token 一次性，重复使用返回 409', async () => {
  const preview = globalThis.__SKILL_PREVIEW__;
  if (!preview?.token) throw new Error('SK-1 未拿到预览 token');
  const ok = preview.candidates.find((c) => c.status === 'ok');
  const r = await post('/api/skills/import', {
    token: preview.token,
    items: [{ candidateId: ok.candidateId, action: 'create' }],
  });
  if (r.status !== 409) throw new Error(`重复使用应 409，实际 ${r.status} ${JSON.stringify(r.body)}`);
});

// 清理：无论断言结果如何都删掉测试技能，避免污染后续套件
if (createdId) {
  try { await json(`/api/skills/${createdId}`, { method: 'DELETE' }); } catch { /* 清理失败不影响结论 */ }
}

const failed = results.filter((x) => x.status === 'FAIL');
console.log(`\n===== skill-import spec: ${results.length - failed.length}/${results.length} PASS =====`);
process.exit(failed.length ? 1 : 0);
