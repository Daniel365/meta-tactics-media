<template>
  <div class="page-stack">
    <PageHeader eyebrow="STAGE 03 · 成片" title="成片" :description="`把定稿口播稿交给本机流水线，自动配音、打轴、按段落拼画面，输出 ${videoRatioKeys.join('、')} 共 ${videoRatioKeys.length} 种画幅成片。`">
      <template #actions>
        <SkillSelector v-model:skills="activeSkills" surface="production" label="技能" @manage="openSkillManager" />
        <ScopeBadge scope="workspace" /><Button size="sm" @click="reload(true)">刷新列表</Button>
      </template>
    </PageHeader>
    <SkillManagerDrawer v-model="skillManagerOpen" focus-surface="production" />

    <div v-if="sourceBadge" class="flex flex-wrap items-center gap-2 rounded-[10px] border border-accent/30 bg-accent/8 px-3 py-2 text-[12px]" data-source-badge>
      <Badge tone="accent">来源 · {{ sourceBadge }}</Badge>
      <span class="text-muted">已带入口播稿与标题，可直接改后生成。</span>
    </div>

    <StageNotice v-if="!stageOn" index="03" label="成片" />

    <div class="grid items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div class="grid content-start gap-4">
        <Panel title="新建成片" description="口播稿按空行或换行拆段，每段单独配音并生成画面。">
          <div class="grid gap-3">
            <Label label="标题（可选）">
              <Input v-model="form.title" maxlength="80" placeholder="留空则取口播稿第一行" smart target-id="production.title" field-hint="成片标题" ai-mode="polish" />
            </Label>
            <Label label="口播稿">
              <Textarea v-model="form.script" rows="9" maxlength="16000" placeholder="粘贴定稿口播稿，空行分段。例如：&#10;&#10;大家好，今天聊聊……&#10;&#10;第一点，……" smart target-id="production.body" field-hint="定稿口播稿" ai-mode="polish" />
            </Label>
            <!-- 画面来源：数字人 = 形象驱动；文稿画面 = 原来的渐变+字幕 -->
            <Label label="画面来源">
              <Segmented :model-value="form.visual" :options="visualOptions" @update:model-value="pickVisual($event as string)" />
            </Label>

            <template v-if="form.visual === 'avatar'">
              <Label v-if="avatarOptions.length" label="数字人">
                <Select v-model="form.avatar_id">
                  <option v-for="a in avatarOptions" :key="a.id" :value="a.id">{{ a.name }}{{ a.driver_available ? '' : '（驱动不可用）' }}</option>
                </Select>
                <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                  形象与授权在「资源 › 数字人」里维护。没手选音色时用形象绑定的音色。
                </p>
              </Label>
              <div v-else class="rounded-[10px] border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[12px] leading-relaxed">
                还没有可用的数字人（需要已启用 + 已确认授权 + 驱动可用）。
                <NuxtLink to="/digital-humans" class="font-medium text-primary underline-offset-2 hover:underline">去新建 →</NuxtLink>
              </div>
            </template>

            <Label label="成片方式">
              <Segmented
                :model-value="form.render_mode"
                :options="[
                  { key: 'legacy', label: '标准成片' },
                  { key: 'openfilm', label: '可编辑工程' },
                ]"
                @update:model-value="form.render_mode = $event as 'legacy' | 'openfilm'"
              />
              <p v-if="form.render_mode === 'openfilm'" class="mt-1.5 text-[11px] leading-relaxed text-primary">
                逐句拆镜，产出可在 OpenFilm Studio 里二次剪辑的 film 工程 + timeline.json（改动可 diff、重跑不覆盖）。CLI 不可用时自动回落到标准成片。
              </p>
            </Label>
            <Label label="画幅">
              <Segmented :model-value="form.ratio" :options="ratioOptions" @update:model-value="pickRatio($event as string)" />
            </Label>
            <Label label="清晰度">
              <Segmented :model-value="form.resolution" :options="resolutionOptions" @update:model-value="pickResolution($event as string)" />
              <p v-if="compatNotice" class="mt-1.5 text-[11px] leading-relaxed text-warning" role="status">{{ compatNotice }}</p>
              <p v-else class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">划线清晰度为当前模型不支持，已禁用。</p>
            </Label>
            <Label label="模型">
              <!-- 分组：内置 → 各本地引擎分组（Codex CLI / OpenCode / CodeBuddy Code …）→ 自定义 -->
              <Select :model-value="form.model" @update:model-value="pickModel($event as ModelKey)">
                <optgroup v-for="g in modelGroups" :key="g.label" :label="g.label">
                  <option v-for="o in g.options" :key="o.key" :value="o.key">{{ o.label }}{{ o.hint ? `（${o.hint}）` : '' }}</option>
                </optgroup>
              </Select>
              <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                桥接与自带 Key 的模型在「资源 › 模型管理」里增删；这里只列当前可用的。选本地引擎的文本模型时，会用它把口播稿拆成字幕短句（失败自动回落本地断句）。
              </p>
            </Label>
            <Label label="音色">
              <Select v-model="form.voice" @change="voiceTouched = true">
                <option v-for="v in voiceOptions" :key="v.value" :value="v.value">{{ v.label }}</option>
              </Select>
            </Label>
            <p class="text-[11px] leading-relaxed text-muted">本机 macOS say 合成语音；声音不可用时自动降级为静音并在结果里标注。</p>
            <SkillSelector v-model:skills="activeSkills" surface="production" variant="inline" label="成片技能" @manage="openSkillManager" />
            <Button
              variant="primary"
              size="lg"
              class="w-fit"
              :disabled="busy || !form.script.trim() || (form.visual === 'avatar' && !form.avatar_id)"
              @click="submit"
            >
              {{ busy ? '提交中…' : '生成成片' }}
            </Button>
          </div>
        </Panel>

        <Panel title="产出说明" description="当前为本地合成：渐变背景 + 中文字幕烧录 + 缓慢推近动效。">
          <ul class="grid gap-1.5 text-[12px] leading-relaxed text-muted">
            <li>· 每段口播生成独立静态画面，zoompan 缓慢推近后总装。</li>
            <li>· 同时输出 .srt 字幕文件，可下载后二次剪辑复用。</li>
            <li>· 视频仅存于当前工作台目录，支持在线预览与下载。</li>
          </ul>
        </Panel>
      </div>

      <Panel
        :title="sourceQuery.content ? '这条线的成片' : '未挂线成片'"
        :description="sourceQuery.content ? '只显示当前内容线的成片任务，生成在后台异步进行，进行中会自动刷新。' : '当前没有锁定内容线：下面是整个工作台的成片任务。从流水线进入可只看某条线的成片。'"
      >
        <template #actions><Badge tone="muted">{{ jobs.length }} 个任务</Badge></template>

        <div v-if="!sourceQuery.content" class="mb-3 rounded-[10px] border border-border bg-secondary/40 px-3 py-2 text-[11.5px] leading-relaxed text-muted" data-result-scope>
          正在查看全工作台的成片任务（未按内容线过滤）。
          <NuxtLink to="/today" class="font-medium text-primary underline-offset-2 hover:underline">去流水线选一条内容线 →</NuxtLink>
        </div>

        <SkeletonRows v-if="showListSkeleton" :count="4" />
        <template v-else>
          <div v-if="error" class="rounded-[10px] border border-destructive/30 bg-destructive/8 px-3 py-2 text-[12px] text-destructive">{{ error }}</div>
          <div v-else-if="jobs.length" class="grid gap-3">
            <article v-for="job in jobs" :key="job.id" class="grid gap-2.5 rounded-[12px] border border-border p-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="grid min-w-0 gap-0.5">
                  <strong class="truncate text-[13.5px] font-semibold">{{ job.title }}</strong>
                  <small class="text-[11px] text-muted">
                    <template v-if="job.avatar_name">数字人 · {{ job.avatar_name }}<template v-if="job.driver">（{{ dh.driverLabel(job.driver) }}）</template> · </template>
                    {{ job.ratio }}<template v-if="job.resolution"> · {{ job.resolution }}</template><template v-if="job.model"> · {{ modelLabelOf(job.model) }}</template> · {{ voiceLabel(job.voice) }} · {{ fmtTime(job.created_at) }}
                  </small>
                </div>
                <div class="flex items-center gap-1.5">
                  <Badge :tone="statusTone(job.status)">{{ statusLabel(job.status) }}</Badge>
                  <Button size="sm" variant="ghost" :disabled="removingId === job.id" @click="removeJob(job)"><Trash2 class="h-3.5 w-3.5" />删除</Button>
                </div>
              </div>

              <div v-if="job.status === 'running' || job.status === 'queued'" class="grid gap-1">
                <div class="h-1.5 overflow-hidden rounded-full bg-secondary">
                  <div class="h-full rounded-full bg-primary transition-all" :style="{ width: `${job.progress}%` }" />
                </div>
                <small class="text-[11px] text-muted">{{ job.status === 'queued' ? '排队中' : `合成中 ${job.progress}%` }}</small>
              </div>

              <div v-if="job.error" class="rounded-[8px] border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-[11.5px] text-destructive">{{ job.error }}</div>
              <div v-if="job.result?.warnings?.length" class="rounded-[8px] border border-border bg-secondary/40 px-2.5 py-1.5 text-[11px] text-muted">
                {{ job.result.warnings.join('；') }}
              </div>

              <div v-if="job.status === 'success' && job.output_url" class="flex flex-wrap gap-3 items-start rounded-[10px] border border-border bg-secondary/20 p-2.5">
                <video :src="job.output_url" controls preload="metadata" class="w-full max-w-[280px] rounded-[8px] bg-black" />
                <div class="grid flex-1 content-start gap-2">
                  <small class="text-[11px] text-muted">
                    {{ job.result?.duration }} 秒 ·
                    <template v-if="job.result?.render_mode === 'openfilm'">{{ job.result?.shots }} 镜 · 可编辑工程<template v-if="job.result?.size"> · {{ fmtSize(job.result.size) }}</template></template>
                    <template v-else>{{ job.result?.segments }} 段 · {{ fmtSize(job.result?.size) }}</template>
                  </small>
                  <small v-if="job.result?.render_mode === 'openfilm'" class="text-[11px] leading-relaxed text-primary">
                    已生成逐句镜头工程（film/ + timeline.json）。改动 timeline.json 后重跑不会被覆盖，一行 diff 即可追溯。
                  </small>
                  <small v-if="job.result?.model_use" class="text-[11px] text-muted">
                    字幕断句由「{{ job.result.model_use.label }}」生成（{{ job.result.model_use.segments }} 段 · {{ job.result.model_use.latencyMs }}ms）
                  </small>
                  <div class="flex flex-wrap gap-1.5">
                    <Button size="sm" variant="primary" as="a" :href="coverHref(job)">下一步：做封面 →</Button>
                    <Button size="sm" as="a" :href="job.output_url" download><Download class="h-3.5 w-3.5" />下载 MP4</Button>
                    <Button v-if="job.srt_url" size="sm" as="a" :href="job.srt_url" download><Download class="h-3.5 w-3.5" />下载字幕</Button>
                    <Button v-if="job.result?.jianying_url" size="sm" as="a" :href="job.result.jianying_url" download><Scissors class="h-3.5 w-3.5" />剪映草稿（可剪辑）</Button>
                    <Button size="sm" data-inline-publish @click="openPublish(job)"><Send class="h-3.5 w-3.5" />一键发布</Button>
                  </div>
                </div>
              </div>
            </article>
          </div>
          <Empty
            v-else
            mark="片"
            :title="sourceQuery.content ? '这条线还没有成片' : '还没有成片任务'"
            :description="sourceQuery.content ? '左侧已带入当前内容线的口播稿，选择画幅与音色后点击「生成成片」即可开始。' : '左侧填入口播稿，选择画幅与音色，点击「生成成片」即可开始。'"
          />
        </template>
      </Panel>
    </div>

    <PublishDrawer v-model="publishOpen" source-type="production" :source-id="publishJobId" />
  </div>
</template>

<script setup lang="ts">
import { Download, Scissors, Send, Trash2 } from 'lucide-vue-next';
import {
  SCENE_CONFIG,
  configForScene,
  effectiveScene,
  normalizeRatio,
  resolutionLabel,
  modelLabel,
  modelOptionGroups,
  resolveModelDef,
  type CustomModelDef,
  type ModelKey,
  type RatioKey,
  type ResolutionKey,
} from '~/constants/catalog';

useHead({ title: `成片 · ${useAppConfig().brand.name}` });

const api = useApi();
const workspace = useWorkspace();
/* 内联一键发布：成片成功后直接在卡片里打开发布弹窗 */
const publishOpen = ref(false);
const publishJobId = ref('');
const openPublish = (job: any) => {
  if (job?.status !== 'success' || !job?.output_url) return;
  publishJobId.value = String(job.id ?? '');
  publishOpen.value = true;
};
const route = useRoute();
const settingsCache = useWorkspaceSettings();
const customModels = ref<CustomModelDef[]>([]);

/** 工作台有效场景：目录全集 ∩ platform_config.scene 收窄；缺省取工作台默认值 */
const platformConfig = computed(() => settingsCache.value[workspace.value?.id ?? '']?.platform_config ?? null);
const videoEff = computed(() => effectiveScene('video', platformConfig.value, customModels.value));
const videoScene = SCENE_CONFIG.video;
const videoRatioKeys = computed(() => videoEff.value.ratios);
/** 场景选项一律从工作台有效场景派生，禁止在页面手写比例/清晰度/模型 */
const ratioOptions = computed(() =>
  videoEff.value.ratios.map((r) => ({
    key: r,
    label: allowedRatios.value.includes(r) ? r : `${r}（不支持）`,
    ratio: r,
    disabled: !allowedRatios.value.includes(r),
    hint: '当前模型不支持这个画幅',
  })),
);
const resolutionOptions = computed(() =>
  (videoEff.value.resolutions.video ?? []).map((r) => ({
    key: r,
    label: allowedResolutions.value.includes(r) ? resolutionLabel(r, 'video') : `${resolutionLabel(r, 'video')}（不支持）`,
    disabled: !allowedResolutions.value.includes(r),
    hint: '当前模型不支持这个清晰度',
  })),
);
/** 模型下拉分组：内置 / 各本地引擎分组（Codex CLI、OpenCode、CodeBuddy Code …）/ 自定义 */
const modelGroups = computed(() => modelOptionGroups(videoEff.value.models, customModels.value));

/** 任务卡上的模型显示名：内置/引擎模型统一解析成 label，不把 key（bridge:xxx）裸给用户看 */
const modelLabelOf = (k?: string) =>
  k ? (resolveModelDef(k as ModelKey, customModels.value)?.label ?? modelLabel(k)) : '';

/** 来源 query：job=任务回看 / content=成稿 / topic=选题 / source=入口 / sentence=一句话成片 */
const sourceQuery = computed(() => ({
  job: String(route.query.job ?? ''),
  content: String(route.query.content ?? ''),
  topic: String(route.query.topic ?? ''),
  source: String(route.query.source ?? ''),
  title: String(route.query.title ?? ''),
}));
const sourceBadge = computed(() => {
  const s = sourceQuery.value.source;
  if (s === 'topic' || sourceQuery.value.topic) return '选题';
  if (s === 'sentence' || s === 'copilot') return '一句话成片';
  if (s === 'writing' || s === 'content' || sourceQuery.value.content) return '成稿';
  if (s === 'job' || sourceQuery.value.job) return '成片任务';
  return '';
});
const sourceType = computed(() => {
  if (sourceQuery.value.topic || sourceQuery.value.source === 'topic') return 'topic';
  if (sourceQuery.value.source === 'sentence' || sourceQuery.value.source === 'copilot') return 'sentence';
  if (sourceQuery.value.content || sourceQuery.value.source === 'writing' || sourceQuery.value.source === 'content') return 'content';
  return '';
});

/* 环节技能：SkillSelector 管理勾选态，勾选的技能随成片请求注入断句模型 */
const activeSkills = ref<string[]>([]);
const skillManagerOpen = ref(false);
function openSkillManager() {
  skillManagerOpen.value = true;
}
const stageOn = computed(() => stageEnabled('production'));

interface Job {
  id: string;
  title: string;
  status: 'queued' | 'running' | 'success' | 'failed';
  progress: number;
  ratio: string;
  resolution?: string;
  model?: string;
  voice: string;
  avatar_id?: string;
  avatar_name?: string;
  render_mode?: 'legacy' | 'openfilm';
  driver?: string;
  source_id?: string;
  content_id?: string;
  output_name?: string;
  srt_name?: string;
  output_url?: string;
  srt_url?: string;
  error?: string;
  result?: {
    duration?: number; segments?: number; size?: number; shots?: number; warnings?: string[]; error?: string;
    render_mode?: 'legacy' | 'openfilm';
    film_dir?: string; timeline?: string;
    /** 文本模型（本地引擎等）做字幕断句时的使用记录 */
    model_use?: { key?: string; label?: string; latencyMs?: number; segments?: number };
  } | null;
  created_at: string;
  updated_at: string;
}

/**
 * 音色一律从音色中心取，不在这里手写：
 * key 是 say 的完整音色名（带语言限定的要写全，裸 'Eddy' 会落到德语合成空音频）。
 * 接口没返回时 composable 会给内置兜底，下拉不会是空的。
 */
const tts = useTtsVoices();
const voiceOptions = computed(() => tts.selectable.value.map((v) => ({ value: v.key, label: v.label })));
const voiceLabel = tts.voiceLabel;

/** 表单默认值来自工作台有效场景（platform_config.scene.defaults）；URL ratio 预填仅在场景允许时生效 */
const initialRatioRaw = normalizeRatio(String(route.query.ratio ?? videoEff.value.defaults.ratio));
const form = reactive({
  title: '',
  script: '',
  /** 画面来源：'script' 文稿画面（默认，原行为）/ 'avatar' 数字人 */
  visual: 'script' as 'script' | 'avatar',
  avatar_id: '',
  /** 渲染路线：legacy 标准成片 / openfilm 可编辑 film 工程 */
  render_mode: 'legacy' as 'legacy' | 'openfilm',
  ratio: (videoRatioKeys.value as readonly string[]).includes(initialRatioRaw) ? initialRatioRaw : (videoEff.value.defaults.ratio as RatioKey),
  resolution: videoEff.value.defaults.resolution as ResolutionKey,
  model: videoEff.value.defaults.model as ModelKey,
  // 初值取音色中心当前默认；onMounted 里 load 完会再对齐一次（接口可能还没回来）
  voice: tts.defaultVoice.value.key,
});
/** 用户手改后不再被规则覆盖 */
const ratioTouched = ref(false);
const resolutionTouched = ref(false);
const modelTouched = ref(false);
/** 当前模型真正能生成的画幅/清晰度（场景开放范围 ∩ 模型能力），UI 禁用与提交拦截共用 */
const allowedRatios = computed(() => {
  const byModel = configForScene('video', form.model, customModels.value).ratios;
  return videoEff.value.ratios.filter((r) => byModel.includes(r));
});
const allowedResolutions = computed(() => {
  const byModel = configForScene('video', form.model, customModels.value).resolutions.video ?? [];
  return (videoEff.value.resolutions.video ?? []).filter((r) => byModel.includes(r));
});
const compatNotice = ref('');
const coverHref = (job: Job) => {
  const cid = job.content_id || sourceQuery.value.content;
  return cid ? `/cover?content=${encodeURIComponent(cid)}&from=pipeline` : '/cover';
};
/** 切模型时按 configForScene 收窄可用比例/清晰度（再与工作台开放范围求交），非法当前值回落到第一项 */
const pickModel = (m: ModelKey) => {
  modelTouched.value = true;
  form.model = m;
  const narrowed = configForScene('video', m, customModels.value);
  const allowedRatios = narrowed.ratios.filter((r) => videoEff.value.ratios.includes(r));
  const ratios = allowedRatios.length ? allowedRatios : videoEff.value.ratios;
  if (ratios.length && !(ratios as readonly string[]).includes(form.ratio)) form.ratio = ratios[0];
  const allowedRes = (narrowed.resolutions.video ?? []).filter((r) => (videoEff.value.resolutions.video ?? []).includes(r));
  const res = allowedRes.length ? allowedRes : (videoEff.value.resolutions.video ?? []);
  if (res.length && !(res as readonly string[]).includes(form.resolution)) {
    const prev = form.resolution;
    form.resolution = (res as readonly string[]).includes('720p') ? ('720p' as ResolutionKey) : res[0];
    compatNotice.value = `当前模型不支持清晰度 ${prev}，已自动切换为 ${form.resolution}。`;
  }
};
watch(() => form.model, (m) => { if (m) pickModel(m as ModelKey); });
const pickRatio = (v: string) => {
  if (!allowedRatios.value.includes(v as RatioKey)) {
    compatNotice.value = `当前模型不支持画幅 ${v}，请选未划线的画幅，或先切换模型。`;
    return;
  }
  ratioTouched.value = true;
  form.ratio = v as RatioKey;
};
const pickResolution = (v: string) => {
  if (!allowedResolutions.value.includes(v as ResolutionKey)) {
    compatNotice.value = `当前模型不支持清晰度 ${v}，请选未划线的清晰度，或先切换模型。`;
    return;
  }
  resolutionTouched.value = true;
  compatNotice.value = '';
  form.resolution = v as ResolutionKey;
};

/**
 * 数字人：选项来自资源模块，只给「启用 + 已授权」的——
 * 没授权的形象后端也会 400，不如直接不给选，用户少撞一次墙。
 */
const dh = useDigitalHumans();
const avatarOptions = computed(() => dh.selectable.value);
const visualOptions = [
  { key: 'script', label: '文稿画面' },
  { key: 'avatar', label: '数字人' },
] as const;

/**
 * 切到数字人时：自动选中当前默认形象（→ 全局 → 第一个可用）。
 * 用户切回来时不清 avatar_id，方便来回对比两种画面。
 */
const pickVisual = (v: string) => {
  form.visual = v === 'avatar' ? 'avatar' : 'script';
  if (form.visual !== 'avatar') return;
  if (form.avatar_id && avatarOptions.value.some((a) => a.id === form.avatar_id)) return;
  const def = dh.defaultAvatar.value;
  const byDefault = def.id ? avatarOptions.value.find((a) => a.id === def.id) : undefined;
  form.avatar_id = byDefault?.id ?? avatarOptions.value[0]?.id ?? '';
};
/** 规则或模型列表变化时，未手改的字段回填为有效场景默认值 */
watch(videoEff, (eff) => {
  if (!ratioTouched.value && (eff.ratios as readonly string[]).includes(eff.defaults.ratio)) form.ratio = eff.defaults.ratio;
  if (!resolutionTouched.value && (eff.resolutions.video ?? []).includes(eff.defaults.resolution)) form.resolution = eff.defaults.resolution;
  if (!modelTouched.value && eff.models.includes(eff.defaults.model)) form.model = eff.defaults.model;
});
const loadSceneConfig = async () => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  try {
    await loadWorkspaceSettings(id);
  } catch { /* 规则加载失败时回落目录全集 */ }
  try {
    const list = await api.get<any>(`/workspaces/${id}/models`);
    customModels.value = Array.isArray(list?.custom) ? list.custom : [];
  } catch { /* 模型列表加载失败不阻塞 */ }
};
const jobs = ref<Job[]>([]);
const listLoading = ref(false);
const busy = ref(false);
const error = ref('');
const showListSkeleton = useDeferredLoading(listLoading);

const fmtTime = (s?: string) => (s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '');
const fmtSize = (n?: number) => (n ? `${(n / 1024).toFixed(1)} KB` : '');
const statusLabel = (s: Job['status']) => ({ queued: '排队中', running: '合成中', success: '已完成', failed: '失败' })[s] ?? s;
const statusTone = (s: Job['status']): 'accent' | 'muted' | 'success' | 'danger' =>
  ({ queued: 'muted', running: 'accent', success: 'success', failed: 'danger' } as const)[s] ?? 'muted';

async function reload(force = false) {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  if (force) listLoading.value = true;
  try {
    const tid = sourceQuery.value.content;
    const qs = tid ? `?content_id=${encodeURIComponent(tid)}` : '';
    jobs.value = await api.get<Job[]>(`/workspaces/${id}/production/jobs${qs}`);
    error.value = '';
  } catch (e) {
    error.value = e instanceof Error ? e.message : '任务列表加载失败';
  } finally {
    listLoading.value = false;
  }
}

async function submit() {
  const script = form.script.trim();
  if (!script) return;
  // 提交前拦截不兼容组合并一键改选，不等后端英文报错
  if (!allowedResolutions.value.includes(form.resolution) || !allowedRatios.value.includes(form.ratio)) {
    const prevRes = form.resolution;
    if (!allowedResolutions.value.includes(form.resolution)) {
      form.resolution = allowedResolutions.value.includes('720p' as ResolutionKey)
        ? ('720p' as ResolutionKey)
        : allowedResolutions.value[0] ?? form.resolution;
    }
    if (!allowedRatios.value.includes(form.ratio)) form.ratio = allowedRatios.value[0] ?? form.ratio;
    compatNotice.value = `当前模型不支持清晰度 ${prevRes}，已改选 ${form.resolution}，请确认后再次点击生成。`;
    notify(compatNotice.value);
    return;
  }
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  busy.value = true;
  error.value = '';
  try {
    const job = await api.post<Job>(`/workspaces/${id}/production/jobs`, {
      script,
      title: form.title.trim(),
      ratio: form.ratio,
      resolution: form.resolution,
      model: form.model,
      voice: form.voice,
      avatar_id: form.visual === 'avatar' ? form.avatar_id : undefined,
      render_mode: form.visual === 'avatar' ? 'legacy' : form.render_mode,
      source_id: sourceQuery.value.job || sourceQuery.value.content || sourceQuery.value.topic || undefined,
      source_type: sourceType.value || undefined,
      content_id: sourceQuery.value.content || undefined,
      topic_id: sourceQuery.value.topic || undefined,
      skills: activeSkills.value,
    });
    jobs.value = [job, ...jobs.value];
    // 不清空口播稿/标题：清空会让「生成成片」因无稿被禁用，用户还得刷新重填才能再生成一版
    notify('成片任务已提交，正在后台合成');
    await reload();
  } catch (e) {
    const msg = e instanceof Error ? e.message : '提交失败';
    error.value = /resolution|ratio/i.test(msg)
      ? `当前模型不支持所选画幅/清晰度（${form.ratio} · ${form.resolution}），请改选未划线的选项后重试。`
      : msg;
  } finally {
    busy.value = false;
  }
}

const removingId = ref('');
async function removeJob(job: Job) {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  removingId.value = job.id;
  try {
    await api.del(`/workspaces/${id}/production/jobs/${job.id}`);
    jobs.value = jobs.value.filter((j) => j.id !== job.id);
    notify('已删除成片任务及产物');
  } catch (e) {
    error.value = e instanceof Error ? e.message : '删除失败';
  } finally {
    removingId.value = '';
  }
}

/** URL 带 content/source 时拉详情预填口播稿；job 参数用于回看角标，内容详情优先按 content_id */
async function prefillFromRoute() {
  const wsId = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!wsId) return;
  const q = sourceQuery.value;
  if (q.title && !form.title) form.title = q.title;
  const id = q.content || (q.source === 'content' || q.source === 'writing' ? q.job : '');
  if (!id) return;
  try {
    const detail: any = await api.get(`/workspaces/${wsId}/contents/${encodeURIComponent(id)}`);
    form.title = String(detail?.title ?? form.title ?? '').slice(0, 80);
    form.script = String(detail?.script || detail?.body || '');
  } catch {
    // 带参但详情取不到时，保留 URL 上的标题，稿件由用户手动粘贴
  }
}

/** 音色：加载后把表单对齐到工作台默认音色（用户没手动选过才覆盖） */
const voiceTouched = ref(false);
const loadVoices = async () => {
  await tts.load(workspace.value?.id ?? '');
  if (!voiceTouched.value) form.voice = tts.defaultVoice.value.key;
};

/** 选项按流水线持久化：刷新/切回来不丢清晰度、音色、模型（localStorage，按 content 分键） */
const optionsKey = () => `metadream:production-options:${workspace.value?.id ?? ''}:${sourceQuery.value.content || 'global'}`;
const restoreOptions = () => {
  try {
    const raw = localStorage.getItem(optionsKey());
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.ratio) { form.ratio = saved.ratio; ratioTouched.value = true; }
    if (saved.resolution) { form.resolution = saved.resolution; resolutionTouched.value = true; }
    if (saved.model) { form.model = saved.model; modelTouched.value = true; }
    if (saved.voice) { form.voice = saved.voice; voiceTouched.value = true; }
    if (saved.visual) form.visual = saved.visual;
    if (saved.render_mode) form.render_mode = saved.render_mode;
    if (saved.avatar_id) form.avatar_id = saved.avatar_id;
    // 恢复的组合若与当前模型不兼容，立即纠正而不是等生成报错
    pickModel(form.model as ModelKey);
  } catch { /* 旧数据损坏时用默认值 */ }
};
watch(
  () => [form.ratio, form.resolution, form.model, form.voice, form.visual, form.render_mode, form.avatar_id],
  () => {
    try {
      localStorage.setItem(optionsKey(), JSON.stringify({
        ratio: form.ratio, resolution: form.resolution, model: form.model, voice: form.voice,
        visual: form.visual, render_mode: form.render_mode, avatar_id: form.avatar_id,
      }));
    } catch { /* 存储不可用时静默 */ }
  },
);

watch(() => workspace.value?.id, (id) => { if (id) restoreOptions(); });
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  restoreOptions();
  void loadSceneConfig();
  void loadVoices();
  void dh.load(workspace.value?.id ?? '');
  void prefillFromRoute();
  void reload();
  timer = setInterval(() => {
    if (jobs.value.some((j) => j.status === 'queued' || j.status === 'running')) void reload();
  }, 3000);
});
onUnmounted(() => { if (timer) clearInterval(timer); });
</script>
