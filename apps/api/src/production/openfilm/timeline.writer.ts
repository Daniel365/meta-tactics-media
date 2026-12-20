/**
 * 写 timeline.json —— 借鉴 ADu .motion 范式的纯文本编排层。
 *
 * 设计要点（docs/VIDEO_GENERATION_LEVERAGE_PLAN.md §5.3）：
 *  - 每帧只由时间 t 决定：clips[].at/in/out 全是确定数字，不依赖渲染顺序；
 *  - overrides 是稀疏差异表：AI/Copilot 只写「改了哪几行」，不重写整个工程；
 *  - 文本工程可进 git/diff：人工改一处音量，git diff 只有一行。
 *
 * applyOverrides() 在写 film.html 前调用，把人工改动 overlay 回 shots，
 * 这样「用户改过的镜头」在 agent 重跑时不会被覆盖。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Storyboard, TimelineClip, TimelineDoc } from './spec.types';

const FPS = 25;

/** 把 shots 转成 timeline 片段（duration 已由 TTS 探测回填） */
export function buildTimeline(storyboard: Storyboard): TimelineDoc {
  let cursor = 0;
  const clips: TimelineClip[] = storyboard.shots.map((shot) => {
    const clip: TimelineClip = {
      id: shot.id,
      src: `${shot.id}.html`,
      at: Number(cursor.toFixed(3)),
      in: 0,
      out: Number(Math.max(0.1, shot.duration || 3).toFixed(3)),
      volume: 1,
      text: shot.text,
    };
    cursor += clip.out - clip.in;
    return clip;
  });
  return {
    version: 1,
    generated_by: 'openfilm-renderer',
    fps: FPS,
    width: storyboard.width,
    height: storyboard.height,
    ratio: storyboard.ratio,
    duration: Number(cursor.toFixed(3)),
    clips,
    overrides: {},
  };
}

/** 读取已有 timeline.json，取回人工改动；文件不存在/损坏时返回空差异（不阻断渲染） */
export function readOverrides(timelinePath: string): Record<string, number | string | boolean> {
  try {
    if (!fs.existsSync(timelinePath)) return {};
    const doc = JSON.parse(fs.readFileSync(timelinePath, 'utf8')) as TimelineDoc;
    return doc && typeof doc.overrides === 'object' && doc.overrides ? doc.overrides : {};
  } catch {
    return {};
  }
}

/**
 * 把稀疏差异 overlay 回 storyboard，并原样返回全部 override（持久化到下轮）。
 *
 * 关键：override 必须跨重跑保留——用户改过的 text 这轮生效、下轮也要生效。
 * 所以这里对所有键都「overlay + 保留」，绝不消费掉；只有指向已删除镜头的键才丢弃
 * （否则会无限累积孤儿差异）。
 * 支持两类点路径：clip.<shotId>.text（画面文本）/ clip.<shotId>.volume（音量）。
 */
export function applyOverrides(
  storyboard: Storyboard,
  overrides: Record<string, number | string | boolean>,
): Record<string, number | string | boolean> {
  const kept: Record<string, number | string | boolean> = {};
  for (const [key, value] of Object.entries(overrides || {})) {
    const m = key.match(/^clip\.(shot-\d+)\.(text|volume)$/);
    if (!m) { kept[key] = value; continue; }
    const shot = storyboard.shots.find((s) => s.id === m[1]);
    if (!shot) {
      // 指向已不存在的镜头：丢弃孤儿差异，避免无限累积
      continue;
    }
    if (m[2] === 'text') shot.text = String(value);
    kept[key] = value;
  }
  return kept;
}

/** 写盘：2 空格缩进 + 末尾换行，保证 diff 稳定可读 */
export function writeTimeline(filmDir: string, doc: TimelineDoc): string {
  const file = path.join(filmDir, 'timeline.json');
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return file;
}
