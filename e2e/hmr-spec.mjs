/**
 * HMR 验收：证明改前端源码后页面自动更新、且不整页刷新。
 *
 * 判定逻辑：
 *   1) 登录后打开 3100/sources，在 window 上打哨兵 window.__hmrSentinel = 'kept'
 *   2) 改源码里的一段可见文案
 *   3) 等 3.5s 重新读页面文本
 *   4) 断言：文案已变（HMR 生效）且哨兵仍在（没整页 reload）
 *
 * 用法：ego-browser nodejs < e2e/hmr-spec.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { ensureLogin, gotoApp, BASE } from 'file:///Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const TARGET = '/Applications/MyWork/meta-tactics/meta-tactics-media/apps/web/app/components/AppSidebar.vue';
const BACKUP = '/tmp/AppSidebar.vue.hmr-bak';

const task = await taskSpace(`md-hmr-${Date.now()}`);
const page = task.page('p1');
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

const log = (...a) => console.log(...a);
let fail = 0;
const check = (ok, msg) => { log(`  [${ok ? 'PASS' : 'FAIL'}] ${msg}`); if (!ok) fail++; };

try {
  await ensureLogin(page);
  await gotoApp(page, '/sources');
  await page.waitForTimeout(2000);
  log(`url: ${await page.url()}`);

  const original = readFileSync(TARGET, 'utf8');
  writeFileSync(BACKUP, original);

  const needle = '技能管理';
  log(`探针文案：「${needle}」`);

  const before = await page.evaluate(`document.body.innerText`);
  check(String(before).includes(needle), `初始页面含「${needle}」`);

  await page.evaluate(`(() => { window.__hmrSentinel = 'kept'; })()`);

  const marker = `HMRPROBE${Date.now().toString().slice(-6)}`;
  writeFileSync(TARGET, original.replace(needle, marker));
  await page.waitForTimeout(3500);

  const body = await page.evaluate(`document.body.innerText`);
  const hasMarker = String(body).includes(marker);
  const sentinel = await page.evaluate(`window.__hmrSentinel ?? null`);

  check(hasMarker, `页面已出现新文案 ${marker}（HMR 推送成功）`);
  check(sentinel === 'kept', `window 哨兵仍在（未整页 reload）`);

  writeFileSync(TARGET, original);
  await page.waitForTimeout(2500);
  const bodyBack = await page.evaluate(`document.body.innerText`);
  check(String(bodyBack).includes(needle), `还原后文案回到「${needle}」`);

  await page.screenshot({ path: '/tmp/metadream-e2e/hmr.png' }).catch(() => {});
} catch (e) {
  log(`  [FAIL] 异常: ${e?.message || e}`);
  fail++;
  try { writeFileSync(TARGET, readFileSync(BACKUP, 'utf8')); } catch {}
} finally {
  await task.finish({ keep: [] }).catch(() => {});
  log(`\n== hmr: ${fail === 0 ? 'PASS' : `FAIL(${fail})`} ==`);
  process.exitCode = fail === 0 ? 0 : 1;
}
