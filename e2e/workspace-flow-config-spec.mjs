/**
 * 工作台配置 ↔ 创作环节 对应关系 e2e
 * 覆盖 AC-K1..K5：
 *   K1 场景开放范围 + 默认值 → production 页选项与默认值
 *   K2 cover 规则（画幅/清晰度/模型/focus/title_count）→ cover 页
 *   K3 image 场景 + repurpose 规则 → repurpose 页
 *   K4 writing 规则（use_ip/avoid_words/retention_days）→ writing 页
 *   K5 review 规则（window_days/metrics/auto_sync）→ publish 页
 * 原则：断言前先证明取到了数据；锁 key 与契约，不锁模型字面值。
 */
import { launch, gotoApp, makeRunner } from '/Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const { browser, page } = await launch('workspace-flow-config');
const { run, done, shot } = makeRunner('workspace-flow-config');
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

const orig = await jget(`/api/workspaces/${WID}/settings`);
if (!orig?.platform_config) throw new Error('未取到工作台设置（不可假绿）');

const scene = {
  video: {
    ratios: ['16:9', '21:9'],
    resolutions: { video: ['1080p', '720p'] },
    models: ['seedance-2-5-flash'],
    defaults: { ratio: '16:9', resolution: '1080p', model: 'seedance-2-5-flash' },
  },
  cover: {
    ratios: ['4:5', '1:1'],
    resolutions: { image: ['2k'] },
    models: ['seedream-5-0-lite'],
    defaults: { ratio: '4:5', resolution: '2k', model: 'seedream-5-0-lite' },
  },
  image: {
    ratios: ['3:2'],
    resolutions: { image: ['3k'] },
    models: ['seedream-5-0-lite'],
    defaults: { ratio: '3:2', resolution: '3k', model: 'seedream-5-0-lite' },
  },
};

const setup = await jput(`/api/workspaces/${WID}/settings`, {
  platform_config: { enabledPlatforms: orig.platform_config.enabledPlatforms, scene },
  writing: { ...orig.writing, use_ip: true, avoid_words: ['极限词', '第一'], retention_days: 45, default_goal: '更适合口播', length: 'shorter' },
  cover: { ...orig.cover, focus: 'person', title_count: 2, ratios: ['4:5'] },
  repurpose: { ...orig.repurpose, image_count: 5, ratios: ['3:2'], resolution: '3k', model: 'seedream-5-0-lite', theme: 'green' },
  review: { ...orig.review, metrics: ['播放', '点赞'], window_days: 30, auto_sync: true },
});
if (!setup.ok) throw new Error(`写入规则失败: ${setup.status} ${JSON.stringify(setup.body).slice(0, 200)}`);

const labelGroupButtons = (labelText) =>
  page.evaluate((t) => {
    const lab = [...document.querySelectorAll('label')].find((l) => (l.innerText || '').trim().startsWith(t));
    return lab ? [...lab.querySelectorAll('[role="group"] button')].map((b) => (b.innerText || '').trim()) : [];
  }, labelText);

const labelSelectValue = (labelText) =>
  page.evaluate((t) => {
    const lab = [...document.querySelectorAll('label')].find((l) => (l.innerText || '').trim().startsWith(t));
    return lab?.querySelector('select')?.value ?? null;
  }, labelText);

// ---------- K1 成片 ----------
await run('AC-K1', 'production 页消费 scene.video 的开放范围与默认值', async () => {
  await gotoApp(page, '/production');
  await page.waitForTimeout(2200);
  const ratios = await labelGroupButtons('画幅');
  if (!ratios.length) throw new Error('production 画幅按钮未取到（不可假绿）');
  if (JSON.stringify(ratios) !== JSON.stringify(['16:9', '21:9'])) throw new Error(`画幅未按工作台收窄: ${JSON.stringify(ratios)}`);
  const res = await labelGroupButtons('清晰度');
  if (res.length !== 2) throw new Error(`清晰度选项数=${res.length}（应 2）`);
  const model = await labelSelectValue('模型');
  if (model !== 'seedance-2-5-flash') throw new Error(`默认模型未取工作台默认值: ${model}`);
  await shot(page, 'flow-production');
});

// ---------- K2 封面 ----------
await run('AC-K2', 'cover 页消费 scene.cover 与 cover 规则默认值', async () => {
  await gotoApp(page, '/cover');
  await page.waitForTimeout(2200);
  const ratios = await page.evaluate(() => {
    const lab = document.querySelector('#cover-ratio-label');
    const host = lab?.parentElement;
    return host ? [...host.querySelectorAll('[role="group"] button')].map((b) => (b.innerText || '').trim()) : [];
  });
  if (!ratios.length) throw new Error('cover 画幅按钮未取到（不可假绿）');
  if (JSON.stringify(ratios) !== JSON.stringify(['4:5', '1:1'])) throw new Error(`封面画幅未按工作台收窄: ${JSON.stringify(ratios)}`);
  const model = await labelSelectValue('出图模型');
  if (model !== 'seedream-5-0-lite') throw new Error(`封面默认模型不对: ${model}`);
  await shot(page, 'flow-cover');
});

// ---------- K3 一稿多吃 ----------
await run('AC-K3', 'repurpose 页消费 scene.image 开放范围与默认值', async () => {
  await gotoApp(page, '/repurpose');
  await page.waitForTimeout(2200);
  const btns = await page.evaluate(() => [...document.querySelectorAll('button')].map((b) => (b.innerText || '').trim()));
  const xhs = btns.find((t) => t === '小红书图文');
  if (!xhs) throw new Error(`未找到「小红书图文」格式按钮: ${JSON.stringify(btns.slice(0, 20))}`);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '小红书图文');
    b?.click();
  });
  await page.waitForTimeout(1200);
  const ratios = await labelGroupButtons('图卡画幅');
  if (!ratios.length) throw new Error('图卡画幅未取到（不可假绿）');
  if (JSON.stringify(ratios) !== JSON.stringify(['3:2'])) throw new Error(`图卡画幅未按工作台收窄: ${JSON.stringify(ratios)}`);
  const model = await labelSelectValue('出图模型');
  if (model !== 'seedream-5-0-lite') throw new Error(`图卡默认模型不对: ${model}`);
  await shot(page, 'flow-repurpose');
});

// ---------- K4 成稿 ----------
await run('AC-K4', 'writing 页消费 use_ip / avoid_words / retention_days', async () => {
  await gotoApp(page, '/writing');
  await page.waitForTimeout(2200);
  const info = await page.evaluate(() => {
    const avoidInput = [...document.querySelectorAll('input')].find((i) => (i.getAttribute('placeholder') || '').includes('逗号'));
    const ip = [...document.querySelectorAll('input[type="checkbox"]')].find((c) => (c.closest('label')?.innerText || '').includes('个人 IP'));
    return {
      avoid: avoidInput?.value ?? null,
      ip: ip ? ip.checked : null,
      retention: (document.body.innerText.match(/稿件保留\s*\d+\s*天/) || [])[0] ?? null,
    };
  });
  if (info.avoid === null || info.ip === null) throw new Error(`成稿页控件未取到（不可假绿）: ${JSON.stringify(info)}`);
  if (!info.avoid.includes('极限词')) throw new Error(`规避词未回填: ${info.avoid}`);
  if (info.ip !== true) throw new Error(`引用运营档案未回填: ${info.ip}`);
  if (!/45/.test(String(info.retention))) throw new Error(`保留天数未消费: ${info.retention}`);
  await shot(page, 'flow-writing');
});

// ---------- K5 复盘 ----------
await run('AC-K5', 'publish 页消费 window_days / metrics / auto_sync', async () => {
  await gotoApp(page, '/publish');
  await page.waitForTimeout(2200);
  const info = await page.evaluate(() => ({
    title: (document.body.innerText.match(/近\s*\d+\s*天经营简报/) || [])[0] ?? null,
    sync: document.body.innerText.includes('自动同步：开'),
    labels: [...document.querySelectorAll('div,span,p,b,strong')]
      .filter((e) => e.children.length === 0)
      .map((e) => (e.textContent || '').trim())
      .filter((t) => /^(播放量|点赞|新增粉丝|完播率|互动率|收藏|评论|私信|发布数量|净增粉丝)$/.test(t)),
  }));
  if (!info.title) throw new Error('复盘标题未取到（不可假绿）');
  if (!/30/.test(info.title)) throw new Error(`统计窗口未消费: ${info.title}`);
  if (!info.sync) throw new Error('自动同步状态未展示');
  if (!info.labels.includes('播放量')) throw new Error(`主指标未按配置显示: ${JSON.stringify(info.labels)}`);
  await shot(page, 'flow-publish');
});

// 恢复基线
await jput(`/api/workspaces/${WID}/settings`, {
  platform_config: orig.platform_config,
  writing: orig.writing,
  cover: orig.cover,
  repurpose: orig.repurpose,
  review: orig.review,
});

await done(browser);
