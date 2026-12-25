/**
 * 第六轮：一稿多吃 · 产出规则对齐 e2e
 * 覆盖 AC-R1..R5：
 *   R1 05 图卡三件套（画幅/清晰度/模型）与 04 封面同构：可选范围 chips + 默认值 Select
 *   R2 01 采集平台 与 05 默认产出 共用 enabledPlatforms 一份清单（联动）
 *   R3 05 选 3 个平台 → /repurpose 页体现 3 个产出格式（不再写死 2 个）
 *   R4 05 长文类型（统一词表）→ /repurpose 页「长文类型」Select 归一对应
 *   R5 后端非公众号/小红书格式可产出（job_id）
 * 原则：断言前先证明取到了数据；锁 key 与契约，不锁模型字面值。
 */
import { launch, gotoApp, makeRunner } from '/Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const { browser, page } = await launch('workspace-repurpose-config');
const { run, done, shot } = makeRunner('workspace-repurpose-config');
const API = 'http://127.0.0.1:3101';
const WID = 'w_6e12ff851d80c479ab86af69';

const login = async () => {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@metadream.local' }),
  });
  const b = await r.json();
  if (!b.sid) throw new Error(`demo login 失败: ${r.status}`);
  return b.sid;
};
const sid = await login();
const H = { cookie: `metadream_sid=${sid}`, 'content-type': 'application/json' };
const jget = async (p) => (await fetch(`${API}${p}`, { headers: H })).json();
const jput = async (p, body) => {
  const r = await fetch(`${API}${p}`, { method: 'PUT', headers: H, body: JSON.stringify(body) });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
};
const jpost = async (p, body) => {
  const r = await fetch(`${API}${p}`, { method: 'POST', headers: H, body: JSON.stringify(body) });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
};

const orig = await jget(`/api/workspaces/${WID}/settings`);
if (!orig?.platform_config) throw new Error('未取到工作台设置（不可假绿）');

// 基线：3 个平台（含一个非公众号/小红书格式 douyin）+ 长文类型用存量中文值
const THREE = ['wechat', 'xiaohongshu', 'douyin'];
const setup = await jput(`/api/workspaces/${WID}/settings`, {
  platform_config: { enabledPlatforms: THREE, scene: orig.platform_config.scene ?? {} },
  collect: { ...orig.collect, platforms: THREE },
  repurpose: { ...orig.repurpose, formats: THREE, article_type: '观点长文' },
});
if (!setup.ok) throw new Error(`写入规则失败: ${setup.status} ${JSON.stringify(setup.body).slice(0, 200)}`);

const chipButtons = (labelText) =>
  page.evaluate((t) => {
    const span = [...document.querySelectorAll('span')].find((e) => (e.innerText || '').trim() === t);
    if (!span) return null;
    const wrap = span.nextElementSibling;
    return wrap ? [...wrap.querySelectorAll('button')].map((b) => (b.innerText || '').trim()) : [];
  }, labelText);

// ---------- R1 05 图卡三件套与 04 封面同构 ----------
await run('AC-R1', 'settings 05 有可选图卡画幅/清晰度/模型 chips + 默认值 Select（与 04 同构）', async () => {
  await gotoApp(page, '/settings');
  await page.locator('[role="status"]').first().waitFor({ timeout: 15000 });
  const probe = await page.evaluate(() => {
    const text = document.body.innerText || '';
    const has = (t) => text.includes(t);
    const labels = [...document.querySelectorAll('label')].map((l) => (l.innerText || '').trim());
    const selectOf = (t) => {
      const lab = [...document.querySelectorAll('label')].find((l) => (l.innerText || '').trim().startsWith(t));
      return lab?.querySelector('select')?.value ?? null;
    };
    return {
      chips: ['可选图卡画幅（不勾 = 全部开放）', '可选图卡清晰度（不勾 = 全部开放）', '可选图卡模型（不勾 = 全部开放）'].filter(has),
      defaults: { ratio: selectOf('图卡画幅'), resolution: selectOf('图卡清晰度'), model: selectOf('图卡模型') },
      hasArticleSelect: !!labels.find((l) => l.startsWith('文章类型')),
    };
  });
  if (probe.chips.length !== 3) throw new Error(`05 缺少可选范围 chips: ${JSON.stringify(probe.chips)}`);
  if (!probe.defaults.ratio || !probe.defaults.resolution || !probe.defaults.model) {
    throw new Error(`05 默认值 Select 未取到: ${JSON.stringify(probe.defaults)}`);
  }
  if (!probe.hasArticleSelect) throw new Error('05 文章类型 Select 未取到');
  const ratios = await chipButtons('可选图卡画幅（不勾 = 全部开放）');
  if (!ratios || ratios.length !== 9) throw new Error(`可选图卡画幅 chips=${JSON.stringify(ratios)}`);
  const models = await chipButtons('可选图卡模型（不勾 = 全部开放）');
  if (!models || !models.length) throw new Error('可选图卡模型 chips 为空');
  await shot(page, 'repurpose-rules-panel');
});

// ---------- R2 01/05 共用一份平台清单 ----------
await run('AC-R2', '01 采集平台 与 05 默认产出 共用 enabledPlatforms（点选联动、保存一致）', async () => {
  await gotoApp(page, '/settings');
  await page.locator('[role="status"]').filter({ hasText: '规则已同步' }).first().waitFor({ timeout: 15000 });
  const sel = (t) => page.evaluate((x) => {
    const b = [...document.querySelectorAll('button')].find((e) => (e.innerText || '').trim() === x);
    return b ? (b.className || '').includes('font-semibold') : null;
  }, t);
  // 基线 3 个平台都应高亮
  for (const [a, b] of [['公众号', '公众号长文'], ['小红书', '小红书图文'], ['抖音', '抖音视频']]) {
    const sa = await sel(a); const sb = await sel(b);
    if (sa !== true || sb !== true) throw new Error(`基线联动不对 ${a}=${sa} ${b}=${sb}`);
  }
  // 点 05「抖音视频」取消 → 01「抖音」同步取消
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((e) => (e.innerText || '').trim() === '抖音视频');
    b?.click();
  });
  await page.waitForTimeout(400);
  if ((await sel('抖音')) !== false || (await sel('抖音视频')) !== false) throw new Error('05 点选未同步到 01');
  await page.locator('button').filter({ hasText: '保存规则' }).first().click();
  await page.waitForTimeout(1200);
  const after = await jget(`/api/workspaces/${WID}/settings`);
  const next = after.platform_config?.enabledPlatforms ?? [];
  if (next.includes('douyin')) throw new Error(`保存后 douyin 仍在: ${next}`);
  if ((after.collect?.platforms ?? []).includes('douyin') || (after.repurpose?.formats ?? []).includes('douyin')) {
    throw new Error(`三处回填不一致: collect=${after.collect?.platforms} repurpose=${after.repurpose?.formats}`);
  }
  // 恢复 3 个平台
  await jput(`/api/workspaces/${WID}/settings`, {
    platform_config: { enabledPlatforms: THREE, scene: orig.platform_config.scene ?? {} },
    collect: { ...orig.collect, platforms: THREE },
    repurpose: { ...orig.repurpose, formats: THREE, article_type: '观点长文' },
  });
});

// ---------- R3 repurpose 页体现 3 个平台 ----------
await run('AC-R3', '05 选 3 个平台 → /repurpose 出现 3 个产出格式（公众号长文/小红书图文/抖音视频）', async () => {
  await gotoApp(page, '/repurpose');
  await page.waitForTimeout(2200);
  const btns = await page.evaluate(() =>
    [...document.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter(Boolean));
  for (const t of ['公众号长文', '小红书图文', '抖音视频']) {
    if (!btns.includes(t)) throw new Error(`缺少格式按钮「${t}」: ${JSON.stringify(btns.slice(0, 30))}`);
  }
  // 点「抖音视频」→ 生成按钮文案跟着变
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((e) => (e.innerText || '').trim() === '抖音视频');
    b?.click();
  });
  await page.waitForTimeout(500);
  const gen = await page.evaluate(() =>
    [...document.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter((t) => /^生成抖音视频/.test(t)));
  if (!gen.length) throw new Error('生成按钮未跟随格式切换为 抖音视频');
  await shot(page, 'repurpose-three-formats');
});

// ---------- R4 长文类型归一对应 ----------
await run('AC-R4', '05 长文类型（存量中文「观点长文」）→ /repurpose 长文类型 Select 归一为 opinion/观点深读', async () => {
  await gotoApp(page, '/repurpose');
  await page.waitForTimeout(2200);
  // 回到公众号长文（长文类型 Select 只在非小红书格式出现）
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((e) => (e.innerText || '').trim() === '公众号长文');
    b?.click();
  });
  await page.waitForTimeout(600);
  const probe = await page.evaluate(() => {
    const lab = [...document.querySelectorAll('label')].find((l) => (l.innerText || '').trim().startsWith('长文类型'));
    const sel = lab?.querySelector('select');
    return sel ? { value: sel.value, text: sel.options[sel.selectedIndex]?.textContent?.trim() } : null;
  });
  if (!probe) throw new Error('长文类型 Select 未取到');
  if (probe.value !== 'opinion') throw new Error(`长文类型未归一: ${JSON.stringify(probe)}`);
  if (probe.text !== '观点深读') throw new Error(`长文类型显示不对: ${JSON.stringify(probe)}`);
  await shot(page, 'repurpose-article-type');
});

// ---------- R5 后端非公众号格式可产出 ----------
await run('AC-R5', 'POST /repurpose format=douyin（非公众号/小红书）返回 job_id', async () => {
  const contents = await jget(`/api/workspaces/${WID}/contents`);
  if (!Array.isArray(contents) || !contents.length) throw new Error('无母稿，无法验证（不可假绿）');
  const r = await jpost(`/api/workspaces/${WID}/repurpose`, {
    format: 'douyin', content_id: contents[0].id, article_type: 'opinion', requirements: '', images: 0,
  });
  if (!r.ok || !r.body.job_id) throw new Error(`非公众号格式未返回 job_id: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
});

// 恢复基线
await jput(`/api/workspaces/${WID}/settings`, {
  platform_config: orig.platform_config,
  collect: orig.collect,
  repurpose: orig.repurpose,
});

await done(browser);
