<template>
  <div class="grid gap-3 text-[13px]">
    <div class="grid gap-3 sm:grid-cols-2">
      <label class="grid gap-1">名称
        <input v-model="draft.name" class="h-9 rounded-md border border-border bg-background px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-primary/40" placeholder="如 OpenAI / 我的中转站" />
      </label>
      <label class="grid gap-1">模板
        <select v-model="draft.template_slug" class="h-9 rounded-md border border-border bg-background px-2.5 outline-none" @change="applyTemplate">
          <option value="openai">OpenAI</option>
          <option value="anthropic">Anthropic</option>
          <option value="custom">自定义（OpenAI 兼容）</option>
        </select>
      </label>
      <label class="grid gap-1 sm:col-span-2">API 密钥
        <input v-model="draft.api_key" type="password" autocomplete="off" class="h-9 rounded-md border border-border bg-background px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-primary/40" :placeholder="draft.secret_hint ? `••••••••${draft.secret_hint}（留空不改）` : '只写不读'" />
      </label>
    </div>

    <div class="grid gap-1.5">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-medium">模型列表</span>
        <span class="text-[11.5px] text-muted-foreground">{{ draft.models.length }} 个</span>
        <span class="flex-1" />
        <Button size="sm" variant="outline" :disabled="busy" @click="$emit('discover')">获取可用模型</Button>
        <Button size="sm" variant="outline" @click="addModel">＋ 添加模型</Button>
      </div>
      <div v-if="draft.discovered?.length" class="grid gap-1 rounded-lg border border-border/70 bg-background/50 p-2">
        <p class="text-[11.5px] text-muted-foreground">勾选并入（已存在的不会重复加）</p>
        <label v-for="d in draft.discovered" :key="d.modelId" class="flex items-center gap-2 py-0.5">
          <input type="checkbox" :checked="hasModel(d.modelId)" @change="toggleDiscovered(d, ($event.target as HTMLInputElement).checked)" />
          <span class="truncate font-mono text-[12px]">{{ d.modelId }}</span>
        </label>
      </div>
      <p v-if="!draft.models.length" class="py-2 text-center text-[12px] text-muted-foreground">暂无模型：获取可用模型勾选，或手填添加。</p>
      <div v-for="(m, i) in draft.models" :key="i" class="flex flex-wrap items-center gap-2">
        <input v-model="m.model_id" class="h-8 min-w-40 flex-1 rounded-md border border-border bg-background px-2 font-mono text-[12px] outline-none" placeholder="model_id" />
        <input v-model="m.label" class="h-8 min-w-32 flex-1 rounded-md border border-border bg-background px-2 outline-none" placeholder="显示名" />
        <label class="flex items-center gap-1 text-[12px] text-muted-foreground"><input v-model="m.enabled" type="checkbox" />展示</label>
        <Button size="sm" variant="ghost" @click="draft.models.splice(i, 1)">删除</Button>
      </div>
    </div>

    <details class="rounded-lg border border-border/70 bg-background/40 px-3 py-2">
      <summary class="cursor-pointer text-[12.5px] font-medium">高级设置</summary>
      <div class="mt-2 grid gap-3 sm:grid-cols-2">
        <label class="grid gap-1 sm:col-span-2">API 地址
          <input v-model="draft.endpoint" class="h-9 rounded-md border border-border bg-background px-2.5 font-mono text-[12px] outline-none" placeholder="https://api.openai.com/v1" />
        </label>
        <label class="grid gap-1">超时（秒）
          <input :value="Math.round((draft.advanced.timeout_ms ?? 60000) / 1000)" type="number" min="5" max="300" class="h-9 rounded-md border border-border bg-background px-2.5 outline-none" @input="draft.advanced.timeout_ms = Number(($event.target as HTMLInputElement).value || 60) * 1000" />
        </label>
        <label class="grid gap-1">最大重试
          <input v-model.number="draft.advanced.max_retries" type="number" min="0" max="5" class="h-9 rounded-md border border-border bg-background px-2.5 outline-none" />
        </label>
        <label class="grid gap-1">重试间隔
          <select v-model="draft.advanced.retry_backoff" class="h-9 rounded-md border border-border bg-background px-2.5 outline-none">
            <option value="exponential">指数</option>
            <option value="fixed">固定</option>
          </select>
        </label>
        <label class="grid gap-1">失败降级
          <select v-model="draft.advanced.fallback" class="h-9 rounded-md border border-border bg-background px-2.5 outline-none">
            <option value="none">不降级</option>
            <option value="builtin">回落平台模型</option>
          </select>
        </label>
      </div>
    </details>

    <div class="flex justify-end gap-2">
      <Button size="sm" variant="outline" :disabled="busy" @click="$emit('cancel')">取消</Button>
      <Button size="sm" :disabled="busy || !draft.name.trim()" @click="$emit('save')">{{ busy ? '保存中…' : '保存' }}</Button>
    </div>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ draft: any; busy?: boolean; isNew?: boolean }>();
defineEmits<{ discover: []; cancel: []; save: [] }>();
const draft = props.draft;

function applyTemplate() {
  if (draft.template_slug === 'openai') draft.endpoint = 'https://api.openai.com/v1';
  if (draft.template_slug === 'anthropic') draft.endpoint = 'https://api.anthropic.com/v1';
}
const hasModel = (id: string) => draft.models.some((m: any) => m.model_id === id);
function toggleDiscovered(d: any, checked: boolean) {
  if (checked && !hasModel(d.modelId)) {
    draft.models.push({ model_id: d.modelId, label: d.label || d.modelId, kinds: ['text'], enabled: true });
  }
  if (!checked) draft.models = draft.models.filter((m: any) => m.model_id !== d.modelId);
}
function addModel() {
  draft.models.push({ model_id: '', label: '', kinds: ['text'], enabled: true });
}
</script>
