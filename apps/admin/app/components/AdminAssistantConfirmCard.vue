<template>
  <div class="rounded-xl border border-amber-500/50 bg-background p-3 shadow-sm" data-admin-assistant-confirm role="alertdialog" :aria-label="title" aria-modal="false">
    <div class="flex items-start gap-2.5">
      <div class="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-500">
        <ShieldAlert class="h-3.5 w-3.5" aria-hidden="true" />
      </div>
      <div class="grid min-w-0 flex-1 gap-0.5">
        <strong class="text-[13px] leading-snug">{{ title }}</strong>
        <span v-if="description" class="text-[12px] leading-relaxed text-muted-foreground">{{ description }}</span>
      </div>
    </div>

    <dl v-if="rows.length" class="mt-2.5 grid gap-1 rounded-lg bg-secondary/50 px-3 py-2">
      <div v-for="r in rows" :key="r.label" class="flex items-baseline justify-between gap-3 text-[12px]">
        <dt class="text-muted-foreground">{{ r.label }}</dt>
        <dd class="min-w-0 truncate text-right tabular-nums">{{ r.value }}</dd>
      </div>
    </dl>

    <label v-if="showBudget" class="mt-2.5 flex items-center justify-between gap-3 text-[12px]">
      <span class="text-muted-foreground">批准预算上限（积分，超限暂停）</span>
      <Input
        v-model="budget"
        type="number"
        min="0"
        inputmode="numeric"
        :disabled="busy"
        class="h-8 w-28 text-right tabular-nums"
        aria-label="批准预算上限（积分）"
      />
    </label>

    <div class="mt-2.5 flex justify-end gap-2">
      <Button size="sm" variant="outline" :disabled="busy" @click="emit('decide', false)">{{ rejectLabel }}</Button>
      <Button size="sm" :disabled="busy" @click="approve">{{ busy ? '处理中…' : approveLabel }}</Button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ShieldAlert } from 'lucide-vue-next'

/** 管理助手统一确认卡：整单预算 / 退分 dry-run / 通用确认共用同一形态 */
const props = withDefaults(defineProps<{
  title: string
  description?: string
  rows?: Array<{ label: string; value: string }>
  approveLabel?: string
  rejectLabel?: string
  busy?: boolean
  /** 整单预算卡：展示可编辑预算上限，批准时回传 */
  budgetCredits?: number | null
}>(), {
  description: '', rows: () => [], approveLabel: '确认执行', rejectLabel: '取消',
  busy: false, budgetCredits: null,
})
const emit = defineEmits<{ (e: 'decide', approved: boolean, budgetCredits?: number): void }>()

const showBudget = computed(() => props.budgetCredits !== null && props.budgetCredits !== undefined)
const budget = ref(props.budgetCredits != null ? String(props.budgetCredits) : '')
watch(() => props.budgetCredits, (v) => { if (v != null) budget.value = String(v) })

function approve() {
  if (showBudget.value) emit('decide', true, Math.max(0, Math.floor(Number(budget.value) || 0)))
  else emit('decide', true)
}
</script>
