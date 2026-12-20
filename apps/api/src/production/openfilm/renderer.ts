/**
 * OpenFilm renderer —— 编排「口播稿 → 可编辑 film 工程 → MP4 + SRT + timeline.json」。
 *
 * 与 legacy（production_render.py 烧死 MP4）的核心差别：
 *  1. 产出 film/ 文件夹（film.html + shot-NN.html + assets/vo/*.wav + 同名 .vtt），
 *     用户可在 OpenFilm Studio 里 trim/reorder/替换每个镜头——这就是「更完美、可剪辑」的作品；
 *  2. timeline.json 是纯文本编排层，Copilot/人工改动可 diff、可撤销、重跑不覆盖；
 *  3. 失败时抛错交给 service 降级 legacy，用户无感。
 *
 * CLI 契约来自 spike 实测（/tmp/of-spike，openfilm 0.5.8）：
 *  - 必须先 `OPENFILM_NO_BROWSER=1 npx -y openfilm@latest open <folder>`（cwd = filmDir 的父目录）
 *  - `npx -y openfilm@latest film look --json '{}'` 同帧乱序确定性校验（失败记 warning 不阻断）
 *  - `npx -y openfilm@latest film render --fps 25 --out <mp4>` 出片（cwd = filmDir）
 *  - stderr 里 `surface delivery failed, retrying...` 是 CLI 自愈降级，不算失败。
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildStoryboard } from './storyboard.mapper';
import { fillVo } from './asset.resolver';
import { writeFilm } from './film.writer';
import { buildTimeline, readOverrides, applyOverrides, writeTimeline } from './timeline.writer';
import type { OpenFilmRenderRequest, OpenFilmRenderResult } from './spec.types';

const NPX = process.env.OPENFILM_BIN || 'npx';
const PKG = process.env.OPENFILM_PKG || 'openfilm@latest';
const CLI_ARGS = ['-y', PKG];

interface CliResult { code: number; out: string; err: string }

/** 异步跑 CLI：spawnSync 会卡住整个 API 事件循环，进度也刷不出去，必须用 spawn + Promise */
function runCli(args: string[], cwd: string, timeoutMs: number): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = spawn(NPX, [...CLI_ARGS, ...args], {
      cwd,
      env: { ...process.env, OPENFILM_NO_BROWSER: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill('SIGTERM');
      resolve({ code: -1, out, err: err + '\n[renderer] CLI 超时' });
    }, timeoutMs);
    child.stdout.on('data', (c) => { out += c.toString(); });
    child.stderr.on('data', (c) => { err += c.toString(); });
    child.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code: -1, out, err: err + e.message });
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code: code ?? -1, out, err });
    });
  });
}

/** 判断 CLI 是否可用（npx 拉包失败 / 未装 Node 时快速失败，让 service 降级 legacy） */
export async function probeOpenFilm(): Promise<{ ok: boolean; reason: string }> {
  const r = await runCli(['--version'], process.cwd(), 120_000);
  if (r.code !== 0) return { ok: false, reason: `openfilm 不可用: ${r.err.trim().slice(-300)}` };
  const m = r.out.match(/(\d+\.\d+\.\d+)/);
  return { ok: true, reason: m ? m[1] : r.out.trim().slice(0, 40) };
}

export async function renderWithOpenFilm(req: OpenFilmRenderRequest): Promise<OpenFilmRenderResult> {
  const warnings: string[] = [];
  const filmDir = path.join(req.workDir, 'film');
  fs.mkdirSync(filmDir, { recursive: true });

  // 1) 拆镜（文本模型断句结果优先；没有就本地 split_script 等价逻辑）
  const storyboard = buildStoryboard({
    title: req.title,
    script: req.script,
    ratio: req.ratio,
    segments: req.segments,
  });
  req.onProgress(10);

  // 2) 每镜配音 + 时长回填 + SRT（与 legacy tts/probe/write_srt 等价）
  const assets = fillVo(storyboard, {
    voice: req.voice,
    filmDir,
    workDir: req.workDir,
    srtPath: req.srt,
  });
  if (assets.degraded) warnings.push('部分镜头 TTS 不可用，已用静音顶替（画面与时长不受影响）');
  req.onProgress(35);

  // 3) 读回人工改动 → overlay 到 storyboard → 写新 timeline（稀疏差异保留）
  const overrides = readOverrides(path.join(filmDir, 'timeline.json'));
  const remaining = applyOverrides(storyboard, overrides);
  const timelineDoc = buildTimeline(storyboard);
  timelineDoc.overrides = remaining;
  const timelinePath = writeTimeline(filmDir, timelineDoc);

  // 4) 写 OpenFilm 原生工程（film.html + shot-NN.html + .vtt），技能角标可见
  const film = writeFilm(filmDir, storyboard, assets.vo, req.skills || []);
  req.onProgress(45);

  // 5) openfilm 三连：open 注册 → look 确定性校验 → render 出片
  const open = await runCli(['open', '.'], filmDir, 120_000);
  if (open.code !== 0) {
    throw new Error(`openfilm open 失败: ${open.err.trim().slice(-500)}`);
  }
  req.onProgress(55);

  const look = await runCli(['film', 'look', '--json', '{}'], filmDir, 300_000);
  if (look.code !== 0) {
    // look 是校验不是产出：失败只记 warning，render 仍继续
    warnings.push(`openfilm look 校验未通过: ${(look.err || look.out).trim().slice(-300)}`);
  }
  req.onProgress(70);

  fs.mkdirSync(path.dirname(req.output), { recursive: true });
  const render = await runCli(
    ['film', 'render', '--fps', '25', '--out', req.output],
    filmDir,
    600_000,
  );
  // surface delivery failed 是 CLI 自愈降级，不算失败
  if (render.code !== 0 || !fs.existsSync(req.output)) {
    throw new Error(
      `openfilm render 失败 (code=${render.code}): ${(render.err || render.out).trim().slice(-800)}`,
    );
  }
  if (/surface delivery failed/i.test(render.err)) {
    warnings.push('openfilm 渲染触发 surface delivery 降级，已用普通浏览器捕获出片');
  }
  req.onProgress(95);

  return {
    status: 'success',
    output: req.output,
    srt: req.srt,
    film_dir: filmDir,
    timeline: timelinePath,
    duration: film.duration,
    shots: film.shots,
    render_mode: 'openfilm',
    warnings,
  };
}
