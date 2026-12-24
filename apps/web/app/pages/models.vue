<template>
  <div class="page-stack">
    <PageHeader
      eyebrow="我的资产"
      title="我的模型"
      description="供应商卡归你本人：自带 Key（BYOK）与本地桥接只挂你的账号，平台供给只读。停用可逆，断开/删除整组级联。"
    >
      <template #actions>
        <Button size="sm" @click="openCreate">＋ 添加供应商</Button>
      </template>
    </PageHeader>

    <div v-if="error" class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-[13px] text-destructive">
      {{ error }}<button class="ml-2 underline" @click="load">重试</button>
    </div>
    <SkeletonRows v-else-if="loading" :count="3" />

    <template v-else>
      <!-- 我的供应商 BYOK -->
      <Panel title="我的供应商（BYOK）" description="一张卡一把密钥 + 一组模型；密钥只写不读，留空不改">
        <p v-if="!byok.length" class="py-6 text-center text-[13px] text-muted-foreground">还没有供应商，点右上角「添加供应商」自备 Key 接入。</p>
        <ul v-else class="grid gap-1.5">
          <li v-for="inst in byok" :key="inst.id" class="overflow-hidden rounded-[10px] border border-border bg-background/40">
            <div class="flex flex-wrap items-center gap-2 px-3 py-2.5">
              <span class="grid size-8 shrink-0 place-items-center rounded-lg border border-border/60 bg-background text-[13px] font-semibold">{{ (inst.name || '?').slice(0, 1) }}</span>
              <span class="grid min-w-0 flex-1 gap-0.5">
                <span class="truncate text-[13px] font-medium">{{ inst.name }}</span>
                <span class="truncate text-[11px] text-muted-foreground">{{ inst.model_count }} 个模型 · 密钥 …{{ inst.secret_hint || '未设置' }} · {{ inst.endpoint }}</span>
              </span>
              <span class="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                <span :class="['h-2 w-2 rounded-full', inst.status === 'disabled' ? 'bg-muted-foreground' : 'bg-success']" />
                {{ inst.status === 'disabled' ? '已停用' : '已连接' }}
              </span>
              <Button size="sm" variant="outline" @click="toggleEdit(inst)">{{ editingId === inst.id ? '收起' : '编辑' }}</Button>
              <Button size="sm" variant="ghost" @click="deleteInstance(inst)">删除</Button>
            </div>
            <div v-if="editingId === inst.id" class="border-t border-border/60 px-3 py-3">
              <MyModelInstanceForm :draft="draft" :busy="busy" @discover="discover" @cancel="cancelEdit" @save="saveEdit" />
            </div>
          </li>
        </ul>
        <div v-if="creating" class="mt-3 rounded-[10px] border border-primary/30 bg-background/60 px-3 py-3">
          <p class="mb-2 text-[13px] font-medium">添加供应商</p>
          <MyModelInstanceForm :draft="draft" :busy="busy" is-new @discover="discover" @cancel="cancelEdit" @save="saveCreate" />
        </div>
      </Panel>

      <!-- 本地桥接 -->
      <Panel title="本地桥接（来自插件中心）" description="无密钥；展示开关与插件中心同一份，断开整组删下级模型">
        <p v-if="!bridge.length" class="py-6 text-center text-[13px] text-muted-foreground">
          还没有接入桥接组，去 <NuxtLink to="/plugins" class="underline">插件中心</NuxtLink> 接入本地引擎。
        </p>
        <ul v-else class="grid gap-1.5">
          <li v-for="g in bridge" :key="g.key" class="overflow-hidden rounded-[10px] border border-border bg-background/40">
            <div class="flex flex-wrap items-center gap-2 px-3 py-2.5">
              <span class="grid size-8 shrink-0 place-items-center rounded-lg border border-border/60 bg-background text-[13px] font-semibold">{{ (g.label || '?').slice(0, 1) }}</span>
              <span class="grid min-w-0 flex-1 gap-0.5">
                <span class="truncate text-[13px] font-medium">{{ g.label }}</span>
                <span class="truncate text-[11px] text-muted-foreground">展示 {{ g.shown_count }}/{{ g.model_count }} 个模型<template v-if="g.version"> · {{ g.version }}</template></span>
              </span>
              <span class="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                <span :class="['h-2 w-2 rounded-full', g.enabled === false ? 'bg-muted-foreground' : 'bg-success']" />
                {{ g.enabled === false ? '已停用' : '已连接' }}
              </span>
              <Button size="sm" variant="outline" @click="toggleBridge(g.key)">{{ expandedBridge === g.key ? '收起' : '配置' }}</Button>
              <Button size="sm" variant="ghost" :disabled="busy" @click="syncBridge(g)">同步</Button>
              <Button size="sm" variant="ghost" @click="detachBridge(g)">断开</Button>
            </div>
            <div v-if="expandedBridge === g.key" class="grid gap-1 border-t border-border/60 px-3 py-2.5">
              <div v-for="m in g.models" :key="m.id" class="flex items-center gap-2 py-1 text-[12.5px]">
                <span class="min-w-0 flex-1 truncate">{{ m.label }} <span class="font-mono text-[11px] text-muted-foreground">{{ m.model_id }}</span></span>
                <span class="text-[11px] text-muted-foreground">{{ m.enabled ? '已展示' : '已隐藏' }}</span>
                <Switch size="sm" :model-value="m.enabled" :label="`${m.enabled ? '隐藏' : '展示'} ${m.label}`" @update:model-value="(v: boolean) => toggleBridgeModel(g, m, v)" />
              </div>
            </div>
          </li>
        </ul>
      </Panel>

      <!-- 平台供给只读 -->
      <Panel title="平台供给（只读）" description="平台内置模型，倍率由服务端定">
        <ul class="grid gap-1.5">
          <li v-for="m in platform" :key="m.id" class="flex flex-wrap items-center gap-2 rounded-[10px] border border-border bg-background/40 px-3 py-2.5">
            <span class="min-w-0 flex-1 truncate text-[13px] font-medium">{{ m.label }} <span class="font-mono text-[11px] font-normal text-muted-foreground">{{ m.key }}</span></span>
            <Badge tone="outline">×{{ m.credit_multiplier }}</Badge>
            <span class="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <span :class="['h-2 w-2 rounded-full', m.enabled ? 'bg-success' : 'bg-muted-foreground']" />{{ m.enabled ? '可用' : '已停用' }}
            </span>
          </li>
        </ul>
      </Panel>
    </template>
  </div>
</template>

<script setup lang="ts">
import { notify } from '~/composables/useSession';

definePageMeta({ title: '我的模型' });

const api = useApi();
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const byok = ref<any[]>([]);
const bridge = ref<any[]>([]);
const platform = ref<any[]>([]);
const editingId = ref('');
const creating = ref(false);
const expandedBridge = ref('');

const emptyDraft = () => ({
  name: '', template_slug: 'custom', endpoint: 'https://api.openai.com/v1', api_key: '',
  secret_hint: '', models: [] as any[], discovered: [] as any[],
  advanced: { timeout_ms: 60000, max_retries: 2, retry_backoff: 'exponential', fallback: 'none' },
});
const draft = reactive<any>(emptyDraft());

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const data = await api.get<any>('/my/models/instances');
    byok.value = data.byok ?? [];
    bridge.value = data.bridge ?? [];
    platform.value = data.platform ?? [];
  } catch (e: any) {
    error.value = e?.status === 401 ? '请先登录后再管理我的模型' : (e?.message ?? '加载失败');
  } finally {
    loading.value = false;
  }
}
onMounted(load);

function fillDraft(inst: any) {
  Object.assign(draft, emptyDraft(), {
    name: inst.name, template_slug: inst.template_slug, endpoint: inst.endpoint,
    secret_hint: inst.secret_hint, advanced: { ...emptyDraft().advanced, ...(inst.advanced ?? {}) },
    models: (inst.models ?? []).map((m: any) => ({ model_id: m.model_id, label: m.label, kinds: m.kinds, enabled: m.enabled })),
  });
}
function openCreate() {
  if ((editingId.value || creating.value) && !window.confirm('放弃未保存的修改？')) return;
  editingId.value = '';
  creating.value = true;
  Object.assign(draft, emptyDraft());
}
function toggleEdit(inst: any) {
  if (editingId.value === inst.id) { editingId.value = ''; return; }
  if ((editingId.value || creating.value) && !window.confirm('放弃未保存的修改？')) return;
  creating.value = false;
  editingId.value = inst.id;
  fillDraft(inst);
}
function cancelEdit() {
  editingId.value = '';
  creating.value = false;
}
function payload() {
  return {
    name: draft.name.trim(), template_slug: draft.template_slug, endpoint: draft.endpoint.trim(),
    ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : {}),
    models: draft.models, advanced: draft.advanced,
  };
}
async function saveCreate() {
  busy.value = true;
  try {
    await api.post('/my/models/instances', payload());
    notify('供应商已添加');
    cancelEdit();
    await load();
  } catch (e: any) { notify(e?.message ?? '保存失败'); } finally { busy.value = false; }
}
async function saveEdit() {
  busy.value = true;
  try {
    await api.put(`/my/models/instances/${encodeURIComponent(editingId.value)}`, payload());
    notify('供应商已保存');
    cancelEdit();
    await load();
  } catch (e: any) { notify(e?.message ?? '保存失败'); } finally { busy.value = false; }
}
async function discover() {
  busy.value = true;
  try {
    const res = await api.post<any>('/my/models/discover', {
      endpoint: draft.endpoint.trim(), template_slug: draft.template_slug,
      ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : {}),
      ...(editingId.value ? { instance_id: editingId.value } : {}),
    });
    if (res.error) { notify(`获取可用模型失败：${res.error}`); return; }
    draft.discovered = res.models ?? [];
    notify(`获取到 ${draft.discovered.length} 个可用模型，勾选后并入列表`);
  } catch (e: any) { notify(e?.message ?? '获取失败'); } finally { busy.value = false; }
}
async function deleteInstance(inst: any) {
  const preview = await api.get<any>(`/my/models/instances/${encodeURIComponent(inst.id)}/delete-preview`).catch(() => null);
  const routes = preview?.affected_routes?.length ?? 0;
  if (!window.confirm(`删除供应商「${inst.name}」？将级联删除 ${preview?.model_count ?? inst.model_count} 个模型、影响 ${routes} 条路由，密钥一并销毁，不可恢复。`)) return;
  await api.del(`/my/models/instances/${encodeURIComponent(inst.id)}`);
  notify('供应商已删除，密钥已销毁');
  await load();
}
function toggleBridge(key: string) {
  expandedBridge.value = expandedBridge.value === key ? '' : key;
}
async function toggleBridgeModel(g: any, m: any, enabled: boolean) {
  await api.post(`/plugins/local-agent-bridge/engines/${encodeURIComponent(g.provider)}/models/${encodeURIComponent(m.id)}/toggle`, { enabled });
  m.enabled = enabled;
  g.shown_count = g.models.filter((x: any) => x.enabled).length;
}
async function syncBridge(g: any) {
  busy.value = true;
  try {
    const res = await api.post<any>(`/plugins/local-agent-bridge/engines/${encodeURIComponent(g.provider)}/sync`, {});
    notify(`已同步：新增 ${res.added ?? 0}，移除 ${res.removed ?? 0}`);
    await load();
  } catch (e: any) { notify(e?.message ?? '同步失败'); } finally { busy.value = false; }
}
async function detachBridge(g: any) {
  const preview = await api.get<any>(`/plugins/local-agent-bridge/engines/${encodeURIComponent(g.provider)}/detach-preview`).catch(() => null);
  const routes = preview?.affected_routes?.length ?? 0;
  if (!window.confirm(`断开「${g.label}」？将整组删除 ${preview?.model_count ?? g.model_count} 个下级模型、清理 ${routes} 条路由。只删这一组，不卸载本机 CLI，不影响其它引擎组。展示偏好会保留，重新接入可恢复。`)) return;
  const res = await api.post<any>(`/plugins/local-agent-bridge/engines/${encodeURIComponent(g.provider)}/detach`, {});
  notify(`已断开，删除 ${res.removed_models ?? 0} 个模型`);
  await load();
}
</script>
