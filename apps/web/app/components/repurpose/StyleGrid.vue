<template>
  <!-- 视觉风格网格：8 套内置风格，缩略图 CSS 渐变 + 示例字，点卡即选（无选用按钮） -->
  <div class="grid grid-cols-4 gap-2 max-[560px]:grid-cols-2" data-style-grid>
    <button
      v-for="s in STYLES"
      :key="s.key"
      type="button"
      :title="`${s.label} · ${s.hint}`"
      :class="cn(
        'group relative overflow-hidden rounded-[12px] border text-left transition-all',
        modelValue === s.key ? 'border-accent ring-2 ring-accent/30' : 'border-border hover:border-accent/50',
      )"
      @click="emit('update:modelValue', s.key)"
    >
      <span class="relative block aspect-[3/4] w-full" :style="{ background: s.gradient }">
        <span class="absolute left-2 top-2 rounded-full px-1.5 py-0.5 text-[9px] font-semibold" :style="{ background: s.chip, color: s.ink }">{{ s.tag }}</span>
        <span class="absolute inset-x-2 top-[34%] whitespace-pre-line text-[15px] font-black leading-snug" :style="{ color: s.ink, fontFamily: s.font }">{{ s.sample }}</span>
        <span class="absolute bottom-2 left-2 right-2 truncate text-[9.5px] opacity-80" :style="{ color: s.ink }">{{ s.hint }}</span>
        <span
          v-if="modelValue === s.key"
          class="absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full bg-accent text-white"
        ><Check class="h-3 w-3" /></span>
      </span>
      <span :class="cn('block truncate px-2 py-1.5 text-[12px]', modelValue === s.key ? 'font-semibold text-accent' : 'text-muted')">{{ s.label }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { Check } from 'lucide-vue-next';
import { cn } from '~/lib/utils';

defineProps<{ modelValue: string }>();
const emit = defineEmits<{ 'update:modelValue': [string] }>();

/** 风格 token：key 与后端 style 字段一致；同一套风格驱动图卡渲染与富文本主题 */
const STYLES = [
  { key: 'minimal_hand', label: '极简手绘', tag: '手绘', sample: '把日子\n画下来', hint: '线条 · 留白 · 治愈', gradient: 'linear-gradient(160deg,#fdf8ee,#f3e9d2)', ink: '#4a3f2a', chip: '#ffffffcc', font: '"Comic Sans MS","PingFang SC",sans-serif' },
  { key: 'fresh_nature', label: '清新自然', tag: '自然', sample: '山野\n有清风', hint: '绿意 · 通透 · 呼吸感', gradient: 'linear-gradient(160deg,#e8f6ec,#bfe6cc)', ink: '#1e5c3a', chip: '#ffffffcc', font: '"PingFang SC",sans-serif' },
  { key: 'warm_story', label: '温暖叙事', tag: '叙事', sample: '那年\n慢慢讲', hint: '暖光 · 故事 · 亲近', gradient: 'linear-gradient(160deg,#fdeeda,#f6cfa5)', ink: '#7a4420', chip: '#ffffffb3', font: '"Songti SC",serif' },
  { key: 'bold_type', label: '醒目大字', tag: '大字', sample: '别再\n瞎忙了', hint: '大字报 · 强对比', gradient: 'linear-gradient(160deg,#111827,#1f2937)', ink: '#facc15', chip: '#facc15', font: '"PingFang SC",sans-serif' },
  { key: 'minimal_space', label: '极简留白', tag: '留白', sample: '少\n即是多', hint: '克制 · 高级 · 空气感', gradient: 'linear-gradient(160deg,#ffffff,#eef0f2)', ink: '#111827', chip: '#1118270d', font: '"PingFang SC",sans-serif' },
  { key: 'cute_illustration', label: '可爱插画', tag: '插画', sample: '今天也要\n开心呀', hint: '软萌 · 糖果色', gradient: 'linear-gradient(160deg,#ffe4f1,#ffd3e8 55%,#c7e9ff)', ink: '#9d2c63', chip: '#ffffffcc', font: '"PingFang SC",sans-serif' },
  { key: 'retro_paper', label: '复古纸感', tag: '复古', sample: '旧时光\n新故事', hint: '纸纹 · 怀旧 · 杂志', gradient: 'linear-gradient(160deg,#efe3cb,#dcc39a)', ink: '#5b4020', chip: '#fff8e7cc', font: '"Songti SC",serif' },
  { key: 'pop_color', label: '波普撞色', tag: '波普', sample: '就要\n够炸', hint: '撞色 · 年轻 · 吸睛', gradient: 'linear-gradient(135deg,#ff4d6d 0 45%,#ffd60a 45% 75%,#4361ee 75%)', ink: '#ffffff', chip: '#00000033', font: '"PingFang SC",sans-serif' },
];
</script>
