<template>
  <div class="page-stack">
    <PageHeader :eyebrow="todayLabel" title="今天从哪开始" description="主路径看下方工作台流程条，按一条线往下走；左导航去任意页面，右上「新建」开新线。" size="lg">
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
          <div class="min-w-0 flex-1"><SearchBox v-model="keyword" clearable placeholder="搜索标题或正文关键词…" aria-label="搜索知识库选题" /></div>
          <Button variant="primary" type="submit" class="shrink-0">搜索素材 ↗</Button>
        </form>
        <small class="text-[11.5px] text-muted">已有 {{ sourceCount }} 份素材可供参考</small>
      </Card>

      <Card class="flex flex-col gap-3 bg-gradient-to-br from-paper to-selected/60 p-5 sm:p-6">
        <div class="flex items-center justify-between gap-2">
          <span class="font-mono text-[10.5px] uppercase tracking-wider text-accent">素材推荐</span>
          <Button variant="ghost" size="sm" :disabled="!pick" aria-label="换一个选题" @click="rotatePick">换一条 ↻</Button>
        </div>
        <!-- 整卡点击弹详情；写稿走卡内显式按钮 -->
        <ContentCard v-if="pick" :item="pick" layout="horizontal" @open="openPickPreview">
          <template #actions>
            <Button size="sm" variant="ghost" class="h-6 px-2 text-[11.5px]" @click.stop="writePick">写这条</Button>
          </template>
        </ContentCard>
        <div v-else class="rounded-[12px] border border-border bg-paper px-4 py-3.5 font-serif text-[15px] font-semibold leading-relaxed">
          从收集第一份素材开始
        </div>
        <p v-if="!pick" class="text-[11.5px] text-muted">导入作品链接，或去选题雷达发现新内容。</p>
        <div class="mt-auto flex items-center justify-between gap-2 border-t border-border pt-3">
          <span class="font-mono text-[10.5px] uppercase tracking-wider text-muted">创作起点</span>
          <Button variant="link" @click="pick ? writePick() : navigateTo('/sources')">{{ pick ? '用这条写稿 →' : '去发现选题 →' }}</Button>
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

    <!-- 首次进入 3 步引导：localStorage 记住已看，只在第一次显示，可随时跳过 -->
    <Dialog v-model="onboardingOpen" title="三步走完一条内容线" :description="`第 ${onboardingStep + 1} / ${onboardingSteps.length} 步`">
      <div class="grid gap-3">
        <div class="flex gap-1.5" aria-hidden="true">
          <span
            v-for="(s, i) in onboardingSteps"
            :key="s.title"
            class="h-1 flex-1 rounded-full"
            :class="i <= onboardingStep ? 'bg-primary' : 'bg-secondary'"
          />
        </div>
        <h3 class="text-[15px] font-semibold">{{ onboardingSteps[onboardingStep].title }}</h3>
        <p class="text-[12.5px] leading-relaxed text-muted">{{ onboardingSteps[onboardingStep].body }}</p>
      </div>
      <template #footer>
        <Button variant="ghost" @click="finishOnboarding('skipped')">跳过</Button>
        <Button v-if="onboardingStep > 0" variant="ghost" @click="onboardingStep -= 1">上一步</Button>
        <Button v-if="onboardingStep < onboardingSteps.length - 1" variant="primary" @click="onboardingStep += 1">下一步</Button>
        <Button v-else variant="primary" @click="finishOnboarding('done')">完成，开始用</Button>
      </template>
    </Dialog>

    <!-- 推荐素材详情：与选题页同一套 MediaPreview，可上下切换素材池 -->
    <MediaPreview
      v-model:open="pickPreviewOpen"
      v-model:index="pickPreviewIndex"
      :items="pickPreviewItems"
      :workspace-id="wsId"
      @saved-change="syncSavedChange"
    />
  </div>
</template>

<script setup lang="ts">
import { Plus } from 'lucide-vue-next';
import { usePipeline } from '~/composables/usePipeline';
import ContentCard from '~/components/platform-content/ContentCard.vue';
import { applySavedState, useLibrarySave, type SavedChange } from '~/composables/useLibrarySave';

const { ensureSavedForWrite } = useLibrarySave();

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

/** 推荐卡点击弹详情：sources 行打标走 source 详情解析 */
const pickPreviewOpen = ref(false);
const pickPreviewIndex = ref(0);
const pickPreviewItems = ref<any[]>([]);
const openPickPreview = () => {
  if (!sources.value.length) return;
  pickPreviewItems.value = sources.value.map((it) => ({ ...it, __preview_kind: 'source' }));
  pickPreviewIndex.value = pickIndex.value % sources.value.length;
  pickPreviewOpen.value = true;
};
/** 详情里加入/移出后同步回推荐池同一条 */
const syncSavedChange = (change: SavedChange) => {
  for (const list of [sources.value, pickPreviewItems.value]) {
    const hit = list.find((i: any) => String(i.source_id ?? i.id) === change.id);
    if (hit) applySavedState(hit, change);
  }
};
/** 写动作自动加入明示：未加入先加入素材库并 toast，再进成稿 */
const writePick = async () => {
  const item = pick.value;
  if (!item) return;
  await ensureSavedForWrite({ workspaceId: wsId.value, item });
  await navigateTo(`/writing?source=${item.id}`);
};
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

/** 首次引导：key 不存在才显示；跳过 / 完成 / 点遮罩关闭都记已看，不打扰老用户 */
const ONBOARDING_KEY = 'metadream:onboarding:v1';
const onboardingOpen = ref(false);
const onboardingStep = ref(0);
const onboardingSteps = [
  {
    title: '① 从选题 / 写标题立项',
    body: '一条内容线从这里开始：去「选题」挑素材，或点右上「新建 → 写个标题立项」，先定标题再往下走。',
  },
  {
    title: '② 成稿定稿',
    body: '成稿 = 把选题写成口播稿。核对、改顺后保存定稿，流程条的「成稿」段随之点亮。',
  },
  {
    title: '③ 成片 + 封面，发布',
    body: '成片 = 配音拼画面出视频；再做封面、用「一稿多吃」把定稿改成多平台版本，最后发布复盘。顺着流程条点「下一步」走，不必在左导航里找入口。',
  },
];
const markOnboardingSeen = (status: 'done' | 'skipped' | 'closed') => {
  // 先到先得：跳过/完成已写入时，关闭 watch 不再覆盖成 closed
  try { if (!localStorage.getItem(ONBOARDING_KEY)) localStorage.setItem(ONBOARDING_KEY, status); } catch { /* 隐私模式写不了也不阻塞 */ }
};
const finishOnboarding = (status: 'done' | 'skipped') => {
  markOnboardingSeen(status);
  onboardingOpen.value = false;
};
/** 点遮罩 / 关闭钮关掉也算已看，避免每次进今天页都弹 */
watch(onboardingOpen, (v, prev) => {
  if (prev && !v) markOnboardingSeen('closed');
});
onMounted(() => {
  try {
    if (!localStorage.getItem(ONBOARDING_KEY)) onboardingOpen.value = true;
  } catch { /* 读不了就当老用户，不弹 */ }
});
</script>
