/**
 * 需求3 e2e：全局 AI 助手展开对话列表后，文本可选中可复制、按钮可点、面板内滚动不误关，
 * 仅点击面板外部 / Esc 才收起。
 */
import assert from 'node:assert/strict';
import { launch, gotoApp, makeRunner } from 'file:///Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const { run, done, shot } = makeRunner('dock-interaction');
const { browser, page } = await launch('dock-interaction');

const openPanel = async () => {
  if (await page.locator('[data-state="open"]').count()) return;
  await page.locator('[data-state="pill"] button').first().click();
  await page.locator('[data-state="open"]').waitFor({ timeout: 5000 });
};

try {
  await gotoApp(page, '#sources');

  await run('D1', '副驾胶囊存在', async () => {
    assert.ok(await page.locator('[data-state="pill"]').count(), '未找到胶囊');
  });

  await run('D2', '点击胶囊展开面板', async () => {
    await openPanel();
    assert.ok(await page.locator('[data-state="open"] [data-copilot-surface]').isVisible());
  });

  await run('D3', '产生一条对话 turn', async () => {
    const thread = page.locator('[data-copilot-thread]');
    if (await page.locator('article[data-turn-id]').count()) return;
    // 先用 count() 判断存在再点，避免 locator.click() 在找不到元素时空等 30s；
    // headful 下这 30s 正好撞上 ego 全局麦克风权限弹窗，浏览器会被系统回收，
    // 后续 D4~D8 才会全部报 "Target page, context or browser has been closed"。
    const suggested = thread.locator('button').filter({ hasText: '选题' }).first();
    if (await suggested.count()) await suggested.click();
    else await thread.locator('button').last().click();
    await page.locator('article[data-turn-id]').first().waitFor({ timeout: 25000 });
  });

  await run('D4', '拖选对话文本可选中（可复制）且面板不收起', async () => {
    const msg = page.locator('article[data-turn-id]').first().locator('p, span, div').filter({ hasText: /\S/ }).last();
    const box = await msg.boundingBox();
    assert.ok(box, '消息文本无包围盒');
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + Math.min(box.width - 2, 120), box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    const selected = await page.evaluate(() => window.getSelection()?.toString() || '');
    await shot(page, 'D4-select-text');
    assert.ok(selected.trim().length > 0, `拖选后选区为空`);
    assert.ok(await page.locator('[data-state="open"]').count(), '拖选后面板被收起');
  });

  await run('D5', '点击 turn 内按钮面板不收起', async () => {
    const btn = page.locator('article[data-turn-id] button').first();
    if (!(await btn.count())) return; // 该 turn 无按钮则跳过
    await btn.click();
    await page.waitForTimeout(250);
    assert.ok(await page.locator('[data-state="open"]').count(), '点击面板内按钮后面板收起');
  });

  await run('D6', '面板内滚动不收起', async () => {
    const thread = page.locator('[data-copilot-thread]');
    await thread.hover();
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(250);
    assert.ok(await page.locator('[data-state="open"]').count(), '滚动后面板收起');
  });

  await run('D7', '点击面板外部才收起（空闲态）', async () => {
    // 前面 D3 提交的 turn 让 phase/awaitingConfirm 非 idle，canCollapse=false 是设计行为（有任务不收起）。
    // reload 拿到干净的 copilot 内存态，只验证「空闲展开 → 点外部收起」这一条。
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1000);
    await openPanel();
    await page.mouse.click(24, 24);
    await page.waitForTimeout(400);
    assert.equal(await page.locator('[data-state="open"]').count(), 0, `点击外部未收起（state=${await page.locator('[data-state]').first().getAttribute('data-state')}）`);
  });

  await run('D8', 'Esc 收起（焦点在面板内）', async () => {
    await openPanel();
    await page.locator('[data-copilot-surface] textarea').focus();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-state="open"]').count(), 0, 'Esc 未收起');
  });
} finally {
  await done(browser);
}
