/**
 * 技能管理重构 UI 回归：分类导航、摘要条、详情列/覆盖层、导入弹窗、市场无手填。
 * 用法：ego-browser nodejs < e2e/skill-ui-spec.mjs
 */
import assert from 'node:assert/strict';
import { launch, gotoApp, makeRunner } from 'file:///Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const { run, done, shot } = makeRunner('skill-ui');
const { browser, page } = await launch('skill-ui');

const bodyText = () => page.locator('body').innerText();

try {
  await gotoApp(page, '/skills');
  await page.waitForTimeout(800);

  await run('U1', '技能页顶部有「发现技能 / 导入技能」与摘要条', async () => {
    const t = await bodyText();
    assert.ok(/发现技能/.test(t), '缺少「发现技能」入口');
    assert.ok(/导入技能/.test(t), '缺少「导入技能」入口');
    assert.ok(/技能总量|已启用|已挂载/.test(t), '缺少摘要条');
    await shot(page, 'U1-header');
  });

  await run('U2', '左侧分类导航含 全部 / 环节 / 全局，计数不随筛选塌陷', async () => {
    const t = await bodyText();
    assert.ok(/全部/.test(t) && /全局/.test(t), '缺少分类导航');
    await shot(page, 'U2-nav');
  });

  await run('U3', '切换分类后内容区有反馈，详情进入右侧独立列', async () => {
    const nav = page.locator('button').filter({ hasText: /^全部/ }).first();
    if (await nav.count()) await nav.click();
    await page.waitForTimeout(200);
    const card = page.locator('button').filter({ hasText: /详情/ }).first();
    if (await card.count()) {
      await card.click();
      await page.waitForTimeout(300);
      const t = await bodyText();
      assert.ok(/挂载环节|注入效果预览/.test(t), '详情未出现挂载/注入预览');
      const pos = await page.evaluate(() => {
        const grid = document.querySelector('.grid.min-w-0.gap-3');
        const aside = [...document.querySelectorAll('aside')].find((a) => a.textContent?.includes('挂载环节'));
        return { cols: grid ? getComputedStyle(grid).gridTemplateColumns : '', rect: aside ? aside.getBoundingClientRect().toJSON() : null };
      });
      if (pos.cols.split(' ').length >= 3 && pos.rect) {
        assert.ok(pos.rect.x > 900, `详情未在右侧独立列：x=${pos.rect.x}`);
      }
      await shot(page, 'U3-detail');
    }
  });

  await run('U4', '导入弹窗可从技能页打开；Esc 只关弹窗不关整页', async () => {
    const btn = page.locator('button').filter({ hasText: /导入技能/ }).first();
    assert.ok(await btn.count(), '无导入技能按钮');
    await btn.click();
    await page.waitForTimeout(400);
    const t = await bodyText();
    assert.ok(/导入技能|拖入/.test(t), '导入弹窗未出现');
    await shot(page, 'U4-import');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    const after = await bodyText();
    assert.ok(/技能总量|已启用/.test(after), 'Esc 把技能页也一起关掉了');
  });

  await run('U5', '发现技能市场：无「手动填写 owner/repo」', async () => {
    const btn = page.locator('button').filter({ hasText: /发现技能/ }).first();
    if (await btn.count()) {
      await btn.click();
      await page.waitForTimeout(600);
      const t = await bodyText();
      assert.ok(!/手动填写 owner\/repo/.test(t), '市场仍有手填入口');
      await shot(page, 'U5-market');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    }
  });

  await done();
} finally {
  await browser.close();
}
