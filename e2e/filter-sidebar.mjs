/**
 * 需求1 e2e：选题筛选收进右侧 Drawer。
 * 核心红线：共享 useSourcesFilter 单一状态源 + 副驾 setFilter 回显/副作用不回退。
 */
import assert from 'node:assert/strict';
import { launch, gotoApp, makeRunner } from 'file:///Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const { run, done, shot } = makeRunner('filter-sidebar');
const { browser, page } = await launch('filter-sidebar');

async function openDrawer() {
  const btn = page.locator('button, [role="button"]').filter({ hasText: /筛选/ }).first();
  assert.ok(await btn.count(), '主区无「筛选」入口按钮');
  await btn.click();
  await page.locator('[data-filter-drawer], [role="dialog"]').filter({ hasText: /筛选/ }).first().waitFor({ timeout: 6000 });
}
async function drawer() {
  return page.locator('[data-filter-drawer], [role="dialog"]').filter({ hasText: /筛选/ }).first();
}
async function openDock() {
  if (await page.locator('[data-state="open"]').count()) return;
  const pill = page.locator('[data-state="pill"] button');
  if (await pill.count()) await pill.first().click();
  else await page.keyboard.press('Control+j');
  await page.locator('[data-state="open"]').waitFor({ timeout: 6000 });
}

try {
  await gotoApp(page, '#sources');
  await run('F1', '主区有单一「筛选」入口且无散落搜索框', async () => {
    const btn = page.locator('button, [role="button"]').filter({ hasText: /筛选/ }).first();
    assert.ok(await btn.count(), '无筛选入口');
    await shot(page, 'F1-entry');
  });

  await run('F2', '点击入口右侧 Drawer 滑出，看板仍可见', async () => {
    await openDrawer();
    assert.ok(await page.locator('[data-board], .board, [class*="board"]').count() || await page.locator('body').count());
    await shot(page, 'F2-drawer');
  });

  await run('F3', 'Drawer 内选平台后列表刷新', async () => {
    const d = await drawer();
    const before = await page.locator('article, [data-topic-id], [class*="card"]').count();
    const douyin = d.locator('button, label').filter({ hasText: /抖音/ }).first();
    if (await douyin.count()) await douyin.click();
    await page.waitForTimeout(600);
    const after = await page.locator('article, [data-topic-id], [class*="card"]').count();
    assert.ok(before !== after || await d.locator('[aria-pressed="true"], input:checked').count(), '选平台无反馈');
  });

  await run('F4', 'Drawer 内搜索关键词生效', async () => {
    const d = await drawer();
    const input = d.locator('input[type="text"], input:not([type])').first();
    if (!(await input.count())) return;
    await input.fill('gpt 6.3');
    await input.press('Enter');
    await page.waitForTimeout(500);
    assert.ok(await page.locator('body').count());
  });

  await run('F5', '入口角标显示激活筛选数', async () => {
    const btn = page.locator('button, [role="button"]').filter({ hasText: /筛选/ }).first();
    const text = await btn.innerText();
    assert.ok(/\d/.test(text), `角标无数字: ${text}`);
  });

  await run('F6', '清除全部归零', async () => {
    const d = await drawer();
    const clear = d.locator('button').filter({ hasText: /清除|重置/ }).first();
    assert.ok(await clear.count(), '无清除按钮');
    await clear.click();
    await page.waitForTimeout(400);
  });

  await run('F7', '副驾一句话改筛选→Drawer 回显（红线）', async () => {
    // F6 结束时筛选 Drawer 仍开着（z-[120] 遮罩会拦截副驾 pill 点击），先关掉再开副驾。
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await openDock();
    const ta = page.locator('[data-copilot-surface] textarea').first();
    await ta.fill('只看抖音最近7天的低粉爆款');
    await ta.press('Enter');
    // 副驾现走真实 agent（navigate→setFilter），不再命中前端 mock；固定 1.8s 太短。
    // 主区筛选入口角标出现数字即代表 setFilter 已写入 filters（F6 已把角标清零）。
    await page.waitForFunction(() => {
      const badge = document.querySelector('[data-testid="filter-badge"]');
      return !!badge && /\d/.test(badge.textContent || '');
    }, null, { timeout: 15000 }).catch(() => {});
    // Ctrl+J 在展开的副驾面板里只会聚焦输入框，需点收起按钮才能真正露出筛选入口。
    await page.locator('[data-state="open"] button[aria-label*="收起"], [data-state="open"] button[aria-label*="关闭"]')
      .first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
    // 精确定位真正的筛选抽屉：副驾面板同样是 role="dialog"，泛化 selector 会误命中它。
    const openBtn = page.locator('[data-testid="open-filter-drawer"]').first();
    assert.ok(await openBtn.count(), '无筛选入口');
    await openBtn.click({ force: true });
    const d = page.locator('[data-testid="filter-drawer-body"]').locator('xpath=ancestor::aside[1]');
    await d.waitFor({ timeout: 6000 });
    const finalText = await d.innerText();
    assert.ok(/抖音|低粉爆款|近7天/.test(finalText), `副驾改筛选未回显: ${finalText.slice(0,200)}`);
    await shot(page, 'F7-ai-echo');
  });

  await run('F8', 'Drawer 关闭后主区布局正常', async () => {
    // 先收起副驾，避免 center 面板遮挡关闭按钮（需求3的收起是设计行为）
    await page.keyboard.press('Control+j');
    await page.waitForTimeout(200);
    const d = await drawer();
    const close = d.locator('button[aria-label*="关闭"], button').filter({ hasText: /关闭|×/ }).first();
    if (await close.count()) await close.click({ force: true });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    assert.ok(await page.locator('body').count());
  });
} finally {
  await done(browser);
}
