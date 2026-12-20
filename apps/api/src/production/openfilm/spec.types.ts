/**
 * OpenFilm 路线契约类型。
 *
 * 两套协议共存于同一 film 文件夹：
 *  1. OpenFilm 原生协议（film.html + shot-NN.html + assets/）——给 CLI look/render 用，
 *     也是用户可在 Studio 里二次剪辑的可编辑中间态；
 *  2. 借鉴 ADu .motion 范式的 timeline.json——纯文本编排层，给 Copilot「只改几行」用，
 *     改动可 diff / 可撤销 / 可断点续导（见 docs/VIDEO_GENERATION_LEVERAGE_PLAN.md §5.3）。
 *
 * 这里只放数据形状，不放任何渲染逻辑。
 */

/** 一条镜头（拆镜结果）。一个 segment = 一个 shot。 */
export interface StoryboardShot {
  /** 稳定 id，形如 shot-01；也是 shot-NN.html 文件名 */
  id: string;
  /** 镜头序号，从 1 开始 */
  index: number;
  /** 该镜头的字幕/口播文本 */
  text: string;
  /** 该镜头时长（秒），由 TTS 探测后回填；未探测前为 0 */
  duration: number;
}

/** 拆镜结果 */
export interface Storyboard {
  title: string;
  ratio: '9:16' | '16:9';
  /** 目标分辨率，用于 film.html 画布尺寸 */
  width: number;
  height: number;
  shots: StoryboardShot[];
}

/** timeline.json 里的一条片段（ADu 范式：in/out/at 都由文本描述，frame(t) 确定性） */
export interface TimelineClip {
  id: string;
  /** 对应镜头页文件名，如 shot-01.html */
  src: string;
  /** 在时间线上的起点（秒） */
  at: number;
  /** 截取镜头页内时间区间的入点（秒），通常为 0 */
  in: number;
  /** 截取镜头页内时间区间的出点（秒）= shot.duration */
  out: number;
  /** 音量 0~1 */
  volume: number;
  /** 字幕文本（便于人工核对/搜索） */
  text: string;
}

/**
 * timeline.json 全文。
 *
 * overrides 的值采用「点路径 → 新值」的稀疏结构：只有人工/Copilot 改过的字段才出现，
 * 未改字段不落盘。这样重跑渲染时只 overlay 差异，agent 不会覆盖用户改动，
 * 且一次改动在 git diff 里只表现为一行（§3.3 overrides / §5.3 参数覆盖只记差异）。
 */
export interface TimelineDoc {
  version: 1;
  /** 生成来源，便于审计这条工程是谁写的 */
  generated_by: 'openfilm-renderer';
  fps: number;
  width: number;
  height: number;
  ratio: string;
  /** 所有片段排完后的总时长（秒） */
  duration: number;
  clips: TimelineClip[];
  /** 稀疏差异表，初始为空对象；键形如 "clip.shot-01.volume" */
  overrides: Record<string, number | string | boolean>;
}

/** renderer 编排入参 */
export interface OpenFilmRenderRequest {
  workspaceId: string;
  jobId: string;
  title: string;
  script: string;
  ratio: string;
  resolution: string;
  voice: string;
  /** 文本模型断好的句子；没有就用本地 split_script 等价逻辑 */
  segments?: string[];
  /** 成片技能（写进 timeline 的 provenance，渲染层不解释） */
  skills?: string[];
  /** <ws>/<jobId>/.work 目录，film/ 与中间产物都放这里 */
  workDir: string;
  /** 最终 mp4 输出绝对路径（与 legacy 契约一致） */
  output: string;
  /** srt 输出绝对路径（与 legacy 契约一致） */
  srt: string;
  /** 进度回传 0~100 */
  onProgress: (p: number) => void;
}

/** renderer 出参，写进 result.json（保持与 legacy 消费方兼容） */
export interface OpenFilmRenderResult {
  status: 'success' | 'failed';
  output: string;
  srt: string;
  /** 可编辑工程目录（film/），给前端「在编辑器中打开」入口 */
  film_dir: string;
  /** 文本编排层路径 */
  timeline: string;
  duration: number;
  shots: number;
  render_mode: 'openfilm';
  warnings: string[];
  error?: string;
}

/** 比例 → 目标画布像素（与 production_render.py 的 (1920,1080)/(1080,1920) 口径一致） */
export function ratioPixels(ratio: string): { width: number; height: number } {
  return ratio === '16:9' ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 };
}
