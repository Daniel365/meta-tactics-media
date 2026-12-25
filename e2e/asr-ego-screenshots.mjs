/**
 * 离线语音识别 —— ego lite 真机逐阶段截图取证
 * 用法：ego-browser nodejs < e2e/asr-ego-screenshots.mjs
 * 真 WAV → MediaRecorder → POST /ai/transcribe → 本地 faster-whisper → 识别完成 → 确认发送
 * 每个阶段截一张图到 e2e/shots/，并把关键 DOM 状态打印出来。
 */
import { readFile } from 'node:fs/promises';

const API = 'http://127.0.0.1:3101';
const WEB = 'http://127.0.0.1:3100/sources';
const WAV = '/Applications/MyMedia/project/auto-media/production/antigravity-3chap-20261211/media/edit/audio_tmp/e1-1.8_u1.wav';
const SHOTS = '/Applications/MyWork/meta-tactics/meta-tactics-media/e2e/shots';
const SPACE_ID = 211;

const list = await listTaskSpaces();
const existing = list.find(s => s.id === SPACE_ID);
const task = existing ? await taskSpace(SPACE_ID) : await taskSpace('离线语音识别截图取证');
const page = task.page('p1');
console.log('space:', task.spaceId);

async function shot(name) {
  const p = await page.screenshot({ path: `${SHOTS}/${name}.png` });
  console.log(`SHOT ${name}: ${p}`);
}
async function state(tag) {
  const s = await page.evaluate(() => ({
    phase: document.querySelector('[data-testid="voice-overlay"]')?.getAttribute('data-phase') || null,
    final: document.querySelector('[data-testid="voice-final"]')?.textContent?.trim() || null,
    confirm: !!document.querySelector('[data-testid="voice-confirm"]'),
    turns: document.querySelectorAll('article[data-turn-id]').length,
  }));
  console.log(`STATE ${tag}:`, JSON.stringify(s));
  return s;
}

// 1) 登录拿 sid，写进页面 cookie
const lr = await fetch(`${API}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'demo@metadream.local' }),
});
const sid = (await lr.json()).sid;
console.log('login sid:', !!sid);
await page.cdp('Network.enable');
await page.cdp('Network.setCookie', { name: 'metadream_sid', value: sid, domain: '127.0.0.1', path: '/', httpOnly: true });

await page.goto(WEB, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);

// 2) 页面就绪截图
await shot('01-page-ready');
await state('01-page-ready');

// 3) 注入真 WAV 录音器 + 记录网络 trace（不改后端返回，真转发）
const wav = await readFile(WAV);
const b64 = wav.toString('base64');
await page.evaluate(({ audioB64 }) => {
  window.__asrNet = [];
  window.MediaRecorder = class FakeMR {
    constructor() { this.mimeType = 'audio/wav'; }
    start() { window.__asrNet.push('REC_START'); }
    stop() {
      window.__asrNet.push('REC_STOP');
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
      const body = JSON.parse(opts?.body || '{}');
      window.__asrNet.push({ POST: '/ai/transcribe', mime: body.mime, audioLen: (body.audio || '').length });
      const resp = await orig(url, opts);
      const clone = resp.clone();
      const j = await clone.json().catch(() => ({}));
      window.__asrNet.push({ RESP: { ok: j.ok, provider: j.provider, text: j.text, error: j.error || null } });
      return resp;
    }
    return orig(url, opts);
  };
}, { audioB64: b64 });

// 4) 点语音 -> listening 截图
await page.click('loc=css:[data-testid="voice-toggle"]', { label: '点全局语音' });
await page.waitForTimeout(400);
await shot('02-listening');
await state('02-listening');

// 5) 松手 -> 识别中截图（刚发出请求，抓取 transcribing 态）
await page.click('loc=css:[data-testid="voice-stop"]', { label: '松手发送' });
await page.waitForTimeout(500);
await shot('03-transcribing');
await state('03-transcribing');

// 6) 等真 faster-whisper 出结果 -> 识别完成截图
await page.waitForFunction(() => {
  const el = document.querySelector('[data-testid="voice-final"]');
  return el && el.textContent?.includes('设置建议');
}, undefined, { timeout: 30000 });
await shot('04-recognized');
const finalState = await state('04-recognized');
const net = await page.evaluate(() => window.__asrNet);
console.log('NET:', JSON.stringify(net));

// 7) 确认发送 -> submitted 截图
await page.click('loc=css:[data-testid="voice-confirm"]', { label: '确认发送' });
await page.waitForTimeout(900);
await shot('05-submitted');
const submitted = await state('05-submitted');

const pass = finalState.final === '四个设置建议跟着过一遍。' && finalState.confirm && submitted.phase === 'submitted';
console.log('\n== ASR 真机截图取证:', pass ? 'PASS' : 'FAIL', '==');

// 本轮先 finish；若用户要保留现场可改 keep:["p1"]
await task.finish({ keep: [] });
