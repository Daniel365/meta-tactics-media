/**
 * 素材层：为每镜生成 TTS 配音（assets/vo/shot-NN.wav）+ 探测时长 + 写 SRT。
 *
 * 与 production_render.py 的 tts()/probe_duration()/write_srt() 等价，只是产出物
 * 落进 OpenFilm 影片文件夹的 assets/vo/ 下，供 film.html 时间线引用。
 * 复用 macOS say + afconvert；全失败时用静音 wav 顶上，保证渲染不空手而归。
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Storyboard } from './spec.types';

function run(cmd: string[], timeoutMs: number) {
  return spawnSync(cmd[0], cmd.slice(1), {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
}

/** 探测 wav 时长（秒）；失败返回 null */
export function probeDuration(wav: string, ffmpeg = 'ffmpeg'): number | null {
  const r = run([ffmpeg, '-hide_banner', '-i', wav], 30_000);
  const text = `${r.stderr || ''}${r.stdout || ''}`;
  const m = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** macOS say → aiff → afconvert wav；失败降级 Tingting → 系统默认 → 静音 */
function ttsOne(voice: string, text: string, wav: string, workdir: string, ffmpeg: string): boolean {
  const aiff = path.join(workdir, path.basename(wav).replace(/\.wav$/, '.aiff'));
  const attempts: string[] = [];
  if (voice) attempts.push(voice);
  if (!attempts.includes('Tingting')) attempts.push('Tingting');
  attempts.push(''); // 系统默认

  for (const v of attempts) {
    try { if (fs.existsSync(aiff)) fs.unlinkSync(aiff); } catch { /* ignore */ }
    const cmd = ['say', ...(v ? ['-v', v] : []), '-o', aiff, text];
    const r = run(cmd, 90_000);
    if (r.status === 0 && fs.existsSync(aiff) && fs.statSync(aiff).size > 800) {
      const c = run(['afconvert', '-f', 'WAVE', '-d', 'LEI16@22050', '-c', '1', aiff, wav], 60_000);
      if (c.status === 0 && fs.existsSync(wav) && fs.statSync(wav).size > 100) return true;
    }
  }
  // 全失败：3 秒静音，保证总装可完成
  run([
    ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'anullsrc=r=22050:cl=mono', '-t', '3', '-c:a', 'pcm_s16le', wav,
  ], 60_000);
  return false;
}

function srtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const rest = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rest).padStart(3, '0')}`;
}

export interface AssetResult {
  /** 每镜配音相对 film 目录的路径（assets/vo/shot-NN.wav） */
  vo: Record<string, string>;
  /** 是否出现过 TTS 降级（静音顶替） */
  degraded: boolean;
  /** 总时长（秒） */
  duration: number;
  srt: string;
}

/**
 * 为 storyboard 的每镜生成配音并回填 duration。
 * @param filmDir 影片文件夹绝对路径（film/）
 * @param workDir 任务工作目录（放 aiff 中间文件）
 */
export function fillVo(
  storyboard: Storyboard,
  opts: { voice: string; filmDir: string; workDir: string; srtPath: string; ffmpeg?: string },
): AssetResult {
  const ffmpeg = opts.ffmpeg || 'ffmpeg';
  const voDir = path.join(opts.filmDir, 'assets', 'vo');
  fs.mkdirSync(voDir, { recursive: true });
  const vo: Record<string, string> = {};
  let degraded = false;
  let cursor = 0;
  const srtLines: string[] = [];

  storyboard.shots.forEach((shot, i) => {
    const rel = path.join('assets', 'vo', `${shot.id}.wav`).replace(/\\/g, '/');
    const abs = path.join(voDir, `${shot.id}.wav`);
    const ok = ttsOne(opts.voice, shot.text, abs, opts.workDir, ffmpeg);
    if (!ok) degraded = true;
    const dur = probeDuration(abs, ffmpeg) ?? 3;
    shot.duration = Number(dur.toFixed(3));
    vo[shot.id] = rel;
    const start = cursor;
    const end = cursor + shot.duration;
    srtLines.push(`${i + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${shot.text}\n`);
    cursor = end;
  });

  fs.writeFileSync(opts.srtPath, srtLines.join('\n'), 'utf8');
  return {
    vo,
    degraded,
    duration: Number(cursor.toFixed(3)),
    srt: opts.srtPath,
  };
}
