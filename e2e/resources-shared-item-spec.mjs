/**
 * 资源模块 + 共用作品卡 的 e2e：
 *   ① 选题页不再有「打开素材库」按钮（入口只留 SOURCE 卡里的一个）
 *   ② 素材库 / 选题雷达 / 视频情报三处列表都渲染 media/BaseMediaItem（同一张基础卡）
 *   ③ 资源页能解析链接 → 下载到本机 → 记录出现在「已下载原片」
 *   ④ 素材库导入抽屉里能直接解析视频（去水印）
 *
 * 跑法：ego-browser nodejs < e2e/resources-shared-item-spec.mjs
 * 前置：pnpm dev（web 3100 / api 3101）
 */
const API = 'http://127.0.0.1:3101';
const WEB = 'http://127.0.0.1:3100';
const SAMPLE = 'https://www.douyin.com/video/7670015577763162225';

import { appendFileSync, writeFileSync } from 'node:fs';
const LOG = '/tmp/metadream-e2e/resources-spec.log';
writeFileSync(LOG, '');
let failed = 0;
const ok = (name, pass, detail = '') => {
  if (!pass) failed++;
  appendFileSync(LOG, `${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}\n`);
};

const r = await fetch(`${API}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'demo@metadream.local' }),
});
const { sid } = await r.json();

const task = await taskSpace('resources-spec-' + Date.now());
const page = task.page('p1');
await page.cdp('Network.enable');
await page.cdp('Network.setCookie', { name: 'metadream_sid', value: sid, domain: '127.0.0.1', path: '/', httpOnly: true });

// ---------- ① 选题页：打开素材库按钮已去掉 ----------
await page.goto(`${WEB}/sources`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(4000);
const sourcesProbe = await page.evaluate(() => ({
  hasOpenLibraryButton: [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === '打开素材库'),
  // SOURCE 卡里的素材库入口必须还在，不能把入口一起删掉
  hasLibrarySourceCard: [...document.querySelectorAll('button')].some((b) => b.textContent?.includes('素材库')),
  cardCount: document.querySelectorAll('[data-source-id]').length,
  // 诊断：列表为空时到底是「加载失败」还是「筛选后没有结果」
  pageText: document.body.innerText.replace(/\n+/g, ' | ').slice(0, 400),
  hasBoard: Boolean(document.querySelector('[data-board]')),
}));
ok('选题页：标题区「打开素材库」按钮已移除', !sourcesProbe.hasOpenLibraryButton);
ok('选题页：SOURCE 卡里的素材库入口仍在', sourcesProbe.hasLibrarySourceCard);
ok('选题页：雷达卡片渲染（SourceBoardCard → BaseMediaItem）', sourcesProbe.cardCount > 0, `卡片 ${sourcesProbe.cardCount} 张 · board=${sourcesProbe.hasBoard} · ${sourcesProbe.pageText.slice(0, 260)}`);
const sourceCardUsesBase = await page.evaluate(() => {
  const card = document.querySelector('[data-source-id]');
  return card ? card.hasAttribute('data-media-id') || card.closest('[data-media-id]') !== null : false;
});
ok('选题页：雷达卡片走基础卡（带 data-media-id）', sourceCardUsesBase);

// ---------- ② 素材库：卡片走基础卡，导入抽屉里有解析视频 ----------
await page.goto(`${WEB}/library`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(4000);
const libProbe = await page.evaluate(() => {
  const cards = [...document.querySelectorAll('[data-library-card]')];
  const imgs = [...document.querySelectorAll('[data-library-card] img')];
  return {
    cardCount: cards.length,
    baseCard: cards.length > 0 && cards.every((c) => c.hasAttribute('data-media-id') || c.querySelector('[data-media-id]')),
    imagesLoaded: imgs.filter((i) => i.naturalWidth > 0).length,
    imagesBroken: imgs.filter((i) => i.complete && i.naturalWidth === 0).length,
  };
});
ok('素材库：卡片渲染', libProbe.cardCount > 0, `${libProbe.cardCount} 张`);
ok('素材库：卡片走基础卡', libProbe.baseCard);
ok('素材库：封面可加载', libProbe.imagesLoaded > 0 && libProbe.imagesBroken === 0, `加载 ${libProbe.imagesLoaded} / 破图 ${libProbe.imagesBroken}`);

// 打开导入抽屉，确认默认就是「解析视频（去水印）」
const drawer = await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('导入素材'));
  btn?.click();
  return Boolean(btn);
});
await page.waitForTimeout(1200);
const drawerProbe = await page.evaluate(() => ({
  hasResolver: Boolean(document.querySelector('[data-video-resolver]')),
  modes: [...document.querySelectorAll('[data-video-resolver]')].length,
  hasResolveTab: document.body.innerText.includes('解析视频（去水印）'),
  hasBatchTab: document.body.innerText.includes('批量粘贴链接'),
}));
ok('素材库导入：抽屉可打开', drawer);
ok('素材库导入：抽屉内有解析视频组件', drawerProbe.hasResolver);
ok('素材库导入：两种导入方式都在', drawerProbe.hasResolveTab && drawerProbe.hasBatchTab);

// 在抽屉里真解析一条抖音链接
await page.evaluate(() => {
  const input = document.querySelector('[data-video-resolver] input');
  if (input) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'https://www.douyin.com/video/7670015577763162225');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
});
await page.waitForTimeout(300);
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('[data-video-resolver] button')].find((b) => b.textContent?.trim() === '解析');
  btn?.click();
});
await page.waitForTimeout(9000);
const resolveInDrawer = await page.evaluate(() => {
  const root = document.querySelector('[data-resolve-result]');
  return { shown: Boolean(root), text: root?.innerText.replace(/\n+/g, ' | ').slice(0, 160) ?? '' };
});
ok('素材库导入：抽屉内解析成功', resolveInDrawer.shown, resolveInDrawer.text);

// ---------- ③ 资源页：解析 → 下载 → 记录 ----------
await page.goto(`${WEB}/resources`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3000);
const resourcesShell = await page.evaluate(() => ({
  hasResolver: Boolean(document.querySelector('[data-video-resolver]')),
  hasHistory: document.body.innerText.includes('已下载原片'),
}));
ok('资源页：解析视频组件在位', resourcesShell.hasResolver);
ok('资源页：已下载原片区块在位', resourcesShell.hasHistory);

await page.evaluate(() => {
  const input = document.querySelector('[data-video-resolver] input');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, 'https://www.douyin.com/video/7670015577763162225');
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(300);
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('[data-video-resolver] button')].find((b) => b.textContent?.trim() === '解析');
  btn?.click();
});
await page.waitForTimeout(9000);
const resolved = await page.evaluate(() => {
  const root = document.querySelector('[data-resolve-result]');
  const radios = [...document.querySelectorAll('[data-resolve-result] input[type=radio]')];
  return {
    shown: Boolean(root),
    qualityCount: radios.length,
    text: root?.innerText.replace(/\n+/g, ' | ').slice(0, 220) ?? '',
  };
});
ok('资源页：解析出作品信息', resolved.shown, resolved.text);
ok('资源页：至少两档清晰度可选', resolved.qualityCount >= 2, `${resolved.qualityCount} 档`);

// 点下载，等任务完成（最多 60s）
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('[data-video-resolver] button')].find((b) => b.textContent?.includes('去水印下载'));
  btn?.click();
});
let taskState = { status: '', progress: 0 };
for (let i = 0; i < 30; i++) {
  await page.waitForTimeout(2000);
  taskState = await page.evaluate(() => {
    const el = document.querySelector('[data-resource-task]');
    return { text: el?.innerText.replace(/\n+/g, ' | ') ?? '', shown: Boolean(el) };
  });
  if (/已下载|下载失败/.test(taskState.text ?? '')) break;
}
ok('资源页：下载完成', /已下载/.test(taskState.text ?? ''), (taskState.text ?? '').slice(0, 120));

const history = await page.evaluate(() => {
  const items = [...document.querySelectorAll('[data-resource-list] article')];
  return {
    count: items.length,
    firstText: items[0]?.innerText.replace(/\n+/g, ' | ').slice(0, 120) ?? '',
    hasDownloadLink: items.some((a) => a.querySelector('a[href*="/file"]')),
  };
});
ok('资源页：下载记录出现在「已下载原片」', history.count > 0, `${history.count} 条 · ${history.firstText}`);
ok('资源页：记录带下载到本机链接', history.hasDownloadLink);

await page.screenshot({ path: '/tmp/metadream-e2e/resources.png', fullPage: true });

// ---------- ④ 视频情报列表也走基础卡 ----------
await page.goto(`${WEB}/sources?tab=videoIntel`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(4500);
const intelProbe = await page.evaluate(() => {
  const list = document.querySelector('[data-video-intel-list]');
  const cards = list ? [...list.querySelectorAll('article')] : [];
  return {
    shown: Boolean(list),
    count: cards.length,
    baseCard: cards.length > 0 && cards.every((c) => c.hasAttribute('data-media-id')),
    imgs: cards.length ? [...list.querySelectorAll('img')].filter((i) => i.naturalWidth > 0).length : 0,
  };
});
ok('视频情报：列表渲染', intelProbe.shown, `${intelProbe.count} 条 · 封面 ${intelProbe.imgs}`);
ok('视频情报：卡片走基础卡', intelProbe.baseCard);

appendFileSync(LOG, `\n===== 失败 ${failed} 项 =====\n`);
if (failed) throw new Error(`${failed} 项断言失败`);
