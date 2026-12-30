<template>
  <Dialog
    v-model="visible"
    :title="dialogTitle"
    description="把这份内容交给本机浏览器里的 MultiPost 扩展，在已登录的平台上自动填写发布页。"
    class="sm:max-w-2xl" data-publish-drawer
  >
    <div v-if="loading" class="grid gap-2">
      <SkeletonRows :count="4" />
    </div>

    <!-- 已交给扩展 / 逐平台回执 -->
    <div v-else-if="result" class="grid gap-3" data-publish-result :data-job-status="result.status">
      <div
        class="rounded-[10px] border px-3 py-2"
        :class="result.status === 'done' ? 'border-success/40 bg-success/10' : result.status === 'partial' ? 'border-warning/40 bg-warning/10' : 'border-border bg-secondary/30'"
      >
        <p class="text-[12.5px] font-semibold text-ink">{{ resultHeadline }}</p>
        <p class="mt-1 text-[11.5px] leading-relaxed text-muted">
          <template v-if="result.status === 'done'">扩展回执：全部平台发布成功。</template>
          <template v-else-if="result.status === 'partial'">扩展回执：部分平台成功，其余平台可点「重试」单独重发。</template>
          <template v-else-if="result.status === 'failed' && !resultPolling">没有平台接收成功，检查账号 / 扩展后可点「重试」。</template>
          <template v-else>
            扩展弹窗已打开，正在逐个平台打开页面并填写内容。
            {{ result.mode === 'auto' ? '「自动提交」模式下扩展会尝试自动点发布，请留意各平台标签页。' : '当前为「只填写不提交」，请到各平台标签页检查后手动提交。' }}
          </template>
        </p>
      </div>
      <ul class="grid gap-1.5" data-publish-result-items>
        <li v-for="it in result.items" :key="it.id" class="grid gap-1 rounded-[10px] border border-border px-3 py-2 text-[12.5px]">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="min-w-0 flex-1 truncate">
              {{ it.label }}<span v-if="it.account_id" class="text-muted"> · ID {{ it.account_id }}</span>
            </span>
            <div class="flex items-center gap-1.5">
              <Badge :tone="itemTone(it.status)">{{ itemStatusLabel(it.status) }}</Badge>
              <Button v-if="it.status !== 'success'" size="sm" :disabled="busy" data-publish-retry-item @click="retryItem(it)">重试</Button>
            </div>
          </div>
          <p v-if="it.status === 'failed' && it.error" class="text-[11.5px] leading-relaxed text-destructive">{{ it.error }}</p>
          <a
            v-if="it.result?.url" :href="it.result.url" target="_blank" rel="noopener noreferrer"
            class="truncate text-[11.5px] text-accent hover:underline"
          >{{ it.result.url }}</a>
        </li>
      </ul>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-[11px] leading-relaxed text-muted">是否真正提交成功以平台回执为准；没有回执的平台保持「已交给扩展」。</p>
        <span v-if="resultPolling" class="text-[11.5px] text-muted" data-publish-polling>等待逐平台回执…</span>
      </div>
    </div>

    <div v-else class="grid gap-3">
      <div v-if="basePre" class="rounded-[10px] border border-border bg-secondary/30 px-3 py-2 text-[12px]">
        <div class="flex flex-wrap items-center gap-1.5">
          <Badge tone="outline">{{ basePre.source.content_kind_label }}</Badge>
          <span class="min-w-0 flex-1 truncate font-semibold">{{ basePre.source.default_title }}</span>
        </div>
        <p v-if="basePre.source.media_missing" class="mt-1 text-[11.5px] leading-relaxed text-destructive">{{ basePre.source.media_missing }}</p>
      </div>

      <!-- 扩展状态 -->
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border px-3 py-2 text-[12px]">
        <div class="flex flex-wrap items-center gap-2">
          <Badge :tone="bridgeTone">{{ bridgeLabel }}</Badge>
          <span class="text-muted">{{ bridgeHint }}</span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <Button v-if="bridgeStatus === 'untrusted'" size="sm" variant="primary" @click="navigateTo(pluginPath)">
            去插件详情授权
          </Button>
          <Button
            v-else-if="bridgeStatus === 'not-installed' || bridgeStatus === 'error'" size="sm" variant="primary" data-drawer-install-guide
            @click="navigateTo(pluginPath)"
          >去插件详情安装</Button>
          <Button v-else size="sm" variant="ghost" data-drawer-install-guide @click="navigateTo(pluginPath)">插件详情</Button>
          <Button v-if="bridgeStatus === 'not-installed' || bridgeStatus === 'error'" size="sm" variant="ghost" @click="redetectBridge">重新检测</Button>
          <Button size="sm" variant="ghost" data-drawer-fingerprint @click="fpOpen = true">指纹浏览器</Button>
        </div>
      </div>

      <!-- 平台选择 -->
      <div class="grid gap-1.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[12px] font-medium text-muted">发布到哪些平台</span>
          <button type="button" class="text-[11.5px] text-accent hover:underline" data-goto-distribute @click="navigateTo(pluginPath)">管理账号绑定 →</button>
        </div>
        <ChipGroup
          v-model="selected" multiple :options="chipOptions" empty-text="当前内容没有可发布的平台"
          @update:model-value="onSelectedChange"
        />
        <p v-if="unboundLabels.length" class="text-[11.5px] leading-relaxed text-muted" data-unbound-hint>
          这些平台还没绑定账号，暂不可选：{{ unboundLabels.join('、') }}。
          <button type="button" class="text-accent hover:underline" @click="navigateTo(pluginPath)">去插件详情绑定</button>
        </p>
        <p v-if="basePre && !basePre.available.length" class="text-[11.5px] leading-relaxed text-muted">
          这类内容（{{ basePre.source.content_kind_label }}）暂无可用的发布平台。
        </p>
      </div>

      <!-- 文案 -->
      <div class="grid gap-2.5">
        <Label label="标题">
          <Input v-model="title" size="sm" maxlength="200" placeholder="发布标题" @update:model-value="onTextChange" />
        </Label>
        <Label :label="contentLabel">
          <Textarea v-model="content" rows="5" maxlength="20000" placeholder="发布正文 / 简介" @update:model-value="onTextChange" />
        </Label>
        <Label label="标签（逗号分隔，选填）">
          <Input v-model="tagsInput" size="sm" placeholder="例如：AI, 效率工具" @update:model-value="onTagsChange" />
        </Label>
        <div class="grid gap-1.5">
          <span class="text-[12px] font-medium text-muted">发布模式</span>
          <Segmented
            v-model="mode"
            :options="[{ key: 'fill', label: '只填写不提交' }, { key: 'auto', label: '自动提交' }]"
            @update:model-value="modeTouched = true"
          />
          <p class="text-[11px] leading-relaxed text-muted">两种模式都会打开发布页并自动填好内容；「自动提交」会再尝试替你在平台页点发布，部分平台需要额外手动确认。</p>
        </div>
      </div>

      <!-- 预检 -->
      <div v-if="selected.length" class="grid gap-1.5" data-publish-preflight>
        <div class="flex items-center gap-2 text-[12px] font-medium text-muted">
          <span>发布前预检</span>
          <span v-if="preBusy" class="text-[11px] font-normal">检查中…</span>
        </div>
        <div
          v-for="pl in selectedChecks" :key="pl.platform"
          class="grid gap-1 rounded-[10px] border px-3 py-2 text-[12px]"
          :class="pl.blockers.length ? 'border-destructive/40 bg-destructive/5' : 'border-border'"
          :data-preflight-platform="pl.platform"
        >
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold">{{ pl.label }}</span>
            <span v-if="pl.account" class="text-[11.5px] text-muted">@{{ pl.account.nickname }}（{{ pl.account.detect_source_label }}）</span>
            <Badge v-if="pl.blockers.length" tone="danger">不可发布</Badge>
            <Badge v-else-if="pl.warnings.length" tone="outline">可发布 · 有提醒</Badge>
            <Badge v-else tone="success">可发布</Badge>
            <Badge v-if="pl.compliance" :tone="pl.compliance.verdict === 'pass' ? 'success' : pl.compliance.verdict === 'blocked' ? 'danger' : 'outline'">
              合规 {{ complianceLabel(pl.compliance.verdict) }}
            </Badge>
          </div>
          <p v-for="b in pl.blockers" :key="b.code + b.message" class="text-[11.5px] leading-relaxed text-destructive">✕ {{ b.message }}</p>
          <p v-for="w in pl.warnings" :key="w.code + w.message" class="text-[11.5px] leading-relaxed text-muted">! {{ w.message }}</p>
          <p v-if="pl.compliance?.top?.length" class="text-[11px] leading-relaxed text-muted">
            命中：{{ pl.compliance.top.map((h) => `${h.word}（${levelLabel(h.level)}）`).join('、') }}
          </p>
        </div>
      </div>
    </div>

    <p v-if="errorMsg" class="mt-3 rounded-[8px] border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-[11.5px] leading-relaxed text-destructive" data-publish-error>{{ errorMsg }}</p>

    <template #footer>
      <template v-if="result">
        <Button
          v-if="result.items.some((it) => it.status !== 'success')"
          size="sm" :disabled="busy" data-publish-retry-all @click="retryUnsuccessful"
        >{{ busy ? '重试中…' : '重试未成功平台' }}</Button>
        <Button size="sm" variant="primary" @click="visible = false">完成</Button>
      </template>
      <template v-else>
        <Button size="sm" @click="visible = false">取消</Button>
        <Button size="sm" variant="primary" :disabled="busy || loading || !selected.length || !canSubmit" data-publish-submit @click="submit">
          <Send class="h-3.5 w-3.5" />{{ busy ? '发布中…' : '一键发布' }}
        </Button>
      </template>
    </template>
  </Dialog>

  <PublishFingerprintBrowserDialog v-model="fpOpen" />
</template>

<script setup lang="ts">
/**
 * 一键发布弹窗：从成片 / 一稿多吃 / 成稿页内联打开，也供 /distribute 使用（含重试模式）。
 *
 * 发布顺序（任何一步失败都不建任务、不触发扩展）：
 *   1. 确保 MultiPost 扩展已连接并授权
 *   2. 读扩展当前账号，与绑定信息比对（不一致 / 没读到登录态 → 拦截）
 *   3. 后端 preflight（平台支持、素材、账号、违禁词）+ 扩展平台清单比对（版本不支持 → 拦截）
 *   4. 建发布任务（或 P1：按旧任务重试）→ 签名媒体直链
 *   5. bridge.publish(sync_data) → 扩展回执「收到」→ 回写 sent
 *   6. P1：轮询 MULTIPOST_EXTENSION_GET_PUBLISH_RESULTS 收逐平台回执 → success / failed(reason)
 *      原版扩展没有回执通道，读不到就保持 sent。
 */
import { Send } from 'lucide-vue-next';
import type {
  PublishAccount, PublishItemStatus, PublishJob, PublishJobItem, PublishMeta, PublishPlatformMeta,
  PublishPreflightResult,
} from '~/composables/usePublish';

/** 逐平台回执轮询窗口（毫秒）：扩展打开发布页 + 填表需要时间，超过就保持 sent */
const RESULT_POLL_WINDOW_MS = 45_000;

const props = defineProps<{
  modelValue: boolean;
  sourceType: 'production' | 'repurpose' | 'content' | '';
  sourceId: string;
  /** P1：重试模式，传入旧发布记录 id；来源 / 文案 / 需重发的平台从旧任务恢复 */
  retryJobId?: string;
}>();
const emit = defineEmits<{ 'update:modelValue': [boolean]; done: [] }>();

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
});

const workspace = useWorkspace();
const api = useApi();
const publishApi = usePublish();
const bridge = useMultiPostBridge();
const { status: bridgeStatus, version: bridgeVersion, message: bridgeMessage } = bridge;

const loading = ref(false);
const busy = ref(false);
const meta = ref<PublishMeta | null>(null);
const accounts = ref<PublishAccount[]>([]);
const fpOpen = ref(false);
const pluginCenter = usePluginCenter();
const extensionPlugin = computed(() =>
  pluginCenter.plugins.value.find(
    (p: any) => p.type === 'extension_guide' || p.runtime === 'browser_extension'
      || (p.capabilities ?? []).some((c: string) => c.startsWith('publish.browser-extension')),
  ) ?? null,
);
const pluginPath = computed(() =>
  extensionPlugin.value ? `/plugins/${encodeURIComponent(extensionPlugin.value.id)}` : '/plugins',
);
const basePre = ref<PublishPreflightResult | null>(null);
const pre = ref<PublishPreflightResult | null>(null);
const preBusy = ref(false);
const selected = ref<string[]>([]);
const title = ref('');
const content = ref('');
const tagsInput = ref('');
const mode = ref<'fill' | 'auto'>('fill');
const modeTouched = ref(false);
const tagsTouched = ref(false);
const errorMsg = ref('');
const result = ref<PublishJob | null>(null);
const resultPolling = ref(false);
const effectiveSource = ref<{ type: string; id: string }>({ type: '', id: '' });

let preTimer: ReturnType<typeof setTimeout> | null = null;
let preRun = 0;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollRun = 0;

const wsId = computed(() => workspace.value?.id ?? '');
const platformsMeta = computed<PublishPlatformMeta[]>(() => meta.value?.platforms ?? []);

const dialogTitle = computed(() => (
  props.retryJobId ? '重试发布'
    : props.sourceType === 'production' ? '发布成片'
      : props.sourceType === 'repurpose' ? '发布多端内容'
        : '发布稿件'
));

const contentLabel = computed(() => {
  const kind = basePre.value?.source.content_kind;
  if (kind === 'video') return '视频文案 / 简介';
  if (kind === 'article') return '正文（Markdown，自动转富文本）';
  return '正文';
});

const bridgeLabel = computed(() => ({
  unknown: '检测扩展中',
  checking: '检测扩展中',
  'not-installed': '未安装扩展',
  untrusted: '未授权本站点',
  connected: '扩展已连接',
  error: '扩展异常',
} as Record<string, string>)[bridgeStatus.value] ?? bridgeStatus.value);

const bridgeTone = computed<'accent' | 'muted' | 'success' | 'danger' | 'outline'>(() => ({
  connected: 'success',
  untrusted: 'accent',
  error: 'danger',
} as Record<string, 'accent' | 'muted' | 'success' | 'danger' | 'outline'>)[bridgeStatus.value] ?? 'muted');

const bridgeHint = computed(() => {
  switch (bridgeStatus.value) {
    case 'connected': return `MultiPost 扩展${bridgeVersion.value ? ` v${bridgeVersion.value}` : ''} 已连接`;
    case 'untrusted': return '去插件详情点「授权本站点」并在扩展弹窗里确认';
    case 'not-installed': return '先在浏览器安装 / 启用 MultiPost-Extension，再刷新本页';
    case 'error': return bridgeMessage.value || '扩展未就绪，请刷新重试';
    default: return '正在检测 MultiPost 扩展…';
  }
});

const boundPlatformKeys = computed(() => new Set(accounts.value.map((a) => a.platform)));

const chipOptions = computed(() => (basePre.value?.available ?? []).map((key) => {
  const p = platformsMeta.value.find((x) => x.key === key);
  const acc = accounts.value.find((a) => a.platform === key);
  return {
    key,
    label: p?.label ?? key,
    hint: acc ? `已绑定：${acc.nickname}` : '未绑定账号，去插件详情绑定',
    disabled: !acc,
  };
}));

const unboundLabels = computed(() => (basePre.value?.available ?? [])
  .filter((key) => !boundPlatformKeys.value.has(key))
  .map((key) => platformsMeta.value.find((x) => x.key === key)?.label ?? key));

const selectedChecks = computed(() => {
  const list = pre.value?.platforms ?? [];
  const sel = new Set(selected.value);
  return list.filter((p) => sel.has(p.platform));
});

const canSubmit = computed(() => {
  if (preBusy.value || !pre.value) return false;
  const map = new Map(pre.value.platforms.map((p) => [p.platform, p]));
  return selected.value.length > 0 && selected.value.every((k) => {
    const pl = map.get(k);
    return !!pl && pl.blockers.length === 0;
  });
});

const itemStatusLabel = (s: PublishItemStatus | string) => ({
  pending: '待发送', sent: '已交给扩展', success: '已确认发布', failed: '失败',
} as Record<string, string>)[s] ?? s;
const itemTone = (s: PublishItemStatus | string): 'success' | 'danger' | 'outline' | 'muted' => (
  s === 'success' ? 'success' : s === 'failed' ? 'danger' : s === 'sent' ? 'outline' : 'muted'
);
const complianceLabel = (v: string) => ({ pass: '通过', review: '需复审', blocked: '拦截' } as Record<string, string>)[v] ?? v;
const levelLabel = (l: string) => ({ block: '必拦', warn: '建议改写', info: '提示' } as Record<string, string>)[l] ?? l;

const resultHeadline = computed(() => {
  const st = result.value?.status;
  if (st === 'done') return '发布成功';
  if (st === 'partial') return '部分平台发布成功';
  if (st === 'failed' && !resultPolling.value) return '发布未成功';
  return '已交给 MultiPost 扩展';
});

const parseTags = (text: string) => String(text ?? '').split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean).slice(0, 12);

const overridesPayload = () => ({
  title: title.value,
  content: content.value,
  tags: parseTags(tagsInput.value),
});

const runPreflight = async () => {
  const id = wsId.value;
  const src = effectiveSource.value;
  if (!id || !src.type || !src.id) return;
  const run = ++preRun;
  preBusy.value = true;
  try {
    const res = await publishApi.preflight(id, {
      source_type: src.type,
      source_id: src.id,
      platforms: [...selected.value],
      overrides: overridesPayload(),
    });
    if (run === preRun) pre.value = res;
  } catch (e: any) {
    if (run === preRun) errorMsg.value = e?.message ?? '预检失败';
  } finally {
    if (run === preRun) preBusy.value = false;
  }
};

const schedulePreflight = () => {
  if (preTimer) clearTimeout(preTimer);
  preTimer = setTimeout(() => { runPreflight(); }, 350);
};

const onSelectedChange = () => {
  errorMsg.value = '';
  runPreflight();
};
const onTextChange = () => {
  errorMsg.value = '';
  schedulePreflight();
};
const onTagsChange = () => {
  tagsTouched.value = true;
  errorMsg.value = '';
  schedulePreflight();
};

const loadPluginDefaults = async () => {
  try {
    await pluginCenter.refresh();
    const cfg = extensionPlugin.value?.config ?? {};
    if (!modeTouched.value && (cfg.default_mode === 'auto' || cfg.default_mode === 'fill')) mode.value = cfg.default_mode;
    if (!tagsTouched.value && typeof cfg.default_tags === 'string' && cfg.default_tags.trim() && !tagsInput.value.trim()) {
      tagsInput.value = cfg.default_tags.trim();
    }
  } catch { /* 插件未启用不影响发布 */ }
};

const stopResultPolling = () => {
  pollRun += 1;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  resultPolling.value = false;
};

/**
 * 逐平台回执轮询（P1）：只对仍是 sent 的项查询扩展结果；
 * 原版扩展没有 GET_PUBLISH_RESULTS，会一直读到 null，到窗口结束自动停，状态保持 sent。
 */
const startResultPolling = (jobId: string, since: number) => {
  stopResultPolling();
  const run = pollRun;
  const deadline = Date.now() + RESULT_POLL_WINDOW_MS;
  resultPolling.value = true;
  const tick = async () => {
    if (run !== pollRun) return;
    const cur = result.value;
    if (!cur || cur.id !== jobId) {
      resultPolling.value = false;
      return;
    }
    const waiting = cur.items.filter((it) => it.status === 'sent');
    if (!waiting.length || Date.now() > deadline) {
      resultPolling.value = false;
      return;
    }
    const list = await bridge.getPublishResults();
    if (run !== pollRun) return;
    if (list && list.length) {
      const updates: Array<{ id: string; status: 'success' | 'failed'; error?: string; result?: { url?: string; at?: string } }> = [];
      for (const it of waiting) {
        const hit = list.find((r) => r.platform === it.mp_platform && (!r.at || (Date.parse(r.at) || 0) >= since - 2000));
        if (!hit) continue;
        const u: { id: string; status: 'success' | 'failed'; error?: string; result?: { url?: string; at?: string } } = {
          id: it.id, status: hit.ok ? 'success' : 'failed',
        };
        if (!hit.ok) u.error = hit.reason || '平台发布失败';
        if (hit.url || hit.at) u.result = { url: hit.url, at: hit.at };
        updates.push(u);
      }
      if (updates.length) {
        const id = wsId.value;
        try {
          const updated = await publishApi.reportItems(id, jobId, updates);
          if (run !== pollRun) return;
          if (result.value?.id === jobId) result.value = updated;
          if (updated.status === 'done') {
            notify('逐平台回执：全部平台发布成功');
            emit('done');
          } else if (updated.status === 'partial') {
            notify('逐平台回执：部分平台成功，其余失败');
            emit('done');
          } else if (updated.status === 'failed') {
            notify('逐平台回执：平台发布失败');
            emit('done');
          }
        } catch { /* 下次轮询再试 */ }
      }
    }
    if (run !== pollRun) return;
    pollTimer = setTimeout(tick, 2000);
  };
  pollTimer = setTimeout(tick, 1500);
};

const resetAndLoad = async () => {
  stopResultPolling();
  errorMsg.value = '';
  result.value = null;
  pre.value = null;
  basePre.value = null;
  selected.value = [];
  modeTouched.value = false;
  tagsTouched.value = false;
  mode.value = 'fill';
  tagsInput.value = '';
  effectiveSource.value = { type: props.sourceType || '', id: props.sourceId || '' };
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;

  let retryJob: PublishJob | null = null;
  if (props.retryJobId) {
    try {
      retryJob = await publishApi.jobDetail(id, props.retryJobId);
      effectiveSource.value = { type: retryJob.source_type, id: retryJob.source_id };
    } catch (e: any) {
      errorMsg.value = e?.message ?? '读取发布记录失败';
      return;
    }
  }
  const src = effectiveSource.value;
  if (!src.type || !src.id) return;

  loading.value = true;
  try {
    const [m, list, base] = await Promise.all([
      publishApi.loadMeta(id).catch(() => null),
      publishApi.listAccounts(id).catch(() => [] as PublishAccount[]),
      publishApi.preflight(id, { source_type: src.type, source_id: src.id, platforms: [] })
        .catch((e: any) => { errorMsg.value = e?.message ?? '读取来源失败'; return null; }),
    ]);
    meta.value = m;
    accounts.value = list;
    basePre.value = base;
    if (base) {
      const payloadData = retryJob?.payload?.data ?? null;
      title.value = payloadData ? String(payloadData.title ?? base.source.default_title) : base.source.default_title;
      content.value = payloadData
        ? String(payloadData.content ?? payloadData.markdownContent ?? base.source.default_content)
        : base.source.default_content;
      tagsInput.value = Array.isArray(payloadData?.tags)
        ? payloadData.tags.join(', ')
        : (base.source.default_tags ?? []).join(', ');
      const bound = new Set(list.map((a) => a.platform));
      if (retryJob) {
        const want = retryJob.items.filter((it) => it.status !== 'success').map((it) => it.platform);
        selected.value = want.filter((k) => base.available.includes(k) && bound.has(k));
        if (retryJob.mode === 'auto' || retryJob.mode === 'fill') {
          mode.value = retryJob.mode;
          modeTouched.value = true;
        }
      } else {
        selected.value = base.available.filter((k) => bound.has(k));
      }
    } else {
      title.value = '';
      content.value = '';
    }
  } finally {
    loading.value = false;
  }
  await loadPluginDefaults();
  if (selected.value.length) await runPreflight();
  else pre.value = basePre.value;
  if (bridgeStatus.value === 'unknown' || bridgeStatus.value === 'error') bridge.detect();
};

const redetectBridge = async () => {
  const s = await bridge.detect();
  if (s === 'connected') {
    try { accounts.value = await publishApi.listAccounts(wsId.value); } catch { /* 忽略 */ }
  }
};

/** 1. 扩展已连接 + 2. 浏览器当前账号与绑定一致；返回错误文案，通过返回 null */
const ensureBridgeAndAccounts = async (platforms: string[]): Promise<string | null> => {
  let s = bridgeStatus.value;
  if (s !== 'connected') s = await bridge.detect();
  if (s !== 'connected') {
    return s === 'untrusted'
      ? 'MultiPost 扩展还没有授权本站点，去插件详情授权后再试。'
      : '还没有检测到 MultiPost 扩展，请先安装 / 启用扩展并刷新本页。';
  }
  const infos = await bridge.getAccountInfos();
  if (!infos) return '读取扩展账号信息失败，请刷新本页后重试。';
  const mismatched: string[] = [];
  const offline: string[] = [];
  for (const key of platforms) {
    const p = platformsMeta.value.find((x) => x.key === key);
    const acc = accounts.value.find((a) => a.platform === key);
    if (!p || !acc) { offline.push(p?.label ?? key); continue; }
    if (!p.detectable) continue;
    const live = infos[p.mp_account_key];
    if (!live) { offline.push(p.label); continue; }
    if (acc.detect_source === 'extension' && acc.account_id && live.accountId && live.accountId !== acc.account_id) {
      mismatched.push(`${p.label}（绑定的是 ${acc.nickname}，浏览器当前登录 ${live.username || live.accountId}）`);
    }
  }
  if (mismatched.length || offline.length) {
    const parts: string[] = [];
    if (mismatched.length) parts.push(`账号不一致：${mismatched.join('、')}`);
    if (offline.length) parts.push(`浏览器未读到登录态：${offline.join('、')}`);
    return `${parts.join('；')}。请先切回绑定账号，或去插件详情重新检测并绑定后再发布。`;
  }
  return null;
};

/** 把已建好的任务交给扩展：PUBLISH → 回写 sent/failed → 启动逐平台回执轮询 */
const dispatch = async (created: { job: PublishJob; sync_data: any }, okMsg?: string) => {
  const id = wsId.value;
  if (!id) return;
  const job = created.job;
  const sent = await bridge.publish(created.sync_data);
  if (sent.ok) {
    result.value = await publishApi.reportItems(id, job.id, job.items.map((it) => ({ id: it.id, status: 'sent' as const })));
    notify(okMsg ?? `已交给 MultiPost 扩展：${job.items.map((i) => i.label).join('、')}，请在扩展弹窗里确认`);
    emit('done');
    startResultPolling(job.id, Date.parse(job.created_at || '') || Date.now());
  } else {
    result.value = await publishApi.reportItems(
      id, job.id, job.items.map((it) => ({ id: it.id, status: 'failed' as const, error: sent.message })),
    ).catch(() => null);
    errorMsg.value = sent.code === 'untrusted'
      ? 'MultiPost 扩展还没有授权本站点，去插件详情授权后再试。'
      : sent.message;
  }
};

const submit = async () => {
  if (busy.value) return;
  const id = wsId.value;
  const src = effectiveSource.value;
  if (!id || !src.type || !src.id || !selected.value.length) {
    notify('请先选择发布平台');
    return;
  }
  errorMsg.value = '';
  result.value = null;
  busy.value = true;
  try {
    const blocked = await ensureBridgeAndAccounts(selected.value);
    if (blocked) { errorMsg.value = blocked; return; }

    const check = await publishApi.preflight(id, {
      source_type: src.type,
      source_id: src.id,
      platforms: [...selected.value],
      overrides: overridesPayload(),
    });
    pre.value = check;
    if (!check.ok) {
      const msgs = check.platforms.flatMap((pl) => pl.blockers.map((b) => `${pl.label}：${b.message}`));
      errorMsg.value = `预检未通过：${msgs.join('；')}`;
      return;
    }

    // 扩展版本比对：当前扩展没有这个平台的 inject 函数就直接拦下（原版扩展也支持 PLATFORMS）
    const supported = await bridge.listPlatformNames();
    if (supported) {
      const missing = check.platforms.filter((pl) => pl.mp_platform && !supported.has(pl.mp_platform));
      if (missing.length) {
        errorMsg.value = `当前 MultiPost 扩展版本不支持：${missing.map((m) => `${m.label}（${m.mp_platform}）`).join('、')}，请更新扩展后再试。`;
        return;
      }
    }

    const created = props.retryJobId
      ? await publishApi.retryJob(id, props.retryJobId, {
        platforms: [...selected.value],
        mode: mode.value,
        overrides: overridesPayload(),
      })
      : await publishApi.createJob(id, {
        source_type: src.type,
        source_id: src.id,
        platforms: [...selected.value],
        mode: mode.value,
        overrides: overridesPayload(),
      });
    await dispatch(created);
  } catch (e: any) {
    errorMsg.value = e?.message ?? '发布失败';
  } finally {
    busy.value = false;
  }
};

/** P1：单平台重发——按当前结果任务重试该平台，生成一条只含该平台的新任务 */
const retryItem = async (item: PublishJobItem) => {
  if (busy.value || !result.value) return;
  const id = wsId.value;
  const jobId = result.value.id;
  if (!id) return;
  errorMsg.value = '';
  busy.value = true;
  try {
    const blocked = await ensureBridgeAndAccounts([item.platform]);
    if (blocked) { errorMsg.value = blocked; return; }
    const created = await publishApi.retryJob(id, jobId, {
      platforms: [item.platform],
      mode: mode.value,
      overrides: overridesPayload(),
    });
    await dispatch(created, `已重新交给扩展：${item.label}`);
  } catch (e: any) {
    errorMsg.value = e?.message ?? '重试失败';
  } finally {
    busy.value = false;
  }
};

/** P1：把所有未成功的平台合并重试一次 */
const retryUnsuccessful = async () => {
  if (busy.value || !result.value) return;
  const id = wsId.value;
  const jobId = result.value.id;
  const platforms = result.value.items.filter((it) => it.status !== 'success').map((it) => it.platform);
  if (!id || !platforms.length) return;
  errorMsg.value = '';
  busy.value = true;
  try {
    const blocked = await ensureBridgeAndAccounts(platforms);
    if (blocked) { errorMsg.value = blocked; return; }
    const created = await publishApi.retryJob(id, jobId, {
      platforms,
      mode: mode.value,
      overrides: overridesPayload(),
    });
    await dispatch(created);
  } catch (e: any) {
    errorMsg.value = e?.message ?? '重试失败';
  } finally {
    busy.value = false;
  }
};

watch(() => props.modelValue, (open) => {
  if (open) void pluginCenter.refresh();
  if (open) resetAndLoad();
  else {
    stopResultPolling();
    result.value = null;
    errorMsg.value = '';
    if (preTimer) clearTimeout(preTimer);
  }
});

onBeforeUnmount(() => {
  if (preTimer) clearTimeout(preTimer);
  preRun += 1;
  stopResultPolling();
});
</script>
