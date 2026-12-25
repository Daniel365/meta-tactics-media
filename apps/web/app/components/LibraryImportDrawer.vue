<template>
  <!--
    #15 标题裁切：抽屉头 description 原来过长，在 lg 宽度下容易被单行截断，
    故缩短为一句；下方 tab 说明同理不再与 tab 挤同一行（见 tab 行注释）。
  -->
  <SideDrawer
    :model-value="modelValue"
    title="导入素材"
    description="各路入库都会在下方留下一条提取记录。"
    size="lg"
    storage-key="library-import"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="grid min-w-0 gap-3.5">
      <!--
        七个 tab：前六个是入口，最后一个是同一个记录列表的全量视图。
        记录不是第六个 tab 的私有物，而是各路共用的落库结果——所以五个入口 tab 下方
        都渲染同一个 IntakeRecordList，只是精简视图。
      -->
      <div class="flex min-w-0 flex-wrap items-center gap-1.5">
        <button
          v-for="t in tabs"
          :key="t.key"
          type="button"
          class="max-w-full whitespace-normal break-words rounded-full px-3 py-1 text-left text-[12.5px] leading-snug transition-colors"
          :class="tab === t.key ? 'bg-foreground font-medium text-background' : 'border border-border bg-card text-muted-foreground hover:text-foreground'"
          :aria-pressed="tab === t.key"
          :data-intake-tab="t.key"
          @click="switchTab(t.key)"
        >{{ t.label }}</button>
        <!--
          #15 根因：说明原来用 ml-auto 与 tab 挤同一行，只剩窄条宽度，
          长说明被挤压/裁切。改占整行、正常换行，标题与说明都不再被截断。
        -->
        <span class="w-full min-w-0 basis-full break-words text-[11.5px] leading-relaxed text-muted-foreground">{{ currentTab?.desc }}</span>
      </div>

      <!-- ⓪ 解析视频去水印：贴链接 → 解析标题/封面/无水印直链 → 下载或直接入库 -->
      <section v-if="tab === 'resolve'" class="grid min-w-0 gap-2">
        <VideoResolver
          :workspace-id="workspaceId"
          embed
          can-import
          @imported="onResolvedImported"
        />
      </section>

      <!-- ① 公开链接 -->
      <section v-else-if="tab === 'url'" class="grid min-w-0 gap-2">
        <Label label="作品链接">
          <Textarea
            :model-value="urlText"
            rows="5"
            placeholder="https://www.douyin.com/video/…&#10;https://www.xiaohongshu.com/explore/…&#10;一次贴多条：换行、逗号或空格分隔都行"
            @update:model-value="urlText = $event"
          />
        </Label>
        <p class="text-[11px] leading-relaxed text-muted-foreground">
          支持抖音 / 小红书 / 公众号 / B站 / YouTube / X 链接；仅接受 http(s) 开头的地址，其余条目会被剔除。
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" :disabled="busy || !urlCount" @click="submitUrl">
            <Download class="h-3.5 w-3.5" />{{ busy ? '提交中…' : '提取文稿' }}
          </Button>
          <Button size="sm" :disabled="busy || !urlText" @click="urlText = ''">清空</Button>
          <span v-if="urlError" class="text-[11.5px] text-destructive">{{ urlError }}</span>
          <span v-else-if="urlText" class="text-[11px] text-muted-foreground">
            {{ urlCount }} 条 · 剔除 {{ urlEntries.length - urlCount }}
          </span>
        </div>
      </section>

      <!-- ①b 文章解析：单篇/批量粘贴（每行一链）→ 逐篇状态 → 预览后保存进选题池/素材 -->
      <section v-else-if="tab === 'article'" class="grid min-w-0 gap-2">
        <Label label="文章链接（每行一条）">
          <Textarea
            :model-value="articleText"
            rows="5"
            placeholder="https://mp.weixin.qq.com/s/…&#10;https://juejin.cn/post/…&#10;https://zhuanlan.zhihu.com/p/…"
            @update:model-value="articleText = $event"
          />
        </Label>
        <p class="text-[11px] leading-relaxed text-muted-foreground">
          支持公众号 / 掘金 / 知乎等公开文章，一次最多 20 篇；解析只预览，保存后才进选题池/素材。
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" :disabled="articleBusy || articleSaving || !articleLineCount" @click="submitArticleParse">
            <FileText class="h-3.5 w-3.5" />{{ articleBusy ? '解析中…' : '解析文章' }}
          </Button>
          <Button
            v-if="articleSucceededCount"
            size="sm"
            :disabled="articleBusy || articleSaving"
            @click="saveArticleParsed"
          >
            <Save class="h-3.5 w-3.5" />{{ articleSaving ? '保存中…' : `保存 ${articleSucceededCount} 篇到选题池/素材` }}
          </Button>
          <Button size="sm" :disabled="articleBusy || articleSaving || !articleText" @click="resetArticle">清空</Button>
          <span v-if="articleError" class="text-[11.5px] text-destructive">{{ articleError }}</span>
          <span v-else-if="articleLineCount" class="text-[11px] text-muted-foreground">{{ articleLineCount }} 篇</span>
        </div>
        <ul v-if="articleRows.length" class="grid min-w-0 gap-1.5">
          <li
            v-for="(row, i) in articleRows"
            :key="`${i}-${row.url || row.input}`"
            class="min-w-0 rounded-lg border border-border bg-card px-3 py-2"
          >
            <div class="flex min-w-0 items-center gap-2">
              <Badge :tone="articleBadgeTone(row.status)">{{ articleStatusLabel(row.status) }}</Badge>
              <span class="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
                {{ row.preview?.title || row.url || row.input }}
              </span>
            </div>
            <p v-if="row.preview" class="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
              {{ row.preview.platform_label }}<template v-if="row.preview.publisher || row.preview.author"> · {{ row.preview.publisher || row.preview.author }}</template><template v-if="row.preview.word_count"> · {{ row.preview.word_count.toLocaleString('zh-CN') }} 字</template><template v-if="row.preview.image_count"> · {{ row.preview.image_count }} 图</template>
            </p>
            <p v-if="row.preview?.excerpt" class="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">
              {{ row.preview.excerpt }}
            </p>
            <p v-if="row.error" class="mt-1 text-[11.5px] leading-relaxed text-destructive">{{ row.error }}</p>
            <a
              v-if="row.preview?.canonical_url || row.url"
              :href="row.preview?.canonical_url || row.url"
              target="_blank"
              rel="noopener noreferrer"
              class="mt-1 block truncate text-[11px] text-muted-foreground underline-offset-2 hover:underline"
            >{{ row.preview?.canonical_url || row.url }}</a>
          </li>
        </ul>
      </section>

      <!-- ② 粘贴文稿 -->
      <section v-else-if="tab === 'text'" class="grid min-w-0 gap-2">
        <Label label="选题标题"><Input v-model="textForm.title" placeholder="例如：我用 3 个问题让 AI 一次写出能播的稿子" /></Label>
        <Label label="想法或完整文案">
          <Textarea
            v-model="textForm.body"
            rows="8"
            :placeholder="`把想法或完整文案粘进来（最多 ${TEXT_MAX} 字）`"
          />
        </Label>
        <div class="flex items-center justify-between">
          <Label label="使用说明（可选）" class="min-w-0 flex-1">
            <Input v-model="textForm.note" placeholder="例如：口播改写 / 作为选题参考" />
          </Label>
          <span class="ml-3 shrink-0 self-end font-mono text-[10.5px]" :class="textChars > TEXT_MAX ? 'text-destructive' : 'text-muted-foreground'">
            {{ textChars.toLocaleString('zh-CN') }} / {{ TEXT_MAX.toLocaleString('zh-CN') }}
          </span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" :disabled="busy || !textForm.body.trim() || textChars > TEXT_MAX" @click="submitText">
            <Save class="h-3.5 w-3.5" />{{ busy ? '保存中…' : '保存到素材库' }}
          </Button>
          <Button size="sm" :disabled="busy" @click="resetText">清空</Button>
          <span v-if="textError" class="text-[11.5px] text-destructive">{{ textError }}</span>
        </div>
      </section>

      <!-- ③ 本地文稿：前端读文本，后端只收文本（2MB 上限两端都判） -->
      <section v-else-if="tab === 'file'" class="grid min-w-0 gap-2">
        <Label label="导入本地 TXT / Markdown 素材">
          <input
            type="file"
            accept=".txt,.md,.markdown,text/plain,text/markdown"
            class="w-full min-w-0 max-w-full rounded-lg border border-input bg-background px-3 py-2 text-[12px] text-foreground file:mr-2 file:rounded-md file:border-0 file:bg-secondary file:px-2 file:py-1 file:text-[11.5px] file:text-secondary-foreground"
            data-intake-file
            @change="onFilePick"
          />
        </Label>
        <Label label="标题（可选，默认取文件名）"><Input v-model="fileForm.title" placeholder="留空则用文件名" /></Label>
        <p class="text-[11px] leading-relaxed text-muted-foreground">
          支持 .txt / .md，单文件不超过 2 MB。超过会明确报错，不会截断后冒充全文。
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" :disabled="busy || !fileForm.body" @click="submitFile">
            <FileText class="h-3.5 w-3.5" />{{ busy ? '导入中…' : '导入到素材库' }}
          </Button>
          <Button size="sm" :disabled="busy || !fileForm.body" @click="resetFile">清空</Button>
          <span v-if="fileForm.body" class="font-mono text-[10.5px] text-muted-foreground">
            {{ fileForm.body.length.toLocaleString('zh-CN') }} 字
          </span>
          <span v-if="fileError" class="text-[11.5px] text-destructive">{{ fileError }}</span>
        </div>
      </section>

      <!-- ④ 上传音视频：multipart → 后端临时文件 → job 转写 -->
      <section v-else-if="tab === 'media'" class="grid min-w-0 gap-2">
        <Label label="原视频或音频文件">
          <input
            type="file"
            accept=".mp4,.mov,.m4v,.mkv,.webm,.mp3,.m4a,.wav,.ogg,.aac,.flac"
            class="w-full min-w-0 max-w-full rounded-lg border border-input bg-background px-3 py-2 text-[12px] text-foreground file:mr-2 file:rounded-md file:border-0 file:bg-secondary file:px-2 file:py-1 file:text-[11.5px] file:text-secondary-foreground"
            data-intake-media
            @change="onMediaPick"
          />
        </Label>
        <p class="text-[11px] leading-relaxed text-muted-foreground">
          视频上限 60 分钟 / 160 MB，超限不会截断冒充全文；30 分钟未完成会停止并提示重试。
        </p>
        <Label label="原作品链接（可选）"><Input v-model="mediaForm.url" placeholder="https://…" /></Label>
        <Label label="文稿标题（可选）"><Input v-model="mediaForm.title" placeholder="留空则用文件名" /></Label>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" :disabled="busy || !mediaFile" @click="submitMedia">
            <Mic class="h-3.5 w-3.5" />{{ busy ? '上传中…' : '开始转写' }}
          </Button>
          <Button size="sm" :disabled="busy || !mediaFile" @click="resetMedia">清空</Button>
          <span v-if="mediaFile" class="min-w-0 break-all font-mono text-[10.5px] leading-relaxed text-muted-foreground">
            {{ mediaFile.name }} · {{ (mediaFile.size / 1024 / 1024).toFixed(1) }} MB
          </span>
          <span v-if="mediaError" class="text-[11.5px] text-destructive">{{ mediaError }}</span>
        </div>
        <p v-if="mediaUploading" class="text-[11px] leading-relaxed text-muted-foreground">
          正在上传并排队转写，完成后记录会自动从「转写中」变成「成功」。
        </p>
      </section>

      <!-- ⑤ 提取记录：全量视图（min-w-0 让长标题在抽屉内截断/换行，不撑破抽屉宽度） -->
      <div v-if="workspaceId" class="min-w-0">
        <IntakeRecordList
          :key="`records-${tab}`"
          :workspace-id="workspaceId"
          :full="tab === 'records'"
          @open="openRecord"
          @changed="emit('imported')"
        />
      </div>
    </div>

    <template #footer>
      <Button variant="ghost" size="sm" @click="emit('update:modelValue', false)">关闭</Button>
    </template>

    <!-- 二级视图：嵌套抽屉，一次 Esc 只关最上层 -->
    <IntakeRecordDetail
      v-if="workspaceId"
      v-model="detailOpen"
      :workspace-id="workspaceId"
      :record-id="detailId"
      @changed="emit('imported')"
    />
  </SideDrawer>
</template>

<script setup lang="ts">
import { Download, FileText, Mic, Save } from 'lucide-vue-next';
import VideoResolver from '~/components/resources/VideoResolver.vue';
import IntakeRecordList from '~/components/intake/IntakeRecordList.vue';
import IntakeRecordDetail from '~/components/intake/IntakeRecordDetail.vue';

/**
 * 导入素材抽屉（PRD §3，实现拆分 B1 / B2）。
 *
 * 七个 tab 只改「怎么把内容送进库」，落库结果全部收敛到 intake_records 一张表，
 * 因此每个入口 tab 下方都是同一个 IntakeRecordList —— 用户在哪一路导入，
 * 都能在同一个位置确认「这条进来了、状态是什么、点开看全文」。
 */

const TEXT_MAX = 20000;
const FILE_MAX_BYTES = 2 * 1024 * 1024;
const MEDIA_MAX_BYTES = 160 * 1024 * 1024;

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [boolean]; imported: [] }>();

const api = useApi();
/* useRuntimeConfig 必须在 setup 期间取；上传音视频的 fetch 在事件回调里跑，那里已经没有 Nuxt 上下文 */
const apiBase = useRuntimeConfig().public.apiBase as string;
/**
 * 必须是响应式读取，不能写成 `useWorkspace().value?.id` 取一次快照。
 *
 * 抽屉是常驻组件（destroyOnClose=false），只在首次渲染时求值的话，
 * 之后切换工作台、或首屏时 /auth/me 还没回来（此刻 id 是 undefined），
 * 这个值就永久停在旧值/空值上——提交时会打到别人的工作台或空 id，
 * 后端直接回 403「无权访问该工作台」。实测粘贴文稿就是这么挂的。
 */
const workspaceId = computed(() => useWorkspace().value?.id ?? '');

const tabs = [
  { key: 'resolve', label: '解析视频去水印', desc: '贴作品链接取回无水印原片，可直接入库' },
  { key: 'url', label: '公开链接', desc: '粘贴作品链接，提取标题、封面与口播全文' },
  { key: 'article', label: '文章解析', desc: '公众号/掘金/知乎文章单篇或批量粘贴，预览后保存进选题池/素材' },
  { key: 'text', label: '粘贴文稿', desc: '已经有文案了？直接存进素材库，不用再转写' },
  { key: 'file', label: '本地文稿', desc: '导入本机 .txt / .md，单文件不超过 2 MB' },
  { key: 'media', label: '上传音视频', desc: '上传原片，走本地 faster-whisper 转写' },
  { key: 'records', label: '提取记录', desc: '各路导入的全部记录，可筛选、搜索、看全文' },
] as const;
type TabKey = (typeof tabs)[number]['key'];

const tab = ref<TabKey>('resolve');
const currentTab = computed(() => tabs.find((t) => t.key === tab.value));

const busy = ref(false);
const switchTab = (k: TabKey) => {
  tab.value = k;
};

/* ---------- ① 公开链接 ---------- */

const urlText = ref('');
const urlError = ref('');

/** 逐行 / 逗号 / 分号 / 空格 / 顿号 均可分隔，一次贴一大批也不用手工整理 */
const urlEntries = computed(() =>
  Array.from(
    new Set(
      urlText.value
        .split(/[\s,，、;；]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ),
);
const urlCount = computed(() => urlEntries.value.filter((u) => /^https?:\/\/\S+$/i.test(u)).length);

const submitUrl = async () => {
  if (busy.value || !urlCount.value) return;
  urlError.value = '';
  busy.value = true;
  try {
    const res = await api.post<{ job_id: string; record_ids: string[]; credits: number; rejected?: string[] }>(
      `/workspaces/${workspaceId.value}/intake/url`,
      { url: urlText.value },
    );
    const n = Array.isArray(res?.record_ids) ? res.record_ids.length : 0;
    notify(`已提交 ${n} 条，进度见下方提取记录`);
    urlText.value = '';
    emit('imported');
  } catch (e: any) {
    // 平台不支持 / 链接格式不对：后端已经把中文原因放在 message 里，直接透传
    urlError.value = e?.message ?? '提交失败';
  } finally {
    busy.value = false;
  }
};

/* ---------- ①b 文章解析 ---------- */

interface ArticleRow {
  input: string;
  url: string;
  status: 'parsing' | 'succeeded' | 'failed' | 'saved' | 'duplicate';
  error?: string;
  preview?: {
    platform_label: string;
    title: string;
    author: string;
    publisher: string;
    word_count: number | null;
    excerpt: string;
    canonical_url: string;
    image_count: number;
  };
}

const articleText = ref('');
const articleError = ref('');
const articleBusy = ref(false);
const articleSaving = ref(false);
const articleRows = ref<ArticleRow[]>([]);

const articleLines = computed(() => articleText.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
const articleLineCount = computed(() => articleLines.value.length);
const articleSucceededCount = computed(() => articleRows.value.filter((r) => r.status === 'succeeded').length);

const articleStatusLabel = (s: ArticleRow['status']) =>
  ({ parsing: '解析中', succeeded: '可保存', failed: '失败', saved: '已保存', duplicate: '已在库' })[s];
const articleBadgeTone = (s: ArticleRow['status']) =>
  s === 'succeeded' || s === 'saved' ? 'success' : s === 'failed' ? 'danger' : 'muted';

const resetArticle = () => {
  articleText.value = '';
  articleError.value = '';
  articleRows.value = [];
};

const submitArticleParse = async () => {
  if (articleBusy.value || !articleLineCount.value) return;
  articleError.value = '';
  articleBusy.value = true;
  // 先逐篇亮「解析中」，后端逐篇结果回来再对齐替换（顺序与粘贴行一致）
  articleRows.value = articleLines.value.map((input) => ({ input, url: '', status: 'parsing' as const }));
  try {
    const res = await api.post<{ total: number; succeeded: number; failed: number; results: ArticleRow[] }>(
      `/workspaces/${encodeURIComponent(workspaceId.value)}/sources/article-parse`,
      { text: articleText.value },
    );
    articleRows.value = Array.isArray(res?.results) ? res.results : [];
    if (res?.succeeded) notify(`解析成功 ${res.succeeded} 篇，确认后保存`);
    else articleError.value = '没有解析成功的文章，原因见下方逐篇状态';
  } catch (e: any) {
    articleRows.value = articleLines.value.map((input) => ({
      input,
      url: '',
      status: 'failed' as const,
      error: e?.message ?? '解析失败',
    }));
    articleError.value = e?.message ?? '解析失败';
  } finally {
    articleBusy.value = false;
  }
};

const saveArticleParsed = async () => {
  const urls = articleRows.value.filter((r) => r.status === 'succeeded' && r.url).map((r) => r.url);
  if (articleSaving.value || !urls.length) return;
  articleError.value = '';
  articleSaving.value = true;
  try {
    // 只回传链接：后端重解析入库，不信任前端回传的标题/正文
    const res = await api.post<{ saved: number; duplicates: number; failed: number; results: ArticleRow[] }>(
      `/workspaces/${encodeURIComponent(workspaceId.value)}/sources/article-parse/save`,
      { urls },
    );
    const byUrl = new Map((res?.results ?? []).map((r) => [r.url, r]));
    articleRows.value = articleRows.value.map((row) => {
      const hit = row.url ? byUrl.get(row.url) : undefined;
      return hit ? { ...row, status: hit.status, error: hit.error, preview: hit.preview ?? row.preview } : row;
    });
    notify(`已保存 ${res?.saved ?? 0} 篇${res?.duplicates ? `，${res.duplicates} 篇已在库` : ''}`);
    emit('imported');
  } catch (e: any) {
    articleError.value = e?.message ?? '保存失败';
  } finally {
    articleSaving.value = false;
  }
};

/* ---------- ② 粘贴文稿 ---------- */

const textForm = reactive({ title: '', body: '', note: '' });
const textError = ref('');
const textChars = computed(() => textForm.body.length);

const resetText = () => {
  textForm.title = '';
  textForm.body = '';
  textForm.note = '';
  textError.value = '';
};

const submitText = async () => {
  if (busy.value) return;
  textError.value = '';
  if (textChars.value > TEXT_MAX) {
    textError.value = `正文超过 ${TEXT_MAX.toLocaleString('zh-CN')} 字，请拆分后再导入`;
    return;
  }
  busy.value = true;
  try {
    await api.post(`/workspaces/${workspaceId.value}/intake/text`, {
      title: textForm.title,
      body: textForm.body,
      note: textForm.note,
    });
    notify('已保存到素材库');
    resetText();
    emit('imported');
  } catch (e: any) {
    textError.value = e?.message ?? '保存失败';
  } finally {
    busy.value = false;
  }
};

/* ---------- ③ 本地文稿 ---------- */

const fileForm = reactive<{ title: string; body: string; file: File | null }>({ title: '', body: '', file: null });
const fileError = ref('');

const resetFile = () => {
  fileForm.title = '';
  fileForm.body = '';
  fileForm.file = null;
  fileError.value = '';
};

const onFilePick = async (ev: Event) => {
  fileError.value = '';
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0];
  if (!f) return;
  // 先判大小再读：2MB 的文件读进内存问题不大，但没必要的分配就不做
  if (f.size > FILE_MAX_BYTES) {
    fileError.value = '文件超过 2 MB，请拆分后再导入';
    fileForm.body = '';
    fileForm.file = null;
    input.value = '';
    return;
  }
  if (!/\.(txt|md|markdown)$/i.test(f.name) && !/^text\//.test(f.type)) {
    fileError.value = '只支持 .txt / .md 文本文件';
    input.value = '';
    return;
  }
  try {
    const text = await f.text();
    if (!text.trim()) {
      fileError.value = '文件内容为空';
      return;
    }
    fileForm.body = text;
    fileForm.file = f;
    if (!fileForm.title.trim()) fileForm.title = f.name.replace(/\.[^.]+$/, '');
  } catch (e: any) {
    fileError.value = e?.message ?? '文件读取失败';
  }
};

const submitFile = async () => {
  if (busy.value || !fileForm.body) return;
  fileError.value = '';
  busy.value = true;
  try {
    // 发原始文件而不是读出来的文本：后端按字节判 2MB 上限，
    // 前端读文本只用于即时提示字数，不能让它成为「先转码再校验」的绕过口子
    const fd = new FormData();
    if (fileForm.file) fd.append('file', fileForm.file);
    else fd.append('body', fileForm.body);
    if (fileForm.title.trim()) fd.append('title', fileForm.title.trim());

    const res = await fetch(`${apiBase}/workspaces/${workspaceId.value}/intake/file`, {
      method: 'POST',
      body: fd,
      credentials: 'include',
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.message ?? `导入失败（${res.status}）`);
    notify('已导入到素材库');
    resetFile();
    emit('imported');
  } catch (e: any) {
    fileError.value = e?.message ?? '导入失败';
  } finally {
    busy.value = false;
  }
};

/* ---------- ④ 上传音视频 ---------- */

const mediaForm = reactive({ url: '', title: '' });
const mediaFile = ref<File | null>(null);
const mediaError = ref('');
const mediaUploading = ref(false);

const resetMedia = () => {
  mediaForm.url = '';
  mediaForm.title = '';
  mediaFile.value = null;
  mediaError.value = '';
};

const onMediaPick = (ev: Event) => {
  mediaError.value = '';
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0] ?? null;
  if (f && f.size > MEDIA_MAX_BYTES) {
    // 超限不提交（PRD §3.4）：不静默砍时长，明确告诉用户超了哪条限制
    mediaError.value = '视频上限 60 分钟 / 160 MB，超限不会截断冒充全文';
    mediaFile.value = null;
    input.value = '';
    return;
  }
  mediaFile.value = f;
};

const submitMedia = async () => {
  if (busy.value || !mediaFile.value) return;
  mediaError.value = '';
  busy.value = true;
  mediaUploading.value = true;
  try {
    // multipart 而不是 base64：160MB 的 base64 会变成 ~213MB 的 JSON，浏览器和服务端都吃不消
    const fd = new FormData();
    fd.append('file', mediaFile.value);
    if (mediaForm.url.trim()) fd.append('url', mediaForm.url.trim());
    if (mediaForm.title.trim()) fd.append('title', mediaForm.title.trim());

    const res = await fetch(`${apiBase}/workspaces/${workspaceId.value}/intake/media`, {
      method: 'POST',
      body: fd,
      credentials: 'include',
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.message ?? `上传失败（${res.status}）`);
    notify('已开始转写，进度见下方提取记录');
    resetMedia();
    emit('imported');
  } catch (e: any) {
    mediaError.value = e?.message ?? '上传失败';
  } finally {
    busy.value = false;
    mediaUploading.value = false;
  }
};

/* ---------- ⑤ 记录详情（二级视图） ---------- */

const detailOpen = ref(false);
const detailId = ref('');

const openRecord = (id: string) => {
  detailId.value = id;
  detailOpen.value = true;
};

/* ---------- ⓪ 解析视频去水印 ---------- */

const onResolvedImported = () => {
  emit('imported');
};

/**
 * 打开抽屉时回到默认 tab，但不清表单——用户可能是去别的页面拿链接又回来了，
 * 清掉输入等于惩罚「中途离开」。表单在关闭时保留（SideDrawer 默认不销毁内容）。
 */
watch(
  () => props.modelValue,
  (open) => {
    if (!open) {
      detailOpen.value = false;
      urlError.value = '';
      articleError.value = '';
      textError.value = '';
      fileError.value = '';
      mediaError.value = '';
    }
  },
);
</script>
