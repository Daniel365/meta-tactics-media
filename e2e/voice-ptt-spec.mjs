/**
 * 全局语音（Siri 式 PTT）专项验收 —— ego-browser 真机驱动
 * 用法: ego-browser nodejs < e2e/voice-ptt-spec.mjs
 *
 * 覆盖用户最关心的 4 个场景：
 *   G1 按住说话：pointerdown 唤醒 → 松手 pointerup 自动提交一次
 *   G2 快速按放（<280ms 阈值边缘）：在 waking 阶段就松手也不能丢字
 *   G3 轻点 tap：点一下开始、再点一下停止 → 文字回填输入框，不自动发送
 *   G4 无 SpeechRecognition：降级键盘不崩溃、按钮仍可点
 */
const fs = await import('node:fs/promises');
const API = 'http://127.0.0.1:3101';
const WEB = 'http://127.0.0.1:3100';
const OUT = '/tmp/metadream-e2e';
const task = await taskSpace('metadream-voice-ptt-' + Date.now());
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

/**
 * 注入可控假识别器：start 后 delay ms 吐 interim；stop() 时才吐 final + onend。
 * 贴近真实 SpeechRecognition 语义（tap 模式等用户 stop 才定稿），
 * 早期版本 start 后自动吐 final 会让 tap 立即回填，测不出「按住持续听」的状态。
 */
async function installFakeRec(finalText, delayMs) {
  await page.evaluate(({ finalText, delayMs }) => {
    window.__recLog = { starts: 0, stops: 0 };
    class FakeRec {
      constructor() { this.lang = ''; this.continuous = false; this.interimResults = false; }
      start() {
        window.__recLog.starts++;
        this.onstart?.();
        setTimeout(() => {
          const ev = { resultIndex: 0, results: [Object.assign([{ transcript: finalText }], { isFinal: false, length: 1 })] };
          this.onresult?.(ev);
        }, delayMs);
      }
      stop() {
        window.__recLog.stops++;
        const ev = { resultIndex: 0, results: [Object.assign([{ transcript: finalText }], { isFinal: true, length: 1 })] };
        this.onresult?.(ev);
        this.onend?.();
      }
      abort() {}
    }
    window.SpeechRecognition = window.webkitSpeechRecognition = FakeRec;
    // 新架构：通过官方工厂钩子注入，强制走原生状态机分支（跳过 MediaRecorder 远程主引擎）。
    // 注意 getCtor() 返回值会被 `new Ctor()` 调用，必须注入可 new 的构造器（class）本身，不能是箭头函数。
    if (window.__mdVoiceEngineFactory) window.__mdVoiceEngineFactory.value = FakeRec;
  }, { finalText, delayMs });
}

/** 统计 /api/copilot/agent/run 提交次数：用 fetch 代理计数（前端 api 走 fetch） */
async function resetSubmitCounter() {
  await page.evaluate(() => {
    window.__submitCount = 0;
    if (!window.__fetchWrapped) {
      const orig = window.fetch.bind(window);
      window.fetch = (...args) => {
        const u = String(args[0]?.url ?? args[0] ?? '');
        if (u.includes('/copilot/agent/run') && (args[1]?.method || 'GET').toUpperCase() === 'POST') window.__submitCount++;
        return orig(...args);
      };
      window.__fetchWrapped = true;
    }
  });
}

/** 真实 pointer 事件按下/松开（AppTopbar 监听 pointerdown/up + mousedown/up） */
async function holdVoice(ms) {
  const box = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="voice-toggle"]');
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

/** 每个场景前刷新到干净页面：上一轮语音提交会打开副驾，遮罩盖住顶栏语音按钮 */
async function freshPage() {
  await page.goto(`${WEB}/today`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1400);
}

async function state() {
  return page.evaluate(() => ({
    phase: document.querySelector('[data-testid="voice-toggle"]')?.getAttribute('aria-pressed'),
    input: document.querySelector('[data-copilot-surface] textarea')?.value ?? '',
    overlay: document.body.innerText.includes('按住说话') || document.body.innerText.includes('说完，发送'),
    rec: window.__recLog,
    submits: window.__submitCount,
  }));
}

try {
  await fs.mkdir(OUT, { recursive: true });
  await login();
  await page.goto(`${WEB}/today`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);

  // ===== V-A 正常 PTT：按住 > 阈值，松手自动提交一次 =====
  console.log('\n===== V-A 正常 PTT（按住 700ms 松手）=====');
  await freshPage();
  await installAndReset('帮我找抖音低粉爆款选题，做成口播稿', 250);
  await run('V-A1', '按住阶段进入聆听浮层', async () => {
    const box = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="voice-toggle"]');
      const r = b.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    await page.waitForTimeout(400);
    const s = await state();
    ok(s.phase === 'true', `按住后语音按钮未激活: ${JSON.stringify(s)}`);
    ok(s.rec.starts >= 1, `识别器未启动: ${JSON.stringify(s.rec)}`);
  });
  await run('V-A2', '松手自动提交且只提交一次', async () => {
    await page.mouse.up();
    await page.waitForTimeout(2500);
    const s = await state();
    console.log('    [info]', JSON.stringify(s));
    ok(s.submits === 1, `应提交 1 次，实得 ${s.submits}`);
    ok(s.phase === 'false', `提交后应回 idle，实得 ${s.phase}`);
  });

  // ===== V-B 快速按放（80ms < 280ms 阈值 → 走 tap，不自动发送）=====
  console.log('\n===== V-B 快速按放（tap 模式）=====');
  await freshPage();
  await installAndReset('快速按放的文字不能丢', 250);
  await run('V-B1', '轻点唤醒后文字回填输入框、不自动发送', async () => {
    await holdVoice(80);
    await page.waitForTimeout(1200);
    const s1 = await state();
    console.log('    [info] 第一次轻点:', JSON.stringify(s1));
    ok(s1.phase === 'true', '第一次轻点未唤醒');
    // 第二次轻点 = 停止并回填
    await holdVoice(80);
    await page.waitForTimeout(900);
    const s2 = await state();
    console.log('    [info] 第二次轻点:', JSON.stringify(s2));
    ok(s2.input.includes('快速按放') || s2.submits === 1, '轻点停止后文字既没回填也没提交');
    ok(s2.submits === 0, `tap 模式不应自动发送，实得 ${s2.submits} 次`);
  });

  // ===== V-S smart 输入框回填：聚焦 writing 草稿框后说话，文字回填本地而非副驾 =====
  console.log('\n===== V-S smart 输入框语音回填 =====');
  await page.goto(`${WEB}/writing`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // 等 smart 输入框真正挂载（back-to-back 跑 suite 时 1.6s 固定等待不够）
  await page.waitForSelector('[data-smart-input-id="writing.draftText"]', { state: 'attached', timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(600);
  await installAndReset('语音识别的文字应回填到草稿框', 250);
  await resetSubmitCounter();
  await run('V-S1', '聚焦 smart 草稿框后 tap 语音，文字回填该框且不发副驾', async () => {
    // 聚焦 writing.draftText，触发 focusin 锁定 active
    const hasSmart = await page.evaluate(() => {
      const el = document.querySelector('[data-smart-input-id="writing.draftText"]');
      if (!el) return false;
      el.focus();
      el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      return true;
    });
    ok(hasSmart, 'writing.draftText smart 输入框不存在');
    // 轻点两次：开始 + 停止（tap 模式，回填不发送）
    const box = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="voice-toggle"]');
      const r = b.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.click(box.x, box.y);
    await page.waitForTimeout(400);
    await page.mouse.click(box.x, box.y);
    await page.waitForTimeout(900);
    const s = await page.evaluate(() => ({
      draft: document.querySelector('[data-smart-input-id="writing.draftText"]')?.value ?? '',
      submits: window.__submitCount,
    }));
    console.log('    [info]', JSON.stringify(s));
    ok(s.draft.includes('语音识别'), `文字未回填到 smart 输入框: ${JSON.stringify(s)}`);
    ok(s.submits === 0, `smart 回填不应发送到副驾，实得 ${s.submits} 次`);
  });

  // ===== V-C 无 API 降级 =====
  console.log('\n===== V-C 无 SpeechRecognition 降级 =====');
  await freshPage();
  await run('V-C1', '删除语音 API 后点击不崩溃、走键盘输入', async () => {
    await page.evaluate(() => {
      delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
      // 同时禁用远程主引擎，模拟「语音能力完全不可用」以验证键盘降级
      if (window.__mdVoiceEngineFactory) window.__mdVoiceEngineFactory.value = null;
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} });
    });
    await resetSubmitCounter();
    await holdVoice(700);
    await page.waitForTimeout(700);
    const s = await state();
    ok(s.input !== undefined, '页面结构丢失');
    ok(s.submits === 0, '降级不应误提交');
  });

  // ===== V-D 麦克风被拒降级：绝不弹 Agent（用户报的 bug：还没说话就弹 agent 窗口）=====
  console.log('\n===== V-D 麦克风权限被拒降级不弹 Agent =====');
  await freshPage();
  await run('V-D1', '麦克风被拒时点击全局语音不弹 agent、只给提示', async () => {
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: { query: async (q) => q?.name === 'microphone' ? { state: 'denied' } : { state: 'granted' } },
      });
    });
    await resetSubmitCounter();
    const btn = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="voice-toggle"]');
      if (!b) return false;
      b.click();
      return true;
    });
    ok(btn, '全局语音按钮不存在');
    await page.waitForTimeout(1000);
    const s = await page.evaluate(() => ({
      copilotVisible: (() => { const e = document.getElementById('copilot-composer-input'); return !!(e && e.getBoundingClientRect().width); })(),
      hint: ['麦克风权限', '请用键盘输入'].some((t) => document.body.innerText.includes(t)),
      submits: window.__submitCount,
    }));
    ok(!s.copilotVisible, `麦克风被拒不该弹 agent 窗口: ${JSON.stringify(s)}`);
    ok(s.hint, `应有键盘降级提示: ${JSON.stringify(s)}`);
    ok(s.submits === 0, `降级不应误提交: ${JSON.stringify(s)}`);
  });

  // ===== V-E 输入框 Mic 纯转文字：不弹 Agent、不发送（用户明确要求）=====
  console.log('\n===== V-E 输入框语音只转文字 =====');
  await page.goto(`${WEB}/writing`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1600);
  await resetSubmitCounter();
  await run('V-E1', '输入框 Mic 转写只回填本框、不弹 agent、不发送', async () => {
    await page.evaluate(() => {
      // 新 VoiceInput 走 useVoiceRecorder → MediaRecorder → /ai/transcribe。
      // 清掉旧工厂钩子，注入 fake MediaRecorder + mock 转写端点。
      if (window.__mdVoiceEngineFactory) window.__mdVoiceEngineFactory.value = null;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
      });
      class FakeMR {
        constructor() { this.mimeType = 'audio/webm'; }
        static isTypeSupported() { return true; }
        start() {}
        stop() {
          this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }) });
          this.onstop?.();
        }
      }
      window.MediaRecorder = FakeMR;
      const orig = window.fetch.bind(window);
      window.fetch = (...args) => {
        const u = String(args[0]?.url ?? args[0] ?? '');
        if (u.includes('/ai/transcribe')) {
          return Promise.resolve(new Response(JSON.stringify({
            ok: true, text: '输入框语音只转文字不弹agent不发送', provider: 'faster-whisper',
          }), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
        return orig(...args);
      };
      const el = document.querySelector('[data-smart-input-id="writing.draftText"]');
      if (el) { el.focus(); el.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); }
    });
    // 输入框 Mic 已改为长按 PTT（pointerdown/up），aria-label 也改为「长按语音输入」。
    // 用真实 pointer 事件按住 > 250ms 再松开；短点会被当成 tap（切成持续监听不回填）。
    const mic = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="input-voice-btn"]');
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    ok(mic, '输入框 Mic 按钮不存在');
    await page.mouse.move(mic.x, mic.y);
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-smart-input-id="writing.draftText"]');
      return el && el.value.includes('输入框语音只转文字不弹agent不发送');
    }, undefined, { timeout: 8000 }).catch(() => {});
    const s = await page.evaluate(() => ({
      draft: document.querySelector('[data-smart-input-id="writing.draftText"]')?.value ?? '',
      copilotVisible: (() => { const e = document.getElementById('copilot-composer-input'); return !!(e && e.getBoundingClientRect().width); })(),
      submits: window.__submitCount,
    }));
    ok(s.draft.includes('输入框语音'), `转写文字未回填输入框: ${JSON.stringify(s)}`);
    ok(!s.copilotVisible, `输入框语音不该弹 agent: ${JSON.stringify(s)}`);
    ok(s.submits === 0, `输入框语音不应发送到副驾: ${JSON.stringify(s)}`);
  });

  // ===== V-R 远程主引擎链路：fake MediaRecorder + mock /ai/transcribe =====
  // 验证新架构真实路径（MediaRecorder 录音 → 后端转写 → 回填），不依赖真实麦克风。
  console.log('\n===== V-R 远程主引擎（MediaRecorder → /ai/transcribe）=====');
  await page.goto(`${WEB}/writing`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1600);
  await resetSubmitCounter();
  await run('V-R1', '远程转写主引擎拿到后端文本并回填输入框', async () => {
    await page.evaluate(() => {
      // 清掉工厂注入，恢复远程主引擎路径
      if (window.__mdVoiceEngineFactory) window.__mdVoiceEngineFactory.value = null;
      window.__remoteLog = { starts: 0, stops: 0, posts: 0 };
      // fake getUserMedia + MediaRecorder，stop 时吐一段假音频 blob
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
      });
      class FakeMR {
        constructor() { this.mimeType = 'audio/webm'; }
        static isTypeSupported() { return true; }
        start() { window.__remoteLog.starts++; }
        stop() {
          window.__remoteLog.stops++;
          this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }) });
          this.onstop?.();
        }
      }
      window.MediaRecorder = FakeMR;
      // mock 后端转写端点，返回固定文本
      const orig = window.fetch.bind(window);
      window.fetch = (...args) => {
        const u = String(args[0]?.url ?? args[0] ?? '');
        if (u.includes('/ai/transcribe')) {
          window.__remoteLog.posts++;
          return Promise.resolve(new Response(JSON.stringify({
            ok: true, text: '远程引擎转写文本', provider: 'faster-whisper',
          }), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
        return orig(...args);
      };
    });
    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="voice-toggle"]');
      b?.click(); // 轻点开始录音
    });
    await page.waitForTimeout(400);
    const mid = await page.evaluate(() => window.__remoteLog);
    ok(mid.starts >= 1, `MediaRecorder 未启动: ${JSON.stringify(mid)}`);
    // 再点一次停止 → 上传转写
    await page.evaluate(() => document.querySelector('[data-testid="voice-toggle"]')?.click());
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-smart-input-id="writing.draftText"]');
      return document.body.innerText.includes('远程引擎转写文本')
        || (el && el.value && el.value.includes('远程引擎转写文本'));
    }, undefined, { timeout: 8000 }).catch(() => {});
    const s = await page.evaluate(() => ({
      remote: window.__remoteLog,
      draft: document.querySelector('[data-smart-input-id="writing.draftText"]')?.value ?? '',
      composer: document.querySelector('[data-copilot-surface] textarea')?.value ?? document.getElementById('copilot-composer-input')?.value ?? '',
      bodyHas: document.body.innerText.includes('远程引擎转写文本'),
    }));
    console.log('    [info]', JSON.stringify(s));
    ok(s.remote.stops >= 1, `录音未停止: ${JSON.stringify(s.remote)}`);
    ok(s.remote.posts >= 1, `未请求转写端点: ${JSON.stringify(s.remote)}`);
    // 顶栏全局语音无聚焦 smart 框 → 文本回填副驾输入框（正确行为）；输入框 Mic 场景由 V-E 覆盖回填本框。
    const delivered = s.draft.includes('远程引擎转写文本') || s.composer.includes('远程引擎转写文本') || s.bodyHas;
    ok(delivered, `转写文本未回填任何输入框: ${JSON.stringify(s)}`);
  });

  // ===== V-R2 静音/无声音：后端明确 error → 前端 toast 提示、不静默关闭（用户报告场景）=====
  console.log('\n===== V-R2 静音反馈（不再静默关闭）=====');
  await page.goto(`${WEB}/writing`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1600);
  await run('V-R2', '后端报「没有采集到声音」时前端给出明确提示、不静默关闭', async () => {
    await page.evaluate(() => {
      if (window.__mdVoiceEngineFactory) window.__mdVoiceEngineFactory.value = null;
      window.__remoteLog = { starts: 0, stops: 0, posts: 0 };
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
      });
      class FakeMR {
        constructor() { this.mimeType = 'audio/webm'; }
        static isTypeSupported() { return true; }
        start() { window.__remoteLog.starts++; }
        stop() {
          window.__remoteLog.stops++;
          this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }) });
          this.onstop?.();
        }
      }
      window.MediaRecorder = FakeMR;
      const orig = window.fetch.bind(window);
      window.fetch = (...args) => {
        const u = String(args[0]?.url ?? args[0] ?? '');
        if (u.includes('/ai/transcribe')) {
          window.__remoteLog.posts++;
          return Promise.resolve(new Response(JSON.stringify({
            ok: false, text: '', error: '没有采集到声音，请检查麦克风是否选中、音量是否打开后重试',
          }), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
        return orig(...args);
      };
    });
    await page.evaluate(() => document.querySelector('[data-testid="voice-toggle"]')?.click());
    await page.waitForTimeout(400);
    ok(await page.evaluate(() => window.__remoteLog.starts >= 1), 'MediaRecorder 未启动');
    await page.evaluate(() => document.querySelector('[data-testid="voice-toggle"]')?.click());
    // 等 toast 出现
    await page.waitForFunction(() => document.body.innerText.includes('没有采集到声音'), undefined, { timeout: 8000 }).catch(() => {});
    const s = await page.evaluate(() => ({
      remote: window.__remoteLog,
      hint: document.body.innerText.includes('没有采集到声音'),
    }));
    console.log('    [info]', JSON.stringify(s));
    ok(s.remote.posts >= 1, `未请求转写端点: ${JSON.stringify(s.remote)}`);
    ok(s.hint, `静音错误未以提示呈现给用户（仍是静默关闭）: ${JSON.stringify(s)}`);
  });

  const report = {
    suite: 'voice-ptt-spec', at: new Date().toISOString(),
    total: results.length, pass: results.filter((r) => r.status === 'PASS').length, results,
  };
  await fs.writeFile(`${OUT}/voice-ptt-spec.json`, JSON.stringify(report, null, 2));
  console.log(`\n== voice-ptt-spec: ${report.pass}/${report.total} PASS ==`);
} finally {
  await task.finish({ keep: [] });
}

async function installAndReset(text, delay) {
  await installFakeRec(text, delay);
  await resetSubmitCounter();
}
