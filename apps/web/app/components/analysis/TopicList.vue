<template>
  <div v-if="topics.length" class="grid gap-3 lg:grid-cols-3">
    <article
      v-for="topic in topics"
      :key="topic.topic_key"
      class="flex flex-col rounded-xl border border-border bg-background/60 p-4"
    >
      <div class="flex flex-wrap items-center gap-1.5">
        <Badge tone="accent">{{ topic.role_label || topic.form_label }}</Badge>
        <Badge tone="outline">{{ topic.form_label }}</Badge>
        <Badge v-if="topic.benchmark_multiple" tone="muted">对标 {{ topic.benchmark_multiple }} 倍</Badge>
        <Badge v-if="topic.monetization_label" tone="outline">意图：{{ topic.monetization_label }}</Badge>
        <Badge v-if="topic.joined_library" tone="success">已进素材库</Badge>
        <Badge v-if="topic.ignored" tone="outline">已忽略</Badge>
      </div>
      <h3 class="mt-2 text-[15px] font-semibold leading-snug">{{ topic.title }}</h3>
      <p class="mt-1 flex-1 text-[13px] leading-relaxed text-muted-foreground">{{ topic.why_fire || topic.reason }}</p>
      <p v-if="topic.cost_minutes" class="mt-2 text-[12px] text-muted-foreground">
        预计 {{ topic.cost_minutes }} 分钟 · 建议 {{ topic.publish_time }} 发
        <template v-if="topic.search_terms?.length">· 搜索词：{{ topic.search_terms.join('、') }}</template>
      </p>
      <div v-if="topic.evidence?.length" class="mt-2 border-t border-dashed border-border pt-2 text-[12px] text-muted-foreground">
        <p v-for="(e, i) in topic.evidence" :key="i">
          出处：{{ e.source_label }}《{{ e.title }}》
        </p>
      </div>
      <div class="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="primary" @click="emit('select', topic)">选这条</Button>
        <Button
          size="sm"
          :disabled="busy === topic.topic_key || topic.joined_library"
          @click="join(topic)"
        >
          {{ topic.joined_library ? '已在素材库' : busy === topic.topic_key ? '加入中…' : '加入素材库' }}
        </Button>
        <Button size="sm" variant="ghost" :disabled="busy === topic.topic_key" @click="emit('ignore', topic)">
          忽略
        </Button>
      </div>
    </article>
  </div>
  <p v-else class="text-[13px] text-muted-foreground">本轮没有足够依据的备选选题，不硬凑。</p>
</template>

<script setup lang="ts">
/** 今日简报备选卡：稳妥/蹭热点/长尾三分工，选为主推或一键进素材库，理由带出处。 */
defineProps<{ topics: any[] }>();
const emit = defineEmits<{ join: [any]; ignore: [any]; select: [any] }>();
const busy = ref('');
async function join(topic: any) {
  busy.value = topic.topic_key;
  try {
    await emit('join', topic);
  } finally {
    busy.value = '';
  }
}
</script>
