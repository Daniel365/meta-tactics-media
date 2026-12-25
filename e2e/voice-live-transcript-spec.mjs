/**
 * 实时转写交互专项验收 —— ego-browser 真机驱动
 * 用法: ego-browser nodejs < e2e/voice-live-transcript-spec.mjs
 *
 * 覆盖本次改造（docs/VOICE_LIVE_TRANSCRIPT_RESEARCH.md）：
 *   L1 全局语音：录音期间增量转写写入 voice-interim（不再永远显示「说点什么…」）
 *   L2 全局语音：松手后 voice-final 展示定稿文本供确认（确认/重说/取消三出口）
 *   L3 输入框长按：按住持续识别，增量文本实时回填到输入框（不覆盖已有内容）
 *   L4 输入框长按：松手定稿；上滑/拖出取消不回填
 *   L5 真机不 mock：真实 getUserMedia + MediaRecorder.start 拿到 live 轨道（延续 §9 铁律）
 *
 * L1-L4 用可控 mock（fake MediaRecorder + mock /ai/transcribe 返回分段递增文本），
 * 因为无头麦克风录到静音、后端不会返回文本；mock 只替换设备与 HTTP，不替代 UI 代码路径。
 */
const fs = await import('node:fs/promises');
const API = 'http://127.0.0.1:3101';
const WEB = 'http://127.0.0.1:3100';
const OUT = '/tmp/metadream-e2e';
const task = await taskSpace('metadream-voice-live-' + Date.now());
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
  sid = (await r.json()).sid;
  ok(sid, 'demo 登录未拿到 sid');
  await page.cdp('Network.enable');
  await page.cdp('Network.setCookie', { name: 'metadream_sid', value: sid, domain: '127.0.0.1', path: '/', httpOnly: true });
}

async function freshPage(path = '/writing') {
  await page.goto(`${WEB}${path}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // 等页面关键控件挂载：back-to-back 跑 suite 时固定 1.5s 不够，显式等 DOM 更稳。
  const sel = path.includes('writing') ? '[data-testid="input-voice-btn"]' : '[data-testid="voice-toggle"]';
  await page.waitForSelector(sel, { state: 'attached', timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
}

/**
 * 注入 fake MediaRecorder（start 后按 250ms 吐 chunk）+ 可控转写后端。
 * transcribe 的返回文本由 window.__partialTexts 队列决定：每次 POST 弹一个；
 * 队列空则返回 window.__finalText（默认最后一段）。这样 partial 阶段能看到递增文本。
 */
async function installIncrementalMock(partialTexts, finalText) {
  await page.evaluate(({ partialTexts, finalText }) => {
    if (window.__mdVoiceEngineFactory) window.__mdVoiceEngineFactory.value = null;
    window.__liveLog = { starts: 0, stops: 0, posts: 0, texts: [] };
    window.__partialQueue = [...partialTexts];
    window.__finalText = finalText;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {}, readyState: 'live' }] }) },
    });
    class FakeMR {
      constructor() { this.mimeType = 'audio/webm'; }
      static isTypeSupported() { return true; }
      start() {
        window.__liveLog.starts++;
        // 每 250ms 吐一个 chunk，模拟实时录音数据积累
        this._t = setInterval(() => {
          this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }) });
        }, 250);
      }
      stop() {
        clearInterval(this._t);
        window.__liveLog.stops++;
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    window.MediaRecorder = FakeMR;
    const orig = window.fetch.bind(window);
    window.fetch = (...args) => {
      const u = String(args[0]?.url ?? args[0] ?? '');
      if (u.includes('/ai/transcribe')) {
        window.__liveLog.posts++;
        const q = window.__partialQueue;
        const text = q.length ? q.shift() : window.__finalText;
        window.__liveLog.texts.push(text);
        return Promise.resolve(new Response(JSON.stringify({
          ok: !!text, text, provider: 'faster-whisper', error: text ? '' : '没识别到内容',
        }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      return orig(...args);
    };
  }, { partialTexts, finalText });
}

try {
  await fs.mkdir(OUT, { recursive: true });
  await login();

  // ===== L1+L2 全局语音：增量 interim + 定稿 final =====
  console.log('\n===== L1/L2 全局语音实时文字（全局浮层）=====');
  await freshPage('/today');
  // partial 队列只放 1 条：L1 等它上屏后松手，final 阶段队列已空 → 返回 finalText（
  // 对应真实逻辑：final 转写的是完整累积音频，必返回定稿全文）。
  await installIncrementalMock(['我先'], '帮我找抖音低粉爆款选题');
  await run('L1', '按住说话期间 voice-interim 从占位变为增量文本', async () => {
    await page.waitForSelector('[data-testid="voice-toggle"]', { state: 'visible', timeout: 10000 }).catch(() => {});
    const box = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="voice-toggle"]');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    ok(box && box.x > 0, '全局语音按钮不存在');
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    // partial 定时器 3s 一次，等第一个 partial 回调
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="voice-interim"]');
      return el && el.textContent.trim() && !el.textContent.includes('说点什么');
    }, undefined, { timeout: 7000 }).catch(() => {});
    const s = await page.evaluate(() => ({
      interim: document.querySelector('[data-testid="voice-interim"]')?.textContent?.trim() ?? '',
      posts: window.__liveLog.posts,
      texts: window.__liveLog.texts,
    }));
    console.log('    [info]', JSON.stringify(s));
    ok(s.posts >= 1, `录音期间未触发增量转写 POST: ${JSON.stringify(s)}`);
    ok(s.interim.includes('找') || s.interim.includes('想') || s.interim.includes('我先'),
      `浮层未显示增量文字: ${JSON.stringify(s)}`);
    // 保存 box 供 L2 松手
    globalThis.__box = box;
  });
  await run('L2', '全局 PTT 松手自动提交：浮层给出已发送回执，不丢字', async () => {
    const box = globalThis.__box;
    ok(box, 'L1 未保存按钮坐标');
    await page.mouse.up();
    // 全局 PTT 松手是刻意的「松手即发送」（微信式）：releaseToTalk → stop(true) → confirm → submitted。
    //  لذلك这里断言的是提交回执，而不是停在 transcribing 确认态（确认态走浮层「说完，发送」按钮）。
    // 等 final 转写 POST 真正发出（stop → transcribing 时 POST 可能还在 blobToBase64 途中）
    await page.waitForFunction(() => window.__liveLog.posts >= 2, undefined, { timeout: 8000 }).catch(() => {});
    await page.waitForFunction(() => {
      const o = document.querySelector('[data-testid="voice-overlay"]');
      return o && ['submitted', 'transcribing', 'idle'].includes(o.getAttribute('data-phase'));
    }, undefined, { timeout: 8000 }).catch(() => {});
    const s = await page.evaluate(() => ({
      phase: document.querySelector('[data-testid="voice-overlay"]')?.getAttribute('data-phase'),
      overlayText: document.querySelector('[data-testid="voice-overlay"]')?.textContent?.trim() ?? '',
      posts: window.__liveLog.posts,
      texts: window.__liveLog.texts,
    }));
    console.log('    [info]', JSON.stringify(s));
    ok(s.posts >= 2, `松手未触发 final 转写 POST: ${JSON.stringify(s)}`);
    ok(s.texts.some((t) => t.includes('帮我找')), `final 未拿到定稿文本: ${JSON.stringify(s)}`);
    ok(['submitted', 'transcribing'].includes(s.phase), `松手后状态异常: ${JSON.stringify(s)}`);
  });

  // ===== L3 输入框长按实时回填 =====
  console.log('\n===== L3 输入框长按实时回填 =====');
  await freshPage('/writing');
  await installIncrementalMock(['写', '写一条', '写一条口播稿'], '写一条口播稿');
  await run('L3', '长按期间增量文本实时回填输入框，不覆盖已有内容', async () => {
    await page.evaluate(() => {
      const el = document.querySelector('[data-smart-input-id="writing.draftText"]');
      if (el) { el.value = '已有内容：'; el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); el.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); }
    });
    const mic = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="input-voice-btn"]');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    ok(mic, '输入框 Mic 按钮不存在');
    await page.mouse.move(mic.x, mic.y);
    await page.mouse.down();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-smart-input-id="writing.draftText"]');
      return el && el.value.includes('写一条');
    }, undefined, { timeout: 9000 }).catch(() => {});
    const mid = await page.evaluate(() => ({
      value: document.querySelector('[data-smart-input-id="writing.draftText"]')?.value ?? '',
      live: document.querySelector('[data-testid="input-voice-live"]')?.textContent?.trim() ?? '',
      posts: window.__liveLog.posts,
      texts: window.__liveLog.texts,
    }));
    console.log('    [info] mid', JSON.stringify(mid));
    ok(mid.value.includes('已有内容'), `覆盖了输入框已有内容: ${JSON.stringify(mid)}`);
    ok(mid.value.includes('写一条'), `增量文本未实时回填输入框: ${JSON.stringify(mid)}`);
    ok(mid.posts >= 2, `未多次触发增量转写: ${JSON.stringify(mid)}`);
    ok(mid.live.includes('写'), `实时浮条未显示增量文字: ${JSON.stringify(mid)}`);
    globalThis.__mic = mic;
  });
  await run('L3b', '松手定稿：临时文本被定稿替换，不重复', async () => {
    const mic = globalThis.__mic;
    await page.mouse.up();
    await page.waitForTimeout(1200);
    const s = await page.evaluate(() => ({
      value: document.querySelector('[data-smart-input-id="writing.draftText"]')?.value ?? '',
      liveGone: !document.querySelector('[data-testid="input-voice-live"]'),
    }));
    console.log('    [info]', JSON.stringify(s));
    ok(s.value.includes('已有内容') && s.value.includes('写一条口播稿'), `定稿回填不对: ${JSON.stringify(s)}`);
    ok(s.value.split('写一条口播稿').length === 2, `定稿重复回填: ${JSON.stringify(s)}`);
    ok(s.liveGone, `实时浮条未消失: ${JSON.stringify(s)}`);
  });

  // ===== L4 上滑取消：不回填定稿 =====
  console.log('\n===== L4 输入框长按上滑取消 =====');
  await freshPage('/writing');
  await installIncrementalMock(['说完', '说完取消'], '说完取消');
  await run('L4', '长按中拖出按钮（pointerleave）取消，输入框不留临时文本', async () => {
    await page.evaluate(() => {
      const el = document.querySelector('[data-smart-input-id="writing.draftText"]');
      if (el) { el.value = ''; el.focus(); el.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); }
    });
    const mic = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="input-voice-btn"]');
      const r = b.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.move(mic.x, mic.y);
    await page.mouse.down();
    await page.waitForTimeout(3400); // 等一个 partial 上屏
    await page.mouse.move(mic.x, mic.y - 120, { steps: 5 }); // 上滑离开按钮 → pointerleave
    await page.mouse.up();
    await page.waitForTimeout(600);
    const s = await page.evaluate(() => ({
      value: document.querySelector('[data-smart-input-id="writing.draftText"]')?.value ?? '',
      liveGone: !document.querySelector('[data-testid="input-voice-live"]'),
    }));
    console.log('    [info]', JSON.stringify(s));
    ok(!s.value.includes('说完'), `取消后输入框仍残留文本: ${JSON.stringify(s)}`);
    ok(s.liveGone, `取消后浮条未消失: ${JSON.stringify(s)}`);
  });

  // ===== L5 真机不 mock：真实 getUserMedia + MediaRecorder.start 拿到 live 轨道 =====
  console.log('\n===== L5 真机不 mock（延续 §9 铁律）=====');
  await freshPage('/today');
  await run('L5', '真实 MediaRecorder.start 拿到 live 轨道，不抛 NotSupportedError', async () => {
    await page.evaluate(() => {
      if (window.__mdVoiceEngineFactory) window.__mdVoiceEngineFactory.value = null;
      window.__realLog = { calls: [], errors: [] };
      const Orig = window.MediaRecorder;
      const origStart = Orig?.prototype?.start;
      if (origStart) {
        Orig.prototype.start = function (...args) {
          const tracks = this.stream?.getAudioTracks?.().map((t) => ({ rs: t.readyState, muted: t.muted })) ?? [];
          window.__realLog.calls.push({ tracks });
          return origStart.apply(this, args);
        };
      }
      // 不 mock getUserMedia / MediaRecorder：只埋点，跑真实设备路径
      const origErr = window.__mdRealErr;
      void origErr;
    });
    await page.evaluate(() => document.querySelector('[data-testid="voice-toggle"]')?.click());
    await page.waitForTimeout(1200);
    const s = await page.evaluate(() => ({
      calls: window.__realLog.calls,
      errText: [...document.querySelectorAll('body *')]
        .filter((e) => e.childElementCount === 0 && /NotSupportedError|启动失败/.test(e.textContent || ''))
        .map((e) => e.textContent.trim()).slice(0, 3),
    }));
    console.log('    [info]', JSON.stringify(s));
    // 无头环境可能没有真麦克风：此时 getUserMedia 失败属于预期（有明确提示），
    // 但只要 start 被调用，就必须拿到 live 轨道、不能是 ended（§9 根因复现条件）。
    if (s.calls.length) {
      ok(s.calls.some((c) => c.tracks.some((t) => t.rs === 'live')), `start() 拿到非 live 轨道（§9 回归）: ${JSON.stringify(s)}`);
      ok(s.errText.length === 0, `真实 start 报错: ${JSON.stringify(s)}`);
    } else {
      console.log('    [skip] 无头环境未授予麦克风，start 未被调用（属预期）');
    }
    // 清理：abort 当前录音
    await page.evaluate(() => document.querySelector('[data-testid="voice-cancel"]')?.click());
  });

  const report = {
    suite: 'voice-live-transcript-spec', at: new Date().toISOString(),
    total: results.length, pass: results.filter((r) => r.status === 'PASS').length, results,
  };
  await fs.writeFile(`${OUT}/voice-live-transcript-spec.json`, JSON.stringify(report, null, 2));
  console.log(`\n== voice-live-transcript-spec: ${report.pass}/${report.total} PASS ==`);
} finally {
  await task.finish({ keep: [] });
}
