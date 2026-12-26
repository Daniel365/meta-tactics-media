<template>
  <div :class="cn('flex flex-wrap gap-1.5', $attrs.class as string)" role="group">
    <button
      v-for="o in options"
      :key="o.key"
      type="button"
      :disabled="o.disabled"
      :aria-pressed="modelValue === o.key"
      :aria-busy="o.loading || undefined"
      :data-loading="o.loading || undefined"
      :title="o.loading ? `${o.label}生成中，可点击切换` : o.disabled ? (o.hint || '当前模型不支持') : undefined"
      :class="
        cn(
          'flex items-center rounded-full border px-3 py-1 text-[12.5px] transition-colors',
          o.disabled
            ? 'cursor-not-allowed border-border text-muted/50 line-through decoration-muted/40'
            : modelValue === o.key
              ? 'border-accent bg-selected font-semibold text-accent'
              : 'border-border text-muted hover:text-ink',
        )
      "
      @click="emit('update:modelValue', o.key)"
    >
      <Loader2 v-if="o.loading" class="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
      <RatioGlyph v-else-if="o.ratio" :ratio="o.ratio" :size="12" class="mr-1" />
      {{ o.label }}
    </button>
  </div>
</template>

<script setup lang="ts">
/**
 * 分段选择器：与 ChipGroup 共用胶囊外观（`rounded-full border px-3 py-1 text-[12.5px]` +
 * `border-accent bg-selected font-semibold text-accent`），但保留 `ratio` 图标位。
 * 早先是「轨道里浮一个白色药丸」的样式，和全站胶囊不一致，已统一。
 */
import { Loader2 } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import RatioGlyph from '~/components/ratio/RatioGlyph.vue';
defineOptions({ inheritAttrs: false });
defineProps<{ modelValue: string; options: { key: string; label: string; ratio?: string; disabled?: boolean; hint?: string; loading?: boolean }[] }>();
const emit = defineEmits<{ 'update:modelValue': [string] }>();
</script>
