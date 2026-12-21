<script setup lang="ts">
/**
 * 统一 VChart 封装（@visactor/vchart，客户端渲染）。
 * - .client 组件 + onMounted 动态 import，SSR 不加载图表库；
 * - spec 变化走 updateSpec，不重建实例；卸载 release 清理；
 * - autoResize 跟随容器；spec 为 null 时显示空状态文案；
 * - chartClick 把 VChart 点击事件（含 datum）透出，供扇区/柱条下钻。
 */
const props = withDefaults(defineProps<{
  spec: Record<string, any> | null
  height?: number
  ariaLabel?: string
  emptyText?: string
}>(), { height: 200, ariaLabel: '', emptyText: '暂无数据' })

const emit = defineEmits<{ chartClick: [params: any] }>()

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
      chart.on('click', (params: any) => emit('chartClick', params))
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

/**
 * flush:'post' 保证 spec 从 null→非 null 时，v-if 创建的 <div ref=el> 已挂载，
 * 否则 render 首行 `!el.value` 提前 return、此后不再触发 → 图表永久空白。
 * onMounted 再用 nextTick 兜底一次首屏同步数据的场景。
 */
onMounted(async () => {
  await nextTick()
  await render()
})
watch(() => props.spec, (spec) => {
  if (!spec) {
    chart?.release()
    chart = null
    return
  }
  void render()
}, { flush: 'post' })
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
  color: var(--muted-foreground); font-size: 12px;
}
</style>
