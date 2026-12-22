<template>
  <div ref="root" class="relative">
    <button
      type="button"
      :class="
        cn(
          'group flex w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
          open && 'bg-secondary/70',
          collapsed && 'justify-center px-0 py-2',
        )
      "
      :aria-expanded="open"
      :aria-label="collapsed ? `切换工作台：${current?.name ?? '选择工作台'}` : undefined"
      aria-haspopup="dialog"
      aria-controls="workspace-switcher-panel"
      :title="collapsed ? `切换工作台 · ${current?.name ?? '选择工作台'}` : undefined"
      @click="open = !open"
    >
      <span
        class="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-primary font-serif text-[15px] font-bold text-primary-foreground"
      >{{ brandName.charAt(0) }}</span>
      <span v-if="!collapsed" class="min-w-0 flex-1">
        <strong class="block truncate font-serif text-[15px] font-bold leading-snug tracking-tight text-foreground">{{ brandName }}</strong>
        <span class="mt-0.5 flex min-w-0 items-center text-[11.5px] leading-tight">
          <span class="truncate font-medium text-foreground/75">{{ current?.name ?? '选择工作台' }}</span>
          <template v-if="current">
            <span aria-hidden="true" class="mx-1 shrink-0 text-muted-foreground/50">·</span>
            <span class="shrink-0 tabular-nums text-muted-foreground">{{ stageCount }} 步</span>
          </template>
        </span>
      </span>
      <ChevronsUpDown
        v-if="!collapsed"
        class="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
      />
    </button>

    <Teleport to="body">
      <Transition enter-active-class="transition duration-120" enter-from-class="opacity-0 -translate-y-1">
        <div v-if="open" class="fixed inset-0 z-[125]" @click="open = false" />
      </Transition>
      <Transition enter-active-class="transition duration-150" enter-from-class="opacity-0 translate-y-1">
        <div
          v-if="open"
          id="workspace-switcher-panel"
          class="fixed z-[126] flex w-[320px] flex-col overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover shadow-2xl"
          :style="panelStyle"
          role="dialog"
          aria-label="切换工作台与模板"
        >
          <header class="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
            <span class="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">切换工具台</span>
            <button
              type="button"
              class="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-secondary hover:text-foreground"
              @click="createOpen = true; open = false"
            >
              <Plus class="h-3 w-3" /> 新建
            </button>
          </header>

          <ul class="grid max-h-[192px] shrink-0 gap-0.5 overflow-y-auto overscroll-contain p-1.5" aria-label="我的工作台">
            <li v-for="w in workspaces" :key="w.id">
              <button
                type="button"
                role="option"
                :aria-selected="w.id === current?.id"
                :class="
                  cn(
                    'flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors',
                    w.id === current?.id ? 'bg-secondary' : 'hover:bg-secondary/60',
                  )
                "
                @click="pick(w)"
              >
                <span
                  :class="
                    cn(
                      'mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md font-mono text-[11px] font-bold',
                      w.id === current?.id ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground',
                    )
                  "
                >{{ (w.name ?? '台')[0] }}</span>
                <span class="min-w-0 flex-1">
                  <strong class="block truncate text-[12.5px] font-semibold leading-snug">{{ w.name }}</strong>
                  <small class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-muted-foreground">
                    <span>{{ w.template_label }}</span>
                    <span v-if="w.counts" class="font-mono">{{ countText(w.counts) }}</span>
                  </small>
                  <span class="mt-1 flex gap-0.5">
                    <span
                      v-for="s in stageList"
                      :key="s.key"
                      :class="
                        cn(
                          'h-1 flex-1 rounded-full',
                          stagesOf(w)?.[s.key] === false ? 'bg-border' : w.id === current?.id ? 'bg-primary/70' : 'bg-muted-foreground/40',
                        )
                      "
                      :title="s.label"
                    />
                  </span>
                </span>
                <Check v-if="w.id === current?.id" class="mt-1 h-3.5 w-3.5 shrink-0 text-primary" />
              </button>
            </li>
          </ul>

          <section class="border-t border-border" aria-labelledby="switcher-template-title">
            <div class="flex items-center justify-between gap-2 px-3 pb-1 pt-2.5">
              <span
                id="switcher-template-title"
                class="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground"
              >
                <LayoutTemplate class="h-3 w-3" /> 当前工具台模板
              </span>
              <span v-if="applyingKey" class="inline-flex items-center gap-1 text-[10.5px] text-primary">
                <LoaderCircle class="h-3 w-3 animate-spin" /> 正在切换
              </span>
            </div>
            <p class="px-3 pb-1.5 text-[10.5px] leading-relaxed text-muted-foreground">
              按模板重置阶段与规则，素材和稿件保留。
            </p>
            <ul v-if="templates.length" class="grid gap-0.5 px-1.5 pb-1.5" aria-label="切换工具台模板">
              <li v-for="t in templates" :key="t.key">
                <button
                  type="button"
                  :aria-pressed="t.key === activeTemplate"
                  :disabled="Boolean(applyingKey)"
                  :class="
                    cn(
                      'flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-wait disabled:opacity-60',
                      t.key === activeTemplate ? 'bg-primary/8' : 'hover:bg-secondary/60',
                    )
                  "
                  @click="applyTemplate(t)"
                >
                  <span class="min-w-0 flex-1">
                    <span class="flex items-baseline justify-between gap-2">
                      <strong
                        class="truncate text-[12px] font-semibold leading-snug"
                        :class="t.key === activeTemplate ? 'text-primary' : 'text-foreground'"
                      >{{ t.label }}</strong>
                      <span class="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">{{ t.stages_count }} 步</span>
                    </span>
                    <span class="mt-0.5 line-clamp-2 block text-[10.5px] leading-[1.5] text-muted-foreground">{{ t.summary }}</span>
                  </span>
                  <span class="mt-0.5 grid h-4 w-4 shrink-0 place-items-center">
                    <Check v-if="t.key === activeTemplate" class="h-3.5 w-3.5 text-primary" />
                  </span>
                </button>
              </li>
            </ul>
            <p v-else-if="templatesLoading" class="px-3 pb-2.5 text-[10.5px] text-muted-foreground">正在读取模板…</p>
            <p v-else class="flex items-center gap-2 px-3 pb-2.5 text-[10.5px] text-muted-foreground">
              模板列表暂时没取到
              <button type="button" class="text-primary underline-offset-2 hover:underline" @click="ensureTemplates">重试</button>
            </p>
          </section>

          <footer class="grid gap-1 border-t border-border px-3 py-2">
            <button
              type="button"
              class="flex items-center gap-1.5 text-left text-[11.5px] text-muted-foreground hover:text-foreground"
              @click="open = false; navigateTo('/settings')"
            >
              <SlidersHorizontal class="h-3.5 w-3.5" /> 管理当前工作台的规则
            </button>
            <p class="text-[10.5px] leading-relaxed text-muted-foreground/80">每个工作台是独立的一套工具台，规则与数据互不影响。</p>
          </footer>
        </div>
      </Transition>
    </Teleport>

    <WorkspaceCreateDialog v-model="createOpen" @created="onCreated" />
  </div>
</template>

<script setup lang="ts">
import { Check, ChevronsUpDown, LayoutTemplate, LoaderCircle, Plus, SlidersHorizontal } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { WORKSPACE_STAGES } from '~/types/pipeline';

const props = defineProps<{ collapsed?: boolean }>();

const brandName = useAppConfig().brand.name;

const workspace = useWorkspace();
const workspaces = useWorkspaces();
const settingsCache = useWorkspaceSettings();
const templates = useWorkspaceTemplates();
const api = useApi();
const open = ref(false);
const createOpen = ref(false);
const root = ref<HTMLElement | null>(null);
const panelStyle = ref<Record<string, string>>({});
const templatesLoading = ref(false);
const applyingKey = ref('');

const current = computed(() => workspace.value ?? workspaces.value[0] ?? null);
const stageList = WORKSPACE_STAGES;
/** 阶段开关以规则设置为准（设置里刚改过、还没重拉列表时也能对上） */
const stagesOf = (w: any) => settingsCache.value[w?.id ?? '']?.stages ?? w?.stages ?? {};
/** 模板高亮同样以规则缓存为准；从设置页或这里切换都写回同一份缓存 */
const activeTemplate = computed(() => {
  const w = current.value;
  if (!w) return '';
  return settingsCache.value[w.id]?.template ?? w.template ?? '';
});
const stageCount = computed(() => {
  const s = stagesOf(current.value);
  return stageList.filter((x) => s[x.key] !== false).length;
});

const countText = (c: any) => {
  const parts: string[] = [];
  if (c.sources) parts.push(`素材 ${c.sources}`);
  if (c.contents) parts.push(`稿件 ${c.contents}`);
  if (c.covers) parts.push(`封面 ${c.covers}`);
  if (c.repurpose) parts.push(`多吃 ${c.repurpose}`);
  return parts.length ? parts.join(' · ') : '暂无内容';
};

const place = () => {
  const el = root.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  const left = props.collapsed ? r.right + 8 : r.left;
  panelStyle.value = {
    left: `${Math.max(8, left)}px`,
    top: `${r.bottom + 6}px`,
    maxHeight: `${Math.max(180, window.innerHeight - r.bottom - 14)}px`,
  };
};

const pick = async (w: any) => {
  open.value = false;
  if (w.id === workspace.value?.id) return;
  await switchWorkspace(w.id);
};

const refresh = async () => {
  try {
    workspaces.value = await api.get('/workspaces');
  } catch { /* noop */ }
};

const ensureTemplates = async () => {
  if (templatesLoading.value) return;
  templatesLoading.value = true;
  try {
    await loadWorkspaceTemplates();
  } catch { /* 下拉里显示重试，不打断工作台切换 */ }
  finally { templatesLoading.value = false; }
};

const applyTemplate = async (t: any) => {
  const id = current.value?.id;
  if (!id || !t?.key || activeTemplate.value === t.key || applyingKey.value) return;
  applyingKey.value = t.key;
  try {
    const s = await applyWorkspaceTemplate(t.key, id);
    if (s) notify(`已切换为「${t.label}」模板`);
  } catch (e: any) {
    notify(e?.message ?? '模板切换失败');
  } finally {
    applyingKey.value = '';
  }
};

const onCreated = async (ws: any) => {
  await refresh();
  if (ws?.id) await switchWorkspace(ws.id, { silent: true });
  notify(`已创建「${ws?.name}」，这是一套新的工具台`);
  navigateTo('/settings');
};

watch(open, (v) => {
  if (v) {
    place();
    if (!templates.value.length) ensureTemplates();
  }
});
const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && open.value) open.value = false;
};
const onResize = () => {
  if (open.value) place();
};
onMounted(() => {
  document.addEventListener('keydown', onKeydown);
  window.addEventListener('resize', onResize);
  if (!workspaces.value.length) refresh();
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
  window.removeEventListener('resize', onResize);
});
</script>
