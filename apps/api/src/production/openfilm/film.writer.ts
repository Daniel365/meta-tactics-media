/**
 * 写 OpenFilm 原生影片文件夹：film.html + shot-NN.html + 每镜 WebVTT。
 *
 * 严格遵守 openfilm/film skill（见 /tmp/of-spike/skill-film.md，spike 已验证）：
 *  - 页面只靠 window.film.frame(t) 画整帧，画面只依赖 t，不依赖顺序；
 *  - 页面用 duration 自报长度，声音是 film.html 的 <audio> clip（不在页面里）；
 *  - <section> = 轨道，画面轨在前、声音轨在后；clip 用 #t=in,out 与 at 定位；
 *  - 字幕额外写同名 .vtt，Studio 可单独编辑字幕轨（成片仍靠页面烧字，保证 mp4 有字）。
 *
 * 画面目标：不是"渐变文稿"的占位感，而是有节奏、有层次的短片——按镜头轮换配色，
 * 字幕逐行淡入、进度条推进、角标显示本次选中的成片技能（让"选了 skill"可见）。
 * 全部由 frame(t) 确定性计算，film look 同帧乱序校验可过。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Storyboard } from './spec.types';

/** 镜头配色（背景 from/to + 主题色），按序号轮换；深色底 + 高对比文字 */
const PALETTES: Array<{ from: string; to: string; accent: string }> = [
  { from: '#0b1020', to: '#16264a', accent: '#58e1ff' },
  { from: '#180b1f', to: '#3a1236', accent: '#ff75c8' },
  { from: '#0a1f1a', to: '#12463a', accent: '#5ff0b8' },
  { from: '#201503', to: '#4a2f08', accent: '#ffc857' },
  { from: '#0d0b24', to: '#251552', accent: '#a78bfa' },
];

function esc(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function srtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const rest = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(rest).padStart(3, '0')}`;
}

/** 单个镜头页：一个 shot 一个 page，可单独在 Studio 里 trim/reorder/replace */
function shotPage(opts: {
  shot: { id: string; index: number; text: string; duration: number };
  title: string;
  ratio: string;
  width: number;
  height: number;
  skills: string[];
}): string {
  const p = PALETTES[(opts.shot.index - 1) % PALETTES.length];
  const dur = Math.max(0.1, opts.shot.duration || 3);
  // 字幕按字数折行，避免长句溢出；文本用 JSON.stringify 注入脚本，天然转义 </script>
  const lines: string[] = [];
  const raw = String(opts.shot.text || '').trim();
  const perLine = opts.ratio === '16:9' ? 26 : 18;
  for (let i = 0; i < raw.length; i += perLine) lines.push(raw.slice(i, i + perLine));
  if (!lines.length) lines.push(' ');
  const textJson = JSON.stringify(lines);
  const titleJson = JSON.stringify(opts.title || '');
  const skillsJson = JSON.stringify((opts.skills || []).slice(0, 3));

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${opts.width}, height=${opts.height}">
<style>
  html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; }
  body { background: linear-gradient(135deg, ${p.from}, ${p.to}); color: #fff;
         font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; }
  #glow { position: absolute; width: 60vmin; height: 60vmin; right: -12vmin; top: -14vmin;
          border-radius: 50%; background: ${p.accent}; opacity: .10; filter: blur(2px); }
  #ring { position: absolute; width: 42vmin; height: 42vmin; left: -10vmin; bottom: -8vmin;
          border: 2px solid ${p.accent}; border-radius: 50%; opacity: .18; }
  #top { position: absolute; left: 6%; top: 7%; font-size: 2.1vmin; letter-spacing: .18em;
         color: ${p.accent}; opacity: .85; }
  #idx { position: absolute; right: 6%; top: 6%; font-size: 8vmin; font-weight: 800;
         color: ${p.accent}; opacity: .16; }
  #cap { position: absolute; left: 8%; right: 8%; top: 50%; transform: translateY(-50%);
         text-align: center; font-size: 5.6vmin; line-height: 1.42; font-weight: 700;
         text-shadow: 0 2px 18px rgba(0,0,0,.45); }
  #cap span { display: block; }
  #skills { position: absolute; left: 6%; bottom: 8%; font-size: 1.9vmin;
            color: rgba(255,255,255,.72); letter-spacing: .06em; }
  #bar { position: absolute; left: 0; bottom: 0; height: 1.1vmin; background: ${p.accent}; width: 0; }
</style>
</head>
<body>
  <div id="glow"></div><div id="ring"></div>
  <div id="top"></div><div id="idx">${String(opts.shot.index).padStart(2, '0')}</div>
  <div id="cap"></div><div id="skills"></div><div id="bar"></div>
<script>
  var LINES = ${textJson};
  var TITLE = ${titleJson};
  var SKILLS = ${skillsJson};
  var DUR = ${dur};
  var cap = document.getElementById('cap');
  cap.innerHTML = LINES.map(function (s) { return '<span>' + s + '</span>'; }).join('');
  document.getElementById('top').textContent = TITLE;
  document.getElementById('skills').textContent = SKILLS.length ? '技能 · ' + SKILLS.join(' / ') : '';
  var spans = cap.querySelectorAll('span');
  window.film = {
    duration: DUR,
    ready: Promise.resolve(),
    frame: function (t) {
      // 画面只依赖 t：进度、逐行淡入、光晕呼吸、进度条都由 t 直接算出
      var p = Math.max(0, Math.min(1, t / DUR));
      spans.forEach(function (el, i) {
        var start = (i / (spans.length + 1)) * 0.35;
        var a = Math.max(0, Math.min(1, (p - start) / 0.18));
        el.style.opacity = String(0.15 + 0.85 * a);
        el.style.transform = 'translateY(' + ((1 - a) * 8).toFixed(2) + 'px)';
      });
      var glow = document.getElementById('glow');
      glow.style.transform = 'scale(' + (1 + 0.06 * Math.sin(p * Math.PI * 2)).toFixed(3) + ')';
      document.getElementById('bar').style.width = (p * 100).toFixed(2) + '%';
    }
  };
</script>
</body>
</html>
`;
}

/** film.html：画面轨（iframe 各镜）+ 声音轨（audio 各镜） */
function filmHtml(storyboard: Storyboard, vo: Record<string, string>): string {
  let at = 0;
  const picture: string[] = [];
  const sound: string[] = [];
  storyboard.shots.forEach((shot) => {
    const dur = Math.max(0.1, shot.duration || 3);
    const id = `s${String(shot.index).padStart(2, '0')}`;
    picture.push(
      `    <iframe id="${id}" src="${shot.id}.html#t=0,${dur}" at="${at}" ` +
      `style="left: 0px; top: 0px; width: ${storyboard.width}px; height: ${storyboard.height}px"></iframe>`,
    );
    const audio = vo?.[shot.id];
    if (audio) {
      sound.push(`    <audio src="${audio}#t=0,${dur}" at="${at}" volume="1"></audio>`);
    }
    at += dur;
  });
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${storyboard.width}, height=${storyboard.height}">
<style>
  body { margin: 0; background: #000; }
  .card { object-fit: cover; }
</style>
</head>
<body>
<section>
${picture.join('\n')}
</section>
<section>
${sound.join('\n')}
</section>
</body>
</html>
`;
}

/** WebVTT：与配音同名的 .vtt，Studio 能把它作为可编辑字幕轨；成片字幕靠页面烧字 */
function vtt(text: string, duration: number): string {
  return `WEBVTT\n\n1\n${srtTime(0)} --> ${srtTime(Math.max(0.1, duration))}\n${String(text || '').trim()}\n`;
}

export interface WriteFilmResult {
  filmDir: string;
  filmHtml: string;
  shots: number;
  duration: number;
}

/**
 * 写整片工程。调用前 storyboard.shots[].duration 必须已由 asset.resolver 回填。
 * @param filmDir 影片文件夹绝对路径
 * @param vo shotId → 配音相对路径（assets/vo/shot-NN.wav）
 * @param skills 本次选中的成片技能 id（页面角标可见）
 */
export function writeFilm(
  filmDir: string,
  storyboard: Storyboard,
  vo: Record<string, string>,
  skills: string[] = [],
): WriteFilmResult {
  fs.mkdirSync(filmDir, { recursive: true });
  for (const shot of storyboard.shots) {
    fs.writeFileSync(
      path.join(filmDir, `${shot.id}.html`),
      shotPage({
        shot,
        title: storyboard.title,
        ratio: storyboard.ratio,
        width: storyboard.width,
        height: storyboard.height,
        skills,
      }),
      'utf8',
    );
    const vttPath = vo?.[shot.id]
      ? path.join(filmDir, vo[shot.id].replace(/\.wav$/i, '.vtt'))
      : path.join(filmDir, 'assets', 'vo', `${shot.id}.vtt`);
    fs.mkdirSync(path.dirname(vttPath), { recursive: true });
    fs.writeFileSync(vttPath, vtt(shot.text, shot.duration), 'utf8');
  }
  const main = path.join(filmDir, 'film.html');
  fs.writeFileSync(main, filmHtml(storyboard, vo), 'utf8');
  const duration = storyboard.shots.reduce((s, x) => s + Math.max(0.1, x.duration || 3), 0);
  return { filmDir, filmHtml: main, shots: storyboard.shots.length, duration: Number(duration.toFixed(3)) };
}
