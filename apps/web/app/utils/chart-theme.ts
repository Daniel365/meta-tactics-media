/**
 * VChart 主题（web / 元弈梦媒）：颜色只引用 main.css 设计令牌。
 * VChart 走 canvas，不认 oklch / color-mix / var()，这里把 CSS 变量
 * 经 1px canvas 采样解析成 rgb 字符串；SSR 或解析失败时用近似 fallback。
 */

const FALLBACK: Record<string, string> = {
  '--primary': '#7048e8',
  '--primary-foreground': '#faf9f7',
  '--muted-foreground': '#7a7270',
  '--border': '#e4e1dc',
  '--card': '#ffffff',
  '--foreground': '#292524',
}

let sampler: CanvasRenderingContext2D | null | undefined

/** 把设计令牌变量解析为 canvas 可用的 rgb 颜色；alpha<1 时返回 rgba */
export function tokenColor(varName: string, alpha = 1): string {
  const fallback = FALLBACK[varName] ?? '#7048e8'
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

/**
 * 六色系列色板：首个跟随主题主色（--primary），其余为固定语义色，
 * 与 SectorCharts 原手写 SVG 的 PALETTE 保持一致，深浅色都能看清。
 */
export const SERIES_COLORS: string[] = [
  tokenColor('--primary'),
  '#e8590c',
  '#7048e8',
  '#0c8599',
  '#c2255c',
  '#2f9e44',
]

/** 系列色板（每次调用重解析主色）：所有多系列图统一从这里取色，不再各页硬编码 */
export function seriesColors(): string[] {
  return [tokenColor('--primary'), '#e8590c', '#7048e8', '#0c8599', '#c2255c', '#2f9e44']
}

/** 每次渲染重新解析主题主色，保证切换深浅/项目主题后颜色跟着变 */
export const chartColors = {
  primary: () => tokenColor('--primary'),
  axisText: () => tokenColor('--muted-foreground'),
  grid: () => tokenColor('--border', 0.6),
  surface: () => tokenColor('--card'),
  foreground: () => tokenColor('--foreground'),
}

/** 笛卡尔轴通用样式：细网格、无轴线噪音 */
export function chartAxes(extra: Record<string, any>[] = []): Record<string, any>[] {
  const label = { style: { fontSize: 11, fill: chartColors.axisText() } }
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

/** tooltip 通用样式（跟随浅/深主题，深色面板 + 白字） */
export const chartTooltip = {
  visible: true,
  style: {
    panel: { backgroundColor: 'rgba(41,37,36,0.94)', border: { color: 'transparent' } },
    titleLabel: { fontSize: 12, fill: 'rgba(255,255,255,0.72)' },
    keyLabel: { fontSize: 12, fill: 'rgba(255,255,255,0.88)' },
    valueLabel: { fontSize: 12, fill: '#ffffff' },
  },
}

/** 图例通用样式（默认隐藏，页面自有图例/列表时不重复） */
export function chartLegend(visible = false): Record<string, any> {
  return {
    visible,
    orient: 'top',
    position: 'end',
    item: { label: { style: { fontSize: 11, fill: chartColors.axisText() } } },
  }
}
