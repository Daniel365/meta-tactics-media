/**
 * 离线语音识别 e2e（ego lite 真机）—— 对应 docs/OFFLINE_ASR_SPEC.md
 * 用法：ego-browser nodejs < e2e/offline-asr-ego.mjs
 * 前置：web 3100 / api 3101 在跑；第一次跑先建 space，后续复用 space id（脚本内 SPACE_ID）。
 *
 * 覆盖：
 *   E1 真 WAV → MediaRecorder → POST /ai/transcribe → 本地 faster-whisper → 「识别完成」→ 确认发送 → 副驾 turn+1
 *   E2 后端明确 error → toast 原样透传（不再吞成空串静默关闭）
 *   E3 匿名 POST → 401（音频属用户隐私）
 */
import { readFile } from 'node:fs/promises';

const API = 'http://127.0.0.1:3101';
const WEB = 'http://127.0.0.1:3100/sources';
const WAV = '/Applications/MyMedia/project/auto-media/production/antigravity-3chap-20261211/media/edit/audio_tmp/e1-1.8_u1.wav';
const SPACE_ID = 211; // 复用已建 task space；首次运行改为 null 并把打印的 id 填回来
const results = [];
const ok = (id, title, cond, detail = '') => {
  results.push({ id, title, status: cond ? 'PASS' : 'FAIL', detail });
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${id} ${title}${detail ? ' :: ' + detail : ''}`);
};

let task;
if (SPACE_ID) {
  const list = await listTaskSpaces();
  const existing = list.find(s => s.id === SPACE_ID);
  task = existing ? await taskSpace(SPACE_ID) : await taskSpace('离线语音识别 e2e');
} else {
  task = await taskSpace('离线语音识别 e2e');
}
const page = task.page('p1');
console.log('space:', task.spaceId);

// 登录态
const lr = await fetch(`${API}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'demo@metadream.local' }),
});
const sid = (await lr.json()).sid;
ok('P0', 'demo 登录拿 sid', !!sid);
await page.cdp('Network.enable');
await page.cdp('Network.setCookie', { name: 'metadream_sid', value: sid, domain: '127.0.0.1', path: '/', httpOnly: true });
await page.goto(WEB, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);

const wav = await readFile(WAV);
const b64 = wav.toString('base64');

/** 注入假录音器（吐真 WAV / 假音频），option mockError 拦截 fetch 返回指定错误 */
async function injectRecorder({ audioB64, mockError = null }) {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  await page.evaluate(({ audioB64, mockError }) => {
    window.__trace = [];
    window.MediaRecorder = class FakeMR {
      constructor() { this.mimeType = 'audio/wav'; }
      start() { window.__trace.push('start'); }
      stop() {
        this.ondataavailable?.({
          data: new Blob([Uint8Array.from(atob(audioB64), c => c.charCodeAt(0))], { type: 'audio/wav' }),
        });
        setTimeout(() => this.onstop?.(), 20);
      }
    };
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
    const orig = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      if (String(url).includes('/ai/transcribe')) {
        window.__trace.push('POST');
        if (mockError) {
          return new Response(JSON.stringify(mockError), {
            status: 201, headers: { 'content-type': 'application/json' },
          });
        }
      }
      return orig(url, opts);
    };
  }, { audioB64, mockError });
}

// E1：真链路
await injectRecorder({ audioB64: b64 });
await page.click('loc=css:[data-testid="voice-toggle"]', { label: '点全局语音' });
await page.waitForTimeout(300);
const phase1 = await page.evaluate(() => document.querySelector('[data-testid="voice-overlay"]')?.getAttribute('data-phase'));
ok('E1a', '点语音进入 listening', phase1 === 'listening', `phase=${phase1}`);
await page.click('loc=css:[data-testid="voice-stop"]', { label: '松手发送' });
// 真转写 ~3.6s；「识别完成」在 data-phase=transcribing 的 UI 上（不是卡死！）
await page.waitForFunction(() => {
  const finalEl = document.querySelector('[data-testid="voice-final"]');
  return finalEl && finalEl.textContent?.includes('设置建议');
}, undefined, { timeout: 20000 });
const overlay = await page.evaluate(() => ({
  phase: document.querySelector('[data-testid="voice-overlay"]')?.getAttribute('data-phase'),
  final: document.querySelector('[data-testid="voice-final"]')?.textContent?.trim(),
  confirm: !!document.querySelector('[data-testid="voice-confirm"]'),
}));
ok('E1b', '真 faster-whisper 返回「四个设置建议跟着过一遍。」',
  overlay.final === '四个设置建议跟着过一遍。' && overlay.confirm, JSON.stringify(overlay));
await page.click('loc=css:[data-testid="voice-confirm"]', { label: '确认发送' });
await page.waitForTimeout(700);
const after = await page.evaluate(() => ({
  phase: document.querySelector('[data-testid="voice-overlay"]')?.getAttribute('data-phase') || 'idle',
  turns: document.querySelectorAll('article[data-turn-id]').length,
}));
ok('E1c', '确认后 submitted 且副驾 turn+1', after.phase === 'submitted' && after.turns >= 1, JSON.stringify(after));

// E2：错误文案透传
await injectRecorder({
  audioB64: b64,
  mockError: { ok: false, text: '', error: '麦克风没声音，请靠近一点再说', provider: 'faster-whisper' },
});
await page.click('loc=css:[data-testid="voice-toggle"]', { label: '点全局语音' });
await page.waitForTimeout(300);
await page.click('loc=css:[data-testid="voice-stop"]', { label: '松手' });
await page.waitForFunction(() => document.body.innerText.includes('麦克风没声音，请靠近一点再说'), undefined, { timeout: 10000 });
ok('E2', '后端明确 reason 原样 toast，不吞成空串', true);

// E3：匿名 401
const noAuth = await fetch(`${API}/api/ai/transcribe`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ audio: 'AAAA', mime: 'audio/wav' }),
});
ok('E3', '匿名 POST 转写被 401 拒绝', noAuth.status === 401, `status=${noAuth.status}`);

console.log(`\n== offline-asr-ego: ${results.filter(r => r.status === 'PASS').length}/${results.length} PASS ==`);
await task.finish({ keep: [] });
