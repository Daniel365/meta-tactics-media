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
      v-if="showAction && canEnrich"
      size="sm"
      variant="ghost"
      class="h-6 shrink-0 px-1.5 text-[11px]"
      :disabled="loading"
      data-enrich-button
      @click.stop="emit('enrich')"
    >{{ loading ? '补采中…' : (content.enrichable ? '补采详情' : '重新补采') }}</Button>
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
  const base = missing.length ? `${level} · 缺${missing.join('、')}` : level;
  // 降级原因明示：取不到就说清为什么、自动补采已停，不假装能补齐
  const guide = props.content.form === 'rich_article' && props.content.completeness.missing.includes('body')
    ? ' · 不会稍后自动补齐，可在下方粘贴正文回填' : '';
  return (props.content.detail_reason ? `${base} · ${props.content.detail_reason}` : base) + guide;
});
// 所有平台来源信息不全都给手动重新补采入口（公众号/小红书/抖音/视频号/其余一致）：
// 自动补采的冷却/降级停手只管后台与点开自动路径，不挡用户显式点击（force）；
// 链接无效/原作失效时点了也由后端明示原因，不假装能补齐。
const canEnrich = computed(() => props.content.completeness.level !== 'full');
</script>
