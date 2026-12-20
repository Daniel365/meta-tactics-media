<template>
  <div class="page-stack">
    <PageHeader :eyebrow="todayLabel" title="今天从哪开始" description="从选题开始，或接着完成上次的项目。" size="lg">
      <template #actions>
        <Button variant="primary" size="lg" :disabled="creating" @click="startNewPipeline"><Plus class="h-4 w-4" />{{ creating ? '新建中…' : '新建流水线' }}</Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 lg:grid-cols-[1.05fr_0.95fr]">
      <Card class="flex flex-col justify-between gap-3 p-5 sm:p-6">
        <div class="grid gap-1.5">
          <span class="font-mono text-[10.5px] uppercase tracking-wider text-accent">找灵感</span>
          <h2 class="font-serif text-[19px] font-bold sm:text-[21px]">下一篇，写点什么</h2>
          <p class="text-[12.5px] text-muted">搜索已入库素材的标题和正文。</p>
        </div>
        <form class="flex flex-col gap-2 sm:flex-row" @submit.prevent="doSearch">
          <Input v-model="keyword" placeholder="搜索标题或正文关键词…" aria-label="搜索知识库选题" />
          <Button variant="primary" type="submit" class="shrink-0">搜索素材 ↗</Button>
        </form>
        <small class="text-[11.5px] text-muted">已有 {{ sourceCount }} 份素材可供参考</small>
      </Card>

      <Card class="flex flex-col gap-3 bg-gradient-to-br from-paper to-selected/60 p-5 sm:p-6">
        <div class="flex items-center justify-between gap-2">
          <span class="font-mono text-[10.5px] uppercase tracking-wider text-accent">素材推荐</span>
          <Button variant="ghost" size="sm" :disabled="!pick" aria-label="换一个选题" @click="rotatePick">换一条 ↻</Button>
        </div>
        <div class="rounded-[12px] border border-border bg-paper px-4 py-3.5 font-serif text-[15px] font-semibold leading-relaxed">
          {{ pick?.title ?? '从收集第一份素材开始' }}
        </div>
        <p class="text-[11.5px] text-muted">{{ pick ? `${pick.author} · 点赞 ${pick.likes} · 粉丝 ${pick.fans}` : '导入作品链接，或去选题雷达发现新内容。' }}</p>
        <div class="mt-auto flex items-center justify-between gap-2 border-t border-border pt-3">
          <span class="font-mono text-[10.5px] uppercase tracking-wider text-muted">创作起点</span>
          <Button variant="link" @click="navigateTo(pick ? `/writing?source=${pick.id}` : '/sources')">去发现选题 →</Button>
        </div>
      </Card>
    </div>

    <!-- 统一流水线主视图：只读投影，回答「到哪步 / 完成没 / 下一步去哪」 -->
    <PipelineTrack
      v-if="pipelineData"
      :data="pipelineData"
      :loading="pipelineLoading"
      @focus="pipeline.focus"
      @skip="pipeline.skip"
      @archive="pipeline.archive"
      @restore="pipeline.restore"
      @remove="pipeline.remove"
      @batch="(p) => pipeline.batch(p.action, p.threadIds)"
    />
    <Panel v-else title="工作台" description="加载流水线中…">
      <SkeletonRows :count="3" />
    </Panel>

    <div class="grid grid-cols-2 gap-3">
      <button type="button" class="flex items-center justify-between gap-2 rounded-[14px] border border-border bg-paper px-4 py-3.5 text-left hover:border-accent/60" @click="navigateTo('/sources')">
        <span class="grid"><strong class="font-serif text-xl">{{ sourceCount }}</strong><span class="text-[11.5px] text-muted">已收集素材</span></span>
        <span class="text-muted" aria-hidden="true">↗</span>
      </button>
      <button type="button" class="flex items-center justify-between gap-2 rounded-[14px] border border-border bg-paper px-4 py-3.5 text-left hover:border-accent/60" @click="navigateTo('/today')">
        <span class="grid"><strong class="font-serif text-xl">{{ threadCount }}</strong><span class="text-[11.5px] text-muted">在制内容线</span></span>
        <span class="text-muted" aria-hidden="true">↗</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Plus } from 'lucide-vue-next';
import { usePipeline } from '~/composables/usePipeline';

const api = useApi();
const workspace = useWorkspace();
const keyword = ref('');
const sources = ref<any[]>([]);
const listLoading = ref(false);
const showContentsSkeleton = useDeferredLoading(listLoading);
const pickIndex = ref(0);

const wsId = computed(() => String(workspace.value?.id ?? ''));
const pipeline = usePipeline(wsId);
const pipelineData = computed(() => pipeline.data.value);
const pipelineLoading = computed(() => pipeline.loading.value);

const todayLabel = computed(() => {
  const d = new Date();
  const week = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][d.getDay()];
  return `${d.getMonth() + 1}月${d.getDate()}日${week}`;
});

const sourceCount = computed(() => sources.value.length);
const threadCount = computed(() => pipelineData.value?.active?.length ?? 0);
const pick = computed(() => (sources.value.length ? sources.value[pickIndex.value % sources.value.length] : null));

const rotatePick = () => { if (sources.value.length) pickIndex.value += 1; };
const doSearch = () => { if (keyword.value.trim()) navigateTo(`/sources?q=${encodeURIComponent(keyword.value.trim())}`); };

/** 新建流水线：建一条停在「选题」段的空线并设为主推，跳选题页从第一步开始 */
const creating = ref(false);
const startNewPipeline = async () => {
  if (creating.value) return;
  creating.value = true;
  try {
    const threadId = await pipeline.create();
    if (threadId) {
      notify('已新建流水线，从选题开始');
      await navigateTo(`/sources?content=${encodeURIComponent(threadId)}&from=pipeline`);
    } else {
      notify('新建流水线失败，请重试');
    }
  } catch (e: any) {
    notify(e?.message ?? '新建流水线失败');
  } finally {
    creating.value = false;
  }
};

const load = async () => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  listLoading.value = true;
  try {
    try { sources.value = await api.get(`/workspaces/${id}/sources`); } catch { sources.value = []; }
  } finally {
    listLoading.value = false;
  }
};

watch(() => workspace.value?.id, load);
onMounted(load);
</script>
