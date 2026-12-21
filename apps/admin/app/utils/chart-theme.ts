/**
 * VChart 主题：颜色只引用 main.css 设计令牌。
 * VChart（canvas）不认 oklch / color-mix / var()，这里把 CSS 变量
 * 经 1px canvas 采样解析成 rgb 字符串；SSR 或解析失败时用近似 fallback。
 * 字号对齐全局 14px 体系：轴/图例/tooltip 12–13px。
 */

const FALLBACK: Record<string, string> = {
  '--brand': '#96521f',
  '--brand-strong': '#7c4520',
  '--status-success': '#2e7d52',
  '--status-warn': '#b07d1e',
  '--status-danger': '#c03a2b',
  '--status-maintenance': '#5b6b82',
  '--text-primary': '#292420',
  '--text-secondary': '#5c554d',
  '--text-tertiary': '#6f675c',
  '--border-subtle': '#e3d9c8',
  '--border': '#d8cbb6',
  '--surface': '#ffffff',
}

let sampler: CanvasRenderingContext2D | null | undefined

/** 把设计令牌变量解析为 canvas 可用的 rgb 颜色；alpha<1 时返回 rgba */
export function tokenColor(varName: string, alpha = 1): string {
  const fallback = FALLBACK[varName] ?? '#6f675c'
  if (typeof document === 'undefined') return withAlpha(fallback, alpha)
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim()
    if (!raw) return withAlpha(fallback, alpha)
    if (sampler === undefined) {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      sampler = canvas.getContext('2d', { willReadFrequently: true })
    }
    if (!sampler) return withAlpha(fallback, alpha)
    sampler.clearRect(0, 0, 1, 1)
    sampler.fillStyle = raw
    sampler.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = sampler.getImageData(0, 0, 1, 1).data
    // 令牌带透明度时 canvas 返回预乘值，先反预乘还原色相，再按目标 alpha 输出
    const k = a > 0 && a < 255 ? 255 / a : 1
    const rr = Math.min(255, Math.round(r * k)), gg = Math.min(255, Math.round(g * k)), bb = Math.min(255, Math.round(b * k))
    return alpha >= 1 ? `rgb(${rr},${gg},${bb})` : `rgba(${rr},${gg},${bb},${alpha})`
  } catch {
    return withAlpha(fallback, alpha)
  }
}

function withAlpha(hex: string, alpha: number): string {
  if (alpha >= 1) return hex
  const n = Number.parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`
}

/** 语义色快捷取色（与 main.css 状态色语义一致，不许挪用） */
export const chartColors = {
  brand: () => tokenColor('--brand'),
  success: () => tokenColor('--status-success'),
  warn: () => tokenColor('--status-warn'),
  danger: () => tokenColor('--status-danger'),
  maintenance: () => tokenColor('--status-maintenance'),
  neutralBar: () => tokenColor('--text-tertiary', 0.42),
  neutralBarStrong: () => tokenColor('--text-tertiary', 0.55),
  axisText: () => tokenColor('--text-tertiary'),
  grid: () => tokenColor('--border-subtle', 0.55),
  surface: () => tokenColor('--surface'),
}

/** 笛卡尔轴通用样式：12px 轴字、细网格、无轴线噪音 */
export function chartAxes(extra: Record<string, any>[] = []): Record<string, any>[] {
  const label = { style: { fontSize: 12, fill: chartColors.axisText() } }
  return [
    {
      orient: 'left', type: 'linear',
      label, grid: { visible: true, style: { stroke: chartColors.grid(), lineWidth: 1 } },
      domainLine: { visible: false }, tick: { visible: false },
    },
    ...extra,
    {
      orient: 'bottom', type: 'band',
      label, grid: { visible: false },
      domainLine: { style: { stroke: chartColors.grid() } }, tick: { visible: false },
    },
  ]
}

/** tooltip 通用样式（13px 正文、12px 标题） */
export const chartTooltip = {
  visible: true,
  style: {
    panel: { backgroundColor: 'rgba(43,34,26,0.94)', border: { color: 'transparent' } },
    titleLabel: { fontSize: 12, fill: 'rgba(255,255,255,0.72)' },
    keyLabel: { fontSize: 13, fill: 'rgba(255,255,255,0.88)' },
    valueLabel: { fontSize: 13, fill: '#ffffff' },
  },
}

/** 图例通用样式（默认隐藏，页面自有图例/列表时不重复） */
export function chartLegend(visible = false): Record<string, any> {
  return {
    visible,
    orient: 'top',
    position: 'end',
    item: { label: { style: { fontSize: 12, fill: chartColors.axisText() } } },
  }
}
