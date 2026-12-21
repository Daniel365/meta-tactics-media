<template>
  <SideDrawer v-model="open" size="lg" storage-key="skill-market" title="发现技能" description="搜索 GitHub 上的 Skill 仓库，一键安装。装完默认停用，由你决定挂到哪个环节。">
    <!-- 搜索 -->
    <div class="flex flex-col gap-2.5">
      <div class="relative">
        <Search class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          v-model="keyword"
          type="search"
          placeholder="搜索 GitHub 技能仓库，例如 选题、口播、封面……"
          class="h-9 w-full rounded-md border border-border bg-background pl-8 pr-3 text-[13px] outline-none transition-colors focus:border-accent"
          @keydown.enter="runSearch(1)"
        />
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="opt in SORTS"
          :key="opt.key"
          type="button"
          :class="
            cn(
              'rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
              sort === opt.key ? 'border-accent bg-accent/10 text-foreground' : 'border-border text-muted-foreground hover:border-accent/40',
            )
          "
          @click="setSort(opt.key)"
        >
          {{ opt.label }}
        </button>
        <span v-if="loading" class="ml-auto text-[11.5px] text-muted-foreground">搜索中…</span>
        <span v-else-if="result" class="ml-auto text-[11.5px] text-muted-foreground">
          共 {{ result.total }} 个仓库{{ result.cached ? ' · 缓存' : '' }}
        </span>
      </div>

      <!-- 精选：横向 chip，点一下填入搜索 -->
      <div v-if="curated.length" class="flex flex-wrap items-center gap-1.5">
        <span class="text-[11px] text-muted-foreground">精选</span>
        <button
          v-for="c in curated"
          :key="`${c.owner}/${c.repo}`"
          type="button"
          class="rounded-full border border-border px-2 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:border-accent hover:text-foreground"
          :title="c.description"
          @click="pickCurated(c)"
        >
          {{ c.owner }}/{{ c.repo }}
        </button>
      </div>
    </div>

    <!-- 结果列表 -->
    <div class="mt-3 flex-1 space-y-2 overflow-y-auto pr-1">
      <div v-if="error" class="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12px] text-destructive">
        GitHub 搜索失败：{{ error }}
      </div>

      <div v-else-if="loading && !items.length" class="space-y-2">
        <div v-for="i in 4" :key="i" class="h-[74px] animate-pulse rounded-md border border-border bg-secondary/40" />
      </div>

      <div v-else-if="!items.length" class="rounded-md border border-dashed border-border px-3 py-8 text-center text-[12.5px] text-muted-foreground">
        没有匹配的仓库，换个关键词试试。
      </div>

      <div
        v-for="it in items"
        :key="it.fullName"
        class="rounded-md border border-border px-3 py-2.5 transition-colors hover:border-accent/40"
      >
        <div class="flex items-start gap-2">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <a :href="it.htmlUrl" target="_blank" rel="noreferrer" class="truncate font-mono text-[12.5px] text-foreground hover:text-accent">
                {{ it.fullName }}
              </a>
              <span class="flex items-center gap-0.5 text-[11px] text-muted-foreground">
                <Star class="h-3 w-3" />{{ it.stars }}
              </span>
            </div>
            <p class="mt-1 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">{{ it.description || '（无描述）' }}</p>
            <div v-if="it.topics?.length" class="mt-1.5 flex flex-wrap gap-1">
              <span v-for="t in it.topics.slice(0, 5)" :key="t" class="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {{ t }}
              </span>
            </div>
          </div>

          <div class="shrink-0">
            <Button v-if="stateOf(it.fullName) === 'idle'" size="sm" variant="primary" @click="installFrom(it.fullName)">
              安装
            </Button>
            <Button v-else-if="stateOf(it.fullName) === 'busy'" size="sm" variant="secondary" disabled>安装中…</Button>
            <NuxtLink v-else :to="`/skills/${installedId(it.fullName)}`" class="text-[11.5px] text-success hover:underline">
              已安装 → 去挂载
            </NuxtLink>
          </div>
        </div>
        <p v-if="messageOf(it.fullName)" class="mt-1.5 text-[11.5px]" :class="stateOf(it.fullName) === 'failed' ? 'text-destructive' : 'text-success'">
          {{ messageOf(it.fullName) }}
        </p>
      </div>

      <div v-if="items.length && page * 10 < (result?.total ?? 0)" class="pt-1 text-center">
        <Button size="sm" variant="ghost" :disabled="loading" @click="runSearch(page + 1)">
          {{ loading ? '加载中…' : '加载更多' }}
        </Button>
      </div>
    </div>

    <template #footer-left>
      <span class="text-[11.5px] text-muted-foreground">安装后默认停用，挂载到环节后才会在该环节出现。</span>
    </template>
    <template #footer>
      <Button size="sm" variant="secondary" @click="open = false">关闭</Button>
    </template>
  </SideDrawer>
</template>

<script setup lang="ts">
import { Search, Star } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { SURFACE_LABEL, type GithubSearchResult, type MarketSkill, type SkillSurface } from '~/composables/useSkills';

const open = defineModel<boolean>({ default: false });
const emit = defineEmits<{ installed: [SkillSurface[]] }>();

const api = useSkills();

const SORTS = [
  { key: 'stars' as const, label: '按 Star' },
  { key: 'updated' as const, label: '最近更新' },
];

const keyword = ref('');
const sort = ref<'stars' | 'updated'>('stars');
const page = ref(1);
const loading = ref(false);
const error = ref('');
const result = ref<GithubSearchResult | null>(null);
const items = computed(() => result.value?.items ?? []);
const curated = ref<MarketSkill[]>([]);

/** fullName → idle | busy | done | failed */
const states = ref<Record<string, 'idle' | 'busy' | 'done' | 'failed'>>({});
const messages = ref<Record<string, string>>({});
const installedIds = ref<Record<string, string>>({});

const stateOf = (k: string) => states.value[k] ?? 'idle';
const messageOf = (k: string) => messages.value[k] ?? '';
const installedId = (k: string) => installedIds.value[k] ?? '';

let timer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;

async function runSearch(p = 1) {
  const mySeq = ++seq;
  loading.value = true;
  error.value = '';
  if (p === 1) result.value = null;
  try {
    const res = await api.searchGithub({ q: keyword.value, sort: sort.value, page: p });
    if (mySeq !== seq) return; // 丢弃过期响应
    if (res.error) {
      error.value = res.error;
      result.value = res;
    } else {
      page.value = p;
      result.value = p === 1 ? res : { ...res, items: [...items.value, ...res.items] };
    }
  } catch (e: any) {
    if (mySeq === seq) error.value = e?.message || '网络异常';
  } finally {
    if (mySeq === seq) loading.value = false;
  }
}

function setSort(key: 'stars' | 'updated') {
  if (sort.value === key) return;
  sort.value = key;
  runSearch(1);
}

function pickCurated(c: MarketSkill) {
  keyword.value = `${c.owner}/${c.repo}`.split('/')[1];
  runSearch(1);
}

/** 输入即搜，300ms 防抖 */
watch(keyword, () => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => runSearch(1), 300);
});

watch(open, async (v) => {
  if (!v) return;
  if (!result.value && !loading.value) runSearch(1);
  if (!curated.value.length) {
    try {
      curated.value = (await api.market()).items ?? [];
    } catch {
      curated.value = [];
    }
  }
});

async function installFrom(fullName: string) {
  states.value[fullName] = 'busy';
  messages.value[fullName] = '';
  try {
    const res = await api.installGithub({ repo: fullName });
    if (!res.ok || !res.skill) {
      states.value[fullName] = 'failed';
      messages.value[fullName] = res.message || '安装失败';
      return;
    }
    states.value[fullName] = 'done';
    installedIds.value[fullName] = res.skill.id;
    const surfaces = res.surfaces ?? [];
    messages.value[fullName] = `已安装，建议挂载：${surfaces.map((s) => SURFACE_LABEL[s] ?? s).join('、')}`;
    notify(`已安装 ${res.skill.name}（默认停用），去挂载后才会生效`);
    emit('installed', surfaces);
  } catch (e: any) {
    states.value[fullName] = 'failed';
    messages.value[fullName] = e?.message || '安装失败';
  }
}

</script>
