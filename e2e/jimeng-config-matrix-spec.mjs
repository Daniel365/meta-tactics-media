/**
 * 第三轮返工 · 即梦口径统一配置矩阵 — ego lite e2e spec
 * 用法：ego-browser nodejs < e2e/jimeng-config-matrix-spec.mjs
 * 覆盖 AC-1..AC-8：目录镜像/比例口径/清晰度/模型/场景矩阵/工作台统一/后端校验/UI 真实渲染
 * 原则：锁 key 集合与契约，不锁中文文案字面值；断言前先证明取到了数据（防假绿）。
 */
import { launch, gotoApp, makeRunner } from '/Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { browser, page } = await launch('jimeng-config-matrix');
const { run, done, shot } = makeRunner('jimeng-config-matrix');
const API = 'http://127.0.0.1:3101';
const C = (s) => page.locator(s);
const WID = 'w_6e12ff851d80c479ab86af69';

const login = async () => {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@metadream.local' }),
  });
  const b = await r.json();
  if (!b.sid) throw new Error(`demo login 失败: ${r.status} ${JSON.stringify(b).slice(0, 120)}`);
  return b.sid;
};
const sid = await login();
const H = { cookie: `metadream_sid=${sid}`, 'content-type': 'application/json' };
const jget = async (p) => (await fetch(`${API}${p}`, { headers: H })).json();
const jreq = async (method, p, body) => {
  const r = await fetch(`${API}${p}`, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
};

const webSrc = readFileSync('/Applications/MyWork/meta-tactics/meta-tactics-media/apps/web/app/constants/catalog.ts', 'utf8');
const apiSrc = readFileSync('/Applications/MyWork/meta-tactics/meta-tactics-media/apps/api/src/common/catalog/catalog.ts', 'utf8');
const grabKeyBlock = (src, name) => {
  const block = src.match(new RegExp(`export const ${name}[\\s\\S]*?\\n\\] (?:as const )?(?:satisfies[^;]*)?;`))?.[0];
  if (!block) return null;
  return [...block.matchAll(/\bkey:\s*'([^']+)'/g)].map((x) => x[1]);
};
const apiCatalog = require('/Applications/MyWork/meta-tactics/meta-tactics-media/apps/api/dist/common/catalog/catalog.js');
// 模型选项数从目录派生：cover 场景含图片+视频两档模型（10 项），image 场景仅图片模型（5 项）
const SCENE_MODEL_COUNT = {
  cover: apiCatalog.SCENE_CONFIG.cover.models.length,
  image: apiCatalog.SCENE_CONFIG.image.models.length,
};

// ---------- AC-1 目录镜像 ----------
await run('AC-1', '两端 RATIOS/RESOLUTIONS/MODELS key 集合与顺序一致', async () => {
  for (const name of ['RATIOS', 'RESOLUTIONS', 'MODELS']) {
    const w = grabKeyBlock(webSrc, name);
    const a = grabKeyBlock(apiSrc, name);
    if (!w || !a) throw new Error(`${name} 目录未在两端声明`);
    if (JSON.stringify(w) !== JSON.stringify(a)) throw new Error(`${name} 两端不一致 web=${w} api=${a}`);
    if (!w.length) throw new Error(`${name} key 列表为空（未取到数据）`);
  }
  const c = apiCatalog;
  if (c.RATIO_KEYS.length !== 11 || c.RESOLUTIONS.length !== 8 || c.MODELS.length !== 10) {
    throw new Error(`运行时目录规模不对: ratios=${c.RATIO_KEYS.length} res=${c.RESOLUTIONS.length} models=${c.MODELS.length}`);
  }
});

// ---------- AC-2 比例口径 ----------
await run('AC-2', '11 比例含 9:21；video 6 项；jimeng-image graphic 9 项含 9:21 不含 4:5', async () => {
  const c = apiCatalog;
  const keys = c.RATIO_KEYS;
  if (keys.length !== 11 || !keys.includes('9:21')) throw new Error(`RATIO_KEYS 不对: ${keys}`);
  const video = c.ratiosFor('video').map((r) => r.key);
  const expectVideo = ['9:16', '3:4', '1:1', '4:3', '16:9', '21:9'];
  if (JSON.stringify(video) !== JSON.stringify(expectVideo)) throw new Error(`video 比例=${video}`);
  const gen = c.ratiosForGenerator('jimeng-image').filter((r) => r.usage.includes('graphic') && !r.legacy).map((r) => r.key);
  if (gen.length !== 9 || !gen.includes('9:21') || gen.includes('4:5')) throw new Error(`jimeng-image graphic=${gen}`);
  const r45 = c.RATIOS.find((r) => r.key === '4:5');
  const r235 = c.RATIOS.find((r) => r.key === '2.35:1');
  if (!r45 || r45.generators.length) throw new Error(`4:5 定义不对: ${JSON.stringify(r45)}`);
  if (!r235 || !r235.legacy || !r235.usage.includes('header')) throw new Error(`2.35:1 定义不对: ${JSON.stringify(r235)}`);
});

// ---------- AC-3 清晰度 ----------
await run('AC-3', '视频/图片各 4 档清晰度，每 media 一个 default', async () => {
  const c = apiCatalog;
  for (const media of ['video', 'image']) {
    const list = c.resolutionsFor(media);
    if (list.length !== 4) throw new Error(`${media} 清晰度=${list.length}: ${list.map((r) => r.key)}`);
    const defaults = list.filter((r) => r.default);
    if (defaults.length !== 1) throw new Error(`${media} default 数=${defaults.length}`);
  }
});

// ---------- AC-4 模型 ----------
await run('AC-4', '视频/图片各 5 模型，默认模型正确，lite 档仅 auto/2k/3k', async () => {
  const c = apiCatalog;
  const video = c.MODELS_BY_USAGE('video');
  const image = c.MODELS_BY_USAGE('image');
  if (video.length !== 5 || image.length !== 5) throw new Error(`模型数 video=${video.length} image=${image.length}`);
  const labels = video.map((m) => m.label).join('|');
  for (const s of ['Seedance 2.5（样片模式）', 'Seedance 2.0 Fast VIP']) {
    if (!labels.includes(s)) throw new Error(`视频模型缺 ${s}: ${labels}`);
  }
  if (c.DEFAULT_MODEL.video !== 'seedance-2-5' || c.DEFAULT_MODEL.image !== 'seedream-5-5') {
    throw new Error(`DEFAULT_MODEL=${JSON.stringify(c.DEFAULT_MODEL)}`);
  }
  const lite = c.MODELS.find((m) => m.key === 'seedream-5-0-lite');
  if (!lite || JSON.stringify(lite.resolutions) !== JSON.stringify(['auto', '2k', '3k'])) {
    throw new Error(`lite resolutions=${JSON.stringify(lite?.resolutions)}`);
  }
  const main = c.MODELS.find((m) => m.key === 'seedance-2-5');
  const allowed = ['auto', '480p', '720p'].filter((k) => c.modelAllowsResolution(main, k));
  if (allowed.length !== 3) throw new Error(`seedance-2-5 允许清晰度=${allowed}`);
});

// ---------- AC-5 场景矩阵 ----------
await run('AC-5', 'SCENE_CONFIG video 6/image 9/cover 7，lite 场景不含 1.5k', async () => {
  const s = apiCatalog.SCENE_CONFIG;
  const sizes = { video: s.video.ratios.length, cover: s.cover.ratios.length, image: s.image.ratios.length };
  if (sizes.video !== 6 || sizes.image !== 9 || sizes.cover !== 7) throw new Error(`场景比例数=${JSON.stringify(sizes)}`);
  if (!s.cover.ratios.includes('4:5')) throw new Error('cover 缺 4:5');
  const lite = apiCatalog.configForScene('image', 'seedream-5-0-lite').resolutions.image;
  if (!lite || lite.includes('1.5k')) throw new Error(`lite 场景清晰度=${lite}`);
});

// ---------- AC-6 工作台统一 ----------
await run('AC-6', 'GET settings 含 platform_config；PUT 后 collect/repurpose 归一回填一致', async () => {
  const before = await jget(`/api/workspaces/${WID}/settings`);
  if (!before.platform_config || !Array.isArray(before.platform_config.enabledPlatforms)) {
    throw new Error(`settings 缺 platform_config: ${JSON.stringify(before.platform_config)}`);
  }
  const chosen = ['douyin', 'xiaohongshu'];
  const put = await jreq('PUT', `/api/workspaces/${WID}/settings`, {
    platform_config: { enabledPlatforms: chosen },
    collect: { platforms: chosen },
    repurpose: { formats: chosen },
  });
  if (!put.ok) throw new Error(`PUT settings 失败: ${put.status} ${JSON.stringify(put.body).slice(0, 200)}`);
  const after = await jget(`/api/workspaces/${WID}/settings`);
  const enabled = after.platform_config.enabledPlatforms;
  if (JSON.stringify(enabled) !== JSON.stringify(chosen)) throw new Error(`enabledPlatforms=${enabled}`);
  const collect = Array.isArray(after.collect?.platforms) ? after.collect.platforms : [];
  const repurpose = Array.isArray(after.repurpose?.formats) ? after.repurpose.formats : [];
  if (!chosen.every((k) => collect.includes(k)) || !chosen.every((k) => repurpose.includes(k))) {
    throw new Error(`回填不一致 collect=${collect} repurpose=${repurpose}`);
  }
});

// ---------- AC-7 后端校验 ----------
await run('AC-7a', 'production 非法 ratio/model → 400，合法三件套 → 200', async () => {
  const base = { script: '测试口播稿内容足够长用于成片校验，这里是用来跑 e2e 的一段正文。' };
  const badRatio = await jreq('POST', `/api/workspaces/${WID}/production/jobs`, { ...base, ratio: '9:21' });
  if (badRatio.status !== 400 || !/ratio/.test(badRatio.body.message ?? '')) throw new Error(`bad ratio: ${badRatio.status} ${JSON.stringify(badRatio.body)}`);
  const badModel = await jreq('POST', `/api/workspaces/${WID}/production/jobs`, { ...base, model: 'seedream-5-5' });
  if (badModel.status !== 400 || !/model/.test(badModel.body.message ?? '')) throw new Error(`bad model: ${badModel.status} ${JSON.stringify(badModel.body)}`);
  const ok = await jreq('POST', `/api/workspaces/${WID}/production/jobs`, {
    ...base, ratio: '21:9', resolution: '720p', model: 'seedance-2-5', title: 'e2e-三件套成片',
  });
  if (!ok.ok) throw new Error(`合法三件套失败: ${ok.status} ${JSON.stringify(ok.body).slice(0, 200)}`);
});

await run('AC-7b', 'video-covers 非法 ratio → 400；repurpose 图卡合法三件套 → 200、非法 → 400', async () => {
  const badCover = await jreq('POST', `/api/workspaces/${WID}/video-covers`, { title: 'e2e', script: '测试文稿内容', ratio: '9:21' });
  if (badCover.status !== 400 || !/ratio/.test(badCover.body.message ?? '')) throw new Error(`bad cover ratio: ${badCover.status} ${JSON.stringify(badCover.body)}`);
  const contents = await jget(`/api/workspaces/${WID}/contents?limit=1`);
  const arr = Array.isArray(contents) ? contents : (contents.items ?? []);
  if (!arr.length || !arr[0]?.id) throw new Error('未取到母稿 content_id（不可假绿）');
  const cid = arr[0].id;
  // 4:5 是 cover 专属，image 场景不含 → 非法；9:21 反而是 image 合法比例
  const badXhs = await jreq('POST', `/api/workspaces/${WID}/repurpose`, { format: 'xiaohongshu', content_id: cid, ratio: '4:5' });
  if (badXhs.status !== 400 || !/ratio/.test(badXhs.body.message ?? '')) throw new Error(`bad xhs ratio: ${badXhs.status} ${JSON.stringify(badXhs.body)}`);
  const okXhs = await jreq('POST', `/api/workspaces/${WID}/repurpose`, {
    format: 'xiaohongshu', content_id: cid, ratio: '9:21', resolution: '3k', model: 'seedream-5-0-lite', cards: 2,
  });
  if (!okXhs.ok) throw new Error(`合法 xhs 三件套失败: ${okXhs.status} ${JSON.stringify(okXhs.body).slice(0, 200)}`);
});

// ---------- AC-8 UI 真实渲染 ----------
await run('AC-8a', 'production 页面画幅 6 + 清晰度 4 + 模型 5', async () => {
  await gotoApp(page, '/production');
  await C('button').filter({ hasText: '生成成片' }).first().waitFor({ timeout: 15000 });
  const probe = await page.evaluate(() => {
    const groups = [...document.querySelectorAll('[role="group"]')];
    const byLabel = (label) => {
      const lab = [...document.querySelectorAll('label')].find((l) => (l.innerText || '').trim().startsWith(label));
      if (!lab) return null;
      const btn = lab.querySelectorAll('[role="group"] button');
      const sel = lab.querySelector('select');
      return {
        seg: [...btn].map((b) => (b.innerText || '').trim()),
        select: sel ? [...sel.options].map((o) => o.value) : null,
      };
    };
    return { groups: groups.length, ratio: byLabel('画幅'), resolution: byLabel('清晰度'), model: byLabel('模型') };
  });
  if (!probe.ratio || !probe.resolution || !probe.model) throw new Error(`表单区块未取到: ${JSON.stringify(probe)}`);
  if (probe.ratio.seg.length !== 6) throw new Error(`画幅按钮=${probe.ratio.seg.length}: ${probe.ratio.seg}`);
  if (probe.resolution.seg.length !== 4) throw new Error(`清晰度按钮=${probe.resolution.seg.length}: ${probe.resolution.seg}`);
  if (!probe.model.select || probe.model.select.length !== 5) throw new Error(`模型选项=${probe.model?.select?.length}`);
  await shot(page, 'production-config');
});

await run('AC-8b', 'cover 页面画幅 7 项含 4:5 不含 9:21 + 清晰度/模型', async () => {
  await gotoApp(page, '/cover');
  await C('button').filter({ hasText: '生成封面' }).first().waitFor({ timeout: 15000 });
  const probe = await page.evaluate(() => {
    const ratioLabel = document.getElementById('cover-ratio-label');
    const wrap = ratioLabel?.parentElement;
    const ratios = wrap ? [...wrap.querySelectorAll('[role="group"] button')].map((b) => (b.innerText || '').trim()) : [];
    const lab = (t) => [...document.querySelectorAll('label')].find((l) => (l.innerText || '').trim().startsWith(t));
    const resLab = lab('清晰度');
    const modelLab = lab('出图模型');
    return {
      ratios,
      res: resLab ? [...resLab.querySelectorAll('[role="group"] button')].map((b) => (b.innerText || '').trim()) : [],
      models: modelLab?.querySelector('select') ? [...modelLab.querySelector('select').options].map((o) => o.value) : [],
    };
  });
  if (probe.ratios.length !== 7 || !probe.ratios.includes('4:5') || probe.ratios.includes('9:21')) {
    throw new Error(`封面画幅=${probe.ratios}`);
  }
  if (probe.res.length !== 4) throw new Error(`封面清晰度=${probe.res}`);
  if (probe.models.length !== SCENE_MODEL_COUNT.cover) throw new Error(`封面模型=${probe.models.length}`);
  await shot(page, 'cover-config');
});

await run('AC-8c', 'repurpose 切 xiaohongshu 出现 9 项图卡比例含 9:21 不含 4:5', async () => {
  await gotoApp(page, '/repurpose');
  await page.waitForTimeout(1500);
  // 先确认已启用平台包含 xiaohongshu（AC-6 写入），否则格式按钮被过滤
  const before = await jget(`/api/workspaces/${WID}/settings`);
  if (!(before.platform_config?.enabledPlatforms ?? []).includes('xiaohongshu')) {
    await jreq('PUT', `/api/workspaces/${WID}/settings`, { platform_config: { enabledPlatforms: ['douyin', 'xiaohongshu'] } });
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1500);
  }
  const switched = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /小红书图文/.test((b.innerText || '').trim()));
    if (!btn) return false;
    btn.click();
    return true;
  });
  if (!switched) throw new Error('未找到小红书图文切换按钮（未取到数据）');
  await page.waitForTimeout(600);
  const probe = await page.evaluate(() => {
    const lab = (t) => [...document.querySelectorAll('label')].find((l) => (l.innerText || '').trim().startsWith(t));
    const ratioLab = lab('图卡画幅');
    const resLab = lab('清晰度');
    const modelLab = lab('出图模型');
    // 图卡画幅是 Segmented（role=group button），不是 select
    const ratios = ratioLab ? [...ratioLab.querySelectorAll('[role="group"] button')].map((b) => (b.innerText || '').trim()) : [];
    return {
      ratios,
      res: resLab ? [...resLab.querySelectorAll('[role="group"] button')].map((b) => (b.innerText || '').trim()) : [],
      models: modelLab?.querySelector('select') ? [...modelLab.querySelector('select').options].map((o) => o.value) : [],
    };
  });
  if (probe.ratios.length !== 9 || !probe.ratios.includes('9:21') || probe.ratios.includes('4:5')) {
    throw new Error(`图卡比例=${probe.ratios}`);
  }
  if (probe.res.length !== 4) throw new Error(`图卡清晰度=${probe.res}`);
  if (probe.models.length !== SCENE_MODEL_COUNT.image) throw new Error(`图卡模型=${probe.models.length}`);
  await shot(page, 'repurpose-config');
});

await run('AC-8d', 'settings 01 采集平台与 05 默认产出共用 enabledPlatforms，点选联动并保存', async () => {
  await gotoApp(page, '/settings');
  // 等规则面板加载完（状态行出现「规则已同步」），不靠固定 sleep 假绿
  await C('[role="status"]').filter({ hasText: '规则已同步' }).first().waitFor({ timeout: 15000 });
  const before = await jget(`/api/workspaces/${WID}/settings`);
  const enabled = before.platform_config?.enabledPlatforms ?? [];
  if (!enabled.includes('xiaohongshu')) throw new Error(`基线缺 xiaohongshu: ${enabled}`);
  const selected = (text) => page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === t);
    return b ? (b.className || '').includes('font-semibold') : null;
  }, text);
  // 01「小红书」与 05「小红书图文」应同时高亮（共用 enabledPlatforms）
  const s01a = await selected('小红书');
  const s05a = await selected('小红书图文');
  if (s01a !== true || s05a !== true) throw new Error(`基线联动不对: 01=${s01a} 05=${s05a}`);
  // 点 01「小红书」取消 → 05「小红书图文」同步取消
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '小红书');
    if (!b) return false;
    b.click();
    return true;
  });
  if (!clicked) throw new Error('未找到 01 采集平台「小红书」按钮');
  await page.waitForTimeout(400);
  const s01b = await selected('小红书');
  const s05b = await selected('小红书图文');
  if (s01b !== false || s05b !== false) throw new Error(`点选后未联动: 01=${s01b} 05=${s05b}`);
  await C('button').filter({ hasText: '保存规则' }).first().click();
  await page.waitForTimeout(1200);
  const after = await jget(`/api/workspaces/${WID}/settings`);
  const next = after.platform_config?.enabledPlatforms ?? [];
  if (next.includes('xiaohongshu')) throw new Error(`保存后 xiaohongshu 仍在: ${next}`);
  // 恢复基线，避免污染后续 spec
  await jreq('PUT', `/api/workspaces/${WID}/settings`, { platform_config: { enabledPlatforms: enabled } });
  await shot(page, 'settings-platform-sync');
});

await done(browser);
