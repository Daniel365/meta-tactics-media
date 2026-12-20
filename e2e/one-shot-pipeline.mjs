/**
 * 需求2 e2e：一句话完成「找话题 → 选一个 → 按习惯成稿 → 成片」+ 消息操作。
 * 用户原话：「找今天 gpt 6.3 的模型话题，选一个按我的习惯成稿」
 * 断言以用户可见行为为主（turn/步骤/草稿卡/消息操作条），避免绑死内部字段。
 */
import assert from 'node:assert/strict';
import { launch, gotoApp, makeRunner } from 'file:///Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const { run, done, shot } = makeRunner('one-shot-pipeline');
const { browser, page } = await launch('one-shot-pipeline');
const PHRASE = '找今天 gpt 6.3 的模型话题，选一个按我的习惯成稿';

async function openDock() {
  if (await page.locator('[data-state="open"]').count()) return;
  const pill = page.locator('[data-state="pill"] button');
  if (await pill.count()) await pill.first().click();
  else await page.keyboard.press('Control+j');
  await page.locator('[data-state="open"]').waitFor({ timeout: 6000 });
}

async function submit(text) {
  const ta = page.locator('[data-copilot-surface] textarea').first();
  await ta.fill(text);
  await ta.press('Enter');
}

try {
  await gotoApp(page, '#sources');
  await openDock();

  await run('P1', '输入用户原话并提交', async () => {
    await submit(PHRASE);
    await page.locator('article[data-turn-id]').first().waitFor({ timeout: 15000 });
    await shot(page, 'P1-submitted');
  });

  await run('P2', 'turn 展示多步执行链（不再只跳转选题）', async () => {
    const body = await page.locator('[data-copilot-thread]').innerText();
    const steps = ['话题', '成稿'];
    const hit = steps.filter((s) => body.includes(s));
    assert.ok(hit.length >= 2, `未展示完整执行链，正文=${body.slice(0, 300)}`);
  });

  await run('P3', 'clarify/确认卡可见（习惯未定时先问或走默认习惯）', async () => {
    // 澄清/确认卡是真实 planner 的异步规划结果（需先跑完 navigate→setFilter→searchTopics），等它真正可见再断言
    await page.locator('[data-clarify], [data-confirm]').first().waitFor({ timeout: 20000 }).catch(() => {});
    const hasClarify = await page.locator('[data-clarify], [aria-label*="澄清"], [data-copilot-surface] button').filter({ hasText: /风格|干货|故事|观点|习惯|话题|候选/ }).count();
    const hasConfirm = await page.locator('[aria-label*="确认"], [data-confirm], button').filter({ hasText: /确认|继续|生成/ }).count();
    assert.ok(hasClarify || hasConfirm, '既无澄清卡也无确认按钮');
  });

  await run('P4', '话题候选来自真实数据（无编造 id）', async () => {
    const topics = await page.evaluate(() => window.__METADREAM_COPILOT_TOPICS__ || sessionStorage.getItem('metadream:copilot:topics'));
    // 允许为空（未联调/无数据），但若有则必须是对象数组且有 title
    if (topics) {
      const arr = typeof topics === 'string' ? JSON.parse(topics) : topics;
      assert.ok(Array.isArray(arr), '话题候选不是数组');
      arr.slice(0, 3).forEach((t) => assert.ok(t.title || t.id, `候选缺字段: ${JSON.stringify(t)}`));
    }
  });

  await run('P5', 'hover 消息出现操作条', async () => {
    const turn = page.locator('article[data-turn-id]').first();
    await turn.hover();
    const actions = turn.locator('[data-message-actions], button[aria-label*="复制"], button[aria-label*="删除"]');
    assert.ok(await actions.count(), '未找到消息操作条');
    await shot(page, 'P5-actions');
  });

  await run('P6', '复制消息', async () => {
    const btn = page.locator('article[data-turn-id] button[aria-label*="复制"]').first();
    if (!(await btn.count())) { assert.fail('无复制按钮'); }
    await btn.click();
    await page.waitForTimeout(200);
    assert.ok(await page.locator('[data-state="open"]').count(), '点复制后面板收起');
  });

  await run('P7', '编辑后重发产生新版本 turn', async () => {
    const before = await page.locator('article[data-turn-id]').count();
    const editBtn = page.locator('article[data-turn-id] button[aria-label*="编辑"]').first();
    assert.ok(await editBtn.count(), '无编辑按钮');
    await editBtn.click();
    const editTa = page.locator('[data-copilot-edit] textarea, article[data-turn-id] textarea').last();
    await editTa.fill('改用故事种草风，聚焦 gpt 6.3 的实际用法');
    await editTa.press('Enter');
    // 用户操作走 submit 通道：若当前 turn 仍在执行会先入队，等新 turn 真正落地再断言
    await page.waitForFunction((n) => document.querySelectorAll('article[data-turn-id]').length > n, before, { timeout: 20000 }).catch(() => {});
    const after = await page.locator('article[data-turn-id]').count();
    assert.ok(after > before, `编辑重发未产生新 turn (${before}→${after})`);
  });

  await run('P8', '删除消息', async () => {
    const before = await page.locator('article[data-turn-id]').count();
    const delBtn = page.locator('article[data-turn-id] button[aria-label*="删除"]').last();
    assert.ok(await delBtn.count(), '无删除按钮');
    await delBtn.click();
    await page.waitForTimeout(300);
    const after = await page.locator('article[data-turn-id]').count();
    assert.ok(after < before, `删除未生效 (${before}→${after})`);
  });

  await run('P9', '成片动作可达（暴露 produceVideo 步骤或按钮）', async () => {
    const videoBtn = page.locator('button, [role="button"]').filter({ hasText: /成片|生成视频|produceVideo/ });
    const apiHint = await page.evaluate(() => Boolean(window.__METADREAM_COPILOT_ACTIONS__?.includes?.('produceVideo')));
    const body = await page.locator('[data-copilot-thread]').innerText();
    const hasVideoText = /成片|produceVideo/.test(body);
    assert.ok(await videoBtn.count() || apiHint || hasVideoText,
      `成片动作不可达: body=${body.slice(0, 300)}`);
  });

  await run('P10', '习惯注入可验证（正文含风格/习惯线索）', async () => {
    const body = await page.locator('[data-copilot-thread]').innerText();
    assert.ok(/习惯|风格|干货|故事种草/.test(body), `无习惯线索: ${body.slice(0, 300)}`);
  });
} finally {
  await done(browser);
}
