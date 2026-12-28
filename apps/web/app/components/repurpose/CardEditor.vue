<template>
  <!-- 图卡逐卡编辑：标题/文案/标签 + 逐卡 heading/text/prompt，增删排序，封面单独标识 -->
  <div class="grid gap-3" data-card-editor>
    <div v-if="refundCredits > 0 || failedCount > 0" class="rounded-[10px] border border-warning/50 bg-warning/10 px-3 py-2 text-[12px] leading-relaxed" role="alert">
      <template v-if="failedCount > 0">{{ failedCount }} 张出图失败，可只续跑剩余卡片。</template>
      <template v-if="refundCredits > 0">失败卡片已退回 +{{ refundCredits }} 积分。</template>
    </div>

    <Label label="标题">
      <Input v-model="payload.title" maxlength="120" placeholder="图卡笔记标题" @input="emit('change')" />
    </Label>
    <Label label="发布文案（与图分离）">
      <Textarea v-model="payload.caption" rows="3" maxlength="2000" placeholder="发布时配的文案" smart target-id="repurpose.caption" field-hint="发布文案" ai-mode="polish" @input="emit('change')" />
    </Label>
    <Label label="话题标签（空格或逗号分隔）">
      <Input :model-value="tagsText" placeholder="如：效率 工具 干货" @update:model-value="setTags" />
    </Label>

    <div class="grid gap-3 sm:grid-cols-2">
      <article
        v-for="(card, i) in cards"
        :key="card._key ?? i"
        :class="cn('grid content-start gap-2 rounded-[12px] border p-3', isCover(card, i) ? 'border-accent/60 bg-selected/30' : 'border-border')"
      >
        <header class="flex items-center gap-2">
          <Badge :tone="isCover(card, i) ? 'accent' : 'muted'">{{ isCover(card, i) ? '封面' : `第 ${i + 1} 张` }}</Badge>
          <Badge tone="muted">{{ statusLabel(card.status) }}</Badge>
          <Badge v-if="card.image_source === 'inherited'" tone="accent">原图继承</Badge>
          <span v-if="card.refund_credits" class="text-[11px] text-emerald-600">已退 +{{ card.refund_credits }}</span>
          <span class="ml-auto flex items-center gap-1">
            <Button size="sm" variant="outline" :disabled="i === 0" title="上移" @click="move(i, -1)"><ArrowUp class="h-3.5 w-3.5" /></Button>
            <Button size="sm" variant="outline" :disabled="i === cards.length - 1" title="下移" @click="move(i, 1)"><ArrowDown class="h-3.5 w-3.5" /></Button>
            <Button size="sm" variant="outline" :disabled="cards.length <= 1" title="删除此卡" @click="remove(i)"><Trash2 class="h-3.5 w-3.5" /></Button>
          </span>
        </header>
        <img v-if="card.image_url" :src="card.image_url" :alt="card.heading || `第 ${i + 1} 张图卡`" class="aspect-[3/4] w-full rounded-[10px] object-cover" />
        <Label :label="isCover(card, i) ? '封面大字（建议 ≤12 字）' : '卡上大字'">
          <Input v-model="card.heading" maxlength="60" placeholder="这一张的大字" @input="emit('change')" />
        </Label>
        <Label label="卡上正文">
          <Textarea v-model="card.text" rows="3" maxlength="600" placeholder="这一张的正文" @input="emit('change')" />
        </Label>
        <Label label="插画提示词">
          <Textarea v-model="card.prompt" rows="2" maxlength="1000" placeholder="出图/插画提示词（可改）" @input="emit('change')" />
        </Label>
        <p v-if="card.error" class="text-[11.5px] text-danger">{{ card.error }}</p>
      </article>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" @click="add"><Plus class="h-3.5 w-3.5" />加一张卡</Button>
      <span class="text-[11.5px] text-muted">共 {{ cards.length }} 张 · 未确认出图不扣出图费</span>
      <span class="ml-auto flex items-center gap-2">
        <template v-if="confirming">
          <span class="text-[12px]">确认出图：共 {{ cards.length }} 张 · {{ imageModelLabel || '本地排版渲染' }}</span>
          <Button size="sm" variant="primary" :disabled="rendering" @click="confirmRender">{{ rendering ? '出图中…' : '确认出图' }}</Button>
          <Button size="sm" variant="outline" @click="confirming = false">取消</Button>
        </template>
        <Button v-else size="sm" variant="primary" :disabled="rendering || !cards.length" data-render-cards @click="confirming = true">
          {{ rendering ? '出图中…' : '确认出图' }}
        </Button>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-vue-next';
import { cn } from '~/lib/utils';

const props = withDefaults(defineProps<{
  /** payload: { title, caption, tags, cards[] }，父页持有并实时同步预览 */
  payload: Record<string, any>;
  rendering?: boolean;
  refundCredits?: number;
  imageModelLabel?: string;
}>(), { rendering: false, refundCredits: 0, imageModelLabel: '' });

const emit = defineEmits<{ change: []; render: [] }>();
const confirming = ref(false);

const cards = computed<any[]>(() => {
  if (!Array.isArray(props.payload.cards)) props.payload.cards = [];
  return props.payload.cards;
});
const failedCount = computed(() => cards.value.filter((c) => c.status === 'failed').length);
const isCover = (card: any, i: number) => card.role === 'cover' || i === 0;
const statusLabel = (s: string) => ({ planned: '待出图', generating: '出图中', ready: '已出图', failed: '失败' } as Record<string, string>)[s] ?? '待出图';

const tagsText = computed(() => (Array.isArray(props.payload.tags) ? props.payload.tags.join(' ') : ''));
const setTags = (v: string) => {
  props.payload.tags = String(v ?? '').split(/[\s,，#]+/).map((t) => t.trim()).filter(Boolean);
  emit('change');
};

const reindex = () => cards.value.forEach((c, i) => { c.index = i; c.role = i === 0 ? 'cover' : 'card'; });
const add = () => {
  cards.value.push({ _key: `c-${Date.now()}`, index: cards.value.length, role: 'card', heading: '', text: '', prompt: '', status: 'planned' });
  reindex(); emit('change');
};
const remove = (i: number) => { cards.value.splice(i, 1); reindex(); emit('change'); };
const move = (i: number, dir: number) => {
  const j = i + dir;
  if (j < 0 || j >= cards.value.length) return;
  const [c] = cards.value.splice(i, 1);
  cards.value.splice(j, 0, c);
  reindex(); emit('change');
};
const confirmRender = () => { confirming.value = false; emit('render'); };
</script>
