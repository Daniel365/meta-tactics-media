<template>
  <div class="page-stack">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="grid gap-1">
        <h1 class="font-serif text-[24px] font-bold leading-[1.2] sm:text-[28px]">解析管理</h1>
        <p class="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
          粘贴作品链接去水印取回原片，粘贴文章链接解析公众号/掘金/知乎正文，粘贴主页链接采集账号资料。
        </p>
      </div>
      <span class="rounded-full bg-secondary px-2.5 py-1 font-mono text-[11px] text-muted-foreground">
        解析历史 {{ resolves.length }} 条
      </span>
    </div>

    <div class="flex flex-wrap gap-1.5 border-b border-border pb-2" role="tablist" aria-label="解析管理">
      <button
        v-for="t in tabs"
        :key="t.key"
        type="button"
        role="tab"
        :aria-selected="tab === t.key"
        :class="cn(
          'rounded-full px-3 py-1.5 text-[12.5px] transition-colors',
          tab === t.key ? 'bg-foreground font-medium text-background' : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
        )"
        @click="setTab(t.key)"
      >{{ t.label }}<span v-if="t.key === 'history' && resolves.length" class="ml-1 font-mono text-[10.5px] opacity-70">{{ resolves.length }}</span></button>
    </div>

    <template v-if="tab === 'video'">
      <VideoResolver :workspace-id="workspace?.id" :initial-url="reuseUrl" @imported="onImported" />
    </template>

    <template v-else-if="tab === 'article'">
      <Panel title="文章解析" description="公众号 / 掘金 / 知乎等公开文章，单篇或批量粘贴（每行一条）；5 篇以内直接解析，超过自动异步排队，预览后保存进选题池/素材。">
        <ArticleParsePanel :workspace-id="workspace?.id" />
      </Panel>
    </template>

    <template v-else-if="tab === 'profile'">
      <ProfileCollector :workspace-id="workspace?.id" @collected="loadResolves" />
    </template>

    <template v-else>
      <Panel title="解析历史" description="作品解析与主页采集的记录，可重新下载或回看资料。文章解析保存后进选题池/素材，不在这里列。">
        <template #actions>
          <Button size="sm" variant="ghost" :disabled="historyLoading" @click="loadResolves">刷新</Button>
        </template>

        <SkeletonRows v-if="historyLoading && !resolves.length" :count="5" />
        <div v-else-if="resolves.length" class="grid gap-1.5" data-resolve-history>
          <div
            v-for="r in resolves"
            :key="r.id"
            class="grid items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors"
            :class="r.download?.status === 'done' ? 'border-emerald-500/30 bg-emerald-500/[0.035]' : 'border-border'"
          >
            <img
              v-if="r.cover_url"
              :src="r.cover_url"
              :alt="r.title"
              class="h-10 w-10 rounded-md object-cover"
              referrerpolicy="no-referrer"
            />
            <span v-else class="grid h-10 w-10 place-items-center rounded-md bg-secondary text-[13px] font-bold">{{ (r.title || '?').slice(0, 1) }}</span>

            <div class="grid min-w-0 content-start gap-0.5">
              <div class="flex flex-wrap items-center gap-1.5">
                <span
                  class="rounded px-1.5 py-0.5 text-[10px] font-medium"
                  :class="r.kind === 'profile' ? 'bg-primary/10 text-primary' : 'bg-secondary text-secondary-foreground'"
                >{{ r.kind === 'profile' ? '主页' : '作品' }}</span>
                <span
                  v-if="r.download?.status === 'done'"
                  class="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400"
                >已下载</span>
                <strong class="truncate text-[12.5px]">{{ r.title || r.url }}</strong>
                <span v-if="r.kind === 'profile' && r.profile?.unique_id" class="font-mono text-[10.5px] text-muted-foreground">{{ r.profile.unique_id }}</span>
              </div>
              <p class="truncate text-[11px] text-muted-foreground">
                <template v-if="r.kind === 'profile'">
                  粉丝 {{ fmtNum(r.profile?.follower_count) }} · 获赞 {{ fmtNum(r.profile?.total_favorited) }} · 作品 {{ fmtNum(r.profile?.aweme_count) }}
                </template>
                <template v-else>
                  {{ platformText(r.platform) }}<template v-if="r.author"> · {{ r.author }}</template>
                  <template v-if="r.download?.status === 'done'"> · {{ r.download.quality }} · {{ (r.download.bytes / 1024 / 1024).toFixed(1) }}MB</template>
                  <template v-else-if="r.formats?.length"> · {{ r.formats.length }} 档清晰度</template>
                </template>
                · {{ formatTime(r.created_at) }}
              </p>
            </div>

            <div class="flex flex-wrap items-center justify-end gap-1.5">
              <button
                v-if="r.kind === 'video' && r.download?.status === 'done'"
                type="button"
                class="rounded-md bg-foreground px-2 py-1 text-[11.5px] font-medium text-background hover:opacity-90"
                @click="openPreview(r.download)"
              >在线预览</button>
              <a
                v-if="r.kind === 'video' && r.download?.status === 'done'"
                :href="`/api/resources/downloads/${r.download.id}/file`"
                class="rounded-md border border-border px-2 py-1 text-[11.5px] hover:border-ring/60"
              >下载</a>
              <button
                v-if="r.kind === 'video' && !r.download"
                type="button"
                class="rounded-md border border-border px-2 py-1 text-[11.5px] hover:border-ring/60"
                @click="reuse(r)"
              >去下载</button>
              <a
                v-if="r.url"
                :href="r.url"
                target="_blank"
                rel="noopener"
                class="rounded-md border border-border px-2 py-1 text-[11.5px] hover:border-ring/60"
              >{{ r.kind === 'profile' ? '打开主页 ↗' : '原作品 ↗' }}</a>
              <button
                type="button"
                class="rounded-md p-1 text-[11.5px] text-muted-foreground hover:bg-secondary hover:text-destructive"
                :aria-label="`删除${r.kind === 'profile' ? '主页' : '作品'}记录`"
                :title="r.download?.status === 'done' ? '仅删除解析记录，已下载文件保留；如需删文件请到对标账号清理' : '删除解析记录'"
                @click="removeResolve(r)"
              >
                <Trash2 class="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
        <Empty v-else mark="史" title="还没有解析记录" description="在「解析视频」或「主页采集」里解析一次，这里就会留下记录；文章解析在「解析文章」里保存进选题池。" />
      </Panel>
    </template>

    <!-- 本页预览 -->
    <Teleport to="body">
      <div v-if="preview" class="fixed inset-0 z-[130] flex flex-col bg-[#0b0b0d] text-white" role="dialog" aria-modal="true" @click.self="preview = null">
        <header class="flex h-12 shrink-0 items-center justify-between border-b border-white/10 px-4">
          <strong class="truncate text-[13px]">{{ preview.title || '原片预览' }}</strong>
          <button type="button" class="rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white" aria-label="关闭预览" @click="preview = null">
            <X class="h-5 w-5" />
          </button>
        </header>
        <div class="grid min-h-0 flex-1 place-items-center bg-black p-3">
          <video
            :key="preview.id"
            :src="`/api/resources/downloads/${preview.id}/stream`"
            controls autoplay playsinline preload="metadata"
            class="max-h-full max-w-full rounded-lg"
            @error="onPreviewError"
          />
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { Trash2, X } from 'lucide-vue-next';
import VideoResolver from '~/components/resources/VideoResolver.vue';
import ProfileCollector from '~/components/resources/ProfileCollector.vue';
import ArticleParsePanel from '~/components/ArticleParsePanel.vue';
import { fmtNum, formatTime, platformText } from '~/components/media/shared';
import { cn } from '~/lib/utils';

const api = useApi();
const workspace = useWorkspace();
const route = useRoute();

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中', running: '下载中', done: '已下载', error: '失败',
};

const tabs = [
  { key: 'video', label: '解析视频' },
  { key: 'article', label: '解析文章' },
  { key: 'profile', label: '主页采集' },
  { key: 'history', label: '解析历史' },
] as const;

/** tab 落 URL：从对标账号跳回来、刷新都能停在原来那一屏 */
const tab = ref<'video' | 'article' | 'profile' | 'history'>(
  (['video', 'article', 'profile', 'history'] as string[]).includes(String(route.query.tab))
    ? (route.query.tab as any)
    : 'video',
);
const setTab = (key: 'video' | 'article' | 'profile' | 'history') => {
  tab.value = key;
  navigateTo({ path: route.path, query: { ...route.query, tab: key } }, { replace: true });
};

const resolves = ref<any[]>([]);
const historyLoading = ref(false);
const preview = ref<any>(null);

const loadResolves = async () => {
  historyLoading.value = true;
  try {
    const res = await api.get<{ items: any[] }>(`/resources/resolves?workspace_id=${encodeURIComponent(workspace.value?.id ?? '')}&limit=50`);
    resolves.value = Array.isArray(res?.items) ? res.items : [];
  } catch {
    resolves.value = [];
  } finally {
    historyLoading.value = false;
  }
};

const onImported = () => { void loadResolves(); };

/**
 * 历史里的作品记录点「重新解析」：切回解析视频并预填链接，组件会自动解析一次。
 * 先清空再赋值：连点同一条时值必须真的变，watch 才会再触发一次。
 */
const reuseUrl = ref('');
const reuse = (r: any) => {
  setTab('video');
  reuseUrl.value = '';
  void nextTick(() => { reuseUrl.value = r.url; });
};

const openPreview = (d: any) => {
  if (d.status !== 'done') { notify(STATUS_LABEL[d.status] ?? '文件尚未就绪'); return; }
  preview.value = d;
};

const onPreviewError = () => {
  notify('视频加载失败，可能文件已被清理或格式不受支持，可重新下载后再预览');
};

const removeResolve = async (r: any) => {
  try {
    await api.del(`/resources/resolves/${r.id}`);
    resolves.value = resolves.value.filter((x) => x.id !== r.id);
    notify('记录已删除');
  } catch (e: any) {
    notify(e.message ?? '删除失败');
  }
};

watch(() => workspace.value?.id, () => { void loadResolves(); });
onMounted(() => { void loadResolves(); });
</script>
