<template>
  <div class="page-stack">
    <PageHeader
      :title="plugin?.name ?? '插件详情'"
      :description="plugin?.page?.description ?? plugin?.description"
      eyebrow="PLUGIN DETAIL"
    >
      <template #actions>
        <button class="text-[12.5px] text-accent hover:underline" @click="openCenter('installed')">在插件中心打开 →</button>
        <NuxtLink to="/plugins" class="text-[12.5px] text-accent hover:underline">← 插件管理</NuxtLink>
      </template>
    </PageHeader>

    <div v-if="loading" class="rounded-xl border border-border p-5"><SkeletonRows :count="4" /></div>
    <div v-else-if="!plugin" class="rounded-xl border border-dashed border-border p-8 text-center text-[13px] text-muted-foreground">
      插件不存在或目录已移除。
    </div>

    <!-- 三段式：左 240px 信息卡 + 锚点导航，右 概览 / 配置 / 桥接与探测 -->
    <div v-else class="grid items-start gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
      <aside class="grid gap-3 lg:sticky lg:top-4">
        <!-- 插件信息卡 -->
        <div class="grid gap-3 rounded-xl border border-border bg-card p-3.5">
          <div class="flex items-start gap-2.5">
            <span class="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-secondary font-serif text-[15px] text-accent">
              {{ (plugin.name || plugin.id).slice(0, 1).toUpperCase() }}
            </span>
            <div class="min-w-0">
              <h2 class="truncate text-[14px] font-semibold leading-snug">{{ plugin.name || plugin.id }}</h2>
              <p class="font-mono text-[11px] text-muted-foreground">v{{ plugin.version || '0.0.0' }}</p>
            </div>
          </div>

          <dl class="grid gap-1.5 text-[11.5px]">
            <div class="flex items-baseline gap-2">
              <dt class="w-12 shrink-0 text-muted-foreground">作者</dt>
              <dd class="min-w-0 truncate">{{ plugin.author || '未声明' }}</dd>
            </div>
            <div class="flex items-baseline gap-2">
              <dt class="w-12 shrink-0 text-muted-foreground">ID</dt>
              <dd class="min-w-0 break-all font-mono text-[11px]">{{ plugin.id }}</dd>
            </div>
            <div class="flex items-baseline gap-2">
              <dt class="w-12 shrink-0 text-muted-foreground">状态</dt>
              <dd class="flex items-center gap-1.5">
                <Badge :tone="plugin.enabled ? 'success' : 'muted'">{{ plugin.enabled ? '已启用' : '已停用' }}</Badge>
                <button
                  type="button"
                  role="switch"
                  :aria-checked="plugin.enabled"
                  :aria-label="plugin.enabled ? '停用插件' : '启用插件'"
                  :disabled="toggling"
                  class="relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-60"
                  :class="plugin.enabled ? 'bg-primary' : 'bg-secondary'"
                  @click="toggle"
                >
                  <span
                    class="absolute top-0.5 h-4 w-4 rounded-full bg-background shadow transition-all"
                    :class="plugin.enabled ? 'left-[18px]' : 'left-0.5'"
                  />
                </button>
              </dd>
            </div>
          </dl>

          <div class="grid gap-1">
            <p class="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">capabilities</p>
            <div class="flex flex-wrap gap-1">
              <Badge v-for="c in plugin.capabilities ?? []" :key="c" tone="outline" class="font-mono">{{ c }}</Badge>
              <span v-if="!plugin.capabilities?.length" class="text-[12px] text-muted-foreground">无</span>
            </div>
          </div>
        </div>

        <!-- 锚点导航 -->
        <nav class="grid gap-0.5 rounded-xl border border-border bg-card p-1.5">
          <a
            v-for="a in anchors"
            :key="a.id"
            :href="`#${a.id}`"
            class="rounded-lg px-2.5 py-1.5 text-[12.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            @click.prevent="scrollTo(a.id)"
          >
            {{ a.label }}
          </a>
        </nav>
      </aside>

      <div class="grid gap-4">
        <!-- 1. 概览 -->
        <section id="plugin-overview" class="scroll-mt-[76px]">
          <Panel :title="plugin.page?.title || plugin.name" :description="plugin.page?.description || plugin.description">
            <div class="grid gap-3">
              <div class="grid gap-1">
                <p class="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">uiSlots · {{ plugin.uiSlots?.length ?? 0 }}</p>
                <div v-if="!plugin.uiSlots?.length" class="rounded-lg border border-dashed border-border px-3 py-3 text-[12.5px] text-muted-foreground">
                  该插件未声明 uiSlots，插件中心「插件入口」不会出现它的入口。
                </div>
                <div v-else class="grid gap-1.5">
                  <div
                    v-for="slot in plugin.uiSlots"
                    :key="`${slot.pluginId}:${slot.path}`"
                    class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/50 px-2.5 py-2"
                  >
                    <Badge tone="muted" class="font-mono">{{ slot.section }}</Badge>
                    <span class="min-w-0 flex-1 truncate text-[12.5px]">{{ slot.label }}</span>
                    <span class="font-mono text-[11px] text-muted-foreground">{{ slot.path }}</span>
                    <span class="font-mono text-[11px] text-muted-foreground">order {{ slot.order ?? '—' }}</span>
                    <Button size="sm" variant="ghost" @click="openSlot(slot.path)">打开</Button>
                  </div>
                </div>
              </div>
              <p class="text-[12px] leading-relaxed text-muted-foreground">
                能力声明用于展示插件用途；当前不做权限沙箱。启用即表示信任该本地插件目录里的代码。
              </p>
            </div>
          </Panel>
        </section>

        <!-- 2. 配置：唯一表单实现是 plugin/PluginSettingsForm.vue -->
        <section id="plugin-settings" class="scroll-mt-[76px]">
          <Panel title="配置" description="schema 来自 manifest.settings，值保存在本机 sqlite；与插件中心内嵌表单是同一个组件、同一条接口。">
            <PluginSettingsForm
              ref="formRef"
              v-model="draft"
              :schema="(plugin.settings ?? []) as PluginSetting[]"
              :disabled="saving"
              layout="stack"
              @validity="hasError = $event"
            />
            <template #footer>
              <div class="flex flex-wrap items-center gap-2">
                <Button variant="ghost" size="sm" :disabled="saving || !plugin.settings?.length" @click="restoreDefaults">恢复默认</Button>
                <Button variant="primary" size="sm" :disabled="saving || hasError || !plugin.settings?.length" @click="save">
                  {{ saving ? '保存中…' : '保存' }}
                </Button>
                <span v-if="saveState === 'ok'" class="text-[12px] text-success">已保存</span>
                <span v-else-if="saveState === 'fail'" class="text-[12px] text-destructive">{{ saveMessage }}</span>
                <span v-else-if="hasError" class="text-[12px] text-destructive">请先修正上方标红的字段</span>
              </div>
            </template>
          </Panel>
        </section>

        <!-- 3. 桥接与探测 -->
        <section id="plugin-bridge" class="scroll-mt-[76px]">
          <Panel
            title="桥接与探测"
            :description="
              needsBridge
                ? '该插件声明了 local.agent / offline 能力，可在此探测本机桥接与 Agent 可执行文件。'
                : '该插件没有声明本地桥接能力。'
            "
          >
            <template #actions>
              <Button size="sm" variant="ghost" @click="openCenter('bridge')">在插件中心打开 →</Button>
            </template>

            <div v-if="!needsBridge" class="rounded-lg border border-dashed border-border px-3 py-4 text-[12.5px] text-muted-foreground">
              该插件不需要桥接。
            </div>
            <PluginBridgeConfig
              v-else
              :plugin="plugin"
              :probe="probe"
              :events="recentEvents"
              :probing="probing"
              :saving="saving"
              @probe="runProbe"
              @toggle="(id, v) => center.setEnabled(id, v)"
              @configure="scrollTo('plugin-settings')"
            />
          </Panel>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { PluginEvent, PluginItem, PluginSetting } from '~/types/plugin';
import { pluginNeedsBridge } from '~/types/plugin';

const route = useRoute();
const center = usePluginCenter();

const pluginId = computed(() => String(route.params.id ?? ''));
const plugin = computed<PluginItem | null>(
  () => center.plugins.value.find((p) => p.id === pluginId.value) ?? null,
);
const loading = ref(true);
const saving = ref(false);
const toggling = ref(false);
const probing = ref(false);
const hasError = ref(false);
const saveState = ref<'idle' | 'ok' | 'fail'>('idle');
const saveMessage = ref('');
const formRef = ref<any>(null);

/** 受控副本：由 PluginSettingsForm 的 update:modelValue 回写 */
const draft = ref<Record<string, any>>({});
const syncDraft = () => {
  const next: Record<string, any> = {};
  for (const s of plugin.value?.settings ?? []) {
    const raw = plugin.value?.config?.[s.key];
    next[s.key] = raw === undefined || raw === null ? (s.default ?? '') : raw;
  }
  draft.value = next;
};
watch(() => [pluginId.value, plugin.value?.config] as const, syncDraft, { immediate: true, deep: true });

const probe = computed(() => center.probes.value[pluginId.value]);
const recentEvents = computed<PluginEvent[]>(() => center.events.value[pluginId.value] ?? []);
const needsBridge = computed(() => pluginNeedsBridge(plugin.value));

const anchors = [
  { id: 'plugin-overview', label: '概览' },
  { id: 'plugin-settings', label: '配置' },
  { id: 'plugin-bridge', label: '桥接与探测' },
];

const scrollTo = (id: string) => {
  if (!import.meta.client) return;
  // 抽屉打开时 body 会被锁成 overflow:hidden，此时 scrollIntoView 不生效；等锁释放后的下一帧再滚
  let tries = 0;
  const run = () => {
    const el = document.getElementById(id);
    if (!el) return;
    if (document.body.style.overflow === 'hidden' && tries++ < 40) {
      requestAnimationFrame(run);
      return;
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  requestAnimationFrame(run);
};

const openCenter = (tab: 'installed' | 'market' | 'bridge') => center.openDrawer(pluginId.value, tab);
const openSlot = (path: string) => {
  center.closeDrawer();
  navigateTo(path);
};

const load = async () => {
  loading.value = true;
  try {
    // 冷启动 / 外部直达：先按 id 拿单插件，再兜底全量列表
    const one = await center.fetchDetail(pluginId.value);
    if (!one) await center.refresh(true);
  } catch {
    /* 失败时 plugin 为 null，渲染「不存在」空态 */
  } finally {
    loading.value = false;
  }
};

const save = async () => {
  if (!plugin.value) return;
  saveState.value = 'idle';
  saving.value = true;
  try {
    const res = await center.saveSettings(plugin.value.id, { ...draft.value });
    if (res.ok) {
      saveState.value = 'ok';
      saveMessage.value = '';
    } else {
      saveState.value = 'fail';
      saveMessage.value = res.errors.map((e) => e.message).join('；') || '保存失败';
      formRef.value?.revealAllErrors?.();
    }
  } finally {
    saving.value = false;
  }
};

const restoreDefaults = () => {
  const next: Record<string, any> = {};
  for (const s of plugin.value?.settings ?? []) next[s.key] = s.default ?? (s.type === 'boolean' ? false : '');
  draft.value = next;
  saveState.value = 'idle';
};

const toggle = async () => {
  if (!plugin.value) return;
  toggling.value = true;
  try {
    await center.setEnabled(plugin.value.id, !plugin.value.enabled);
  } finally {
    toggling.value = false;
  }
};

const runProbe = async () => {
  if (!plugin.value) return;
  probing.value = true;
  try {
    await center.probe(plugin.value.id);
  } finally {
    probing.value = false;
  }
};

// 从插件中心「编辑配置」跳过来时带 #plugin-settings：等表单渲染完再滚到配置段。
// 已经停在详情页、只是从抽屉里再次点「编辑配置」时组件不会重挂载，所以还要盯住 hash 变化。
const scrollToRouteHash = async () => {
  const hash = route.hash ? route.hash.slice(1) : '';
  if (!hash) return;
  await nextTick();
  scrollTo(hash);
};

watch(() => route.hash, scrollToRouteHash);

onMounted(async () => {
  await load();
  if (needsBridge.value) await runProbe();
  if (pluginId.value) await center.loadEvents(pluginId.value);
  await scrollToRouteHash();
});
</script>
