<template>
  <!-- 发布预授权（P1）：默认关闭；仅本次运行、限平台/账号/时间窗，不跨运行沿用 -->
  <section class="grid gap-2 rounded-lg border border-border bg-background/50 p-2.5 backdrop-blur-sm" aria-label="发布预授权">
    <div class="flex items-center gap-2">
      <ShieldCheck class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span class="min-w-0 flex-1 text-[12px] font-medium">发布预授权</span>
      <span class="text-[11px] text-muted-foreground">{{ state.publishEnabled ? '已开启 · 仅本次运行' : '默认关闭' }}</span>
      <Switch
        :model-value="state.publishEnabled"
        label="开启发布预授权（仅本次运行）"
        size="sm"
        @update:model-value="toggle"
      />
    </div>
    <p class="text-[11px] leading-relaxed text-muted-foreground">
      不开启时发布只做预览、绝不自动发。开启后也只在所选平台、账号与时间窗内、且仅本次运行有效，过期或换一次运行都要重新授权。
    </p>

    <template v-if="state.publishEnabled">
      <p v-if="loading" class="text-[11.5px] text-muted-foreground">正在加载发布平台与账号…</p>
      <p v-else-if="error" class="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-destructive" role="alert">
        {{ error }}预授权未就绪时不要开始任务，助手不会替你猜平台或账号。
      </p>
      <template v-else>
        <div class="grid gap-1.5">
          <span class="text-[11px] font-medium text-muted-foreground">平台（至少选一个）</span>
          <div v-if="platforms.length" class="flex flex-wrap gap-1.5">
            <button
              v-for="p in platforms"
              :key="p.key"
              type="button"
              :aria-pressed="state.publishPlatforms.includes(p.key)"
              class="inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11.5px] transition-colors"
              :class="state.publishPlatforms.includes(p.key)
                ? 'border-primary/60 bg-primary/10 text-foreground'
                : 'border-border bg-background text-muted-foreground hover:text-foreground'"
              @click="togglePlatform(p.key)"
            >
              <Check v-if="state.publishPlatforms.includes(p.key)" class="h-3 w-3" aria-hidden="true" />
              {{ p.label }}
            </button>
          </div>
          <p v-else class="text-[11.5px] text-muted-foreground">后端未返回可选平台，无法预授权。</p>
        </div>

        <div class="grid gap-1.5">
          <span class="text-[11px] font-medium text-muted-foreground">账号（至少选一个，仅显示所选平台）</span>
          <p v-if="!state.publishPlatforms.length" class="text-[11.5px] text-muted-foreground">先选平台，再选该平台的发布账号。</p>
          <div v-else-if="visibleAccounts.length" class="grid gap-1 sm:grid-cols-2">
            <label
              v-for="a in visibleAccounts"
              :key="a.id"
              class="flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-[11.5px] transition-colors"
              :class="state.publishAccountIds.includes(a.id) ? 'border-primary/60 bg-primary/10' : 'border-border bg-background hover:border-primary/40'"
            >
              <input
                type="checkbox"
                class="h-3.5 w-3.5 shrink-0 accent-primary"
                :checked="state.publishAccountIds.includes(a.id)"
                @change="toggleAccount(a.id)"
              />
              <span class="min-w-0 flex-1 truncate" :title="a.nickname || a.account_id">{{ a.nickname || a.account_id || '未命名账号' }}</span>
              <span class="shrink-0 text-[10.5px] text-muted-foreground">{{ platformLabel(a.platform) }}</span>
            </label>
          </div>
          <p v-else class="text-[11.5px] leading-relaxed text-muted-foreground">
            所选平台还没有绑定的发布账号。请先到发布页绑定账号，再回来预授权；助手不会用未绑定的账号发布。
          </p>
        </div>

        <div class="grid gap-2 sm:grid-cols-2">
          <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
            授权开始
            <input
              v-model="state.publishWindowStart"
              type="datetime-local"
              class="h-8 rounded-md border border-border bg-background px-2 text-[12px] text-foreground outline-none focus:border-primary/50"
              aria-label="预授权开始时间"
            />
          </label>
          <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
            授权结束
            <input
              v-model="state.publishWindowEnd"
              type="datetime-local"
              class="h-8 rounded-md border border-border bg-background px-2 text-[12px] text-foreground outline-none focus:border-primary/50"
              aria-label="预授权结束时间"
            />
          </label>
        </div>
        <p v-if="windowError" class="text-[11.5px] text-destructive" role="alert">{{ windowError }}</p>
      </template>
    </template>
  </section>
</template>

<script setup lang="ts">
import { Check, ShieldCheck } from 'lucide-vue-next';
import { useAssistantRun } from '~/composables/useAssistantRun';
import { usePublish, type PublishAccount, type PublishPlatformMeta } from '~/composables/usePublish';
import { ensureWorkspace } from '~/composables/useSession';

const assistant = useAssistantRun();
const state = assistant.state;
const publish = usePublish();

const loading = ref(false);
const loaded = ref(false);
const error = ref('');
const platforms = ref<PublishPlatformMeta[]>([]);
const accounts = ref<PublishAccount[]>([]);

const visibleAccounts = computed(() =>
  accounts.value.filter((a) => state.publishPlatforms.includes(a.platform)),
);
const platformLabel = (key: string) => platforms.value.find((p) => p.key === key)?.label ?? key;
const windowError = computed(() => {
  if (!state.publishEnabled || !state.publishWindowStart || !state.publishWindowEnd) return '';
  return new Date(state.publishWindowEnd).getTime() <= new Date(state.publishWindowStart).getTime()
    ? '时间窗无效：结束时间须晚于开始时间。'
    : '';
});

function localInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function load() {
  if (loading.value || loaded.value) return;
  loading.value = true;
  error.value = '';
  try {
    const ws = await ensureWorkspace();
    if (!ws?.id) throw new Error('未找到当前工作台，无法加载发布账号。');
    const [meta, list] = await Promise.all([
      publish.loadMeta(String(ws.id)),
      publish.listAccounts(String(ws.id)),
    ]);
    if (!meta) throw new Error('发布平台加载失败（后端未返回平台目录）。');
    platforms.value = meta.platforms ?? [];
    accounts.value = list ?? [];
    loaded.value = true;
  } catch (e: any) {
    error.value = `加载发布平台/账号失败${e?.status ? `（${e.status}）` : ''}：${e?.message ?? '未知错误'}。`;
  } finally {
    loading.value = false;
  }
}

function toggle(on: boolean) {
  state.publishEnabled = on;
  if (!on) return;
  // 首次开启给一个可改的默认时间窗（现在起 2 小时），平台/账号仍须手动选，不预勾
  if (!state.publishWindowStart) state.publishWindowStart = localInputValue(new Date());
  if (!state.publishWindowEnd) state.publishWindowEnd = localInputValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
  void load();
}
function togglePlatform(key: string) {
  const i = state.publishPlatforms.indexOf(key);
  if (i >= 0) {
    state.publishPlatforms.splice(i, 1);
    // 取消平台时同步移除该平台账号，避免授权范围与所选不一致
    const ids = new Set(accounts.value.filter((a) => a.platform === key).map((a) => a.id));
    state.publishAccountIds = state.publishAccountIds.filter((id) => !ids.has(id));
  } else {
    state.publishPlatforms.push(key);
  }
}
function toggleAccount(id: string) {
  const i = state.publishAccountIds.indexOf(id);
  if (i >= 0) state.publishAccountIds.splice(i, 1);
  else state.publishAccountIds.push(id);
}

onMounted(() => { if (state.publishEnabled) void load(); });
</script>
