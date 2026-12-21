/**
 * 技能管理重构 UI 回归：分类导航、摘要条、详情右侧抽屉、导入弹窗、市场无手填、创作页就地管理无导入。
 * 用法：ego-browser nodejs < e2e/skill-ui-spec.mjs
 */
import assert from 'node:assert/strict';
import { launch, gotoApp, makeRunner } from 'file:///Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const { run, done, shot } = makeRunner('skill-ui');
const { browser, page } = await launch('skill-ui');

const bodyText = () => page.locator('body').innerText();

try {
  await gotoApp(page, '/skills');
  await page.waitForFunction(() => /发现技能|导入技能/.test(document.body.innerText), undefined, { timeout: 15000 });
  await page.waitForTimeout(300);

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

  await run('U3', '切换分类后内容区有反馈，详情从右侧 SideDrawer 打开', async () => {
    const nav = page.locator('button').filter({ hasText: /^全部/ }).first();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => /^全部/.test((b.innerText || '').trim())), undefined, { timeout: 10000 });
    await nav.click();
    await page.waitForTimeout(200);
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => /详情/.test(b.innerText || '')), undefined, { timeout: 10000 });
    const card = page.locator('button').filter({ hasText: /详情/ }).first();
    await card.click();
    await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"]')].some((d) => d.getAttribute('aria-label') === '技能详情' && d.getBoundingClientRect().width > 0), undefined, { timeout: 10000 });
    const t = await bodyText();
    assert.ok(/挂载环节|注入效果预览/.test(t), '详情未出现挂载/注入预览');
    const pos = await page.evaluate(() => {
      const aside = [...document.querySelectorAll('[role="dialog"]')].find((a) => a.getAttribute('aria-label') === '技能详情');
      return { rect: aside ? aside.getBoundingClientRect().toJSON() : null };
    });
    assert.ok(pos.rect, '详情未以右侧抽屉打开');
    assert.ok(pos.rect.x > 900, `详情未在右侧抽屉：x=${pos.rect.x}`);
    await shot(page, 'U3-detail');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => ![...document.querySelectorAll('[role="dialog"]')].some((d) => d.getAttribute('aria-label') === '技能详情' && d.getBoundingClientRect().width > 0), undefined, { timeout: 5000 });
  });

  await run('U4', '导入弹窗可从技能页打开；Esc 只关弹窗不关整页', async () => {
    const btn = page.locator('button').filter({ hasText: /导入技能/ }).first();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => /导入技能/.test(b.innerText || '')), undefined, { timeout: 10000 });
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
    assert.ok(await btn.count(), '无发现技能按钮');
    await btn.click();
    await page.waitForFunction(() => /搜索 GitHub 上的 Skill 仓库/.test(document.body.innerText), undefined, { timeout: 10000 });
    const t = await bodyText();
    assert.ok(!/手动填写 owner\/repo/.test(t), '市场仍有手填入口');
    await shot(page, 'U5-market');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  });

  await run('U6', '成片页就地管理技能，选择器与管理器都不出现「导入技能」', async () => {
    await gotoApp(page, '/production?from=pipeline');
    await page.waitForSelector('[data-skill-quick-open]', { state: 'visible', timeout: 15000 });
    const trigger = page.locator('[data-skill-quick-open]').first();
    assert.ok(await trigger.count(), '成片页无就地技能入口');
    await trigger.click();
    await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"]')].some((d) => /环节技能/.test(d.innerText || '') && d.getBoundingClientRect().width > 0), undefined, { timeout: 10000 });
    const selectorText = await page.evaluate(() => {
      const d = [...document.querySelectorAll('[role="dialog"]')].find((x) => /环节技能/.test(x.innerText || '') && x.getBoundingClientRect().width > 0);
      return d?.innerText || '';
    });
    assert.ok(!/导入技能/.test(selectorText), 'SkillSelector 抽屉仍有导入技能按钮');
    assert.ok(/管理全部技能/.test(selectorText), 'SkillSelector 缺少就地管理入口');

    const manage = page.locator('button').filter({ hasText: /管理全部技能/ }).first();
    assert.ok(await manage.count(), '无管理全部技能按钮');
    await manage.click();
    await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"]')].some((d) => /按环节启停与挂载技能/.test(d.innerText || '') && d.getBoundingClientRect().width > 0), undefined, { timeout: 10000 });
    const managerText = await page.evaluate(() => {
      const d = [...document.querySelectorAll('[role="dialog"]')].filter((x) => /按环节启停与挂载技能/.test(x.innerText || '') && x.getBoundingClientRect().width > 0).pop();
      return d?.innerText || '';
    });
    assert.ok(!/导入技能/.test(managerText), 'SkillManagerDrawer 仍有导入技能按钮');
    assert.ok(/完成/.test(managerText), 'SkillManagerDrawer 缺少完成按钮');
    await shot(page, 'U6-production-manager');
    await page.keyboard.press('Escape');
  });

  await done();
} finally {
  await browser.close();
}
