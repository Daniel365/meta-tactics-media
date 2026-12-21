<script setup lang="ts">
/**
 * 统一 VChart 封装（@visactor/vchart，客户端渲染）。
 * - .client 组件 + onMounted 动态 import，SSR 不加载图表库；
 * - spec 变化走 updateSpec，不重建实例；卸载 release 清理；
 * - autoResize 跟随容器；spec 为 null 时显示空状态文案。
 * 主题色/字号由调用方用 ~/utils/chart-theme 令牌拼进 spec。
 */
const props = withDefaults(defineProps<{
  spec: Record<string, any> | null
  height?: number
  ariaLabel?: string
  emptyText?: string
}>(), { height: 248, ariaLabel: '', emptyText: '暂无数据' })

const el = ref<HTMLElement | null>(null)
let chart: any = null
let disposed = false

async function render() {
  if (!el.value || !props.spec) return
  let VChart: any
  try {
    ;({ default: VChart } = await import('@visactor/vchart'))
  } catch {
    if (el.value) el.value.textContent = '图表加载失败，请确认依赖已安装后刷新'
    return
  }
  if (disposed || !el.value) return
  try {
    if (!chart) {
      chart = new VChart(props.spec as any, { dom: el.value, autoResize: true })
      chart.renderSync()
    } else {
      chart.updateSpec(props.spec as any)
    }
  } catch (e) {
    console.error('[VChart] render failed', e)
    chart?.release()
    chart = null
    if (el.value) el.value.textContent = '图表渲染失败，请刷新重试'
  }
}

onMounted(render)
watch(() => props.spec, (spec) => {
  if (!spec) {
    chart?.release()
    chart = null
    return
  }
  void render()
})
onBeforeUnmount(() => {
  disposed = true
  chart?.release()
  chart = null
})
</script>

<template>
  <div
    v-if="spec" ref="el" class="vchart" role="img" :aria-label="ariaLabel"
    :style="{ height: `${height}px` }"
  />
  <p v-else class="vchart-empty" :style="{ minHeight: `${height}px` }">{{ emptyText }}</p>
</template>

<style scoped>
.vchart { width: 100%; }
.vchart-empty {
  display: grid; place-items: center; margin: 0;
  color: var(--text-tertiary); font-size: 13px;
}
</style>
