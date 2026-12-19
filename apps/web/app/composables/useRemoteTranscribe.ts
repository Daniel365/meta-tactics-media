/**
 * 远程语音转写（主方案）：录音 → 本地 ASR。分两条腿，各管一件事：
 *
 *  1) 实时字幕（录音期间）：Web Audio 从同一麦克风流抽 PCM 16k mono，每 200ms 一片 →
 *     POST /api/ai/transcribe/stream（sherpa-onnx OnlineRecognizer 常驻 worker）。
 *     真·增量解码，单片实测 ~17ms 且不随录音变长，逐字上屏。
 *  2) 定稿（松手后）：MediaRecorder 整段 webm → POST /api/ai/transcribe（faster-whisper，
 *     更准、带标点）。
 *
 * 兜底：Web Audio 不可用或流式连续失败 3 次 → 退回「累积式整体重转」（每 3s 把从头到当前的
 * 完整音频重新转一遍）。为什么不能对 timeslice 分片单独转：MediaRecorder 的 250ms 分片往往
 * 缺 EBML/webm 头，ffmpeg 解不开；累积到当前才是合法容器。这条兜底慢但稳，只在流式不可用时跑。
 *
 * 与浏览器原生 webkitSpeechRecognition 的区别：
 * - 原生在无头浏览器/缺麦克风/引擎不发事件时会静默卡死（实测 start 后无 onstart/onend），
 *   这就是「语音识别还是不行」的根因；本方案用真实 MediaRecorder 录音 + 后端模型转写，结果稳定可复现。
 * - 音频不上传第三方（走自家后端），零 API Key，中文准确。
 */
import { ref } from 'vue';

/** 由 useVoiceAssistant 在 setup 阶段注入 apiBase，避免在事件回调里调用 useRuntimeConfig() */
let apiBaseResolver: () => string = () => '/api';
export function configureRemoteTranscribe(base: string) {
  apiBaseResolver = () => base;
}

type RecState = 'idle' | 'recording' | 'transcribing';

const PARTIAL_INTERVAL_MS = 3000;

const state = ref<RecState>('idle');
const error = ref('');
const duration = ref(0);

let recorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
let chunks: Blob[] = [];
let currentMime = 'audio/webm';
let timer: ReturnType<typeof setInterval> | null = null;
let partialTimer: ReturnType<typeof setInterval> | null = null;
let partialInFlight = false;
let partialText = '';
let partialCallback: ((text: string) => void) | null = null;
let startedAt = 0;
let cancelled = false;
let micTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
let micTimedOut = false;

// ---- 流式增量字幕（Web Audio PCM → sherpa-onnx）----
const STREAM_CHUNK_SAMPLES = 3200; // 16k 下 200ms 一片，与 useVoiceRecorder 保持一致
let audioCtx: AudioContext | null = null;
let tapSource: MediaStreamAudioSourceNode | null = null;
let tapNode: ScriptProcessorNode | null = null;
let tapSink: GainNode | null = null;
let streamSession = '';
let streamActive = false;
let streamFailures = 0;
let pcmPending = new Int16Array(0);
let streamChain: Promise<void> = Promise.resolve();

function pickMime(): string {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  for (const m of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(m)) return m;
  }
  return '';
}

function cleanup() {
  if (timer) { clearInterval(timer); timer = null; }
  if (partialTimer) { clearInterval(partialTimer); partialTimer = null; }
  stopStreamingTap(false);
  try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* noop */ }
  stream = null;
  recorder = null;
  chunks = [];
  duration.value = 0;
  partialInFlight = false;
  partialText = '';
  partialCallback = null;
}

export function remoteTranscribeSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as any).MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? '').split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('音频读取失败'));
    reader.readAsDataURL(blob);
  });
}

/** 把一段音频交给后端转写，成功返回文本；失败原样抛错（含后端明确原因）。partial 与 final 共用。 */
async function transcribeBlob(blob: Blob, mime: string): Promise<string> {
  if (!blob.size) return '';
  const base64 = await blobToBase64(blob);
  const res = await fetch(`${apiBaseResolver().replace(/\/$/, '')}/ai/transcribe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ audio: base64, mime }),
  });
  if (!res.ok) throw new Error(`转写请求失败（${res.status}）`);
  const data = await res.json() as { text?: string; ok?: boolean; error?: string };
  // 后端给了明确原因（静音/没识别到）就原样抛出去，让上层 toast 给用户，而不是吞成空串静默关闭。
  if (!data?.ok || !data?.text?.trim()) {
    throw new Error(data?.error || '没有识别到内容，请靠近麦克风再说一次');
  }
  return data.text.trim();
}

// ---------------- 流式增量字幕（Web Audio PCM → sherpa-onnx） ----------------

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + step)) as any);
  }
  return btoa(bin);
}

async function postStream(
  payload: Record<string, unknown>,
  timeoutMs = 8000,
): Promise<{ ok?: boolean; partial?: string; text?: string; error?: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${apiBaseResolver().replace(/\/$/, '')}/ai/transcribe/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, error: `stream http ${res.status}` };
    return await res.json() as any;
  } catch (e: any) {
    return { ok: false, error: e?.name === 'AbortError' ? 'timeout' : String(e?.message ?? e) };
  } finally {
    clearTimeout(timer);
  }
}

function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function appendPcm(next: Int16Array) {
  if (!next.length) return;
  const merged = new Int16Array(pcmPending.length + next.length);
  merged.set(pcmPending, 0);
  merged.set(next, pcmPending.length);
  pcmPending = merged;
  while (pcmPending.length >= STREAM_CHUNK_SAMPLES) {
    const chunk = pcmPending.slice(0, STREAM_CHUNK_SAMPLES);
    pcmPending = pcmPending.slice(STREAM_CHUNK_SAMPLES);
    enqueueStreamChunk(chunk);
  }
}

function enqueueStreamChunk(chunk: Int16Array) {
  const sid = streamSession;
  if (!sid || !streamActive) return;
  const b64 = int16ToBase64(chunk);
  // 串行发送：上一片返回后再发下一片，避免请求堆积把字幕顺序打乱。
  streamChain = streamChain.then(async () => {
    if (!streamActive || streamSession !== sid || cancelled) return;
    const res = await postStream({ op: 'chunk', sessionId: sid, pcm: b64 });
    if (!streamActive || streamSession !== sid || cancelled) return;
    if (res?.ok) {
      streamFailures = 0;
      const text = String(res.partial ?? '').trim();
      if (text && state.value === 'recording') {
        partialText = text;
        partialCallback?.(text);
      }
    } else {
      streamFailures += 1;
      if (streamFailures >= 3) {
        // 流式连续失败（模型没装/后端忙）：安静退回累积式重转，不让用户干等。
        streamActive = false;
        if (state.value === 'recording' && !partialTimer) {
          partialTimer = setInterval(flushPartial, PARTIAL_INTERVAL_MS);
        }
      }
    }
  }).catch(() => { /* 单次失败忽略，由上面的计数兜底 */ });
}

function stopStreamingTap(sendCancel = true) {
  const sid = streamSession;
  streamSession = '';
  const wasActive = streamActive;
  streamActive = false;
  pcmPending = new Int16Array(0);
  try { if (tapNode) tapNode.onaudioprocess = null; } catch { /* noop */ }
  try { tapSource?.disconnect(); } catch { /* noop */ }
  try { tapNode?.disconnect(); } catch { /* noop */ }
  try { tapSink?.disconnect(); } catch { /* noop */ }
  try { if (audioCtx && audioCtx.state !== 'closed') void audioCtx.close(); } catch { /* noop */ }
  audioCtx = null;
  tapSource = null;
  tapNode = null;
  tapSink = null;
  if (sid && wasActive && sendCancel) {
    void postStream({ op: 'cancel', sessionId: sid }, 3000).catch(() => undefined);
  }
}

/** 打开 Web Audio 抽 PCM 的旁路；返回是否成功接管实时字幕。失败时由调用方回退累积式重转。 */
async function startStreamingTap(): Promise<boolean> {
  const AudioCtor: typeof AudioContext | undefined =
    (window as any).AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtor || !stream) return false;
  // e2e 的 fake stream（只有 getTracks）没有真实音频轨：退回累积式重转保持可测
  const tracks = typeof (stream as any).getAudioTracks === 'function' ? stream.getAudioTracks() : [];
  if (!tracks.length) return false;

  const sid = `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    audioCtx = new AudioCtor({ sampleRate: 16000 });
    await audioCtx.resume?.();
    tapSource = audioCtx.createMediaStreamSource(stream);
    tapNode = audioCtx.createScriptProcessor(2048, 1, 1);
    tapSink = audioCtx.createGain();
    tapSink.gain.value = 0; // 不把麦克风回放出来
    tapNode.onaudioprocess = (ev) => {
      if (!streamActive || cancelled) return;
      try {
        const input = ev.inputBuffer.getChannelData(0);
        // 部分浏览器忽略 AudioContext({sampleRate:16000})：按实际采样率做均值降采样
        if (Math.abs((audioCtx?.sampleRate ?? 16000) - 16000) < 1) {
          appendPcm(toInt16(input));
        } else {
          const rate = audioCtx?.sampleRate ?? 48000;
          const ratio = rate / 16000;
          const outLen = Math.floor(input.length / ratio);
          const out = new Float32Array(outLen);
          for (let i = 0; i < outLen; i += 1) {
            const s0 = Math.floor(i * ratio);
            const s1 = Math.min(input.length, Math.max(s0 + 1, Math.floor((i + 1) * ratio)));
            let sum = 0;
            for (let j = s0; j < s1; j += 1) sum += input[j];
            out[i] = sum / Math.max(1, s1 - s0);
          }
          appendPcm(toInt16(out));
        }
      } catch { /* 单帧异常忽略 */ }
    };
    tapSource.connect(tapNode);
    tapNode.connect(tapSink);
    tapSink.connect(audioCtx.destination);

    const started = await postStream({ op: 'start', sessionId: sid }, 10000);
    if (!started?.ok) {
      stopStreamingTap(false);
      return false;
    }
    streamSession = sid;
    streamActive = true;
    streamFailures = 0;
    streamChain = Promise.resolve();
    return true;
  } catch {
    stopStreamingTap(false);
    return false;
  }
}

/** 录音期间的增量转写（兜底路径）：把累计音频整体转写，结果作为「到目前为止的完整文本」回调给上层显示。 */
async function flushPartial(): Promise<void> {
  if (partialInFlight || cancelled || state.value !== 'recording' || !chunks.length) return;
  partialInFlight = true;
  const snapshot = chunks.slice();
  const blob = new Blob(snapshot, { type: currentMime });
  try {
    const text = await transcribeBlob(blob, currentMime);
    partialText = text;
    if (!cancelled && state.value === 'recording') partialCallback?.(text);
  } catch {
    // 增量失败（静音/网络抖动/后端忙）静默忽略，不打断录音；final 阶段再统一报错给用户。
  } finally {
    partialInFlight = false;
  }
}

async function start(onPartial?: (text: string) => void): Promise<void> {
  if (state.value === 'recording' || state.value === 'transcribing') return;
  if (!remoteTranscribeSupported()) {
    error.value = '当前浏览器不支持录音，请用 Chrome / Edge';
    throw new Error(error.value);
  }
  error.value = '';
  cancelled = false;
  micTimedOut = false;
  try {
    // 无头/缺设备时 getUserMedia 可能长期挂起，加超时快速失败。
    // 用独立 micTimedOut 标志判断迟到 stream：不能比较 stream !== late，
    // 因为 micPromise.then 的回调先于 await Promise.race 给 stream 赋值执行，
    // 那一刻 stream 仍是 null，条件必然成立，会把刚拿到的麦克风轨道 stop 掉，
    // 导致 MediaRecorder.start() 拿到 ended 轨道抛 NotSupportedError。
    const micPromise = navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
    });
    micPromise.then((late) => {
      if (micTimedOut) late.getTracks().forEach((t) => t.stop());
    }).catch(() => { /* 权限拒绝由 race 主路径处理，这里吞掉避免 unhandled rejection */ });
    stream = await Promise.race([
      micPromise,
      new Promise<never>((_, reject) => {
        micTimeoutTimer = setTimeout(() => { micTimedOut = true; reject(new Error('MIC_TIMEOUT')); }, 4000);
      }),
    ]).finally(() => {
      if (micTimeoutTimer !== null) { clearTimeout(micTimeoutTimer); micTimeoutTimer = null; }
    });
  } catch (e: any) {
    if (micTimeoutTimer !== null) { clearTimeout(micTimeoutTimer); micTimeoutTimer = null; }
    error.value = e?.message === 'MIC_TIMEOUT'
      ? '麦克风无响应，请检查设备或改用键盘输入'
      : e?.name === 'NotAllowedError'
        ? '麦克风权限被拒绝，请在浏览器地址栏允许后重试'
        : '无法访问麦克风，请检查输入设备';
    throw new Error(error.value);
  }
  const mime = pickMime();
  currentMime = mime || 'audio/webm';
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  chunks = [];
  partialText = '';
  partialCallback = onPartial ?? null;
  partialInFlight = false;
  recorder.ondataavailable = (ev) => { if (ev.data?.size) chunks.push(ev.data); };
  recorder.onerror = () => { error.value = '录音出错，请重试'; };
  recorder.start(250); // 每 250ms 一片，stop 时能拿到完整数据
  startedAt = Date.now();
  state.value = 'recording';
  timer = setInterval(() => { duration.value = Math.round((Date.now() - startedAt) / 100); }, 100);
  // 主路径：PCM 流式增量字幕（sherpa-onnx，单片 ~17ms，逐字上屏）。
  // 起不来（Web Audio 不可用 / 模型缺失 / fake stream）才退回每 3s 的累积式重转。
  void startStreamingTap().then((ok) => {
    if (!ok && state.value === 'recording' && !partialTimer) {
      partialTimer = setInterval(flushPartial, PARTIAL_INTERVAL_MS);
    }
  });
}

async function stop(): Promise<string> {
  if (state.value !== 'recording' || !recorder) return '';
  // 停止增量：不再回调（final 阶段写入由上层 settleStop 统一处理），清 partial 定时器
  partialCallback = null;
  if (partialTimer) { clearInterval(partialTimer); partialTimer = null; }
  // 实时字幕到此为止。注意发 cancel 而非 end：定稿一律走 MediaRecorder + faster-whisper
  // （更准、带标点），流式那句 sherpa 文本只用于录音期间的预览，不能拿来当定稿。
  stopStreamingTap(true);
  const r = recorder;
  const mime = r.mimeType || currentMime || 'audio/webm';
  const audio = await new Promise<Blob>((resolve) => {
    r.onstop = () => resolve(new Blob(chunks, { type: mime }));
    r.stop();
  });
  if (cancelled || !audio.size) {
    state.value = 'idle';
    return '';
  }
  state.value = 'transcribing';
  try {
    const text = await transcribeBlob(audio, mime);
    state.value = 'idle';
    cleanup();
    return text;
  } catch (e) {
    // 后端明确原因（静音/麦克风没声音/识别失败）透传给上层 toast，不再吞成空串静默关闭。
    const msg = e instanceof Error ? e.message : '转写失败';
    error.value = msg;
    state.value = 'idle';
    cleanup();
    throw new Error(msg);
  }
}

function cancel(): void {
  cancelled = true;
  partialCallback = null;
  if (partialTimer) { clearInterval(partialTimer); partialTimer = null; }
  stopStreamingTap(true);
  try { recorder?.stop(); } catch { /* noop */ }
  state.value = 'idle';
  cleanup();
}

export function useRemoteTranscribe() {
  return { state, error, duration, start, stop, cancel, supported: remoteTranscribeSupported };
}
