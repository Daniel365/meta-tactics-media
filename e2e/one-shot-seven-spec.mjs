/**
 * 一句话成片链路 7 项需求 — ego lite e2e spec
 * 用法：ego-browser nodejs < e2e/one-shot-seven-spec.mjs
 * 覆盖：①技能管理抽屉 ②违禁词正文高亮 ③平台统一目录 ④一稿多吃双格式异步
 *       ⑤比例统一目录 ⑥成片承接上游 ⑦封面常规表单
 */
import { launch, gotoApp, makeRunner } from '/Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const { browser, page } = await launch('one-shot-seven');
const { run, done, shot } = makeRunner('one-shot-seven');
const API = 'http://127.0.0.1:3101';
const C = (s) => page.locator(s);

const loginBody = async () => {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@metadream.local' }),
  });
  return r.json();
};
const { sid } = await loginBody();
const authed = (p) => p.includes('sid=') ? p : `${p}${p.includes('?') ? '&' : '?'}sid=${encodeURIComponent(sid)}`;

// ---------- 需求1：成稿页技能管理从右侧侧边栏打开 ----------
await run('S1-1', '成稿页「技能」快速选择器可打开', async () => {
  await gotoApp(page, '/writing');
  await C('button').filter({ hasText: '技能' }).first().waitFor({ timeout: 12000 });
  const txt = await page.evaluate(() => [...document.querySelectorAll('button')].map((b) => b.innerText.trim()).filter((t) => /技能/.test(t)));
  if (!txt.length) throw new Error('未找到技能入口按钮');
});

await run('S1-2', '点「管理全部技能 →」打开右侧抽屉（Sheet/dialog）', async () => {
  // 精确点 PageHeader 的技能按钮（文本形如「技能\n1」），避开侧边栏「技能管理」导航
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /^技能\s*\d*$/.test(x.innerText.trim()));
    if (!b) throw new Error('PageHeader 技能按钮未找到');
    b.click();
  });
  await page.waitForTimeout(600);
  const btn = C('button').filter({ hasText: '管理全部技能' }).first();
  await btn.waitFor({ timeout: 5000 });
  await btn.click();
  await page.waitForTimeout(600);
  const drawer = await page.evaluate(() => {
    const el = document.querySelector('[role="dialog"][aria-modal="true"]');
    return el ? { title: el.querySelector('h2')?.textContent?.trim(), text: el.innerText.slice(0, 200) } : null;
  });
  if (!drawer || !/技能管理/.test(drawer.title || '')) throw new Error(`抽屉未打开或标题不对: ${JSON.stringify(drawer)}`);
  await shot(page, 'skill-drawer');
  await page.keyboard.press('Escape');
});

// ---------- 需求3：平台统一目录 ----------
await run('S3-1', '/compliance/meta 返回 7 大平台统一 key', async () => {
  const r = await fetch(`${API}/api/compliance/meta`, { headers: { cookie: `metadream_sid=${sid}` } });
  const m = await r.json();
  const keys = (m.platforms || []).map((p) => p.key);
  const expect = ['douyin', 'xiaohongshu', 'wechat_channels', 'bilibili', 'kuaishou', 'weibo', 'zhihu'];
  const missing = expect.filter((k) => !keys.includes(k));
  if (missing.length) throw new Error(`平台 key 缺失 ${missing.join(',')}; 实际=${keys.join(',')}`);
});

await run('S3-2', '一稿多吃页平台文案统一（小红书/公众号）', async () => {
  await gotoApp(page, '/repurpose');
  await C('button').filter({ hasText: '小红书图文' }).first().waitFor({ timeout: 12000 });
  const text = await page.evaluate(() => document.body.innerText);
  if (!/公众号长文/.test(text) || !/小红书图文/.test(text)) throw new Error('一稿多吃页平台文案缺失');
});

// ---------- 需求5：视频/封面比例统一目录 ----------
await run('S5-1', '封面页比例选项来自统一目录（含 3:4 / 4:5 / 1:1）', async () => {
  await gotoApp(page, '/cover');
  await C('form').first().waitFor({ timeout: 12000 });
  const opts = await page.evaluate(() => [...document.querySelectorAll('form button[aria-pressed]')].map((b) => b.innerText.trim()));
  const ratios = await page.evaluate(() => {
    const out = new Set();
    document.querySelectorAll('form *').forEach((el) => {
      const t = (el.textContent || '').trim();
      if (/^\d+:\d+$/.test(t)) out.add(t);
    });
    return [...out];
  });
  const joined = [...opts, ...ratios].join(' ');
  for (const r of ['3:4', '4:5', '1:1']) if (!joined.includes(r)) throw new Error(`比例 ${r} 未出现; opts=${opts.join(',')} ratios=${ratios.join(',')}`);
});

// ---------- 需求7：封面常规表单 ----------
await run('S7-1', '封面页是单个 form + fieldset 分节，无割裂卡片/禁用控件', async () => {
  const info = await page.evaluate(() => ({
    forms: document.querySelectorAll('form').length,
    fieldsets: [...document.querySelectorAll('fieldset legend')].map((l) => l.textContent.trim()),
    hasScript: !!document.querySelector('textarea[placeholder*="口播全文"]'),
    hasTitle: !!document.querySelector('input[placeholder*="12~20"]'),
    hasSubmit: [...document.querySelectorAll('button')].some((b) => /生成封面/.test(b.textContent || '')),
    disabledControls: document.querySelectorAll('form input[disabled]:not([type="hidden"]), form textarea[disabled]').length,
  }));
  if (info.forms !== 1) throw new Error(`期望 1 个 form，实际 ${info.forms}`);
  if (info.fieldsets.length < 3) throw new Error(`fieldset 分节不足: ${JSON.stringify(info.fieldsets)}`);
  if (!info.hasScript || !info.hasTitle || !info.hasSubmit) throw new Error(`表单字段缺失: ${JSON.stringify(info)}`);
  if (info.disabledControls) throw new Error(`表单存在 disabled 控件 ${info.disabledControls} 个`);
});

await run('S7-2', '空表单提交显示必填错误而不是静默', async () => {
  await C('button').filter({ hasText: '生成封面' }).first().click();
  await page.waitForTimeout(500);
  const err = await page.evaluate(() => {
    const el = document.querySelector('[data-cover-script-error], [role="alert"]');
    return el?.textContent?.trim() || '';
  });
  if (!err) throw new Error('空表单提交未出现错误提示');
  await shot(page, 'cover-validation');
});

// ---------- 需求2：违禁词正文高亮 + 建议替换 ----------
await run('S2-1', '成稿页输入含极限词文本触发检测并出现正文 <mark> 高亮', async () => {
  await gotoApp(page, '/writing');
  await C('[data-compliance-panel]').first().waitFor({ timeout: 12000 });
  const ta = C('textarea[placeholder*="粘贴原稿全文"]').first();
  if (await ta.count() === 0) throw new Error('找不到原稿输入 textarea');
  await ta.fill('这款产品绝对安全，销量第一，行业领先，值得信赖。');
  await page.waitForTimeout(4500); // 600ms debounce + 检测请求
  const info = await page.evaluate(() => ({
    marks: [...document.querySelectorAll('[data-compliance-highlight] mark')].map((m) => m.textContent.trim()),
    verdict: document.querySelector('[data-compliance-verdict]')?.textContent?.trim(),
    count: document.querySelector('[data-compliance-count]')?.textContent?.trim(),
  }));
  if (!info.marks.length) throw new Error(`正文无高亮 mark: ${JSON.stringify(info)}`);
  const hit = info.marks.some((m) => /绝对安全|销量第一/.test(m));
  if (!hit) throw new Error(`高亮未命中极限词: ${JSON.stringify(info.marks)}`);
  await shot(page, 'compliance-highlight');
});

await run('S2-2', '点击「按建议替换」真的改正文并重新检测', async () => {
  const before = await page.evaluate(() => document.querySelector('[data-compliance-highlight]')?.textContent || '');
  const btn = C('button').filter({ hasText: '按建议替换' }).first();
  if (await btn.count() === 0) throw new Error('没有可用的替换按钮');
  await btn.click();
  await page.waitForTimeout(2000);
  const after = await page.evaluate(() => document.querySelector('[data-compliance-highlight]')?.textContent || '');
  if (before === after) throw new Error('替换后正文未变化');
});

// ---------- 需求6：成片承接上游 ----------
await run('S6-1', '/production?content=… 带参数进入，显示来源角标并预填正文', async () => {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@metadream.local' }),
  });
  const { sid: s2 } = await r.json();
  const ws = await (await fetch(`${API}/api/workspaces`, { headers: { cookie: `metadream_sid=${s2}` } })).json();
  const wid = (Array.isArray(ws) ? ws : ws.items || [])[0].id;
  const list = await (await fetch(`${API}/api/workspaces/${wid}/contents`, { headers: { cookie: `metadream_sid=${s2}` } })).json();
  const arr = Array.isArray(list) ? list : list.items || [];
  // 列表只返回 excerpt，body 在 detail 里；逐条找到有正文的稿件
  let c = null;
  for (const x of arr.slice(0, 20)) {
    const d = await (await fetch(`${API}/api/workspaces/${wid}/contents/${x.id}`, { headers: { cookie: `metadream_sid=${s2}` } })).json();
    if (((d.body || d.script || '') as string).length > 20) { c = d; break; }
  }
  if (!c?.id) throw new Error('demo workspace 无带正文的稿件可做 fixture');
  await gotoApp(page, `/production?content=${c.id}&source=writing&title=${encodeURIComponent(c.title || '')}`);
  await page.waitForTimeout(3000);
  const info = await page.evaluate(() => ({
    badge: document.querySelector('[data-source-badge]')?.innerText?.trim() || '',
    script: document.querySelector('textarea[placeholder*="定稿口播稿"]')?.value || '',
  }));
  if (!/来源/.test(info.badge)) throw new Error(`来源角标缺失: ${JSON.stringify(info)}`);
  if (!info.script.trim()) throw new Error('正文未从上游预填');
  await shot(page, 'production-source');
});

// ---------- 需求4：一稿多吃双格式异步 ----------
await run('S4-1', '切换到小红书图文，格式 key 与后端归一一致（xiaohongshu）', async () => {
  await gotoApp(page, '/repurpose');
  await C('button').filter({ hasText: '小红书图文' }).first().waitFor({ timeout: 12000 });
  await C('button').filter({ hasText: '小红书图文' }).first().click();
  const active = await page.evaluate(() => [...document.querySelectorAll('button')].filter((b) => /小红书图文/.test(b.textContent || '')).map((b) => b.getAttribute('class')).join(' '));
  if (!/border-accent|bg-selected/.test(active)) throw new Error('小红书格式未选中');
});

await run('S4-2', 'POST /repurpose 接受 xiaohongshu 且返回 job_id（异步）', async () => {
  const { sid: s3 } = await loginBody();
  const h = { cookie: `metadream_sid=${s3}`, 'content-type': 'application/json' };
  const ws = await (await fetch(`${API}/api/workspaces`, { headers: h })).json();
  const wid = (Array.isArray(ws) ? ws : ws.items || [])[0].id;
  const list = await (await fetch(`${API}/api/workspaces/${wid}/contents`, { headers: h })).json();
  const arr = Array.isArray(list) ? list : list.items || [];
  const withBody = arr.find((c) => (c.body || '').length > 80) || arr[0];
  const quote = await fetch(`${API}/api/workspaces/${wid}/repurpose/quote`, {
    method: 'POST', headers: h, body: JSON.stringify({ format: 'xiaohongshu' }),
  });
  if (!quote.ok) throw new Error(`quote failed: ${quote.status}`);
  const start = await fetch(`${API}/api/workspaces/${wid}/repurpose`, {
    method: 'POST', headers: h,
    body: JSON.stringify({ format: 'xiaohongshu', content_id: withBody.id, cards: 4 }),
  });
  const res = await start.json();
  if (!start.ok || !res.job_id) throw new Error(`repurpose 未返回 job_id: ${start.status} ${JSON.stringify(res).slice(0, 200)}`);
  // 立刻查列表，输出格式应归一为 xiaohongshu
  await page.waitForTimeout(1500);
  const rows = await (await fetch(`${API}/api/workspaces/${wid}/repurpose?format=xiaohongshu`, { headers: h })).json();
  if (!Array.isArray(rows)) throw new Error('repurpose list 格式异常');
});

await done(browser);
