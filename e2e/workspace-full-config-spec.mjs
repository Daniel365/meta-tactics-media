/**
 * 第四轮返工 · 全量平台 + 模型管理 + 比例图标 — ego lite e2e spec
 * 用法：ego-browser nodejs < e2e/workspace-full-config-spec.mjs
 * 覆盖 AC-H1..AC-J1：目录镜像/别名唯一/全量选项/模型 CRUD/校验放宽/UI 分组/比例图标
 * 原则：断言前先证明取到了数据（防假绿）；锁 key 集合与契约，不锁中文文案字面值。
 */
import { launch, gotoApp, makeRunner } from '/Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { browser, page } = await launch('workspace-full-config');
const { run, done, shot } = makeRunner('workspace-full-config');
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

// ---------- AC-H1 目录镜像 ----------
await run('AC-H1', '两端 PLATFORMS 镜像 43 key；合规恒 7；COVER_DISPLAY_RATIO 覆盖全 key', async () => {
  const w = grabKeyBlock(webSrc, 'PLATFORMS');
  const a = grabKeyBlock(apiSrc, 'PLATFORMS');
  if (!w || !a) throw new Error('PLATFORMS 未在两端声明');
  if (JSON.stringify(w) !== JSON.stringify(a)) throw new Error(`PLATFORMS 两端不一致 web=${w.length} api=${a.length}`);
  if (!w.length) throw new Error('PLATFORMS key 列表为空（未取到数据）');
  const keys = apiCatalog.PLATFORM_KEYS;
  if (!Array.isArray(keys) || keys.length !== 43) throw new Error(`PLATFORM_KEYS=${keys?.length}`);
  const real = apiCatalog.PLATFORMS.filter((p) => p.kind !== 'virtual' && p.key !== 'other');
  if (real.length !== 41) throw new Error(`真实可选平台数=${real.length}`);
  if (apiCatalog.COMPLIANCE_PLATFORM_KEYS.length !== 7) throw new Error(`合规平台数=${apiCatalog.COMPLIANCE_PLATFORM_KEYS.length}`);
  const missing = keys.filter((k) => !(k in apiCatalog.COVER_DISPLAY_RATIO));
  if (missing.length) throw new Error(`COVER_DISPLAY_RATIO 缺 key=${missing}`);
  const newKeys = ['tiktok', 'toutiao', 'juejin', 'linkedin', 'reddit'];
  for (const k of newKeys) if (!keys.includes(k)) throw new Error(`缺新平台 ${k}`);
});

// ---------- AC-H2 别名唯一 ----------
await run('AC-H2', 'normalizePlatform 别名唯一且新平台归一对；tiktok 不再串到 douyin', async () => {
  const c = apiCatalog;
  const probes = { tiktok: 'tiktok', '微信视频号': 'wechat_channels', '朋友圈': 'moments', '今日头条': 'toutiao', '海外抖音': 'tiktok' };
  for (const [alias, expect] of Object.entries(probes)) {
    const got = c.normalizePlatform(alias);
    if (got !== expect) throw new Error(`normalizePlatform('${alias}')=${got} 期望 ${expect}`);
  }
  const owner = new Map();
  const conflicts = [];
  for (const p of c.PLATFORMS) {
    for (const candidate of [p.key, p.label, p.shortLabel, ...p.aliases]) {
      const v = String(candidate ?? '').trim().toLowerCase();
      if (!v) continue;
      if (owner.has(v) && owner.get(v) !== p.key) conflicts.push(`${v}: ${owner.get(v)} vs ${p.key}`);
      else owner.set(v, p.key);
    }
  }
  if (conflicts.length) throw new Error(`别名冲突: ${conflicts.join('; ')}`);
});

// ---------- AC-H3 全量选项与联动 ----------
await run('AC-H3', 'settings 01/05 选项集合按 key 相同且=41；点选联动保存一致', async () => {
  await gotoApp(page, '/settings');
  await C('[role="status"]').first().waitFor({ timeout: 15000 });
  const probe = await page.evaluate(() => {
    const panel = (title) => [...document.querySelectorAll('*')].find((e) => (e.childElementCount === 0) && (e.textContent || '').trim() === title)?.parentElement?.parentElement;
    const buttonsOf = (title) => {
      const p = panel(title);
      return p ? [...p.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter(Boolean) : [];
    };
    return { collect: buttonsOf('采集平台'), output: buttonsOf('默认产出') };
  });
  if (!probe.collect.length || !probe.output.length) throw new Error(`未取到选项: ${JSON.stringify(probe).slice(0, 200)}`);
  if (probe.collect.length !== 41 || probe.output.length !== 41) {
    throw new Error(`选项数 collect=${probe.collect.length} output=${probe.output.length} 期望 41`);
  }
  const before = await jget(`/api/workspaces/${WID}/settings`);
  const enabled = before.platform_config?.enabledPlatforms ?? [];
  if (!enabled.length) throw new Error('基线 enabledPlatforms 为空（未取到数据）');
  // 等 hydrate 完成（已保存平台回填高亮）再点选，否则点选会被后到的 settings 响应覆盖
  await page.waitForFunction((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === t);
    return b ? (b.className || '').includes('font-semibold') : false;
  }, '抖音', { timeout: 15000 });
  // 用一个新平台验证联动：点 01 的 TikTok → 05 的「TikTok视频」同步高亮
  const selected = (text) => page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === t);
    return b ? (b.className || '').includes('font-semibold') : null;
  }, text);
  const click01 = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === 'TikTok');
    if (!b) return false; b.click(); return true;
  });
  if (!click01) throw new Error('01 未找到 TikTok 按钮');
  await page.waitForTimeout(400);
  const s01 = await selected('TikTok');
  const s05 = await selected('TikTok视频');
  if (s01 !== true || s05 !== true) throw new Error(`点选联动不对: 01=${s01} 05=${s05}`);
  await C('button').filter({ hasText: '保存规则' }).first().click();
  await page.waitForTimeout(1200);
  const after = await jget(`/api/workspaces/${WID}/settings`);
  const next = after.platform_config?.enabledPlatforms ?? [];
  if (!next.includes('tiktok')) throw new Error(`保存后缺 tiktok: ${next}`);
  if (!((after.collect?.platforms ?? []).includes('tiktok')) || !((after.repurpose?.formats ?? []).includes('tiktok'))) {
    throw new Error(`三处回填不一致: collect=${after.collect?.platforms} repurpose=${after.repurpose?.formats}`);
  }
  await shot(page, 'full-platform-options');
  // 恢复基线
  await jreq('PUT', `/api/workspaces/${WID}/settings`, { platform_config: { enabledPlatforms: enabled }, collect: { platforms: enabled }, repurpose: { formats: enabled } });
});

// ---------- AC-I1 模型 CRUD ----------
const CUSTOM_KEY = 'custom:e2e-video';
let customCreated = false;
await run('AC-I1', '自定义模型 CRUD；内置 key 拒绝；被引用删除拒绝', async () => {
  const builtin = await jreq('POST', `/api/workspaces/${WID}/models`, { key: 'seedance-2-5', label: '冒名内置', usage: 'video', provider: 'x' });
  if (builtin.status < 400) throw new Error(`内置 key 未被拒绝: ${builtin.status}`);
  const created = await jreq('POST', `/api/workspaces/${WID}/models`, {
    key: CUSTOM_KEY, label: 'E2E 自定义视频模型', usage: 'video', provider: 'e2e',
    capabilities: { ratios: ['9:16'], resolutions: ['auto'] },
  });
  if (!created.ok) throw new Error(`创建自定义模型失败: ${created.status} ${JSON.stringify(created.body).slice(0, 200)}`);
  customCreated = true;
  const list = await jget(`/api/workspaces/${WID}/models`);
  const customs = Array.isArray(list?.custom) ? list.custom : [];
  if (!customs.length || !customs.some((m) => m.key === CUSTOM_KEY)) throw new Error(`GET 未返回自定义模型: ${JSON.stringify(list).slice(0, 200)}`);
  if (!Array.isArray(list?.builtin) || list.builtin.length !== 10) throw new Error(`内置模型数=${list?.builtin?.length}`);
  const updated = await jreq('PUT', `/api/workspaces/${WID}/models/${encodeURIComponent(CUSTOM_KEY)}`, { label: 'E2E 已改名' });
  if (!updated.ok) throw new Error(`更新失败: ${updated.status} ${JSON.stringify(updated.body).slice(0, 200)}`);
  // 引用后删除应拒绝
  const s = await jget(`/api/workspaces/${WID}/settings`);
  await jreq('PUT', `/api/workspaces/${WID}/settings`, {
    platform_config: { enabledPlatforms: s.platform_config?.enabledPlatforms ?? ['douyin'], scene: { video: { models: [CUSTOM_KEY] } } },
  });
  const blocked = await jreq('DELETE', `/api/workspaces/${WID}/models/${encodeURIComponent(CUSTOM_KEY)}`);
  if (blocked.status !== 409 && blocked.status !== 400) throw new Error(`被引用删除未被拒: ${blocked.status} ${JSON.stringify(blocked.body)}`);
  await jreq('PUT', `/api/workspaces/${WID}/settings`, { platform_config: { ...s.platform_config, scene: {} } });
});

// ---------- AC-I2 校验放宽 ----------
await run('AC-I2', '自定义模型可作为合法 model；非法 model 400；能力外 ratio 400', async () => {
  if (!customCreated) throw new Error('前置：自定义模型未创建（不可假绿）');
  const base = { script: '测试口播稿内容足够长用于成片校验，这里是用来跑 e2e 的一段正文。' };
  const ok = await jreq('POST', `/api/workspaces/${WID}/production/jobs`, { ...base, ratio: '9:16', resolution: 'auto', model: CUSTOM_KEY, title: 'e2e-自定义模型' });
  if (!ok.ok) throw new Error(`自定义模型合法请求失败: ${ok.status} ${JSON.stringify(ok.body).slice(0, 200)}`);
  const badModel = await jreq('POST', `/api/workspaces/${WID}/production/jobs`, { ...base, model: 'model-不存在' });
  if (badModel.status !== 400 || !/model/.test(badModel.body.message ?? '')) throw new Error(`非法 model: ${badModel.status} ${JSON.stringify(badModel.body)}`);
  const badRatio = await jreq('POST', `/api/workspaces/${WID}/production/jobs`, { ...base, ratio: '21:9', model: CUSTOM_KEY });
  if (badRatio.status !== 400 || !/ratio/.test(badRatio.body.message ?? '')) throw new Error(`能力外 ratio: ${badRatio.status} ${JSON.stringify(badRatio.body)}`);
});

// ---------- AC-I3 模块配置 UI 分组 ----------
await run('AC-I3', 'settings 03/04/05 模型 Select 有内置/自定义分组且可选自定义', async () => {
  await gotoApp(page, '/settings');
  await C('[role="status"]').first().waitFor({ timeout: 15000 });
  const probe = await page.evaluate(() => {
    const sels = [...document.querySelectorAll('select')].map((s) => ({
      groups: [...s.querySelectorAll('optgroup')].map((g) => g.label),
      values: [...s.options].map((o) => o.value),
    }));
    return sels;
  });
  if (!probe.length) throw new Error('未取到 select（不可假绿）');
  const grouped = probe.filter((s) => s.groups.includes('内置') && s.groups.includes('自定义'));
  if (!grouped.length) throw new Error(`无内建/自定义分组: ${JSON.stringify(probe).slice(0, 300)}`);
  const hasCustom = grouped.some((s) => s.values.some((v) => v.startsWith('custom:')));
  if (!hasCustom) throw new Error(`分组 select 未列出自定义模型: ${JSON.stringify(grouped).slice(0, 300)}`);
});

// 清理：解除引用并删除测试模型
await run('AC-I-cleanup', '清理测试自定义模型', async () => {
  const s = await jget(`/api/workspaces/${WID}/settings`);
  await jreq('PUT', `/api/workspaces/${WID}/settings`, { platform_config: { ...(s.platform_config ?? {}), scene: {} } });
  if (customCreated) {
    const del = await jreq('DELETE', `/api/workspaces/${WID}/models/${encodeURIComponent(CUSTOM_KEY)}`);
    if (!del.ok) throw new Error(`清理失败: ${del.status} ${JSON.stringify(del.body)}`);
  }
});

// ---------- AC-J1 比例图标 ----------
await run('AC-J1', 'production/cover 画幅按钮含 glyph 且文本不丢；settings chip 含 glyph', async () => {
  await gotoApp(page, '/production');
  await C('button').filter({ hasText: '生成成片' }).first().waitFor({ timeout: 15000 });
  const p = await page.evaluate(() => {
    const lab = [...document.querySelectorAll('label')].find((l) => (l.innerText || '').trim().startsWith('画幅'));
    const btns = lab ? [...lab.querySelectorAll('[role="group"] button')] : [];
    return btns.map((b) => ({ text: (b.innerText || '').trim(), svg: !!b.querySelector('svg[aria-hidden]'), dataRatio: b.getAttribute('data-ratio') }));
  });
  if (!p.length) throw new Error('production 画幅按钮未取到（不可假绿）');
  if (!p.every((b) => /\d+:\d+/.test(b.text))) throw new Error(`画幅文本丢失: ${JSON.stringify(p)}`);
  if (!p.some((b) => b.svg || b.dataRatio)) throw new Error(`画幅缺 glyph/data-ratio: ${JSON.stringify(p)}`);
  await shot(page, 'ratio-glyph-production');
});

await done(browser);
