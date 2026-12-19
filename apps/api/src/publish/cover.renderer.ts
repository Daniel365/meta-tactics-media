import { createHash } from 'node:crypto';
import {
  FONT_FAMILY, cardSize, esc, fitBlock, renderSvgPng, textWidth,
} from './xhs-cards.renderer';

/**
 * 发布用封面渲染器：成片（VideoData.cover）与长文（ArticleData.cover）。
 *
 * 两处共用：
 *   - 04 封面页（CoverService）：按用户选的比例渲染封面，落盘 data/publish/<ws>/cover_<hash>.png 并记入 content_threads.cover；
 *   - 发布（PublishService）：成片优先沿用 04 页同标题/同文稿且同比例的封面；没有则按「标题 + 正文首句」自动渲染一张，
 *     保证每个视频/文章任务都有可上传的封面：
 *       · video：深色底 + 大字压边（适合口播/短视频封面），比例跟随成片比例（9:16、21:9…）
 *       · article：浅色纸张 + 强调色块（编辑感，适合长文），选了公众号走 2.35:1 头图比例，否则 16:9
 */

export const COVER_RENDER_VERSION = 1;

export type CoverVariant = 'dark' | 'paper';

export interface CoverRenderInput {
  title: string;
  subtitle?: string;
  ratio?: string;
  variant?: CoverVariant;
}

const DARK = {
  bgFrom: '#0c1424',
  bgTo: '#1c2c48',
  accent: '#ff6b3d',
  title: '#ffffff',
  sub: '#ffffff',
};

const PAPER = {
  bg: '#f8f3e9',
  accent: '#c4532d',
  title: '#1d2530',
  sub: '#5c6676',
};

function darkSvg({ title, subtitle, width: W, height: H }: { title: string; subtitle: string; width: number; height: number }): string {
  const S = Math.min(W, H);
  const u = S / 1080;
  const mx = Math.round(88 * u);
  const bottom = H - Math.round(98 * u);
  const maxW = W - mx * 2;

  const head = fitBlock(title || '封面', {
    maxWidth: maxW, maxHeight: H * 0.6, maxSize: S * 0.158, minSize: S * 0.072, lineHeight: 1.17, bold: true, maxLines: 4,
  });
  const sub = subtitle ? fitBlock(subtitle, {
    maxWidth: maxW, maxHeight: S * 0.24, maxSize: S * 0.046, minSize: S * 0.028, lineHeight: 1.55, bold: false, maxLines: 2,
  }) : null;

  const barH = Math.round(14 * u);
  const barW = Math.round(132 * u);
  const gapBar = Math.round(46 * u);
  const gapSub = sub ? Math.round(36 * u) : 0;
  const headH = head.lines.length * head.lineH;
  const subH = sub ? sub.lines.length * sub.lineH : 0;
  const totalH = barH + gapBar + headH + (sub ? gapSub + subH : 0);
  const startY = Math.max(Math.round(150 * u), bottom - totalH);

  const baseOf = (size: number) => Math.round(size * 0.88);
  const texts: string[] = [];
  const titleTop = startY + barH + gapBar;
  head.lines.forEach((line, i) => {
    texts.push(
      `<text x="${mx}" y="${titleTop + i * head.lineH + baseOf(head.size)}" font-family="${FONT_FAMILY}" font-size="${head.size}" font-weight="700" fill="${DARK.title}">${esc(line)}</text>`,
    );
  });
  if (sub) {
    const subTop = titleTop + headH + gapSub;
    sub.lines.forEach((line, i) => {
      texts.push(
        `<text x="${mx}" y="${subTop + i * sub.lineH + baseOf(sub.size)}" font-family="${FONT_FAMILY}" font-size="${sub.size}" fill="${DARK.sub}" fill-opacity="0.72">${esc(line)}</text>`,
      );
    });
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${DARK.bgFrom}"/>
      <stop offset="1" stop-color="${DARK.bgTo}"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <circle cx="${Math.round(W * 0.86)}" cy="${Math.round(H * 0.17)}" r="${Math.round(S * 0.3)}" fill="none" stroke="${DARK.accent}" stroke-opacity="0.34" stroke-width="${Math.max(2, Math.round(4 * u))}"/>
  <circle cx="${Math.round(W * 0.93)}" cy="${Math.round(H * 0.86)}" r="${Math.round(S * 0.27)}" fill="${DARK.accent}" fill-opacity="0.14"/>
  <circle cx="${Math.round(W * 0.1)}" cy="${Math.round(H * 0.08)}" r="${Math.round(S * 0.075)}" fill="${DARK.accent}" fill-opacity="0.5"/>
  <rect x="${mx}" y="${startY}" width="${barW}" height="${barH}" rx="${barH / 2}" fill="${DARK.accent}"/>
  ${texts.join('\n  ')}
</svg>`;
}

function paperSvg({ title, subtitle, width: W, height: H }: { title: string; subtitle: string; width: number; height: number }): string {
  const S = Math.min(W, H);
  const u = S / 1080;
  const mx = Math.round(88 * u);
  const maxW = W - mx * 2;
  const wide = W > H * 1.4;

  const head = fitBlock(title || '封面', {
    maxWidth: maxW, maxHeight: H * 0.58, maxSize: S * (wide ? 0.14 : 0.165), minSize: S * 0.07, lineHeight: 1.22, bold: true, maxLines: 4,
  });
  const sub = subtitle ? fitBlock(subtitle, {
    maxWidth: maxW, maxHeight: S * 0.3, maxSize: S * 0.045, minSize: S * 0.028, lineHeight: 1.62, bold: false, maxLines: 2,
  }) : null;

  const barH = Math.round(12 * u);
  const barW = Math.round(116 * u);
  const gapBar = Math.round(42 * u);
  const gapSub = sub ? Math.round(40 * u) : 0;
  const headH = head.lines.length * head.lineH;
  const subH = sub ? sub.lines.length * sub.lineH : 0;
  const totalH = barH + gapBar + headH + (sub ? gapSub + subH : 0);
  const startY = Math.round((H - totalH) / 2);

  const baseOf = (size: number) => Math.round(size * 0.88);
  const texts: string[] = [];
  const titleTop = startY + barH + gapBar;
  head.lines.forEach((line, i) => {
    texts.push(
      `<text x="${mx}" y="${titleTop + i * head.lineH + baseOf(head.size)}" font-family="${FONT_FAMILY}" font-size="${head.size}" font-weight="700" fill="${PAPER.title}">${esc(line)}</text>`,
    );
  });
  if (sub) {
    const subTop = titleTop + headH + gapSub;
    sub.lines.forEach((line, i) => {
      texts.push(
        `<text x="${mx}" y="${subTop + i * sub.lineH + baseOf(sub.size)}" font-family="${FONT_FAMILY}" font-size="${sub.size}" fill="${PAPER.sub}">${esc(line)}</text>`,
      );
    });
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${PAPER.bg}"/>
  <circle cx="${W - Math.round(30 * u)}" cy="${Math.round(30 * u)}" r="${Math.round(S * 0.32)}" fill="${PAPER.accent}" fill-opacity="0.08"/>
  <circle cx="${Math.round(20 * u)}" cy="${H - Math.round(10 * u)}" r="${Math.round(S * 0.22)}" fill="none" stroke="${PAPER.accent}" stroke-opacity="0.24" stroke-width="${Math.max(2, Math.round(4 * u))}"/>
  <rect x="${W - mx - Math.round(74 * u)}" y="${Math.round(92 * u)}" width="${Math.round(74 * u)}" height="${Math.round(10 * u)}" rx="${Math.round(5 * u)}" fill="${PAPER.accent}" fill-opacity="0.85"/>
  <rect x="${mx}" y="${startY}" width="${barW}" height="${barH}" rx="${barH / 2}" fill="${PAPER.accent}"/>
  ${texts.join('\n  ')}
</svg>`;
}

export interface RenderedCover {
  width: number;
  height: number;
  png: Buffer;
}

export function renderCoverPng(input: CoverRenderInput): RenderedCover {
  const ratio = input.ratio || '16:9';
  const { width, height } = cardSize(ratio);
  const title = String(input.title ?? '').replace(/\s+/g, ' ').trim();
  const subtitle = String(input.subtitle ?? '').replace(/\s+/g, ' ').trim();
  const variant: CoverVariant = input.variant === 'paper' ? 'paper' : 'dark';
  const svg = variant === 'paper'
    ? paperSvg({ title, subtitle, width, height })
    : darkSvg({ title, subtitle, width, height });
  return { width, height, png: renderSvgPng(svg) };
}

/** 封面缓存指纹：同标题+副标题+比例+风格+版式版本 → 复用已落盘 PNG */
export function coverHash(input: CoverRenderInput): string {
  const payload = {
    v: COVER_RENDER_VERSION,
    variant: input.variant === 'paper' ? 'paper' : 'dark',
    ratio: String(input.ratio || '16:9'),
    title: String(input.title ?? '').replace(/\s+/g, ' ').trim(),
    subtitle: String(input.subtitle ?? '').replace(/\s+/g, ' ').trim(),
  };
  return createHash('sha1').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

/** 封面副标题：正文纯文本首段，截到 max 字（放不下时渲染器会再缩字号/截断） */
export function coverSubtitle(plainText: string, max = 54, title = ''): string {
  let t = String(plainText ?? '').replace(/\s+/g, ' ').trim();
  const tt = String(title ?? '').replace(/\s+/g, ' ').trim();
  // 正文常以「# 标题」开头，副标题不要重复主标题
  if (tt && t.startsWith(tt)) t = t.slice(tt.length).replace(/^[\s:：\-—|｜·,，。.!！?？]+/, '');
  if (!t) return '';
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** 估算封面文字是否放得下（调试/测试用，保留导出便于单测） */
export const coverTextFits = (text: string, size: number, maxWidth: number, bold = false) => textWidth(text, size, bold) <= maxWidth;
