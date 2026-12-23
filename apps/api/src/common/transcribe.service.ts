import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { transcribePython } from './python-runtime';
import { runtimeConfigBool, runtimeConfigNumber, runtimeConfigString } from '../config-center/runtime-config';

export interface TranscribeResult {
  ok: boolean;
  text: string;
  error: string;
  provider: string;
}

interface PendingRequest {
  resolve: (r: TranscribeResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * 浏览器录音 → 本地 faster-whisper 中文转写。
 *
 * 常驻 worker 模式（默认）：启动时 spawn 一个 Python worker，模型只加载一次（实测 ~2.9s），
 * 之后每次转写仅 ~0.1-1s。这是「边说边出字」能达到体感实时前提——旧的「每段 spawn 新进程 +
 * 重新 WhisperModel(...)」会把 2.9s 加载开销重复叠加在每个 partial 上，首个字永远出不来。
 *
 * 协议：stdin 每行一个请求 JSON {id,file,model}，stdout 每行一个响应 JSON {id,ok,text,error}。
 * 通过 id 把响应分发回对应 Promise；worker 崩溃/超时自动重启并把在途请求以明确错误结清。
 *
 * 配置中心关闭 transcribe.worker_enabled（或 env TRANSCRIBE_WORKER=0）可回退到旧的一次性脚本路径，改后需重启。
 */
@Injectable()
export class TranscribeService implements OnModuleInit, OnModuleDestroy {
  private readonly workerScript = resolve(__dirname, '../../scripts/transcribe_worker.py');
  private readonly legacyScript = resolve(__dirname, '../../scripts/transcribe_upload.py');
  private readonly python = transcribePython();
  private readonly cwd = resolve(__dirname, '../..');
  private readonly maxBytes = 12 * 1024 * 1024; // 原始音频上限 12MB（约 10 分钟 opus）
  // 配置中心现读（DB > env 回落）：超时/模型/调试热生效，worker 开关改后需重启
  private get reqTimeoutMs(): number {
    return runtimeConfigNumber('transcribe.timeout_ms', 60000);
  }
  private get useWorker(): boolean {
    return runtimeConfigBool('transcribe.worker_enabled', true);
  }

  private worker: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private stdoutBuf = '';
  private starting: Promise<void> | null = null;
  private destroyed = false;

  onModuleInit() {
    if (this.useWorker) {
      // 不阻塞模块初始化：后台拉起并预热模型，首个请求会 await 同一个 starting Promise。
      this.starting = this.spawnWorker().catch(() => undefined);
    }
  }

  onModuleDestroy() {
    this.destroyed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, text: '', error: '服务关闭中', provider: 'faster-whisper' });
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

    child.stdout.on('data', (chunk) => {
      this.stdoutBuf += chunk.toString();
      let idx: number;
      while ((idx = this.stdoutBuf.indexOf('\n')) >= 0) {
        const line = this.stdoutBuf.slice(0, idx).trim();
        this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
        if (!line) continue;
        this.dispatch(line);
      }
    });
    child.stderr.on('data', (d) => {
      // worker 用 stderr 打加载日志；只在显式开启时透出，避免噪音
      if (runtimeConfigBool('transcribe.debug')) process.stderr.write(`[stt-worker] ${d.toString()}`);
    });
    child.on('error', () => this.onWorkerExit());
    child.on('close', () => this.onWorkerExit());
  }

  private onWorkerExit() {
    if (this.destroyed) return;
    this.worker = null;
    // 在途请求全部以明确错误结清，触发方（final 阶段）会 toast 给用户，不静默吞掉
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.resolve({ ok: false, text: '', error: '转写服务重启中，请再说一次', provider: 'faster-whisper' });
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
      text: String(resp?.text ?? '').trim(),
      error: String(resp?.error ?? ''),
      provider: 'faster-whisper',
    });
  }

  private async viaWorker(file: string, ext: string): Promise<TranscribeResult> {
    if (this.starting) {
      await this.starting;
      this.starting = null;
    }
    if (!this.worker || this.worker.killed) await this.spawnWorker();
    const w = this.worker;
    if (!w) return { ok: false, text: '', error: '转写服务未就绪', provider: 'faster-whisper' };

    const id = this.nextId++;
    const result = await new Promise<TranscribeResult>((resolvePromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolvePromise({ ok: false, text: '', error: '转写超时，请重试', provider: 'faster-whisper' });
      }, this.reqTimeoutMs);
      this.pending.set(id, { resolve: resolvePromise, timer });
      try {
        w.stdin.write(JSON.stringify({ id, file, model: runtimeConfigString('transcribe.model', 'small') }) + '\n');
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        resolvePromise({ ok: false, text: '', error: '转写服务写入失败', provider: 'faster-whisper' });
      }
    });
    void ext; // worker 侧由 ffmpeg 自动识别容器，无需扩展名参与
    return result;
  }

  /** 旧路径兜底：每次 spawn 一次性脚本（TRANSCRIBE_WORKER=0 时启用）。 */
  private async viaLegacy(file: string): Promise<TranscribeResult> {
    const out = await new Promise<string>((resolvePromise) => {
      const child = spawn(this.python, [this.legacyScript, '--file', file], {
        cwd: this.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      });
      let stdout = '';
      const timer = setTimeout(() => child.kill('SIGTERM'), this.reqTimeoutMs);
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', () => { /* 丢弃底层 warning */ });
      child.on('error', () => { clearTimeout(timer); resolvePromise(''); });
      child.on('close', () => { clearTimeout(timer); resolvePromise(stdout.trim() || ''); });
    });
    if (!out) return { ok: false, text: '', error: '转写进程无输出', provider: 'faster-whisper' };
    const json = JSON.parse(out) as TranscribeResult;
    return {
      ok: Boolean(json?.ok),
      text: String(json?.text ?? '').trim(),
      error: String(json?.error ?? ''),
      provider: 'faster-whisper',
    };
  }

  async transcribe(audioBase64: string, mime = 'audio/webm'): Promise<TranscribeResult> {
    const raw = String(audioBase64 ?? '');
    if (!raw) return { ok: false, text: '', error: '音频为空', provider: 'faster-whisper' };
    const buf = Buffer.from(raw, 'base64');
    if (!buf.length) return { ok: false, text: '', error: '音频解码失败', provider: 'faster-whisper' };
    if (buf.length > this.maxBytes) {
      return { ok: false, text: '', error: '音频过长，请分次输入', provider: 'faster-whisper' };
    }

    const dir = await mkdtemp(join(tmpdir(), 'md-stt-req-'));
    const ext = /ogg/.test(mime) ? 'ogg' : /mp4|m4a/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : 'webm';
    const file = join(dir, `audio.${ext}`);
    try {
      await writeFile(file, buf);
      return this.useWorker ? await this.viaWorker(file, ext) : await this.viaLegacy(file);
    } catch (e) {
      return { ok: false, text: '', error: `转写失败：${String(e)}`, provider: 'faster-whisper' };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
