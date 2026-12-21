/**
 * 全局流水线上下文条 — 响应式回归（ego lite）
 * 用法：ego-browser nodejs < e2e/pipeline-context-responsive.mjs
 *
 * 锁三件事：
 *   1) 宽容器仍是单行胶囊，7 个环节都不被滚动裁剪
 *   2) 窄容器（含 1024 展开侧栏 / 平板 / 手机）改双行，按实际容器宽度切换，不靠视口猜
 *   3) 320px 下 7 个环节全可见、可点（≥44px 高），四字环节不截断，整页无横向溢出
 */
import { launch, gotoApp, makeRunner } from '/Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const { browser, page } = await launch('pipeline-context-responsive');
const { run, done, shot } = makeRunner('pipeline-context-responsive');

const setWidth = async (width) => {
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width,
    height: 844,
    deviceScaleFactor: 1,
    mobile: width < 640,
  });
  await page.waitForTimeout(320);
};

const measure = () => page.evaluate(() => {
  const nav = document.querySelector('[data-pipeline-context]');
  if (!nav) return { missing: true };
  const scroller = nav.querySelector('.pipeline-context-scroller');
  const title = nav.querySelector('.pipeline-context-title');
  const overview = nav.querySelector('.pipeline-context-overview');
  const nr = nav.getBoundingClientRect();
  const sr = scroller.getBoundingClientRect();
  const stages = [...scroller.querySelectorAll('ol a')].map((a) => {
    const b = a.getBoundingClientRect();
    const label = a.querySelector('.pipeline-context-stage-label');
    return {
      text: a.innerText.trim().replace(/\s+/g, ' '),
      width: b.width,
      height: b.height,
      visible: b.left >= sr.left - 0.5 && b.right <= sr.right + 0.5 && b.top >= sr.top - 0.5 && b.bottom <= sr.bottom + 0.5,
      labelFit: !!label && label.scrollWidth <= label.clientWidth + 1,
      current: a.getAttribute('aria-current'),
      bg: getComputedStyle(a).backgroundColor,
    };
  });
  return {
    viewport: window.innerWidth,
    clientWidth: document.documentElement.clientWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    nav: {
      left: nr.left,
      right: nr.right,
      width: nr.width,
      height: nr.height,
      display: getComputedStyle(nav).display,
    },
    scroller: { clientWidth: scroller.clientWidth, scrollWidth: scroller.scrollWidth },
    title: { width: title.clientWidth, scrollWidth: title.scrollWidth },
    overview: {
      display: getComputedStyle(overview).display,
      width: overview.getBoundingClientRect().width,
    },
    stages,
  };
});

const assertBarHealthy = (m, width, { compact }) => {
  if (m.missing) throw new Error(`${width}px 未渲染流水线上下文条`);
  if (m.stages.length !== 7) throw new Error(`${width}px 环节数=${m.stages.length}，期望 7`);
  if (m.docScrollWidth > m.clientWidth + 1) throw new Error(`${width}px 整页横向溢出: ${m.docScrollWidth} > ${m.clientWidth}`);
  if (m.nav.left < -1 || m.nav.right > m.clientWidth + 1) throw new Error(`${width}px 上下文条超出视口: ${JSON.stringify(m.nav)}`);
  if (m.scroller.scrollWidth > m.scroller.clientWidth + 1) {
    throw new Error(`${width}px 环节被滚动裁剪: scrollWidth=${m.scroller.scrollWidth} clientWidth=${m.scroller.clientWidth}`);
  }
  const hidden = m.stages.filter((s) => !s.visible).map((s) => s.text);
  if (hidden.length) throw new Error(`${width}px 环节不可见: ${hidden.join('、')}`);
  const clipped = m.stages.filter((s) => !s.labelFit).map((s) => s.text);
  if (clipped.length) throw new Error(`${width}px 环节文字被截断: ${clipped.join('、')}`);
  if (m.overview.display === 'none' || m.overview.width <= 0) throw new Error(`${width}px 流水线总览入口被隐藏`);
  if (m.title.width <= 0) throw new Error(`${width}px 当前内容标题不可见`);
  if (compact) {
    if (m.nav.display !== 'grid') throw new Error(`${width}px 期望双行 grid，实际 ${m.nav.display}`);
    const small = m.stages.filter((s) => s.width < 44 - 0.05 || s.height < 44 - 0.05).map((s) => `${s.text} ${s.width.toFixed(1)}x${s.height.toFixed(1)}`);
    if (small.length) throw new Error(`${width}px 触控区小于 44px: ${small.join('、')}`);
  } else if (m.nav.display !== 'flex') {
    throw new Error(`${width}px 期望单行 flex，实际 ${m.nav.display}`);
  }
};

await gotoApp(page, '/today');
await page.waitForSelector('[data-pipeline-context]', { timeout: 15000 });
await page.evaluate(() => document.fonts.ready.then(() => true));

await run('R1', '宽容器 1440 / 1280 保持单行胶囊，7 环节都不被裁剪', async () => {
  for (const width of [1440, 1280]) {
    await setWidth(width);
    assertBarHealthy(await measure(), width, { compact: false });
  }
});

await run('R2', '1024 / 平板 / 手机改双行：7 环节全可见、不滚动、整页无横向溢出', async () => {
  for (const width of [1024, 900, 768, 640, 480, 390, 375, 360, 336, 320]) {
    await setWidth(width);
    assertBarHealthy(await measure(), width, { compact: true });
  }
  await setWidth(1024);
  await shot(page, '1024-compact');
  await setWidth(375);
  await shot(page, '375-compact');
});

await run('R3', '窄容器点「成稿」进成稿页，当前环节高亮且切换尺寸后仍保持', async () => {
  await setWidth(1024);
  const pos = await page.evaluate(() => {
    const a = [...document.querySelectorAll('[data-pipeline-context] ol a')].find((x) => x.innerText.includes('成稿'));
    if (!a) return null;
    const r = a.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (!pos) throw new Error('未找到「成稿」环节');
  await page.mouse.click(pos.x, pos.y);
  await page.waitForFunction(() => location.pathname === '/writing', undefined, { timeout: 10000 });
  await page.waitForSelector('[data-pipeline-context]', { timeout: 10000 });
  await page.waitForTimeout(500);
  if (!(await page.url()).includes('/writing?')) throw new Error(`点击后未进入成稿页: ${await page.url()}`);
  let m = await measure();
  let active = m.stages.find((s) => s.current === 'step');
  if (!active || !active.text.includes('成稿')) throw new Error(`成稿页当前环节未高亮: ${JSON.stringify(m.stages.map((s) => [s.text, s.current]))}`);
  if (active.bg === 'rgba(0, 0, 0, 0)') throw new Error('当前环节没有实色高亮');

  await setWidth(375);
  m = await measure();
  assertBarHealthy(m, 375, { compact: true });
  active = m.stages.find((s) => s.current === 'step');
  if (!active || !active.text.includes('成稿')) throw new Error('切到 375px 后当前环节高亮丢失');
  await shot(page, '375-active');
});

await run('R4', '320px：每格 44×44、四字环节完整显示、手指点「封面」可跳转', async () => {
  await setWidth(320);
  const m = await measure();
  assertBarHealthy(m, 320, { compact: true });
  const fourChar = m.stages.find((s) => s.text.includes('一稿多吃'));
  if (!fourChar || fourChar.width < 44 - 0.05) throw new Error(`两字以上环节触控宽度不足: ${JSON.stringify(fourChar)}`);
  const pos = await page.evaluate(() => {
    const a = [...document.querySelectorAll('[data-pipeline-context] ol a')].find((x) => x.innerText.includes('封面'));
    if (!a) return null;
    const r = a.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (!pos) throw new Error('未找到「封面」环节');
  await page.mouse.click(pos.x, pos.y);
  await page.waitForFunction(() => location.pathname === '/cover', undefined, { timeout: 10000 });
  await page.waitForSelector('[data-pipeline-context]', { timeout: 10000 });
  await page.waitForTimeout(500);
  if (!(await page.url()).includes('/cover?')) throw new Error(`点击后未进入封面页: ${await page.url()}`);
  const after = await measure();
  const active = after.stages.find((s) => s.current === 'step');
  if (!active || !active.text.includes('封面')) throw new Error('封面页当前环节未高亮');
  await shot(page, '320-active');
});

await done(browser);
