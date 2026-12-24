<template>
  <div class="grid gap-3.5 text-[13px]">
    <!-- 模板快速添加：端点预置只读 + 获取密钥入口 -->
    <div v-if="template" class="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-background/50 px-3 py-2">
      <ProviderIcon :provider-key="template.icon || template.slug" :provider-label="template.name" :size="26" />
      <span class="min-w-0 flex-1">
        <span class="block truncate font-medium">{{ template.name }}</span>
        <span class="block truncate font-mono text-[11px] text-muted-foreground">{{ draft.endpoint }}</span>
      </span>
      <a v-if="template.get_key_url" :href="template.get_key_url" target="_blank" rel="noopener noreferrer" class="text-[12px] text-primary hover:underline">获取密钥 ↗</a>
      <a v-if="template.console_url" :href="template.console_url" target="_blank" rel="noopener noreferrer" class="text-[12px] text-muted-foreground hover:underline">控制台 ↗</a>
    </div>

    <label class="grid gap-1">名称
      <input v-model="draft.name" class="h-9 rounded-md border border-border bg-background px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-primary/40" placeholder="例如 My Relay" />
    </label>

    <template v-if="!template">
      <div class="grid gap-1">
        <span>Base URL</span>
        <div class="flex flex-wrap gap-1" role="tablist" aria-label="协议">
          <button
            v-for="p in PROTOCOLS" :key="p.value" type="button"
            class="rounded-md px-2.5 py-1.5 text-[12px] transition-colors"
            :class="draft.advanced.protocol === p.value ? 'bg-primary/10 font-medium text-primary ring-1 ring-primary/40' : 'bg-secondary text-muted-foreground hover:text-foreground'"
            @click="draft.advanced.protocol = p.value"
          >{{ p.label }}</button>
        </div>
        <input v-model="draft.endpoint" class="h-9 rounded-md border border-border bg-background px-2.5 font-mono text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-primary/40" placeholder="https://…/v1" />
        <div class="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" :disabled="busy || !draft.endpoint.trim() || !draft.api_key.trim()" @click="$emit('detect')">检测协议</Button>
          <span class="text-[11.5px] text-muted-foreground">填地址和密钥后可自动识别协议；识别不准可手动切换</span>
        </div>
      </div>
    </template>

    <label class="grid gap-1">API 密钥
      <span class="flex gap-2">
        <input
          v-model="draft.api_key" :type="showKey ? 'text' : 'password'" autocomplete="off"
          class="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          :placeholder="draft.secret_hint ? `••••••••${draft.secret_hint}（留空不改）` : '粘贴 API 密钥，只写不读'"
        />
        <Button size="sm" variant="outline" type="button" @click="showKey = !showKey">{{ showKey ? '隐藏' : '显示' }}</Button>
      </span>
    </label>

    <div v-if="!template" class="grid gap-1.5">
      <span>图标</span>
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button" title="首字头像"
          class="grid size-9 place-items-center rounded-lg border text-[13px] font-semibold"
          :class="!draft.icon ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:bg-secondary'"
          @click="draft.icon = ''"
        >{{ (draft.name || '?').slice(0, 1) }}</button>
        <button
          v-for="k in ICON_KEYS" :key="k" type="button" :title="k"
          class="grid size-9 place-items-center rounded-lg border"
          :class="draft.icon === k ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary'"
          @click="draft.icon = k"
        ><ProviderIcon :provider-key="k" :size="24" /></button>
      </div>
    </div>

    <div class="grid gap-1.5">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-medium">模型</span>
        <span class="text-[11.5px] text-muted-foreground">已选 {{ draft.models.length }} 个</span>
        <span class="flex-1" />
        <Button size="sm" variant="outline" :disabled="busy" @click="$emit('discover')">获取模型</Button>
        <Button size="sm" variant="outline" :disabled="busy || !draft.models.length" @click="$emit('test')">测试模型</Button>
      </div>
      <div class="flex gap-2">
        <input
          v-model="modelIdsText" class="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 font-mono text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          placeholder="模型 ID，逗号分隔 · 例如 gpt-5.5, claude-sonnet-5"
          @keydown.enter.prevent="addModelIds"
        />
        <Button size="sm" variant="outline" type="button" @click="addModelIds">添加</Button>
      </div>
      <div v-if="draft.discovered?.length" class="grid max-h-44 gap-1 overflow-y-auto overscroll-contain rounded-lg border border-border/70 bg-background/50 p-2">
        <p class="text-[11.5px] text-muted-foreground">勾选并入（已存在的不会重复加）</p>
        <label v-for="d in draft.discovered" :key="d.modelId" class="flex items-center gap-2 py-0.5">
          <input type="checkbox" :checked="hasModel(d.modelId)" @change="toggleDiscovered(d, ($event.target as HTMLInputElement).checked)" />
          <span class="truncate font-mono text-[12px]">{{ d.modelId }}</span>
          <span v-if="d.label && d.label !== d.modelId" class="truncate text-[11.5px] text-muted-foreground">{{ d.label }}</span>
        </label>
      </div>
      <p v-if="!draft.models.length" class="py-1 text-center text-[12px] text-muted-foreground">暂无模型：获取模型勾选，或填模型 ID 添加。</p>
      <div v-for="(m, i) in draft.models" :key="i" class="flex flex-wrap items-center gap-2">
        <input v-model="m.model_id" class="h-8 min-w-40 flex-1 rounded-md border border-border bg-background px-2 font-mono text-[12px] outline-none" placeholder="model_id" />
        <input v-model="m.label" class="h-8 min-w-32 flex-1 rounded-md border border-border bg-background px-2 outline-none" placeholder="显示名" />
        <label class="flex items-center gap-1 text-[12px] text-muted-foreground"><input v-model="m.enabled" type="checkbox" />展示</label>
        <Button size="sm" variant="ghost" @click="draft.models.splice(i, 1)">删除</Button>
      </div>
    </div>

    <details class="rounded-lg border border-border/70 bg-background/40 px-3 py-2" :open="!!template">
      <summary class="cursor-pointer text-[12.5px] font-medium">高级设置</summary>
      <div class="mt-2 grid gap-3">
        <label v-if="template" class="grid gap-1">API 地址（模板预置，可改）
          <input v-model="draft.endpoint" class="h-9 rounded-md border border-border bg-background px-2.5 font-mono text-[12px] outline-none" />
        </label>
        <div class="grid gap-1.5">
          <span>上下文窗口</span>
          <div class="flex flex-wrap items-center gap-1.5">
            <input v-model.number="draft.advanced.context_window" type="number" min="0" class="h-8 w-36 rounded-md border border-border bg-background px-2 outline-none" placeholder="如 128000，0=默认" />
            <button v-for="c in CONTEXT_CHIPS" :key="c.value" type="button" class="rounded-full border border-border px-2.5 py-1 text-[11.5px] text-muted-foreground hover:bg-secondary" @click="draft.advanced.context_window = c.value">{{ c.label }}</button>
          </div>
        </div>
        <div class="grid gap-1.5">
          <span>最大输出</span>
          <div class="flex flex-wrap items-center gap-1.5">
            <input v-model.number="draft.advanced.max_output" type="number" min="0" class="h-8 w-36 rounded-md border border-border bg-background px-2 outline-none" placeholder="如 32000，0=默认" />
            <button v-for="c in OUTPUT_CHIPS" :key="c.value" type="button" class="rounded-full border border-border px-2.5 py-1 text-[11.5px] text-muted-foreground hover:bg-secondary" @click="draft.advanced.max_output = c.value">{{ c.label }}</button>
          </div>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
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
      </div>
    </details>

    <div class="flex justify-end gap-2">
      <Button size="sm" variant="outline" :disabled="busy" @click="$emit('cancel')">取消</Button>
      <Button size="sm" :disabled="busy || !draft.name.trim() || (isNew && !draft.api_key.trim())" @click="$emit('save')">{{ busy ? '保存中…' : isNew ? '添加' : '保存' }}</Button>
    </div>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ draft: any; busy?: boolean; isNew?: boolean; template?: any | null }>();
defineEmits<{ discover: []; detect: []; test: []; cancel: []; save: [] }>();
const draft = props.draft;
const showKey = ref(false);
const modelIdsText = ref('');

const PROTOCOLS = [
  { value: 'openai_chat', label: 'OpenAI 兼容' },
  { value: 'openai_responses', label: 'OpenAI Responses' },
  { value: 'anthropic', label: 'Anthropic 兼容' },
  { value: 'gemini', label: 'Gemini 兼容' },
  { value: 'volcengine', label: '火山方舟' },
];
const ICON_KEYS = ['openai', 'anthropic', 'google-gemini', 'deepseek', 'siliconflow', 'openrouter', 'volcengine-ark', 'jimeng', 'meta', 'kimi', 'zai', 'minimax', 'xiaomi-mimo', 'qwen'];
const CONTEXT_CHIPS = [
  { label: '128K', value: 128000 }, { label: '200K', value: 200000 }, { label: '256K', value: 256000 },
  { label: '400K', value: 400000 }, { label: '512K', value: 512000 }, { label: '1M', value: 1000000 },
];
const OUTPUT_CHIPS = [
  { label: '8K', value: 8000 }, { label: '16K', value: 16000 }, { label: '32K', value: 32000 },
  { label: '64K', value: 64000 }, { label: '128K', value: 128000 },
];

const hasModel = (id: string) => draft.models.some((m: any) => m.model_id === id);
function toggleDiscovered(d: any, checked: boolean) {
  if (checked && !hasModel(d.modelId)) {
    draft.models.push({
      model_id: d.modelId, label: d.label || d.modelId, kinds: ['text'], enabled: true,
      contextWindow: d.contextWindow, maxTokens: d.maxTokens,
    });
  }
  if (!checked) draft.models = draft.models.filter((m: any) => m.model_id !== d.modelId);
}
function addModelIds() {
  for (const raw of modelIdsText.value.split(/[,，\n]/)) {
    const id = raw.trim();
    if (id && !hasModel(id)) draft.models.push({ model_id: id, label: id, kinds: ['text'], enabled: true });
  }
  modelIdsText.value = '';
}
</script>
