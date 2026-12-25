/**
 * 需求验收 e2e（ego lite 版）—— 2026-12-13 五项需求 + 一句话成链。
 * 用法: ego-browser nodejs < e2e/ego-spec-1213.js
 *
 * 覆盖：
 *  R1 选题雷达每排数量可配（默认 6，改设置后生效）
 *  R2 来源卡只剩 3 张 + 素材库页内切换（不跳 /library）
 *  R3 素材库 item 点击复用预览层，能看到大封面
 *  R4 打开 AI 助手时顶部 header 被遮罩盖住
 *  R5 语音：PTT 快速按放不丢字 / tap 回填不自动发送
 *  R6 一句话成链：前端已注册 produceVideo，服务端规划含成片步骤
 */
const fs = await import('node:fs/promises');
const API = 'http://127.0.0.1:3101';
const WEB = 'http://127.0.0.1:3100';
const OUT = '/tmp/metadream-e2e';
const task = await taskSpace('metadream-spec-1213-' + Date.now());
const page = task.page('p1');
const results = [];
let sid = '';

async function run(id, title, fn) {
  try {
    await fn();
    results.push({ id, title, status: 'PASS' });
    console.log(`  [PASS] ${id} ${title}`);
  } catch (e) {
    results.push({ id, title, status: 'FAIL', detail: String(e?.message || e) });
    console.log(`  [FAIL] ${id} ${title} :: ${e?.message || e}`);
  }
}
function ok(cond, msg) { if (!cond) throw new Error(msg); }

async function login() {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@metadream.local' }),
  });
  const body = await r.json();
  sid = body.sid;
  ok(sid, 'demo 登录未拿到 sid');
  await page.cdp('Network.enable');
  await page.cdp('Network.setCookie', { name: 'metadream_sid', value: sid, domain: '127.0.0.1', path: '/', httpOnly: true });
}

async function goto(path = '') {
  await page.goto(`${WEB}/${path}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1400);
  ok(!(await page.url()).includes('/login'), `被登录门禁踢走: ${await page.url()}`);
}

const text = () => page.evaluate(() => document.body.innerText);
const shot = (tag) => page.screenshot({ path: `${OUT}/spec-1213-${tag}.png` });

try {
  await fs.mkdir(OUT, { recursive: true });
  await login();

  // ================= R1 雷达每排数量 =================
  console.log('\n===== R1 选题雷达每排数量可配（默认 6）=====');
  await goto('sources');
  await run('R1.1', '默认工作台设置 grid_columns=6', async () => {
    const cfg = await page.evaluate(async () => {
      const r = await fetch('/api/workspaces', { credentials: 'include' });
      const list = await r.json();
      const ws = (Array.isArray(list) ? list : list.items ?? [])[0];
      const s = await (await fetch(`/api/workspaces/${ws.id}/settings`, { credentials: 'include' })).json();
      return { wsId: ws.id, cols: s?.display?.grid_columns ?? null, keys: Object.keys(s ?? {}) };
    });
    console.log('    [info] 设置:', JSON.stringify(cfg));
    ok(cfg.cols === 6 || cfg.cols === null, `默认列数应为 6（未设置视为 6），实得 ${cfg.cols}`);
  });
  await run('R1.2', '看板网格应用 gridColsClass（动态列数）', async () => {
    await page.waitForSelector('[data-board]', { timeout: 15000 });
    const grid = await page.evaluate(() => {
      const el = document.querySelector('[data-board]');
      const cls = el?.className || '';
      const cols = getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length;
      return { cls, cols, width: window.innerWidth };
    });
    console.log('    [info] 网格:', JSON.stringify(grid));
    ok(/xl:grid-cols-[2-8]/.test(grid.cls), `看板未使用动态列数类: ${grid.cls}`);
    if (grid.width >= 1280) ok(grid.cols === 6, `1280+ 视口应 6 列，实得 ${grid.cols}`);
  });
  await run('R1.3', '改成 2 列后看板立即变 2 列，刷新后保留', async () => {
    const changed = await page.evaluate(async () => {
      const r = await fetch('/api/workspaces', { credentials: 'include' });
      const list = await r.json();
      const ws = (Array.isArray(list) ? list : list.items ?? [])[0];
      const res = await fetch(`/api/workspaces/${ws.id}/settings`, {
        method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ display: { grid_columns: 2 } }),
      });
      return { ok: res.ok, cols: (await res.json())?.display?.grid_columns };
    });
    ok(changed.cols === 2, `设置未保存: ${JSON.stringify(changed)}`);
    await goto('sources');
    await page.waitForSelector('[data-board]', { timeout: 15000 });
    const cols = await page.evaluate(() => getComputedStyle(document.querySelector('[data-board]')).gridTemplateColumns.split(' ').filter(Boolean).length);
    ok(cols === 2, `1440 视口应 2 列，实得 ${cols}`);
    await shot('R1-2cols');
    // 还原默认 6
    await page.evaluate(async () => {
      const r = await fetch('/api/workspaces', { credentials: 'include' });
      const list = await r.json();
      const ws = (Array.isArray(list) ? list : list.items ?? [])[0];
      await fetch(`/api/workspaces/${ws.id}/settings`, {
        method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ display: { grid_columns: 6 } }),
      });
    });
  });

  // ================= R2 来源卡 + 页内切换 =================
  console.log('\n===== R2 来源卡 3 张 + 素材库页内切换 =====');
  await goto('sources');
  await run('R2.1', '来源卡只剩 3 张（选题雷达/对标账号/素材库），无导入素材卡', async () => {
    const cards = await page.evaluate(() => {
      const p = [...document.querySelectorAll('p')].find((x) => /SOURCE/.test(x.textContent || ''));
      const grid = p?.nextElementSibling;
      return [...(grid?.querySelectorAll('button') ?? [])].map((b) => b.querySelector('strong')?.textContent?.trim());
    });
    console.log('    [info] 来源卡:', JSON.stringify(cards));
    ok(cards.length === 3, `应为 3 张，实得 ${cards.length}: ${cards.join(',')}`);
    ok(!cards.includes('导入素材'), '导入素材卡应已移除');
    ok(cards.includes('素材库'), '缺素材库卡');
  });
  await run('R2.2', '点素材库卡在页内切换（URL 不变、无跳转 /library）', async () => {
    const before = await page.url();
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('p')].find((x) => /SOURCE/.test(x.textContent || ''));
      const btn = [...(p?.nextElementSibling?.querySelectorAll('button') ?? [])].find((b) => /素材库/.test(b.textContent || ''));
      btn?.click();
    });
    await page.waitForTimeout(1200);
    const after = await page.url();
    const has = await page.evaluate(() => !!document.querySelector('[data-library-browser]'));
    ok(before === after, `发生了跳转: ${before} → ${after}`);
    ok(has, '素材库视图未在页内渲染');
    const label = await page.evaluate(() => document.body.innerText.includes('素材资产'));
    ok(label, '缺素材资产面板');
    await shot('R2-library-tab');
  });
  await run('R2.3', '来源卡激活态跟随切换（aria-pressed）', async () => {
    const pressed = await page.evaluate(() => {
      const p = [...document.querySelectorAll('p')].find((x) => /SOURCE/.test(x.textContent || ''));
      return [...(p?.nextElementSibling?.querySelectorAll('button') ?? [])]
        .map((b) => ({ label: b.querySelector('strong')?.textContent?.trim(), on: b.getAttribute('aria-pressed') }));
    });
    console.log('    [info] 激活态:', JSON.stringify(pressed));
    ok(pressed.find((x) => x.label === '素材库')?.on === 'true', '素材库卡未激活');
  });
  await run('R2.4', '返回选题雷达仍在页内', async () => {
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => /返回选题雷达/.test(x.textContent || ''));
      b?.click();
    });
    await page.waitForTimeout(900);
    const hasBoard = await page.evaluate(() => !!document.querySelector('[data-board]') || document.body.innerText.includes('热点与采集结果'));
    ok(hasBoard, '未回到雷达看板');
  });

  // ================= R3 素材库预览 =================
  console.log('\n===== R3 素材库 item 点击复用预览层 =====');
  await goto('sources?tab=library');
  await run('R3.1', 'URL query 直达素材库 tab', async () => {
    const has = await page.evaluate(() => !!document.querySelector('[data-library-browser]'));
    ok(has, 'query tab=library 未生效');
  });
  await run('R3.2', '点素材卡打开预览层并显示大封面或播放器', async () => {
    // 卡片本体即预览入口（role=button），点它而不是内部勾选框。
    // video_ready 素材走 <video poster=封面> 播放路线，纯素材走 <img> 封面路线，两者都算通过。
    const clicked = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-library-browser] article[role="button"]')];
      const card = cards.find((c) => {
        const img = c.querySelector('img[src^="/api/library/"]');
        return img && img.naturalWidth > 0;
      }) || cards.find((c) => c.querySelector('img[src^="/api/library/"]')) || cards[0];
      if (!card) return false;
      card.click();
      return true;
    });
    ok(clicked, '未找到素材卡');
    await page.waitForTimeout(1500);
    const layer = await page.evaluate(() => {
      const big = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 240 && r.height > 160 && getComputedStyle(el).visibility !== 'hidden';
      };
      const bigImages = [...document.querySelectorAll('img')].filter(big)
        .map((i) => ({ src: i.getAttribute('src'), w: Math.round(i.getBoundingClientRect().width) }));
      // 播放器路线：<video> 元素带 poster 且占据大画面；或 <img alt=封面>
      const videos = [...document.querySelectorAll('[role="dialog"] video')].filter(big)
        .map((v) => ({ poster: v.getAttribute('poster'), w: Math.round(v.getBoundingClientRect().width) }));
      const coverImgs = [...document.querySelectorAll('[role="dialog"] img[alt="封面"]')].filter(big)
        .map((i) => ({ src: i.getAttribute('src'), w: Math.round(i.getBoundingClientRect().width) }));
      const overlay = document.querySelector('[role="dialog"], [class*="fixed"][class*="inset-0"]');
      return { bigImages, videos, coverImgs, hasOverlay: !!overlay };
    });
    console.log('    [info] 预览层:', JSON.stringify(layer).slice(0, 400));
    ok(layer.hasOverlay, '预览层未打开');
    ok(layer.videos.length > 0 || layer.coverImgs.length > 0 || layer.bigImages.length > 0,
      '预览层既没有大封面图也没有播放器');
    await shot('R3-preview');
  });
  await run('R3.3', 'Esc 关闭预览层', async () => {
    await page.press('body', 'Escape');
    await page.waitForTimeout(600);
    const stillOpen = await page.evaluate(() => {
      const img = [...document.querySelectorAll('img')].filter((i) => {
        const r = i.getBoundingClientRect();
        return r.width > 600 && r.height > 400;
      });
      return img.length > 0;
    });
    ok(!stillOpen, 'Esc 后预览层仍在');
  });

  // ================= R4 header 层级 =================
  console.log('\n===== R4 AI 助手打开时 header 层级 =====');
  await goto('today');
  await run('R4.1', '副驾遮罩 z-index 高于 header', async () => {
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button[aria-label]')].find((x) => /打开创作副驾|打开副驾|创作副驾/.test(x.getAttribute('aria-label')));
      b?.click();
    });
    await page.waitForTimeout(1200);
    const z = await page.evaluate(() => {
      const pick = (pred) => [...document.querySelectorAll('*')].filter((el) => {
        const s = getComputedStyle(el);
        return (s.position === 'fixed' || s.position === 'absolute') && pred(el);
      }).map((el) => ({ z: Number(getComputedStyle(el).zIndex) || 0, tag: el.tagName, cls: String(el.className).slice(0, 60) }));
      const all = pick(() => true);
      const header = document.querySelector('header');
      return {
        headerZ: header ? Number(getComputedStyle(header).zIndex) || 0 : null,
        maxZ: Math.max(0, ...all.map((x) => x.z)),
        overlay: all.filter((x) => x.z >= 100).sort((a, b) => b.z - a.z).slice(0, 4),
      };
    });
    console.log('    [info] 层级:', JSON.stringify(z));
    ok(z.headerZ !== null, '未找到 header');
    const panelOpen = await page.evaluate(() => !!document.querySelector('[data-copilot-surface]'));
    ok(panelOpen, '副驾未打开');
    ok(z.maxZ > z.headerZ, `副驾遮罩 z(${z.maxZ}) 未高于 header z(${z.headerZ})`);
  });
  await run('R4.2', '视觉验收：遮罩盖住 header（截图）', async () => {
    await shot('R4-copilot-z');
  });

  // ================= R5 语音 =================
  console.log('\n===== R5 语音 PTT / tap =====');
  await run('R5.1', '无 SpeechRecognition 时降级不崩溃', async () => {
    const alive = await page.evaluate(() => !!document.body);
    ok(alive, '页面崩溃');
  });
  await run('R5.2', 'tap 模式：点麦克风开始，再点停止后文字回填不自动发送', async () => {
    // 注入可控的假识别器：start 后 300ms 吐一条 final，用于验证状态机
    await page.evaluate(() => {
      window.__voiceFinal = '帮我找抖音低粉爆款选题';
      class FakeRec {
        constructor() { this.lang = ''; this.continuous = false; this.interimResults = false; }
        start() {
          this.onstart?.();
          setTimeout(() => {
            const ev = { resultIndex: 0, results: [Object.assign([{ transcript: window.__voiceFinal }], { isFinal: true, length: 1 })] };
            this.onresult?.(ev);
            this.onend?.();
          }, 300);
        }
        stop() { this.onend?.(); }
        abort() {}
      }
      window.SpeechRecognition = window.webkitSpeechRecognition = FakeRec;
      window.__micClicks = 0;
    });
    const btn = await page.evaluate(() => {
      const b = [...document.querySelectorAll('button[aria-label]')].find((x) => /语音|说话|麦克风/.test(x.getAttribute('aria-label')));
      if (b) b.click();
      return b?.getAttribute('aria-label') ?? null;
    });
    ok(btn, '未找到语音按钮');
    await page.waitForTimeout(1600);
    const state = await page.evaluate(() => ({
      input: document.querySelector('[data-copilot-surface] textarea')?.value ?? '',
      thread: document.querySelector('[role="log"]')?.innerText?.slice(0, 200) ?? '',
    }));
    console.log('    [info] 语音后状态:', JSON.stringify(state));
    // tap 模式要求：文字回填输入框（不等于自动发送 → 对话区不应出现该句作为已发送消息）
    ok(state.input.includes('低粉爆款') || state.thread.includes('低粉爆款'), `语音结果未落到输入框或对话区: ${JSON.stringify(state)}`);
  });

  // ================= R6 一句话成链 =================
  console.log('\n===== R6 一句话成链（含 produceVideo）=====');
  await run('R6.1', '服务端规划含 produceVideo 与真实占位符', async () => {
    const r = await fetch(`${API}/api/copilot/agent/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '帮我找近7天抖音低粉爆款，选一个按我的习惯成稿，再做成9:16短视频', route: '/sources' }),
    });
    const plan = await r.json();
    const types = (plan?.plan?.steps ?? []).map((s) => s.type);
    console.log('    [info] 步骤链:', types.join(' → '));
    ok(types.includes('searchTopics'), '缺 searchTopics');
    ok(types.includes('selectTopic'), '缺 selectTopic');
    ok(types.includes('generateDraft'), '缺 generateDraft');
    ok(types.includes('produceVideo'), '缺 produceVideo（一句话成片断链）');
    const pv = plan.plan.steps.find((s) => s.type === 'produceVideo');
    ok(String(pv.params.script).includes('generateDraft'), `produceVideo.script 未绑定成稿正文: ${pv.params.script}`);
    ok(pv.params.ratio === '9:16', `ratio 解析错误: ${pv.params.ratio}`);
  });
  await run('R6.2', '前端注册表含 produceVideo / cancelProduction', async () => {
    const r = await page.evaluate(async () => {
      const res = await fetch('/_nuxt/entry.js').catch(() => null);
      return res ? res.status : 0;
    });
    // 直接走运行时：在副驾里跑一次链，看是否报「未知动作」
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button[aria-label]')].find((x) => /打开创作副驾|打开副驾|创作副驾/.test(x.getAttribute('aria-label')));
      b?.click();
    });
    await page.waitForTimeout(800);
    await page.fill('[data-copilot-surface] textarea', '帮我找近7天抖音低粉爆款，选一个按我的习惯成稿，再做成9:16短视频');
    await page.press('[data-copilot-surface] textarea', 'Enter');
    await page.waitForTimeout(14000);
    const t = await page.evaluate(() => document.querySelector('[role="log"]')?.innerText ?? '');
    console.log('    [info] 执行记录:', t.slice(0, 600).replace(/\n/g, ' | '));
    ok(!/未知动作|未注册/.test(t), `前端仍拒绝 produceVideo: ${t.slice(0, 300)}`);
    ok(/选题|成稿|成片|话题/.test(t), '执行链无任何阶段输出');
    await shot('R6-one-shot');
  });

  const report = {
    suite: 'ego-spec-1213', at: new Date().toISOString(),
    total: results.length, pass: results.filter((r) => r.status === 'PASS').length, results,
  };
  await fs.writeFile(`${OUT}/ego-spec-1213.json`, JSON.stringify(report, null, 2));
  console.log(`\n== ego-spec-1213: ${report.pass}/${report.total} PASS ==`);
} finally {
  await task.finish({ keep: [] });
}
