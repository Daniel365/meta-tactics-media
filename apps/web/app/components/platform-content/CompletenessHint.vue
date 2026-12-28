<template>
  <!-- 完整度提示：summary/stub 明示缺什么 + 补采动作（loading 改原按钮，不额外加按钮） -->
  <div
    v-if="content.completeness.level !== 'full'"
    class="flex flex-wrap items-center gap-1.5 rounded-[8px] bg-secondary/60 px-2 py-1.5 text-[11px] leading-tight text-muted-foreground"
    data-completeness-hint
  >
    <Info class="h-3.5 w-3.5 shrink-0 text-amber-600" />
    <span class="min-w-0 flex-1">{{ hintText }}</span>
    <Button
      v-if="content.enrichable && showAction"
      size="sm"
      variant="ghost"
      class="h-6 shrink-0 px-1.5 text-[11px]"
      :disabled="loading"
      data-enrich-button
      @click.stop="emit('enrich')"
    >{{ loading ? '补采中…' : '补采详情' }}</Button>
  </div>
</template>

<script setup lang="ts">
import { Info } from 'lucide-vue-next';
import { MISSING_LABEL, type PlatformContent } from './types';

const props = withDefaults(defineProps<{
  content: PlatformContent;
  loading?: boolean;
  showAction?: boolean;
}>(), { loading: false, showAction: true });
const emit = defineEmits<{ enrich: [] }>();

const hintText = computed(() => {
  const missing = props.content.completeness.missing.map((m) => MISSING_LABEL[m] ?? m);
  const level = props.content.completeness.level === 'stub' ? '只有线索' : '摘要级';
  return missing.length ? `${level} · 缺${missing.join('、')}` : level;
});
</script>
