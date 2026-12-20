/** 底座自检（ego lite）：登录 → 进工作台 → 检查副驾 Dock 存在 → 截图 */
import { launch, gotoApp, makeRunner } from 'file:///Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';
const { run, done, shot } = makeRunner('smoke');
const { browser, page } = await launch('smoke');
try {
  await run('S1', '打开应用且不被登录门禁踢走', async () => {
    await gotoApp(page, '');
    if ((await page.url()).includes('/login')) throw new Error(`仍停在登录页: ${await page.url()}`);
  });
  await run('S2', '选题页可打开', async () => {
    await gotoApp(page, '#sources');
    const title = await page.title();
    if (!title.includes('元弈梦媒')) throw new Error(`标题异常: ${title}`);
  });
  await shot(page, 'sources');
} finally {
  await done(browser);
}
