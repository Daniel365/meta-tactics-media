<template>
  <div class="page-stack text-[14px]">
    <PageHeader
      title="生成记录"
      description="一稿多吃的全部产物都在这里：按类型、平台、状态筛选，点查看回一稿多吃继续编辑与预览。"
    >
      <template #actions>
        <Button size="sm" variant="primary" @click="navigateTo('/repurpose')">去一稿多吃 →</Button>
      </template>
    </PageHeader>

    <Panel>
      <div class="grid gap-3">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <Segmented v-model="formFilter" :options="formOptions" />
          <div class="flex flex-wrap items-center gap-2">
            <div class="w-[132px]">
              <Select v-model="platformFilter" aria-label="平台筛选">
                <option value="">全部平台</option>
                <option v-for="p in platformOptions" :key="p.key" :value="p.key">{{ p.label }}</option>
              </Select>
            </div>
            <div class="w-[132px]">
              <Select v-model="statusFilter" aria-label="状态筛选">
                <option value="">全部状态</option>
                <option v-for="s in statusOptions" :key="s.key" :value="s.key">{{ s.label }}</option>
              </Select>
            </div>
            <div class="w-[220px] max-w-full">
              <SearchBox
                v-model="keyword"
                placeholder="搜索标题 / 母稿（已加载）"
                aria-label="搜索生成记录"
              />
            </div>
          </div>
          <span class="ml-auto text-[12px] text-muted">共 {{ totalLabel }} 条</span>
        </div>

        <div v-if="listError" class="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-[12px] text-destructive">
          加载失败：{{ listError }} ·
          <button type="button" class="underline" @click="load(true)">重试</button>
        </div>
        <SkeletonRows v-else-if="showSkeleton" :count="5" />

        <template v-else>
          <div v-if="visibleRows.length" class="grid gap-2">
            <article
              v-for="r in visibleRows"
              :key="r.id"
              class="grid gap-1.5 rounded-[12px] border border-border p-3 transition-colors hover:border-ring/40"
            >
              <div class="flex flex-wrap items-center gap-2">
                <strong class="min-w-0 flex-1 truncate text-[13.5px]" :title="rowTitle(r)">{{ rowTitle(r) }}</strong>
                <Badge :tone="formTone(r)">{{ formLabel(r) }}</Badge>
                <Badge tone="outline">{{ platformText(r) }}</Badge>
                <Badge :tone="statusTone(r.status)">{{ statusLabel(r.status) }}</Badge>
              </div>
              <p class="flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] leading-relaxed text-muted">
                <span v-if="motherText(r)" class="min-w-0 max-w-[320px] truncate" :title="motherText(r)">母稿：{{ motherText(r) }}</span>
                <span v-if="skillModelText(r)" class="min-w-0 max-w-[320px] truncate" :title="skillModelText(r)">{{ skillModelText(r) }}</span>
                <span v-if="creditsText(r)">{{ creditsText(r) }}</span>
                <span>{{ timeText(r) }}</span>
              </p>
              <p v-if="r.error" class="text-[12px] text-destructive">{{ r.error }}</p>
              <div class="flex flex-wrap gap-1.5">
                <Button size="sm" variant="primary" @click="navigateTo({ path: '/repurpose', query: { output: r.id } })">查看</Button>
                <Button size="sm" :disabled="busyId === r.id" @click="copyText(r)">{{ busyId === r.id && busyAction === 'copy' ? '复制中…' : '复制文案' }}</Button>
                <Button size="sm" :disabled="busyId === r.id" @click="download(r)">{{ busyId === r.id && busyAction === 'download' ? '下载中…' : downloadLabel(r) }}</Button>
                <KnowledgeExportMenu :title="rowTitle(r)" :resolve_content="() => resolveRecordText(r)" />
                <Button size="sm" variant="destructive" class="ml-auto" :disabled="busyId === r.id" @click="askDelete(r)">删除</Button>
              </div>
            </article>
          </div>

          <Empty
            v-else-if="hasFilter"
            mark="记"
            title="没有匹配的生成记录"
            description="换个类型、平台或状态试试；搜索只在已加载的记录里找，加载更多后范围会变大。"
          >
            <Button size="sm" @click="clearFilters">清除筛选</Button>
          </Empty>
          <Empty
            v-else
            mark="记"
            title="还没有生成记录"
            description="去一稿多吃选一篇母稿，生成图卡笔记或富文本长文，产物会自动出现在这里。"
          >
            <Button size="sm" variant="primary" @click="navigateTo('/repurpose')">去一稿多吃 →</Button>
          </Empty>

          <div v-if="hasMore" class="flex justify-center pt-1">
            <Button size="sm" :disabled="loadingMore" @click="load(false)">{{ loadingMore ? '加载中…' : '加载更多' }}</Button>
          </div>
        </template>
      </div>
    </Panel>

    <Dialog
      v-model="deleteOpen"
      title="删除这条生成记录？"
      :description="deleteTarget ? `「${rowTitle(deleteTarget)}」删除后不可恢复，已消耗的积分不会因此退回。` : ''"
    >
      <div class="flex justify-end gap-2">
        <Button size="sm" :disabled="deleting" @click="deleteOpen = false">取消</Button>
        <Button size="sm" variant="destructive" :disabled="deleting" @click="confirmDelete">{{ deleting ? '删除中…' : '确认删除' }}</Button>
      </div>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
/**
 * 生成记录（总记录页）：一稿多吃产物的唯一历史入口。
 * 数据只认接口 GET /workspaces/:id/repurpose?form=&platform=&status=（可带 limit/offset）；
 * 成稿/成片/封面只预留类型徽标映射，接口不返回就不显示，不造假数据。
 * 搜索在已加载记录内做（接口未提供关键词参数），占位文案明示范围。
 */
import { normalizePlatform, platformLabel } from '~/constants/catalog';

const api = useApi();
const workspace = useWorkspace();

const PAGE_SIZE = 20;
const rows = ref<any[]>([]);
const total = ref<number | null>(null);
const hasMore = ref(false);
const loading = ref(false);
const loadingMore = ref(false);
const listError = ref('');
const showSkeleton = useDeferredLoading(loading);

const formFilter = ref('');
const platformFilter = ref('');
const statusFilter = ref('');
const keyword = ref('');

const busyId = ref('');
const busyAction = ref('');
const deleteOpen = ref(false);
const deleteTarget = ref<any>(null);
const deleting = ref(false);

const formOptions = [
  { key: '', label: '全部' },
  { key: 'card_note', label: '图卡笔记' },
  { key: 'rich_article', label: '富文本长文' },
];
/** 平台筛选项：一稿多吃实际会产出的平台，标签走 catalog 单一真源 */
const platformOptions = ['xiaohongshu', 'wechat', 'douyin', 'kuaishou', 'zhihu', 'toutiao', 'baijiahao', 'weibo', 'bilibili', 'juejin'].map(
  (key) => ({ key, label: platformLabel(key) }),
);
// 状态口径与后端一致：generating / ready / failed
const statusOptions = [
  { key: 'generating', label: '生成中' },
  { key: 'ready', label: '已完成' },
  { key: 'failed', label: '失败' },
];

const hasFilter = computed(() => Boolean(formFilter.value || platformFilter.value || statusFilter.value || keyword.value.trim()));
const totalLabel = computed(() => (total.value !== null ? total.value : rows.value.length));
const visibleRows = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return rows.value;
  return rows.value.filter((r) =>
    [rowTitle(r), motherText(r), platformText(r), formLabel(r)].join(' ').toLowerCase().includes(kw),
  );
});
const clearFilters = () => {
  formFilter.value = '';
  platformFilter.value = '';
  statusFilter.value = '';
  keyword.value = '';
};

/* ---------- 字段映射：兼容新形态字段与旧产物字段，不猜造值 ---------- */
const rowForm = (r: any): string => String(r?.form ?? r?.type ?? '');
const formLabel = (r: any): string => {
  const map: Record<string, string> = {
    card_note: '图卡笔记',
    rich_article: '富文本长文',
    // 预留：总记录将来聚合其它产物时直接认这些类型
    writing: '成稿',
    production: '成片',
    cover: '封面',
  };
  const form = rowForm(r);
  if (map[form]) return map[form];
  // 旧产物只有 format（平台 key）：小红书=图卡，其余按长文
  if (r?.format) return normalizePlatform(String(r.format)) === 'xiaohongshu' ? '图卡笔记' : '富文本长文';
  return form || '生成产物';
};
const formTone = (r: any): 'accent' | 'muted' | 'outline' =>
  formLabel(r) === '图卡笔记' ? 'accent' : formLabel(r) === '富文本长文' ? 'muted' : 'outline';
const rowTitle = (r: any): string =>
  String(r?.title ?? r?.payload?.title ?? '').trim() || '未命名产物';
const platformText = (r: any): string => {
  const key = String(r?.platform ?? r?.format ?? '');
  return key ? platformLabel(normalizePlatform(key)) : '未标注平台';
};
const statusLabel = (s: any): string =>
  ({ queued: '排队中', running: '生成中', generating: '生成中', success: '已完成', completed: '已完成', done: '已完成', ready: '已完成', failed: '失败', refunded: '已退分', draft: '草稿', planned: '待生成' } as Record<string, string>)[
    String(s ?? '')
  ] ?? (s ? String(s) : '已完成');
const statusTone = (s: any): 'success' | 'danger' | 'muted' | 'outline' => {
  const v = String(s ?? '');
  if (['success', 'completed', 'done', 'ready'].includes(v)) return 'success';
  if (v === 'failed') return 'danger';
  if (['running', 'generating', 'queued'].includes(v)) return 'outline';
  return 'muted';
};
const motherText = (r: any): string => {
  const title = r?.source_title ?? r?.mother_title ?? r?.content_title ?? r?.source?.title ?? r?.content?.title;
  if (title) return String(title);
  if (r?.source_id) return '解析保存的文章';
  if (r?.content_id) return '已确认稿件';
  return '';
};
const skillModelText = (r: any): string => {
  const skills = r?.skill_names ?? r?.skills ?? r?.skill_ids;
  const skillText = Array.isArray(skills) ? skills.filter(Boolean).join('、') : skills ? String(skills) : '';
  const models = [r?.text_model ?? r?.model, r?.image_model].filter(Boolean).join(' / ');
  return [skillText ? `技能：${skillText}` : '', models ? `模型：${models}` : ''].filter(Boolean).join(' · ');
};
const creditsText = (r: any): string => {
  const v = r?.credits ?? r?.credits_used ?? r?.cost_credits ?? r?.cost;
  return v === undefined || v === null || v === '' ? '' : `${v} 积分`;
};
const timeText = (r: any): string => {
  const raw = String(r?.created_at ?? r?.updated_at ?? '');
  return raw ? raw.slice(0, 16).replace('T', ' ') : '时间未标注';
};
const downloadLabel = (r: any): string => (formLabel(r) === '图卡笔记' ? '下载图卡图片' : '下载 HTML');

/* ---------- 列表加载（筛选走接口，分页/加载更多按 id 去重防重复） ---------- */
let loadSeq = 0;
const load = async (reset: boolean) => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  const seq = ++loadSeq;
  if (reset) loading.value = true;
  else loadingMore.value = true;
  listError.value = '';
  try {
    const params = new URLSearchParams();
    if (formFilter.value) params.set('form', formFilter.value);
    if (platformFilter.value) params.set('platform', platformFilter.value);
    if (statusFilter.value) params.set('status', statusFilter.value);
    params.set('limit', String(PAGE_SIZE));
    params.set('offset', String(reset ? 0 : rows.value.length));
    const data = await api.get<any>(`/workspaces/${id}/repurpose?${params.toString()}`);
    if (seq !== loadSeq) return;
    const list: any[] = Array.isArray(data) ? data : (data?.items ?? data?.records ?? data?.outputs ?? data?.list ?? []);
    const nextTotal = Array.isArray(data) ? null : (typeof data?.total === 'number' ? data.total : null);
    if (reset) {
      rows.value = list;
      total.value = nextTotal;
    } else {
      const seen = new Set(rows.value.map((r) => r.id));
      const fresh = list.filter((r) => !seen.has(r.id));
      rows.value = [...rows.value, ...fresh];
      if (nextTotal !== null) total.value = nextTotal;
      if (!fresh.length) {
        hasMore.value = false;
        return;
      }
    }
    hasMore.value = total.value !== null ? rows.value.length < total.value : list.length >= PAGE_SIZE;
  } catch (e: any) {
    if (seq !== loadSeq) return;
    if (reset) rows.value = [];
    listError.value = e?.message ?? '生成记录加载失败';
    hasMore.value = false;
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
      loadingMore.value = false;
    }
  }
};

/* ---------- 复制文案：列表缺正文时拉详情，图卡拼标题/文案/话题，长文拼标题/摘要/块文本 ---------- */
const parsePayload = (r: any): any => {
  const p = r?.payload ?? r;
  if (typeof p === 'string') {
    try { return JSON.parse(p); } catch { return {}; }
  }
  return p ?? {};
};
const composeCopyText = (r: any): string => {
  const p = parsePayload(r);
  if (formLabel(r) === '图卡笔记') {
    const tags = Array.isArray(p.tags) ? p.tags.filter(Boolean).map((t: string) => `#${String(t).replace(/^#/, '')}`).join(' ') : '';
    const cardText = Array.isArray(p.cards)
      ? p.cards.map((c: any) => [c?.heading, c?.text].filter(Boolean).join('\n')).filter(Boolean).join('\n\n')
      : '';
    return [rowTitle(r), p.caption ?? r?.caption ?? '', tags, cardText].filter(Boolean).join('\n\n').trim();
  }
  const blockText = Array.isArray(p.blocks)
    ? p.blocks
        .map((b: any) => {
          if (b?.type === 'list') return (b.items ?? []).map((i: string) => `- ${i}`).join('\n');
          if (b?.type === 'image') return b.caption ? `[图] ${b.caption}` : '';
          if (b?.type === 'divider') return '---';
          return b?.text ?? '';
        })
        .filter(Boolean)
        .join('\n\n')
    : '';
  return [rowTitle(r), p.digest ?? r?.digest ?? '', blockText || p.body || r?.body || ''].filter(Boolean).join('\n\n').trim();
};
/** 复制与导出到知识库共用：列表行通常只有标题，只有标题时拉详情再拼，避免拿到空文案还报成功 */
const resolveRecordText = async (r: any): Promise<string> => {
  let text = composeCopyText(r);
  if (text === rowTitle(r) || !text) {
    const detail = await api.get<any>(`/workspaces/${workspace.value?.id}/repurpose/${r.id}`);
    text = composeCopyText({ ...r, ...detail });
  }
  return text;
};
const copyText = async (r: any) => {
  busyId.value = r.id;
  busyAction.value = 'copy';
  try {
    const text = await resolveRecordText(r);
    if (!text) {
      notify('这条记录还没有可复制的文案');
      return;
    }
    await navigator.clipboard.writeText(text);
    notify('文案已复制');
  } catch (e: any) {
    notify(e?.message ?? '复制失败，请打开查看后手动复制');
  } finally {
    busyId.value = '';
    busyAction.value = '';
  }
};

/* ---------- 下载：统一走 preview 接口，按返回类型分发 ---------- */
const safeFileName = (name: string) => (name || '生成记录').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
const saveBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};
const saveImageUrl = async (url: string, filename: string): Promise<boolean> => {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(String(res.status));
    saveBlob(await res.blob(), filename);
    return true;
  } catch {
    // 跨域图拿不到 blob 时新开标签让用户右键保存，不假装下载成功
    window.open(url, '_blank', 'noopener');
    return false;
  }
};
const download = async (r: any) => {
  const wsId = workspace.value?.id;
  if (!wsId) return;
  busyId.value = r.id;
  busyAction.value = 'download';
  try {
    // 图卡：拉详情逐张下载卡图（含本地排版的 data: SVG），没出图才落预览 HTML 并明示
    if (formLabel(r) === '图卡笔记') {
      const detail = await api.get<any>(`/workspaces/${wsId}/repurpose/${r.id}`);
      const p = parsePayload(detail);
      const images: string[] = (Array.isArray(p.cards) ? p.cards.map((c: any) => c?.image_url) : []).filter(Boolean);
      if (images.length) {
        const base = safeFileName(rowTitle(r));
        let opened = 0;
        for (let i = 0; i < images.length; i++) {
          const ext = images[i].startsWith('data:image/svg') ? 'svg' : images[i].startsWith('data:image/png') ? 'png' : images[i].startsWith('data:image/jpeg') ? 'jpg' : 'png';
          if (!(await saveImageUrl(images[i], `${base}-${i + 1}.${ext}`))) opened++;
        }
        notify(opened ? `已下载 ${images.length - opened} 张，${opened} 张已在新标签打开` : `已下载 ${images.length} 张图卡图片`);
        return;
      }
      notify('图卡尚未出图，已改为下载预览 HTML');
    }
    const apiBase = useRuntimeConfig().public.apiBase || '/api';
    const res = await fetch(`${apiBase}/workspaces/${wsId}/repurpose/${r.id}/preview`, { credentials: 'include' });
    if (!res.ok) throw new Error(`预览接口返回 ${res.status}`);
    const contentType = res.headers.get('content-type') ?? '';
    const base = safeFileName(rowTitle(r));

    if (contentType.startsWith('image/')) {
      const ext = contentType.split('/')[1]?.split(';')[0] || 'png';
      saveBlob(await res.blob(), `${base}.${ext}`);
      notify('图片已下载');
      return;
    }

    const text = await res.text();
    if (contentType.includes('application/json')) {
      let data: any = null;
      try { data = JSON.parse(text); } catch { /* 落到 HTML 分支 */ }
      if (data) {
        const p = parsePayload(data);
        const images: string[] = [
          ...(Array.isArray(p.cards) ? p.cards.map((c: any) => c?.image_url) : []),
          ...(Array.isArray(data.images) ? data.images.map((i: any) => (typeof i === 'string' ? i : i?.image_url ?? i?.url)) : []),
          p.cover?.image_url,
        ].filter(Boolean);
        if (formLabel(r) === '图卡笔记' && images.length) {
          let opened = 0;
          for (let i = 0; i < images.length; i++) {
            if (!(await saveImageUrl(images[i], `${base}-${i + 1}.png`))) opened++;
          }
          notify(opened ? `已下载 ${images.length - opened} 张，${opened} 张已在新标签打开` : `已下载 ${images.length} 张图卡图片`);
          return;
        }
        const html = data.html ?? data.preview_html;
        if (html) {
          saveBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), `${base}.html`);
          notify('HTML 已下载');
          return;
        }
        throw new Error('预览接口没有返回可下载内容');
      }
    }

    // HTML 预览：图卡优先抽图下载，抽不到图才落 HTML 并明示
    if (formLabel(r) === '图卡笔记') {
      const doc = new DOMParser().parseFromString(text, 'text/html');
      const srcs = Array.from(doc.querySelectorAll('img'))
        .map((img) => img.getAttribute('src') ?? '')
        .filter((src) => !!src);
      if (srcs.length) {
        let opened = 0;
        for (let i = 0; i < srcs.length; i++) {
          if (!(await saveImageUrl(srcs[i], `${base}-${i + 1}.${srcs[i].startsWith('data:image/svg') ? 'svg' : 'png'}`))) opened++;
        }
        notify(opened ? `已下载 ${srcs.length - opened} 张，${opened} 张已在新标签打开` : `已下载 ${srcs.length} 张图卡图片`);
        return;
      }
      saveBlob(new Blob([text], { type: 'text/html;charset=utf-8' }), `${base}.html`);
      notify('图卡图片尚未就绪，已改为下载预览 HTML');
      return;
    }
    saveBlob(new Blob([text], { type: 'text/html;charset=utf-8' }), `${base}.html`);
    notify('HTML 已下载');
  } catch (e: any) {
    notify(e?.message ?? '下载失败');
  } finally {
    busyId.value = '';
    busyAction.value = '';
  }
};

/* ---------- 删除：二次确认，成功后本地移除 ---------- */
const askDelete = (r: any) => {
  deleteTarget.value = r;
  deleteOpen.value = true;
};
const confirmDelete = async () => {
  const r = deleteTarget.value;
  const wsId = workspace.value?.id;
  if (!r || !wsId) return;
  deleting.value = true;
  try {
    await api.del(`/workspaces/${wsId}/repurpose/${r.id}`);
    rows.value = rows.value.filter((x) => x.id !== r.id);
    if (total.value !== null && total.value > 0) total.value -= 1;
    deleteOpen.value = false;
    deleteTarget.value = null;
    notify('已删除这条生成记录');
  } catch (e: any) {
    notify(e?.message ?? '删除失败');
  } finally {
    deleting.value = false;
  }
};

watch([formFilter, platformFilter, statusFilter], () => load(true));
watch(() => workspace.value?.id, (id, prev) => {
  if (id && id !== prev) load(true);
});
onMounted(() => load(true));
</script>
