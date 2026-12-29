<template>
  <!-- 主题涨跌表（七点 P0-7）：抽屉小表与 insights 全量共用；只报条数差，不用百分比 -->
  <div class="overflow-x-auto rounded-xl border border-border">
    <table class="w-full min-w-[560px] border-collapse text-[12.5px]">
      <thead>
        <tr class="border-b border-border bg-secondary/40 text-left text-[11px] text-muted-foreground">
          <th class="px-3 py-2 font-medium">主题（你的采集关键词）</th>
          <th v-for="p in platforms" :key="p.platform" class="px-3 py-2 font-medium">{{ p.label }} 上期 → 本期</th>
          <th class="px-3 py-2 font-medium">一句建议</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="t in rows" :key="t.keyword" class="border-b border-border/60 last:border-0">
          <td class="px-3 py-2">
            <button type="button" class="font-semibold hover:underline" @click="emit('drill', { keyword: t.keyword })">{{ t.keyword }}</button>
            <span class="ml-1.5 text-[11px]" :class="t.diff > 0 ? 'text-primary' : t.diff < 0 ? 'text-muted-foreground' : 'text-muted-foreground'">
              {{ t.diff > 0 ? `↑ +${t.diff}` : t.diff < 0 ? `↓ ${t.diff}` : '— 持平' }}
            </span>
            <span v-if="!t.sufficient" class="ml-1.5 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">样本少</span>
            <span v-if="t.low_fans_current" class="ml-1.5 text-[11px] text-muted-foreground">低粉爆款 {{ t.low_fans_current }}</span>
          </td>
          <td v-for="p in platforms" :key="p.platform" class="px-3 py-2 tabular-nums">
            <button type="button" class="hover:underline" @click="emit('drill', { keyword: t.keyword, platforms: [p.platform] })">
              {{ cell(t, p.platform)?.previous ?? 0 }} → <b>{{ cell(t, p.platform)?.current ?? 0 }}</b>
            </button>
          </td>
          <td class="px-3 py-2 leading-relaxed text-muted-foreground">{{ t.advice }}</td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="platforms.length + 2" class="px-3 py-4 text-center text-muted-foreground">
            还没有主题数据，先配采集关键词并采一批。
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
const props = withDefaults(defineProps<{
  themes: any[];
  platforms: { platform: string; label: string }[];
  limit?: number;
}>(), { limit: 0 });
const emit = defineEmits<{ (e: 'drill', payload: any): void }>();
const rows = computed(() => (props.limit > 0 ? props.themes.slice(0, props.limit) : props.themes));
const cell = (t: any, platform: string) => (t.by_platform ?? []).find((x: any) => x.platform === platform);
</script>
