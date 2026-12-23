import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';
import { transcribePython } from './python-runtime';
import { runtimeConfigBool } from '../config-center/runtime-config';

export interface StreamOpResult {
  ok: boolean;
  partial: string;
  text: string;
  error: string;
}

interface PendingRequest {
  resolve: (r: StreamOpResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * 流式增量识别（sherpa-onnx zipformer）—— 对应 Trae 的「PCM 分片 → 流式 ASR → 实时整段文本」。
 *
 * 常驻 worker（stream_asr_worker.py）启动时加载一次模型（约 1.5s），之后每个 PCM 分片
 * 一次 stdin/stdout 往返（单分片实测 ~17ms 且不随录音变长），前端每 200ms 抽一片，
 * 字幕逐字上屏。定稿仍由 faster-whisper 的 /ai/transcribe 负责（更准、带标点），
 * 本服务只负责「边说边出字」。
 *
 * 为什么是 sherpa-onnx 而不是 Vosk：OnlineRecognizer 保留解码状态，只解码新增音频，
 * 因此延迟恒定；且 PyPI 提供 win/mac/linux 预编译 wheel，Windows 无需编译工具链。
 * 模型缺失时 worker 返回 ok=false，前端自动回退累积式重转（见 useVoiceRecorder）。
 *
 * 协议：stdin 每行 {id,op,sessionId,pcm?}，stdout 每行 {id,op,ok,partial?,text?,error?}。
 * 通过 id 把响应分发回对应 Promise；worker 崩溃自动重启并在途请求以明确错误结清。
 */
@Injectable()
export class StreamTranscribeService implements OnModuleInit, OnModuleDestroy {
  private readonly workerScript = resolve(__dirname, '../../scripts/stream_asr_worker.py');
  private readonly python = transcribePython();
  private readonly cwd = resolve(__dirname, '../..');

  private worker: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private stdoutBuf = '';
  private starting: Promise<void> | null = null;
  private destroyed = false;

  onModuleInit() {
    // 后台拉起并预热 sherpa-onnx 模型；首个 start 会 await 同一个 starting Promise
    this.starting = this.spawnWorker().catch(() => undefined);
  }

  onModuleDestroy() {
    this.destroyed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, partial: '', text: '', error: '服务关闭中' });
    }
    this.pending.clear();
    this.killWorker();
  }

  private killWorker() {
    const w = this.worker;
    this.worker = null;
    if (w && !w.killed) {
      try { w.stdin.end(); } catch { /* noop */ }
      try { w.kill('SIGTERM'); } catch { /* noop */ }
    }
  }

  private async spawnWorker(): Promise<void> {
    if (this.worker && !this.worker.killed) return;
    const child = spawn(this.python, [this.workerScript], {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    }) as ChildProcessWithoutNullStreams;
    this.worker = child;
    this.stdoutBuf = '';

    child.stdout.on('data', (d) => {
      this.stdoutBuf += d.toString();
      let idx: number;
      while ((idx = this.stdoutBuf.indexOf('\n')) >= 0) {
        const line = this.stdoutBuf.slice(0, idx).trim();
        this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
        if (line) this.dispatch(line);
      }
    });
    child.stderr.on('data', (d) => {
      const s = d.toString();
      // worker 启动时会打印「ready / unavailable」一行：这条必须无条件转出，
      // 否则模型缺失时用户只会感到「语音慢」，完全看不出是流式 ASR 没起来。
      if (/stream-worker/.test(s) || runtimeConfigBool('transcribe.debug')) {
        process.stderr.write(`[stream-asr] ${s}`);
      }
    });
    child.on('error', () => this.onWorkerExit());
    child.on('close', () => this.onWorkerExit());
  }

  private onWorkerExit() {
    if (this.destroyed) return;
    this.worker = null;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.resolve({ ok: false, partial: '', text: '', error: '流式识别服务重启中' });
    }
  }

  private dispatch(line: string) {
    let resp: any;
    try {
      resp = JSON.parse(line);
    } catch {
      return;
    }
    const id = Number(resp?.id);
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.resolve({
      ok: Boolean(resp?.ok),
      partial: String(resp?.partial ?? ''),
      text: String(resp?.text ?? ''),
      error: String(resp?.error ?? ''),
    });
  }

  private async send(payload: Record<string, unknown>, timeoutMs: number): Promise<StreamOpResult> {
    if (this.starting) {
      await this.starting;
      this.starting = null;
    }
    if (!this.worker || this.worker.killed) await this.spawnWorker();
    const w = this.worker;
    if (!w) return { ok: false, partial: '', text: '', error: '流式识别服务未就绪' };

    const id = this.nextId++;
    return new Promise<StreamOpResult>((resolvePromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolvePromise({ ok: false, partial: '', text: '', error: '流式识别超时' });
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, timer });
      try {
        w.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        resolvePromise({ ok: false, partial: '', text: '', error: '流式识别写入失败' });
      }
    });
  }

  start(sessionId: string): Promise<StreamOpResult> {
    return this.send({ op: 'start', sessionId }, 10000);
  }

  chunk(sessionId: string, pcmBase64: string): Promise<StreamOpResult> {
    return this.send({ op: 'chunk', sessionId, pcm: pcmBase64 }, 5000);
  }

  end(sessionId: string): Promise<StreamOpResult> {
    return this.send({ op: 'end', sessionId }, 15000);
  }

  cancel(sessionId: string): Promise<StreamOpResult> {
    return this.send({ op: 'cancel', sessionId }, 5000);
  }
}
