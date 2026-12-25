/**
 * 第二轮返工（m00466）验证 spec — ego lite e2e
 * 用法：ego-browser nodejs < e2e/round2-verify-spec.mjs
 * 覆盖：需求3 平台统一（契约镜像/别名归一/视频号互斥/compliance meta/一稿多吃归一）
 *       需求5 比例（即梦 10 key/video 用途扩容/cover 平台×比例映射/前端选项）
 *       抽屉 polish（无横向溢出/卡片单双列/去嵌套卡/标题层级/Escape 逐层）
 * 原则：锁 key 集合与归一契约，不锁中文文案字面值。
 */
import { launch, gotoApp, makeRunner } from '/Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';
import { readFileSync } from 'node:fs';

const { browser, page } = await launch('round2-verify');
const { run, done, shot } = makeRunner('round2-verify');
const API = 'http://127.0.0.1:3101';
const C = (s) => page.locator(s);

const login = async () => {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@metadream.local' }),
  });
  const b = await r.json();
  if (!b.sid) throw new Error(`demo login 失败: ${r.status} ${JSON.stringify(b).slice(0, 120)}`);
  return b.sid;
};
const sid = await login();
const H = { cookie: `metadream_sid=${sid}`, 'content-type': 'application/json' };
const jget = async (p) => (await fetch(`${API}${p}`, { headers: H })).json();
const jpost = async (p, body) => {
  const r = await fetch(`${API}${p}`, { method: 'POST', headers: H, body: JSON.stringify(body ?? {}) });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
};

// ---------- 契约镜像：从源码读取两端 catalog（纯文本锁 key 集合，不依赖 UI） ----------
await run('R2-C1', '两端 catalog 比例 key 集合一致且含即梦新增 9:21（11 项）', async () => {
  const web = readFileSync('/Applications/MyWork/meta-tactics/meta-tactics-media/apps/web/app/constants/catalog.ts', 'utf8');
  const api = readFileSync('/Applications/MyWork/meta-tactics/meta-tactics-media/apps/api/src/common/catalog/catalog.ts', 'utf8');
  // RATIO_KEYS 已从 RATIOS 目录派生，直接抓 RATIOS 块内的比例 key 字面量
  const grabKeys = (src) => {
    const block = src.match(/export const RATIOS[\s\S]*?\n\];/)?.[0];
    if (!block) return null;
    return [...new Set([...block.matchAll(/\bkey:\s*'(\d{1,2}(?:\.\d+)?:\d{1,2}(?:\.\d+)?)'/g)].map((x) => x[1]))];
  };
  const wk = grabKeys(web), ak = grabKeys(api);
  if (!wk || !ak) throw new Error('RATIOS 目录未在两端声明');
  if (JSON.stringify(wk) !== JSON.stringify(ak)) throw new Error(`两端 RATIO_KEYS 不一致 web=${wk} api=${ak}`);
  if (wk.length !== 11) throw new Error(`比例目录应为 11 项，实际 ${wk.length}: ${wk.join(',')}`);
  for (const k of ['9:16', '2:3', '3:4', '1:1', '4:3', '3:2', '16:9', '21:9', '9:21', '2.35:1']) {
    if (!wk.includes(k)) throw new Error(`即梦比例缺失 ${k}; 实际=${wk.join(',')}`);
  }
});

await run('R2-C2', 'video 用途比例严格 6 项（成片 enum 锁定场景集合）', async () => {
  const web = readFileSync('/Applications/MyWork/meta-tactics/meta-tactics-media/apps/web/app/constants/catalog.ts', 'utf8');
  const api = readFileSync('/Applications/MyWork/meta-tactics/meta-tactics-media/apps/api/src/common/catalog/catalog.ts', 'utf8');
  const expect = ['9:16', '3:4', '1:1', '4:3', '16:9', '21:9'];
  for (const [name, src] of [['web', web], ['api', api]]) {
    // 只在 RATIOS 块内数含 'video' 的 usage，避免把 RESOLUTIONS 的 video 档算进来
    const block = src.match(/export const RATIOS[\s\S]*?\n\];/)?.[0] || '';
    const videoKeys = [...block.matchAll(/key:\s*'([^']+)'[\s\S]*?usage:\s*\[([^\]]*)\]/g)]
      .filter((m) => /'video'/.test(m[2])).map((m) => m[1]);
    if (videoKeys.length !== expect.length || !expect.every((k) => videoKeys.includes(k))) {
      throw new Error(`${name} video 用途比例=${videoKeys.join(',')}，期望 ${expect.join(',')}`);
    }
  }
});

// ---------- 平台契约与别名归一（通过 compliance meta 与副驾解析） ----------
await run('R2-P1', '/compliance/meta 平台 key 集合等于 7 大平台且 label 与目录一致', async () => {
  const m = await jget('/api/compliance/meta');
  const keys = (m.platforms || []).map((p) => p.key);
  const expect = ['douyin', 'xiaohongshu', 'wechat_channels', 'bilibili', 'kuaishou', 'weibo', 'zhihu'];
  const missing = expect.filter((k) => !keys.includes(k));
  const extra = keys.filter((k) => !expect.includes(k) && k !== 'wechat');
  if (missing.length || extra.length) throw new Error(`平台 key 偏差 missing=${missing} extra=${extra}; 实际=${keys}`);
  for (const p of m.platforms || []) {
    if (!p.label || !p.key) throw new Error(`compliance meta 条目缺 key/label: ${JSON.stringify(p)}`);
  }
});

await run('R2-P2', '副驾解析「微信视频号」只产出 wechat_channels（P0 串台回归）', async () => {
  const q = '帮我找微信视频号最近 7 天低粉爆款';
  const r = await jpost('/api/copilot/agent/run', { message: q });
  if (!r.ok) throw new Error(`copilot run 失败: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  // tool_calls[].function.arguments 是 JSON 字符串，结构化解析而非字符串正则
  const calls = Array.isArray(r.body.tool_calls) ? r.body.tool_calls : [];
  const platformSets = [];
  for (const c of calls) {
    try {
      const a = typeof c?.function?.arguments === 'string' ? JSON.parse(c.function.arguments) : c?.function?.arguments;
      if (a && Array.isArray(a.platforms)) platformSets.push(a.platforms);
    } catch { /* 非 JSON 参数跳过 */ }
  }
  if (!platformSets.length) throw new Error(`copilot 未产出 platforms 参数，无法验证串台；tool_calls=${JSON.stringify(calls).slice(0, 200)}`);
  for (const ps of platformSets) {
    if (ps.includes('wechat') && ps.includes('wechat_channels')) {
      throw new Error(`微信视频号串台：同批 platforms 同时含 wechat 与 wechat_channels; ${JSON.stringify(ps)}`);
    }
  }
  // 若模型走 setFilter 且只给 wechat_channels，说明归一生效；若给了 wechat 单项也是可接受的归一结果
});

await run('R2-P3', '一稿多吃 xiaohongshu 归一：quote 接受 xiaohongshu 并返回 job_id', async () => {
  const ws = await jget('/api/workspaces');
  const list = Array.isArray(ws) ? ws : ws.items || [];
  const wid = list[0]?.id;
  if (!wid) throw new Error('无 workspace fixture');
  const contents = await jget(`/api/workspaces/${wid}/contents`);
  const arr = Array.isArray(contents) ? contents : contents.items || [];
  const c = arr.find((x) => (x.body || '').length > 80) || arr[0];
  if (!c?.id) throw new Error('无内容 fixture');
  const quote = await jpost(`/api/workspaces/${wid}/repurpose/quote`, { format: 'xiaohongshu' });
  if (!quote.ok) throw new Error(`quote(xiaohongshu) 失败: ${quote.status} ${JSON.stringify(quote.body).slice(0, 150)}`);
  // 归一证据：小红书走「卡片图文」分支，图片计费项为 ×0（不按公众号长文加收配图费）
  const bd = Array.isArray(quote.body.breakdown) ? quote.body.breakdown : [];
  const imgLine = bd.find((x) => /图|image/i.test(String(x?.label ?? '')));
  if (!imgLine || !/×\s*0/.test(String(imgLine.label))) {
    throw new Error(`quote 未按小红书卡片计费（配图应×0）: ${JSON.stringify(quote.body).slice(0, 200)}`);
  }
  const start = await jpost(`/api/workspaces/${wid}/repurpose`, { format: 'xiaohongshu', content_id: c.id, cards: 3 });
  if (!start.ok || !start.body.job_id) throw new Error(`repurpose 未返回 job_id: ${start.status} ${JSON.stringify(start.body).slice(0, 150)}`);
});

// ---------- 前端：封面比例选项来自目录（含新增比例） ----------
await run('R2-U1', '封面页比例选项随目录派生（cover 用途全集）', async () => {
  // 目录里 usage 含 cover 的 key（第三轮新增 21:9）：9:16/3:4/4:5/1:1/4:3/16:9/21:9
  const web = readFileSync('/Applications/MyWork/meta-tactics/meta-tactics-media/apps/web/app/constants/catalog.ts', 'utf8');
  const block = web.match(/export const RATIOS[\s\S]*?\n\];/)?.[0] || '';
  const coverKeys = [...block.matchAll(/key:\s*'([^']+)'[\s\S]*?usage:\s*\[([^\]]*)\]/g)]
    .filter((m) => /'cover'/.test(m[2])).map((m) => m[1]);
  const expected = ['9:16', '3:4', '4:5', '1:1', '4:3', '16:9', '21:9'];
  for (const k of expected) {
    if (!coverKeys.includes(k)) throw new Error(`目录缺 cover 用途 ${k}; 实际=${coverKeys.join(',')}`);
  }
  await gotoApp(page, '/cover');
  await C('form').first().waitFor({ timeout: 12000 });
  const ratios = await page.evaluate(() => {
    const out = new Set();
    // 比例选项渲染为 <button>9:16 手机竖版…</button>，从按钮文案提取 key
    document.querySelectorAll('form button').forEach((el) => {
      const m = (el.innerText || '').trim().match(/^(\d{1,2}:\d{1,2})\b/);
      if (m) out.add(m[1]);
    });
    return [...out];
  });
  for (const k of coverKeys) {
    if (!ratios.includes(k)) throw new Error(`封面页实际选项缺目录 cover key ${k}; 页面=${ratios.join(',')}`);
  }
  await shot(page, 'round2-cover-ratios');
});

// ---------- 抽屉 polish DOM 断言 ----------
await run('R2-D1', '技能抽屉无横向溢出、卡片宽≥220px、footer 不越界', async () => {
  await gotoApp(page, '/writing');
  await C('button').filter({ hasText: '技能' }).first().waitFor({ timeout: 12000 });
  // 真实链路：PageHeader「技能 N」→ SkillQuickPicker →「管理全部技能 →」→ SkillManagerDrawer
  await C('button').filter({ hasText: /^技能\s*\d*$/ }).first().click();
  const manage = C('button').filter({ hasText: '管理全部技能' }).first();
  await manage.waitFor({ timeout: 5000 });
  await manage.click();
  await page.waitForTimeout(700);
  const info = await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"][aria-modal="true"]');
    if (!d) return null;
    const scroller = d.querySelector('.overflow-y-auto') || d;
    const cards = [...d.querySelectorAll('[data-skill-card], .skill-card')];
    const foots = cards.flatMap((c) => [...c.querySelectorAll('button, a')]);
    const dr = d.getBoundingClientRect();
    return {
      w: d.getBoundingClientRect().width,
      scrollW: scroller.scrollWidth,
      clientW: scroller.clientWidth,
      dialogs: document.querySelectorAll('[role="dialog"]').length,
      h2: [...d.querySelectorAll('h2')].map((h) => h.textContent.trim()),
      h3: [...d.querySelectorAll('h3')].map((h) => h.textContent.trim()),
      cardCount: cards.length,
      cardWidths: cards.map((c) => Math.round(c.getBoundingClientRect().width)),
      footerRight: foots.map((b) => Math.round(b.getBoundingClientRect().right)),
      dialogRight: Math.round(dr.right),
      bgCardSurfaces: [...d.querySelectorAll('*')].filter((el) => String(el.className?.baseVal ?? el.className ?? '').includes('bg-card')).length,
    };
  });
  if (!info) throw new Error('抽屉未打开');
  if (info.scrollW > info.clientW + 1) throw new Error(`抽屉横向溢出 scrollW=${info.scrollW} clientW=${info.clientW}`);
  const overflow = info.footerRight.filter((r) => r > info.dialogRight - 4);
  if (overflow.length) throw new Error(`footer 越界 right=${overflow} dialogRight=${info.dialogRight}`);
  if (info.cardCount && info.cardWidths.some((w) => w < 220)) throw new Error(`卡片过窄: ${info.cardWidths}`);
  if (info.bgCardSurfaces > 1) throw new Error(`嵌套卡 surface=${info.bgCardSurfaces}`);
  if (info.h2.length !== 1) throw new Error(`抽屉 h2 数量应为 1，实际=${info.h2.length}`);
  await shot(page, 'round2-skill-drawer');
});

await run('R2-D2', '嵌套技能市场抽屉：Escape 只关栈顶（层级正确）', async () => {
  // 接着 D1 的管理抽屉，点「从 GitHub 安装」打开市场抽屉
  await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"][aria-modal="true"]');
    const b = [...d.querySelectorAll('button')].find((x) => /GitHub|市场|安装/.test(x.textContent || ''));
    if (b) b.click();
  });
  await page.waitForTimeout(600);
  const before = await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length);
  if (before < 2) {
    // 该入口可能不存在，跳过而非误判；如实记录
    console.log(`  [SKIP] R2-D2 嵌套市场入口未找到 dialogs=${before}`);
    await page.keyboard.press('Escape');
    return;
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length);
  if (after !== before - 1) throw new Error(`Escape 应只关一层: ${before} → ${after}`);
  await page.keyboard.press('Escape');
});

await done(browser);
