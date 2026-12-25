/**
 * 回归：MediaRecorder 真实启动竞态（2026-12-14 用户实测 bug）
 *
 * 病根：useRemoteTranscribe.start() 里 micPromise.then 的迟到流清理判断
 *   写成 `if (micTimeoutTimer !== null && stream !== late)`，
 *   但 .then 回调先于 `await Promise.race` 给 stream 赋值执行，
 *   那一刻 stream 仍是 null，条件必然成立 → 把刚拿到的麦克风轨道 stop 掉 →
 *   MediaRecorder.start() 拿到 readyState=ended 的轨道 → NotSupportedError。
 *
 * 修复：改用独立 micTimedOut 标志，只有真正超时才停迟到流。
 *
 * 这个 e2e 不 mock getUserMedia / MediaRecorder，用真实浏览器设备，
 * 埋点断言传给 MediaRecorder.start() 的轨道是 live 而非 ended。
 *
 * 用法：ego-browser nodejs < e2e/asr-real-mediarecorder.mjs
 */
const API = 'http://127.0.0.1:3101';
const WEB = 'http://127.0.0.1:3100/sources';
const results = [];
const ok = (id, title, cond, detail = '') => {
  results.push({ id, status: cond ? 'PASS' : 'FAIL' });
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${id} ${title}${detail ? ' :: ' + detail : ''}`);
};

const list = await listTaskSpaces();
const existing = list.find(s => s.id === 213);
const task = existing ? await taskSpace(213) : await taskSpace('MediaRecorder真实回归');
const page = task.page('p1');
console.log('space:', task.spaceId);

// 登录
const lr = await fetch(`${API}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'demo@metadream.local' }),
});
const sid = (await lr.json()).sid;
await page.cdp('Network.enable');
await page.cdp('Network.setCookie', { name: 'metadream_sid', value: sid, domain: '127.0.0.1', path: '/', httpOnly: true });
await page.goto(WEB, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1000);

// 埋点：只观察，不改行为
await page.evaluate(() => {
  window.__mrLog = [];
  const OrigMR = window.MediaRecorder;
  const origStart = OrigMR.prototype.start;
  OrigMR.prototype.start = function (...args) {
    const tracks = (this.stream?.getAudioTracks?.() || []).map(t => ({ rs: t.readyState, muted: t.muted }));
    window.__mrLog.push({ ev: 'start-call', args, mime: this.mimeType, tracks });
    try {
      const r = origStart.apply(this, args);
      window.__mrLog.push({ ev: 'start-ok', state: this.state });
      return r;
    } catch (e) {
      window.__mrLog.push({ ev: 'start-THROW', name: e.name, msg: e.message });
      throw e;
    }
  };
});

await page.click('loc=css:[data-testid="voice-toggle"]', { label: '真实点语音' });
await page.waitForTimeout(1200);
const s = await page.evaluate(() => ({
  phase: document.querySelector('[data-testid="voice-overlay"]')?.getAttribute('data-phase') || null,
  err: document.body.innerText.match(/语音识别启动失败[^\n]*/g) || [],
  log: window.__mrLog,
}));
const startCall = s.log.find(x => x.ev === 'start-call');
const startOk = s.log.find(x => x.ev === 'start-ok');
const startThrow = s.log.find(x => x.ev === 'start-THROW');

ok('R1', '真实进入 listening（无启动失败报错）', s.phase === 'listening' && s.err.length === 0, `phase=${s.phase}, err=${JSON.stringify(s.err)}`);
ok('R2', 'MediaRecorder.start 传的是 live 轨道（非 ended）',
  !!startCall && startCall.tracks.length > 0 && startCall.tracks.every(t => t.rs === 'live'),
  JSON.stringify(startCall?.tracks));
ok('R3', 'MediaRecorder.start 成功进入 recording（无 NotSupportedError）',
  !!startOk && startOk.state === 'recording' && !startThrow,
  `ok=${JSON.stringify(startOk)}, throw=${JSON.stringify(startThrow)}`);

// 松手走完转写，确认无误吞
if (s.phase === 'listening') {
  await page.click('loc=css:[data-testid="voice-stop"]', { label: '真实松手' });
  await page.waitForTimeout(1000);
  const mid = await page.evaluate(() => document.querySelector('[data-testid="voice-overlay"]')?.getAttribute('data-phase'));
  ok('R4', '松手进入 transcribing', mid === 'transcribing', `phase=${mid}`);
  // 无头静音：后端返回明确 error，UI 正确退出（等最长 15s）
  await page.waitForTimeout(12000);
  const done = await page.evaluate(() => ({
    phase: document.querySelector('[data-testid="voice-overlay"]')?.getAttribute('data-phase') || 'idle',
  }));
  ok('R5', '转写有结果后退出 transcribing（不卡死）', done.phase !== 'transcribing', `phase=${done.phase}`);
}

console.log(`\n== asr-real-mediarecorder: ${results.filter(r => r.status === 'PASS').length}/${results.length} PASS ==`);
await task.finish({ keep: [] });
