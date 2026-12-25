/**
 * 解析管理 + 主页采集 的 e2e：
 *   ① 侧栏菜单名是「解析管理」（不是「资源」）
 *   ② 三个 tab：解析视频 / 主页采集 / 解析历史，tab 落 URL
 *   ③ 解析历史能回看作品与主页两类记录
 *   ④ 主页采集：真实短链 → 账号资料 → 写入对标账号 02（共用账号库）
 *
 * 跑法：ego-browser nodejs < e2e/resolve-mgmt-spec.mjs
 */
import { appendFileSync, writeFileSync } from 'node:fs';
const LOG = '/tmp/metadream-e2e/resolve-mgmt.log';
writeFileSync(LOG, '');

const API = 'http://127.0.0.1:3101';
const WEB = 'http://127.0.0.1:3100';
const PROFILE_URL = 'https://v.douyin.com/DeUJUKADNJg/';
const VIDEO_URL = 'https://www.douyin.com/video/7670015577763162225';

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
const ws = (await (await fetch(`${API}/api/auth/me`, { headers: { cookie: `metadream_sid=${sid}` } })).json())?.workspace?.id ?? '';

// 先落一条作品解析记录，历史里才有两类记录可看
await fetch(`${API}/api/resources/resolve`, {
  method: 'POST', headers: { 'content-type': 'application/json', cookie: `metadream_sid=${sid}` },
  body: JSON.stringify({ url: VIDEO_URL, workspace_id: ws }),
});

const task = await taskSpace('resolve-mgmt-' + Date.now());
const page = task.page('p1');
await page.cdp('Network.enable');
await page.cdp('Network.setCookie', { name: 'metadream_sid', value: sid, domain: '127.0.0.1', path: '/', httpOnly: true });

await page.goto(`${WEB}/resources`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4000);

// ① 菜单名
const nav = await page.evaluate(() => ({
  hasResolveMgmt: [...document.querySelectorAll('a,button')].some((e) => e.textContent?.trim() === '解析管理'),
  hasOldName: [...document.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/resources' && a.textContent?.trim() === '资源'),
  title: document.querySelector('h1')?.textContent?.trim() ?? '',
}));
ok('侧栏菜单名改为「解析管理」', nav.hasResolveMgmt, nav.title);
ok('旧菜单名「资源」不再出现', !nav.hasOldName);
ok('页面标题是「解析管理」', nav.title === '解析管理', nav.title);

// ② 三个 tab
const tabs = await page.evaluate(() => [...document.querySelectorAll('[role=tab]')].map((t) => t.textContent?.trim().replace(/\d+$/, '')));
ok('三个 tab 齐全', tabs.length === 3 && tabs.join('/') === '解析视频/主页采集/解析历史', tabs.join('/'));
ok('默认停在解析视频', await page.evaluate(() => Boolean(document.querySelector('[data-video-resolver]'))));

// 切到主页采集
await page.evaluate(() => {
  [...document.querySelectorAll('[role=tab]')].find((t) => t.textContent?.includes('主页采集'))?.click();
});
await page.waitForTimeout(1200);
const profileTab = await page.evaluate(() => ({
  shown: Boolean(document.querySelector('[data-profile-collector]')),
  url: location.search,
}));
ok('切到主页采集 tab', profileTab.shown);
ok('tab 写进 URL', profileTab.url.includes('tab=profile'), profileTab.url);

// ④ 真解析一条主页短链
await page.evaluate(() => {
  const input = document.querySelector('[data-profile-collector] input[type=text], [data-profile-collector] input:not([type=checkbox])');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, 'https://v.douyin.com/DeUJUKADNJg/');
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(300);
await page.evaluate(() => {
  [...document.querySelectorAll('[data-profile-collector] button')].find((b) => b.textContent?.includes('采集账号'))?.click();
});
await page.waitForTimeout(12000);
const prof = await page.evaluate(() => {
  const root = document.querySelector('[data-profile-result]');
  return { shown: Boolean(root), text: root?.innerText.replace(/\n+/g, ' | ').slice(0, 260) ?? '' };
});
ok('主页采集：解析出账号资料', prof.shown, prof.text);
ok('主页采集：结果带监控状态', /已加入监控|加入已监控账号/.test(prof.text));
ok('主页采集：如实说明作品不可取', /作品列表暂不可取|作品需签名通道/.test(prof.text));

// ④b 对标账号 02 里能读到这个账号（共用同一份账号库）
const monitors = await (await fetch(`${API}/api/workspaces/${ws}/benchmark/account-monitors`, { headers: { cookie: `metadream_sid=${sid}` } })).json();
const hit = (monitors.items ?? []).find((a) => (a.name ?? '').includes('睡觉监督'));
ok('对标账号 02：采集的账号出现在已监控列表', Boolean(hit), hit ? `${hit.name} · 粉丝 ${hit.followers} · ${hit.source_label}` : '未找到');
ok('对标账号 02：粉丝数已回填', Number(hit?.followers) > 0, String(hit?.followers));
ok('对标账号 02：来源标为解析管理采集', hit?.source_label === '解析管理采集', hit?.source_label ?? '');

// ③ 解析历史：两类记录都在
await page.evaluate(() => {
  [...document.querySelectorAll('[role=tab]')].find((t) => t.textContent?.includes('解析历史'))?.click();
});
await page.waitForTimeout(2500);
const history = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('[data-resolve-history] > div')];
  return {
    count: rows.length,
    hasProfile: rows.some((x) => x.innerText.includes('主页')),
    hasVideo: rows.some((x) => x.innerText.includes('作品')),
    firstText: rows[0]?.innerText.replace(/\n+/g, ' | ').slice(0, 140) ?? '',
  };
});
ok('解析历史：记录渲染', history.count > 0, `${history.count} 条 · ${history.firstText}`);
ok('解析历史：主页记录在', history.hasProfile);
ok('解析历史：作品记录在', history.hasVideo);

await page.screenshot({ path: '/tmp/metadream-e2e/resolve-mgmt.png', fullPage: true });
appendFileSync(LOG, `\n===== 失败 ${failed} 项 =====\n`);
if (failed) throw new Error(`${failed} 项断言失败`);
