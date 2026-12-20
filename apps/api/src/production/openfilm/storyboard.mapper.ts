/**
 * 口播稿 → 拆镜 JSON。
 *
 * 拆镜策略刻意保守：一个 segment 一个镜头，不凭空改写文案、不猜测景别。
 * 上游文本模型断句（segmentByModel）的结果优先；没有就走与 production_render.py
 * split_script 等价的本地断句，保证 legacy/openfilm 两条路线的字幕一致。
 *
 * 未来要接 LLM 语义拆镜（scene/shot JSON）时，只需替换本文件的 buildStoryboard，
 * 下游 film.writer / timeline.writer 完全不动。
 */
import type { Storyboard, StoryboardShot } from './spec.types';
import { ratioPixels } from './spec.types';

/** 与 production_render.py split_script 对齐：按空行/换行，单段 >80 字折行，最多 30 段 */
export function splitScript(script: string): string[] {
  const raw = String(script ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim());
  const segs: string[] = [];
  let buf = '';
  for (const line of raw) {
    if (!line) {
      if (buf) { segs.push(buf); buf = ''; }
      continue;
    }
    if (buf && buf.length + line.length > 80) {
      segs.push(buf);
      buf = line;
    } else {
      buf = buf ? buf + line : line;
    }
  }
  if (buf) segs.push(buf);
  return segs.slice(0, 30).length ? segs.slice(0, 30) : ['（口播稿为空，已生成占位画面）'];
}

/** 稳定镜头 id：shot-01 / shot-02 …（>99 镜也不冲突） */
export function shotId(index: number): string {
  return `shot-${String(index + 1).padStart(2, '0')}`;
}

/**
 * OpenFilm 链路专用：按句末标点拆成独立镜头（可逐句 trim/reorder/replace）。
 * 空行/换行优先分段；段内再按 。！？；!?; 断句；过短句（<6 字）并入上一句，避免碎镜。
 * 这与 legacy split_script 的「按 80 字折行」不同，是方案 A「逐句可剪辑」的刻意增强。
 */
export function splitIntoSentences(script: string): string[] {
  const paras = splitScript(script);
  const out: string[] = [];
  for (const para of paras) {
    const parts = para.split(/(?<=[。！？；!?;])/).map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      if (out.length && part.length < 6) out[out.length - 1] += part;
      else out.push(part);
    }
  }
  return out.length ? out : ['（口播稿为空，已生成占位画面）'];
}

export function buildStoryboard(opts: {
  title: string;
  script: string;
  ratio: string;
  segments?: string[];
}): Storyboard {
  // 文本模型断句结果优先；否则 OpenFilm 用句子级拆镜（legacy python 仍用自己的 split_script）
  const raw = (opts.segments && opts.segments.length ? opts.segments : splitIntoSentences(opts.script))
    .map((s) => String(s).trim())
    .filter(Boolean);
  const { width, height } = ratioPixels(opts.ratio);
  const shots: StoryboardShot[] = raw.map((text, i) => ({
    id: shotId(i),
    index: i + 1,
    text,
    // duration 由 asset.resolver 探测 TTS 后回填
    duration: 0,
  }));
  return {
    title: String(opts.title || '未命名成片').trim(),
    ratio: opts.ratio === '16:9' ? '16:9' : '9:16',
    width,
    height,
    shots,
  };
}
