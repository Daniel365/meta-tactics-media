<template>
  <Dialog
    :model-value="modelValue"
    :title="step === 'catalog' ? '添加供应商' : template ? `添加 ${template.name}` : '自定义供应商'"
    :description="step === 'catalog' ? '选内置供应商填密钥即可快速添加，或自定义任意兼容端点。密钥只挂你的账号，加密存储。' : undefined"
    class="sm:max-w-3xl"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <!-- 内置供应商目录：分组网格 + 搜索（学 magpie 目录形态，只学不抄） -->
    <div v-if="step === 'catalog'" class="grid gap-4">
      <div class="flex flex-wrap items-center gap-2">
        <input
          v-model="search" class="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-3 outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          placeholder="查找供应商…"
        />
        <Button size="sm" variant="outline" @click="openCustom">＋ 自定义供应商</Button>
      </div>
      <p v-if="loading" class="py-8 text-center text-[13px] text-muted-foreground">正在加载内置供应商目录…</p>
      <template v-else>
        <p v-if="!templates.length" class="rounded-lg border border-border/70 bg-background/50 px-3 py-3 text-[12.5px] text-muted-foreground">
          内置目录暂时拉不到（网关未配置或不可达），仍可点「自定义供应商」手动添加。
        </p>
        <section v-for="g in groups" :key="g.key" class="grid gap-2">
          <h3 class="text-[13px] font-medium">{{ g.label }} <span class="text-[11.5px] font-normal text-muted-foreground">{{ g.hint }}</span></h3>
          <div class="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            <button
              v-for="t in g.items" :key="t.slug" type="button"
              class="flex items-center gap-2.5 rounded-[10px] border border-border bg-background/40 px-3 py-2.5 text-left transition-colors hover:border-primary/50 hover:bg-primary/5"
              @click="openTemplate(t)"
            >
              <ProviderIcon :provider-key="t.icon || t.slug" :provider-label="t.name" :size="30" />
              <span class="min-w-0 flex-1">
                <span class="flex items-center gap-1.5">
                  <span class="truncate text-[13px] font-medium">{{ t.name }}</span>
                  <span v-if="addedSlugs.has(t.slug)" class="shrink-0 rounded-full bg-success/15 px-1.5 py-0.5 text-[10.5px] text-success">已添加</span>
                </span>
                <span class="block truncate text-[11px] text-muted-foreground">{{ capabilityText(t) }}</span>
              </span>
            </button>
          </div>
        </section>
        <p v-if="templates.length && !groups.length" class="py-6 text-center text-[13px] text-muted-foreground">没有匹配的供应商，换个关键词或自定义添加。</p>
      </template>
    </div>

    <!-- 快速添加 / 自定义表单 -->
    <div v-else class="grid gap-3">
      <button type="button" class="justify-self-start text-[12.5px] text-muted-foreground hover:text-foreground" @click="step = 'catalog'">‹ 返回供应商目录</button>
      <MyModelInstanceForm
        :draft="draft" :busy="busy" is-new :template="template"
        @discover="discover" @detect="detect" @test="test"
        @cancel="emit('update:modelValue', false)" @save="save"
      />
    </div>
  </Dialog>
</template>

<script setup lang="ts">
import { notify } from '~/composables/useSession';

const props = defineProps<{ modelValue: boolean; addedSlugs?: Set<string> }>();
const emit = defineEmits<{ 'update:modelValue': [boolean]; saved: [] }>();
const addedSlugs = computed(() => props.addedSlugs ?? new Set<string>());

const api = useApi();
const step = ref<'catalog' | 'form'>('catalog');
const loading = ref(false);
const busy = ref(false);
const search = ref('');
const templates = ref<any[]>([]);
const template = ref<any | null>(null);

const emptyDraft = () => ({
  name: '', template_slug: 'custom', endpoint: '', api_key: '', secret_hint: '', icon: '',
  models: [] as any[], discovered: [] as any[],
  advanced: {
    timeout_ms: 60000, max_retries: 2, retry_backoff: 'exponential', fallback: 'none',
    protocol: 'openai_chat', context_window: 0, max_output: 0,
  },
});
const draft = reactive<any>(emptyDraft());

const CATEGORY_LABELS: Record<string, { label: string; hint: string }> = {
  vendor_api: { label: '供应商', hint: '模型厂商的 API，填密钥快速添加' },
  relay: { label: '中转聚合', hint: '一个密钥，多家模型' },
  subscription: { label: '订阅', hint: '登录态接入' },
  media: { label: '媒体生成', hint: '图像 / 视频 / 音频' },
};
const CAPABILITY_LABELS: Record<string, string> = {
  chat: '对话', image: '图像', video: '视频', tts: '语音合成', stt: '语音识别',
  embedding: '向量', rerank: '重排', decision: '决策',
};
const capabilityText = (t: any) =>
  (t.capabilities ?? []).map((c: string) => CAPABILITY_LABELS[c] ?? c).join(' · ') || '对话';

const groups = computed(() => {
  const q = search.value.trim().toLowerCase();
  const filtered = templates.value.filter((t) =>
    !q || t.name?.toLowerCase().includes(q) || t.slug?.toLowerCase().includes(q));
  const byCat = new Map<string, any[]>();
  for (const t of filtered) {
    const cat = t.category || 'vendor_api';
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat)!.push(t);
  }
  return [...byCat.entries()].map(([key, items]) => ({
    key,
    label: CATEGORY_LABELS[key]?.label ?? key,
    hint: CATEGORY_LABELS[key]?.hint ?? '',
    items,
  }));
});

async function loadTemplates() {
  loading.value = true;
  try {
    const data = await api.get<any>('/my/models/templates');
    templates.value = data.items ?? [];
  } catch {
    templates.value = [];
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return;
    step.value = 'catalog';
    search.value = '';
    template.value = null;
    Object.assign(draft, emptyDraft());
    loadTemplates();
  },
);

function openTemplate(t: any) {
  template.value = t;
  const ep = t.endpoints?.[0] ?? {};
  Object.assign(draft, emptyDraft(), {
    name: t.name,
    template_slug: t.slug,
    endpoint: ep.base_url ?? '',
    icon: t.icon || t.slug,
    models: (t.default_models ?? []).map((m: any) => ({
      model_id: m.model_id, label: m.display_name || m.model_id,
      kinds: [m.capability === 'chat' ? 'text' : m.capability || 'text'], enabled: true,
    })),
    advanced: { ...emptyDraft().advanced, protocol: ep.protocol || 'openai_chat' },
  });
  step.value = 'form';
}
function openCustom() {
  template.value = null;
  Object.assign(draft, emptyDraft());
  step.value = 'form';
}

function payload() {
  return {
    name: draft.name.trim(), template_slug: draft.template_slug, endpoint: draft.endpoint.trim(),
    icon: draft.icon, api_key: draft.api_key.trim(), models: draft.models, advanced: draft.advanced,
  };
}
async function discover() {
  busy.value = true;
  try {
    const res = await api.post<any>('/my/models/discover', {
      endpoint: draft.endpoint.trim(), template_slug: draft.template_slug,
      protocol: draft.advanced.protocol, api_key: draft.api_key.trim(),
    });
    if (res.error) { notify(`获取模型失败：${res.error}`); return; }
    draft.discovered = res.models ?? [];
    notify(draft.discovered.length ? `获取到 ${draft.discovered.length} 个模型，勾选后并入` : '该端点未返回模型目录，可手填模型 ID');
  } catch (e: any) { notify(e?.message ?? '获取失败'); } finally { busy.value = false; }
}
async function detect() {
  busy.value = true;
  try {
    const res = await api.post<any>('/my/models/detect-protocol', {
      endpoint: draft.endpoint.trim(), api_key: draft.api_key.trim(),
    });
    if (res.protocol) {
      draft.advanced.protocol = res.protocol;
      draft.discovered = res.models ?? draft.discovered;
      notify(`已识别协议，获取到 ${res.model_count} 个模型`);
    } else {
      notify(res.error ?? '未能识别协议，请手动选择');
    }
  } catch (e: any) { notify(e?.message ?? '检测失败'); } finally { busy.value = false; }
}
async function test() {
  busy.value = true;
  try {
    const res = await api.post<any>('/my/models/test', {
      endpoint: draft.endpoint.trim(), protocol: draft.advanced.protocol,
      api_key: draft.api_key.trim(), model_id: draft.models[0]?.model_id,
    });
    if (res.models?.length) draft.discovered = res.models;
    notify(res.detail ?? (res.ok ? '测试成功' : '测试失败'));
  } catch (e: any) { notify(e?.message ?? '测试失败'); } finally { busy.value = false; }
}
async function save() {
  busy.value = true;
  try {
    await api.post('/my/models/instances', payload());
    notify('供应商已添加');
    emit('update:modelValue', false);
    emit('saved');
  } catch (e: any) { notify(e?.message ?? '保存失败'); } finally { busy.value = false; }
}
</script>
