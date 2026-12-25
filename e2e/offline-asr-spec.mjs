/**
 * 离线语音识别（音频不出本机）专项验收 —— 对应 docs/OFFLINE_ASR_SPEC.md
 *
 * 架构：MediaRecorder → POST /api/ai/transcribe → 本地 faster-whisper small（Systran 模型缓存）→ 中文文本
 * 覆盖：stdout 纯 JSON / 静音零文字 / 纯音调不幻听 / 真语音转写 / 未登录 401 / 登录后放行 / 页面可加载
 *
 * 用法：node e2e/offline-asr-spec.mjs
 * 前置：web 3100 + api 3101 在跑（改动后须 pnpm --filter @metadream/api build 并重启 API）
 */
import { launch, makeRunner, ensureLogin, EVIDENCE, API, BASE } from 'file:///Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const WEB = process.env.E2E_BASE || BASE;
const PY = process.env.TRANSCRIBE_PY || 'python3';
const ROOT = '/Applications/MyWork/meta-tactics/meta-tactics-media';
const SCRIPT = `${ROOT}/apps/api/scripts/transcribe_upload.py`;
// 真实中文语音 ~2.4s（实测 faster-whisper small →「四个设置建议跟着过一遍。」），只读资产。
const SPEECH_WAV = process.env.ASR_SPEECH_WAV
  || '/Applications/MyMedia/project/auto-media/production/antigravity-3chap-20261211/media/edit/audio_tmp/e1-1.8_u1.wav';

const { run, done } = makeRunner('offline-asr-spec');

/** 生成 WAV：tone=true 纯 440Hz 正弦（无声带，whisper 易幻听），tone=false 数字静音 */
function makeWav(path, tone) {
  const [nch, sw, rate, n] = [1, 2, 16000, 16000]; // 1 秒
  const buf = Buffer.alloc(44 + n * sw);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * sw, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(nch, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * nch * sw, 28);
  buf.writeUInt16LE(nch * sw, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * sw, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(tone ? Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / rate)) : 0, 44 + i * sw);
  }
  writeFileSync(path, buf);
}

/** 直接跑 Python 转写脚本，返回 stdout 解析后的 JSON；lines 供断言 stdout 未被 warning 污染 */
function runScript(file) {
  const out = execFileSync(PY, [SCRIPT, '--file', file], {
    encoding: 'utf8', timeout: 180000, maxBuffer: 1 << 20,
  });
  const lines = out.trim().split(/\r?\n/).filter(Boolean);
  return { raw: out, json: JSON.parse(lines[lines.length - 1]), lines };
}

async function postTranscribe(audioBuf, sid, mime = 'audio/wav') {
  return fetch(`${API}/api/ai/transcribe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(sid ? { cookie: `metadream_sid=${sid}` } : {}) },
    body: JSON.stringify({ audio: audioBuf.toString('base64'), mime }),
  });
}

const { browser, page } = await launch('offline-asr-spec');
let sid = '';
try {
  sid = await ensureLogin(page); // 拿 demo sid，后续用 fetch 带 cookie 调接口

  await run('S1', 'Python stdout 严格单行 JSON（无 ctranslate2 warning 污染）', () => {
    const { json, lines } = runScript(SPEECH_WAV);
    if (lines.length !== 1) throw new Error(`stdout 行数=${lines.length}，首行=${lines[0]?.slice(0, 120)}`);
    const keys = ['ok', 'text', 'error', 'provider'].sort().join(',');
    if (Object.keys(json).sort().join(',') !== keys) throw new Error(`字段契约不符: ${JSON.stringify(json)}`);
    if (json.provider !== 'faster-whisper') throw new Error(`provider=${json.provider}`);
    if ('levelDb' in json) throw new Error('脚本仍在吐虚构字段 levelDb');
  });

  await run('S2', '数字静音 → ok=false 且零文字', () => {
    const silent = resolve(EVIDENCE, 'asr-silence.wav');
    makeWav(silent, false);
    const { json } = runScript(silent);
    if (json.ok || json.text.trim()) throw new Error(`静音被误识别: ${JSON.stringify(json)}`);
    if (!json.error) throw new Error('静音缺少明确 error 文案');
  });

  await run('S3', '纯 440Hz 音调 → 不幻听成中文（no_speech_prob 过滤）', () => {
    const tone = resolve(EVIDENCE, 'asr-tone.wav');
    makeWav(tone, true);
    const { json } = runScript(tone);
    if (json.ok || json.text.trim()) throw new Error(`纯音调幻听: ${JSON.stringify(json)}`);
    if (json.text.includes('点赞') || json.text.includes('订阅')) throw new Error('命中经典幻听文本');
  });

  await run('S4', '真实中文语音 → 非空文本且与人工基准一致', () => {
    const { json } = runScript(SPEECH_WAV);
    if (!json.ok || !json.text.trim()) throw new Error(`真语音识别失败: ${JSON.stringify(json)}`);
    if (!/设置建议|跟着过一遍/.test(json.text)) throw new Error(`文本偏离基准: ${json.text}`);
  });

  await run('S5', '匿名请求 /api/ai/transcribe → 401（音频是用户隐私）', async () => {
    const tone = await readFile(resolve(EVIDENCE, 'asr-tone.wav'));
    const r = await postTranscribe(tone, '');
    if (r.status !== 401) throw new Error(`匿名请求返回 ${r.status}，期望 401`);
  });

  await run('S6', '登录后合法音频 → 200 + ok=true', async () => {
    const audio = await readFile(SPEECH_WAV);
    const r = await postTranscribe(audio, sid);
    // Nest @Post 默认 201；断言非错误态即可，不绑死具体 2xx 码
    if (r.status < 200 || r.status >= 300) throw new Error(`登录态请求返回 ${r.status}`);
    const body = await r.json();
    if (!body.ok || !body.text.trim()) throw new Error(`返回体异常: ${JSON.stringify(body)}`);
    if (body.provider !== 'faster-whisper') throw new Error(`provider=${body.provider}`);
  });

  await run('E1', '页面存在且能加载（无 SSR 报错）', async () => {
    await page.goto(`${WEB}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1000);
    if ((await page.url()).includes('/login')) throw new Error('被登录页拦截');
    const title = await page.title();
    if (!title) throw new Error('页面无标题');
  });

  await done(browser);
} catch (e) {
  console.error('suite setup failed:', e);
  await browser.close();
  process.exitCode = 1;
}
