<template>
  <!-- 项目记忆（P1）：显式记忆可查可删；不偷学 -->
  <section class="grid gap-2.5 rounded-xl border border-border bg-secondary/20 p-3 backdrop-blur-sm" aria-label="项目记忆">
    <div class="flex items-center gap-2">
      <Brain class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <h3 class="min-w-0 flex-1 text-[13px] font-semibold">项目记忆</h3>
      <span class="text-[11px] tabular-nums text-muted-foreground">{{ items.length }} 条</span>
    </div>
    <p class="text-[11.5px] leading-relaxed text-muted-foreground">
      记忆不偷学：只记你在这里显式添加、或之后亲手确认的内容，采集、评论和技能文件不会自动写进长期记忆；每条都可删除。
    </p>

    <p v-if="error" class="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-destructive" role="alert">{{ error }}</p>
    <p v-else-if="notice" class="rounded-md border border-border bg-background/60 px-2.5 py-1.5 text-[11.5px] text-muted-foreground">{{ notice }}</p>

    <div class="grid gap-2">
      <div class="flex items-center gap-0.5 self-start rounded-lg border border-border bg-background/60 p-0.5" role="tablist" aria-label="记忆范围">
        <button
          type="button" role="tab" :aria-selected="scope === 'project'"
          class="rounded-md px-2.5 py-1 text-[11.5px] transition-colors"
          :class="scope === 'project' ? 'bg-primary/10 text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
          @click="scope = 'project'"
        >项目记忆</button>
        <button
          type="button" role="tab" :aria-selected="scope === 'preference'"
          class="rounded-md px-2.5 py-1 text-[11.5px] transition-colors"
          :class="scope === 'preference' ? 'bg-primary/10 text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
          @click="scope = 'preference'"
        >个人偏好</button>
      </div>
      <p class="text-[11px] text-muted-foreground">
        {{ scope === 'project' ? '项目记忆：账号定位、受众、风格、禁用词等，只服务当前项目。' : '个人偏好：默认平台、画幅、预算与审批习惯等，跨项目沿用。' }}
      </p>
      <div class="flex items-start gap-2">
        <textarea
          v-model="draft"
          rows="2"
          maxlength="500"
          class="min-w-0 flex-1 resize-none rounded-lg border border-border bg-background px-2.5 py-2 text-[12.5px] leading-relaxed outline-none placeholder:text-muted-foreground/70 focus:border-primary/50"
          :placeholder="scope === 'project' ? '例如：账号定位是 AI 工具实测，受众是独立开发者，禁用夸张标题党' : '例如：默认竖屏 9:16，预算上限 50 积分，发布前必须让我确认'"
          aria-label="新增显式记忆"
        />
        <button
          type="button"
          :disabled="busy === 'add' || !draft.trim()"
          class="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-primary px-3 text-[11.5px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          @click="add"
        >
          <Plus class="h-3.5 w-3.5" aria-hidden="true" />
          {{ busy === 'add' ? '保存中…' : '记住' }}
        </button>
      </div>
    </div>

    <p v-if="loading" class="py-2 text-center text-[12px] text-muted-foreground">正在加载记忆…</p>
    <div v-else class="grid gap-3 sm:grid-cols-2">
      <div v-for="group in groups" :key="group.scope" class="grid content-start gap-1.5">
        <h4 class="text-[11.5px] font-medium text-muted-foreground">
          {{ group.label }} <span class="tabular-nums">· {{ group.items.length }}</span>
        </h4>
        <p v-if="!group.items.length" class="rounded-lg border border-dashed border-border px-2.5 py-3 text-center text-[11.5px] leading-relaxed text-muted-foreground">
          {{ group.empty }}
        </p>
        <ul v-else class="grid gap-1.5">
          <li
            v-for="m in group.items"
            :key="m.id"
            class="flex items-start gap-2 rounded-lg border border-border bg-background/60 px-2.5 py-2"
          >
            <span class="min-w-0 flex-1">
              <span class="block whitespace-pre-wrap break-words text-[12px] leading-relaxed">{{ m.content }}</span>
              <span v-if="m.source || m.createdAt" class="mt-0.5 block text-[10.5px] text-muted-foreground">
                <template v-if="m.source">{{ sourceLabel(m.source) }}</template>
                <template v-if="m.source && m.createdAt"> · </template>
                <template v-if="m.createdAt">{{ fmtDate(m.createdAt) }}</template>
              </span>
            </span>
            <button
              type="button"
              :disabled="busy === `del:${m.id}`"
              class="grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
              :aria-label="`删除这条${group.label}`"
              title="删除这条记忆"
              @click="remove(m)"
            >
              <Trash2 class="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { Brain, Plus, Trash2 } from 'lucide-vue-next';

/**
 * 记忆契约：GET/POST /assistant/memory（scope=project|preference），DELETE /assistant/memory/:id。
 * 字段防御解析；失败明示，不用本地假数据冒充已保存。
 */
type MemoryScope = 'project' | 'preference';
interface MemoryItem { id: string; scope: MemoryScope; content: string; source: string; createdAt: string }

const api = useApi();
const scope = ref<MemoryScope>('project');
const draft = ref('');
const items = ref<MemoryItem[]>([]);
const loading = ref(false);
const busy = ref('');
const error = ref('');
const notice = ref('');

const groups = computed(() => [
  { scope: 'project' as MemoryScope, label: '项目记忆', empty: '暂无项目记忆。把账号定位、受众和风格写在上面，助手规划时会引用。', items: items.value.filter((m) => m.scope === 'project') },
  { scope: 'preference' as MemoryScope, label: '个人偏好', empty: '暂无个人偏好。默认画幅、预算和审批习惯可以记在这里。', items: items.value.filter((m) => m.scope === 'preference') },
]);

function normalize(raw: any, fallbackScope: MemoryScope): MemoryItem[] {
  const list = Array.isArray(raw) ? raw
    : Array.isArray(raw?.items) ? raw.items
    : Array.isArray(raw?.memories) ? raw.memories
    : Array.isArray(raw?.data) ? raw.data : [];
  return list.map((m: any) => ({
    id: String(m?.id ?? ''),
    scope: (m?.scope === 'preference' || m?.scope === 'project' ? m.scope : fallbackScope) as MemoryScope,
    content: String(m?.content ?? m?.text ?? m?.value ?? m?.title ?? '').trim(),
    source: String(m?.source ?? ''),
    createdAt: String(m?.createdAt ?? m?.created_at ?? ''),
  })).filter((m) => m.id && m.content);
}
const errText = (e: any, prefix: string) => `${prefix}${e?.status ? `（${e.status}）` : ''}：${e?.message ?? '未知错误'}`;
const sourceLabel = (s: string) => ({ explicit: '你显式添加', user: '你显式添加', confirmed: '你已确认', manual: '你显式添加' } as Record<string, string>)[s] ?? s;
function fmtDate(v: string): string {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function load() {
  loading.value = true;
  const errs: string[] = [];
  const merged = new Map<string, MemoryItem>();
  for (const s of ['project', 'preference'] as MemoryScope[]) {
    try {
      const data = await api.get(`/assistant/memory?scope=${s}`);
      for (const m of normalize(data, s)) merged.set(m.id, m);
    } catch (e: any) {
      errs.push(errText(e, s === 'project' ? '项目记忆加载失败' : '个人偏好加载失败'));
    }
  }
  items.value = [...merged.values()];
  error.value = errs.join('；');
  loading.value = false;
}

async function add() {
  const content = draft.value.trim();
  if (!content || busy.value) return;
  busy.value = 'add';
  error.value = '';
  notice.value = '';
  try {
    await api.post('/assistant/memory', { scope: scope.value, content });
    draft.value = '';
    notice.value = scope.value === 'project' ? '已保存到项目记忆，助手规划时会引用。' : '已保存到个人偏好，助手规划时会引用。';
    await load();
  } catch (e: any) {
    error.value = errText(e, '保存记忆失败（未保存）');
  } finally {
    busy.value = '';
  }
}

async function remove(m: MemoryItem) {
  if (busy.value) return;
  busy.value = `del:${m.id}`;
  error.value = '';
  notice.value = '';
  try {
    await api.del(`/assistant/memory/${encodeURIComponent(m.id)}`);
    items.value = items.value.filter((x) => x.id !== m.id);
    notice.value = '已删除这条记忆，助手之后不会再引用它。';
  } catch (e: any) {
    error.value = errText(e, '删除记忆失败（仍保留）');
  } finally {
    busy.value = '';
  }
}

onMounted(() => { void load(); });
</script>
