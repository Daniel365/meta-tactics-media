<template>
  <div class="page-stack">
    <PageHeader title="视频封面" description="从口播文稿或 MP4 提炼标题，选人物和画幅，生成后可修改或下载。">
      <template #actions>
        <SkillSelector v-model:skills="activeSkills" surface="cover" label="技能" />
      </template>
    </PageHeader>

    <StageNotice v-if="!stageOn" index="04" label="视频封面" />

    <form class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,460px)]" novalidate @submit.prevent="generate">
      <div class="grid content-start gap-3">
        <fieldset class="grid gap-3 rounded-[12px] border border-border bg-card px-4 py-4 sm:px-5">
          <legend class="px-1 text-[14px] font-semibold">内容参考</legend>
          <p class="text-[11.5px] leading-relaxed text-muted">选已保存的稿件，或直接粘贴本期文稿；MP4 可选，只上传视频时读取开头最多 90 秒口播。</p>

          <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
            <label for="cover-content">
              母稿
              <span v-if="fromContentId" class="ml-1 text-[11px] font-normal text-accent">· 已按当前内容线带入</span>
            </label>
            <Select v-model="pickedContent">
              <option value="">不导入，使用下方粘贴文稿</option>
              <option v-for="c in contents" :key="c.id" :value="c.id">{{ c.title }}</option>
            </Select>
          </div>
          <div v-if="pickedContent" class="grid gap-1.5 rounded-[8px] bg-selected/40 px-2.5 py-2 text-[11.5px] text-muted" data-script-source>
            <p>已带入「{{ contents.find((c) => c.id === pickedContent)?.title ?? '母稿' }}」正文（{{ resolvedScript.length }} 字），生成标题与封面都以这份文稿为准，下方无需再粘贴；想改文案时再在下方填写，会以填写内容为准。</p>
            <details v-if="resolvedScript">
              <summary class="cursor-pointer font-medium text-accent">预览已带入的正文</summary>
              <pre class="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap font-sans text-[11.5px] leading-relaxed">{{ resolvedScript }}</pre>
            </details>
          </div>

          <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
            <label for="cover-script">本期文稿 <span class="text-[11px] font-normal text-muted">（{{ pickedContent ? '已选母稿时可留空，填写则以填写内容为准' : '必填其一：选母稿或粘贴文稿' }} · 当前生效 {{ resolvedScript.length }} 字）</span></label>
            <Textarea v-model="scriptText" rows="7" maxlength="16000" :placeholder="pickedContent ? '已带入母稿正文，无需粘贴；如需改文案，在这里填写覆盖' : '粘贴本期口播全文'" smart target-id="cover.script" field-hint="封面用文稿" ai-mode="shorten" @input="scriptError = ''" />
            <p v-if="scriptError" class="text-[11.5px] text-danger" role="alert" data-cover-script-error>{{ scriptError }}</p>
          </div>

          <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
            <label for="cover-video">上传 MP4（可选）</label>
            <input
              id="cover-video"
              ref="videoInput"
              type="file"
              accept="video/mp4"
              class="block w-full max-w-sm rounded-[8px] border border-border bg-background px-2.5 py-1.5 text-[11.5px] file:mr-2 file:rounded-lg file:border file:border-border file:bg-secondary file:px-2 file:py-1"
            />
            <p class="text-[11px] font-normal text-muted">只上传视频、不填文稿时，读取开头最多 90 秒口播。</p>
          </div>
        </fieldset>

        <fieldset class="grid gap-3 rounded-[12px] border border-border bg-card px-4 py-4 sm:px-5">
          <legend class="px-1 text-[14px] font-semibold">封面标题</legend>
          <p class="text-[11.5px] leading-relaxed text-muted">可以自己写主标题，也可以让 AI 从文稿里挑 {{ titleCount }} 个短标题再选一个。</p>

          <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
            <label for="cover-title">主标题 <span class="text-[11px] font-normal text-muted">（{{ titleMode === 'ai' ? 'AI 生成后默认选中第一条，可改选' : '建议 12~20 字，最多 40 字' }}）</span></label>
            <Segmented v-model="titleMode" :options="[{ key: 'ai', label: 'AI 出标题' }, { key: 'self', label: '自己写' }]" />
            <Input v-model="coverTitle" maxlength="40" placeholder="写一个 12~20 字的主标题" smart target-id="cover.title" field-hint="封面主标题" ai-mode="shorten" @input="titleError = ''" />
            <p v-if="titleError" class="text-[11.5px] text-danger" role="alert" data-cover-title-error>{{ titleError }}</p>
            <div v-if="titleMode === 'ai'" class="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" :disabled="titleBusy || !resolvedScript.trim()" @click="genTitles">{{ titleBusy ? '生成中…' : '生成标题方案' }}</Button>
              <span v-if="!resolvedScript.trim()" class="text-[11px] text-muted">先在上方填入文稿，才能生成标题。</span>
            </div>
            <SkillSelector v-if="titleMode === 'ai'" v-model:skills="activeSkills" surface="cover" variant="inline" label="出标题技能" />
          </div>

          <div v-if="titles.length" class="grid gap-1.5">
            <p class="text-[11.5px] font-medium text-muted">候选标题（选一个作为主标题）</p>
            <label v-for="t in titles" :key="t" class="flex cursor-pointer items-start gap-2 rounded-[10px] border border-border px-3 py-2 text-[12.5px]" :class="coverTitle === t && 'border-accent bg-selected'">
              <input v-model="coverTitle" type="radio" :value="t" class="mt-0.5 accent-[var(--accent)]" /><span class="leading-snug">{{ t }}</span>
            </label>
          </div>

          <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
            <label for="cover-focus">指定画面重点（可选）</label>
            <Textarea v-model="focus" rows="2" maxlength="160" :placeholder="pickPortrait ? '例如：人物在左侧，右侧留出大字空间' : '例如：主体居中，四周留白放标题'" smart target-id="cover.focus" field-hint="画面重点" ai-mode="polish" @input="focusTouched = true; focusAutoNote = ''" />
            <p v-if="focusAutoNote" class="text-[11px] font-normal leading-relaxed text-warning" role="status" data-focus-auto-note>{{ focusAutoNote }}</p>
          </div>
        </fieldset>

        <fieldset class="grid gap-3 rounded-[12px] border border-border bg-card px-4 py-4 sm:px-5">
          <legend class="px-1 text-[14px] font-semibold">画面与形象</legend>

          <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
            <span>人物形象</span>
            <div class="flex flex-wrap gap-2">
              <Button type="button" size="sm" @click="portraitInput?.click()">上传照片</Button>
              <Button v-if="portraits.length" type="button" size="sm" variant="outline" @click="pickPortrait = portraits[0]?.name">选择历史人物：{{ portraits[0]?.name }}</Button>
              <Button v-if="pickPortrait" type="button" size="sm" variant="ghost" @click="pickPortrait = ''">清除</Button>
            </div>
            <p class="text-[11px] font-normal text-muted">选一张人物照片；不传则由出图服务按标题设计画面。</p>
          </div>
          <input ref="portraitInput" type="file" accept="image/*" class="hidden" @change="onPortrait" />
          <p v-if="pickPortrait" class="text-[11.5px] font-semibold text-accent">已选：{{ pickPortrait }}</p>

          <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
            <span id="cover-ratio-label">封面画幅</span>
            <Segmented :model-value="ratio" :options="ratioOptions" aria-labelledby="cover-ratio-label" @update:model-value="pickRatio" />
            <p v-if="compatNotice" class="text-[11px] font-normal text-warning" role="status">{{ compatNotice }}</p>
            <p v-else class="text-[11px] font-normal text-muted">
              <template v-if="inheritedRatio && ratio === inheritedRatio">已继承这条线成片用过的画幅 {{ inheritedRatio }}，可手改；</template>划线比例为当前出图模型不支持，已禁用；切换模型后可选范围随之变化。
            </p>
          </div>

          <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
            <span>出图模型</span>
            <Select :model-value="model" @update:model-value="pickModel($event as ModelKey)">
              <optgroup v-for="g in modelGroups" :key="g.label" :label="g.label">
                <option v-for="o in g.options" :key="o.key" :value="o.key">{{ o.label }}{{ o.hint ? `（${o.hint}）` : '' }}</option>
              </optgroup>
            </Select>
            <p class="text-[11px] font-normal leading-relaxed text-muted" data-generation-mode>
              本次生成方式：<strong class="font-medium text-foreground">AI 出图</strong>。这里只列出图模型，视频/文本模型已过滤；平台模型由管理员在后台「模型中心」维护。
            </p>
          </div>

          <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
            <Label label="清晰度">
              <Segmented :model-value="resolution" :options="resolutionOptions" @update:model-value="pickResolution($event as string)" />
            </Label>
          </div>
        </fieldset>

        <div class="flex flex-wrap items-center gap-3 rounded-[12px] border border-border bg-card px-4 py-3">
          <Button type="submit" variant="primary" size="lg" :disabled="busy">{{ busy ? '生成中…' : `生成封面 · ${quote?.credits ?? 4} 积分` }}</Button>
          <p class="text-[11.5px] text-muted">生成后按所选比例渲染封面图（深色 / 浅色交替），可预览与下载。<template v-if="quote?.flagship">所选为旗舰模型 ×{{ quote.tier_coefficient }}，实际扣 {{ quote.credits }} 积分。</template></p>
          <PriceCart :cart="cart" class="w-full" />
        </div>
      </div>

      <section aria-label="封面结果" class="grid content-start gap-3 rounded-[12px] border border-border bg-card px-4 py-4 sm:px-5">
        <div class="grid gap-0.5">
          <h2 class="text-[14px] font-semibold">{{ activeContentId ? '这条线的封面' : '未挂线封面' }}</h2>
          <p class="text-[11.5px] text-muted">{{ activeContentId ? '只显示当前内容线的封面生成批次，按批次预览与下载。' : '当前没有锁定内容线：下面是整个工作台的封面生成批次。选一份母稿或从流水线进入可只看某条线。' }}</p>
        </div>
        <div v-if="!activeContentId" class="rounded-[10px] border border-border bg-secondary/40 px-3 py-2 text-[11.5px] leading-relaxed text-muted" data-result-scope>
          正在查看全工作台的封面（未按内容线过滤）。
          <NuxtLink to="/today" class="font-medium text-primary underline-offset-2 hover:underline">去流水线选一条内容线 →</NuxtLink>
        </div>
        <SkeletonCards v-if="showCoversSkeleton" :count="2" :ratio="ratio" />
        <template v-else>
          <div v-if="coverRuns.length" class="grid gap-3">
            <article v-for="run in coverRuns" :key="run.run_id || run.id" class="grid gap-2.5 rounded-[12px] border border-border p-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="grid min-w-0 gap-0.5">
                  <strong class="truncate text-[13px] font-semibold">{{ run.title || '封面批次' }}</strong>
                  <small class="text-[11px] text-muted">
                    <template v-if="run.created_at">{{ fmtCoverTime(run.created_at) }} · </template>{{ run.images.length }} 张
                    <template v-if="run.model"> · {{ run.model }}</template>
                  </small>
                </div>
                <Badge v-if="run.content_id" tone="muted">线 {{ run.content_id.slice(0, 8) }}</Badge>
              </div>
              <div v-if="run.status === 'failed'" class="rounded-[8px] border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-[11.5px] text-destructive">{{ run.error || '封面生成失败' }}</div>
              <div class="grid gap-3 sm:grid-cols-2">
                <div v-for="c in run.images" :key="c.id" class="grid gap-2">
                  <div class="mx-auto w-full max-w-[240px] overflow-hidden rounded-[10px] border border-border bg-gradient-to-br from-accent/15 to-selected" :class="aspectClass(normalizeRatio(String(c.ratio ?? '')))">
                    <img v-if="coverSrc(c)" :src="coverSrc(c)" :alt="c.title || '封面'" class="block h-full w-full object-cover" data-cover-image />
                    <div v-else class="grid h-full place-items-center">
                      <div class="grid gap-1 px-4 text-center">
                        <strong class="font-serif text-[15px] font-bold leading-snug">{{ c.title }}</strong>
                        <small class="text-[11px] text-muted">{{ c.focus || '早期占位记录，重新生成可得图片' }}</small>
                      </div>
                    </div>
                  </div>
                  <div class="flex flex-wrap items-center gap-1.5">
                    <Badge tone="muted">{{ c.ratio }} · {{ ratioPixels(c.ratio) }}<template v-if="c.resolution"> · {{ c.resolution }}</template><template v-if="c.model"> · {{ c.model }}</template></Badge>
                    <Badge v-if="c.caption" tone="muted">{{ c.caption }}</Badge>
                    <Button type="button" size="sm" :data-cover-download="c.id" @click="downloadCover(c)">{{ coverSrc(c) ? `下载 ${coverExt(c).toUpperCase()} · ${ratioPixels(c.ratio)}` : '下载（无图片）' }}</Button>
                    <Button v-if="coverSrc(c)" type="button" size="sm" variant="outline" :data-cover-edit="c.id" @click="openCoverEditor(c)">改字 · 免费</Button>
                  </div>
                </div>
              </div>
              <!-- #25 覆盖式改字编辑器：原图文字已烧录，用遮罩带 + 新标题覆盖，canvas 本地重渲染，不扣积分 -->
              <div v-if="editCover && run.images.some((i: any) => i.id === editCover.id)" class="grid gap-3 rounded-[10px] border border-accent/40 bg-secondary/30 p-3" data-cover-editor>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <strong class="text-[13px] font-semibold">改字重渲染 <span class="font-normal text-accent">· 改字免费，不重新生成、不扣积分</span></strong>
                  <Button type="button" size="sm" variant="ghost" @click="closeCoverEditor">关闭</Button>
                </div>
                <p class="text-[11.5px] leading-relaxed text-muted">
                  这是<strong class="font-medium text-foreground">覆盖式改字</strong>：原图上的旧标题已烧录进图片、无法去除，新标题用遮罩带盖住旧字再排版；遮罩带之外的画面保持原样。想要无遮罩的干净画面需重新生成（扣积分）。
                </p>
                <div class="grid gap-3 sm:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
                  <div class="grid content-start gap-1.5">
                    <canvas ref="editCanvas" class="block h-auto w-full rounded-[10px] border border-border bg-secondary" data-cover-edit-canvas />
                    <p v-if="editBusy" class="text-[11px] text-muted" role="status">正在取原图…</p>
                    <p v-else-if="editError" class="text-[11.5px] leading-relaxed text-danger" role="alert" data-cover-edit-error>{{ editError }}</p>
                    <p v-else class="text-[11px] text-muted">预览即导出效果，标题自动断行、字号自适应，副标题过长自动省略。</p>
                  </div>
                  <div class="grid content-start gap-2.5">
                    <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
                      <label for="cover-edit-title">主标题</label>
                      <Input id="cover-edit-title" v-model="editTitle" maxlength="60" placeholder="输入新主标题" @keydown.enter.prevent />
                    </div>
                    <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
                      <label for="cover-edit-subtitle">副标题 <span class="text-[11px] font-normal text-muted">（可留空；原副标题未随批次下发，需重填）</span></label>
                      <Input id="cover-edit-subtitle" v-model="editSubtitle" maxlength="80" placeholder="输入副标题（可选）" @keydown.enter.prevent />
                    </div>
                    <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
                      <span>版式模板</span>
                      <Segmented :model-value="editTemplate" :options="editTemplateOptions" @update:model-value="pickEditTemplate" />
                    </div>
                    <div class="flex flex-wrap gap-x-5 gap-y-2.5">
                      <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
                        <span>对齐</span>
                        <Segmented v-model="editAlign" :options="[{ key: 'left', label: '左对齐' }, { key: 'center', label: '居中' }]" />
                      </div>
                      <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
                        <span>字号</span>
                        <Segmented v-model="editSizeTier" :options="[{ key: 'std', label: '标准' }, { key: 'lg', label: '大' }, { key: 'xl', label: '特大' }]" />
                      </div>
                      <div class="grid gap-1.5 text-[12px] font-medium text-muted-foreground">
                        <span>遮罩深浅</span>
                        <Segmented v-model="editMask" :options="[{ key: 'light', label: '浅' }, { key: 'mid', label: '中' }, { key: 'deep', label: '深' }]" />
                      </div>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                      <Button type="button" size="sm" variant="primary" :disabled="editBusy || !!editError || !editTitle.trim()" @click="downloadEditedCover">下载改字版 PNG · 免费</Button>
                      <span class="text-[11px] text-muted">本地合成导出，不调用生成服务。</span>
                    </div>
                  </div>
                </div>
              </div>
            </article>
          </div>
          <div v-else-if="coversLoading" class="rounded-[10px] border border-border bg-secondary/40 px-3 py-6 text-center text-[12px] text-muted" role="status" data-covers-loading>封面批次加载中…</div>
          <Empty
            v-else
            mark="封"
            :title="activeContentId ? '这条线还没有封面' : '还没有生成封面'"
            :description="activeContentId ? '左侧已带入当前内容线的文稿，选好标题、人物与画幅后点击「生成封面」即可。' : '左侧选好内容参考、标题、人物与画幅后，点击「生成封面」。'"
          />
        </template>
      </section>
    </form>
  </div>
</template>

<script setup lang="ts">
import {
  SCENE_CONFIG,
  configForScene,
  DEFAULT_COVER_RATIO,
  effectiveScene,
  RATIOS,
  MODELS,
  aspectClass,
  normalizeRatio,
  ratioLabel,
  modelOptionGroups,
  resolutionLabel,
  resolveModelDef,
  type CustomModelDef,
  type ModelKey,
  type RatioKey,
  type ResolutionKey,
} from '~/constants/catalog';

const api = useApi();
const activeSkills = ref<string[]>([]);
const route = useRoute();
/** 从进度中心/成片页带过来的内容线 id，提交封面时回写，便于挂线 */
const fromContentId = computed(() => String(route.query.content ?? ''));
const stageOn = computed(() => stageEnabled('cover'));
const workspace = useWorkspace();
const settingsCache = useWorkspaceSettings();
const customModels = ref<CustomModelDef[]>([]);
/** 自定义模型列表是否已拉完：拉完前不把未知 key 当异类模型纠正，避免误伤未加载的自定义出图模型 */
const customModelsLoaded = ref(false);
/** 后端下发的内置模型能力表（ratios/resolutions）：与前端目录求交，后端补齐后禁用逻辑即时生效 */
const builtinModels = ref<any[]>([]);
const builtinCap = (key: string) => builtinModels.value.find((m) => m.key === key);

const coverScene = SCENE_CONFIG.cover;
const coverRules = computed(() => settingsCache.value[workspace.value?.id ?? '']?.cover ?? {});
/** 工作台有效场景：目录全集 ∩ platform_config.scene 收窄；缺省取 scene.cover.defaults，旧数据回落 cover 规则字段 */
const platformConfig = computed(() => {
  const base = settingsCache.value[workspace.value?.id ?? '']?.platform_config ?? { enabledPlatforms: [], scene: {} };
  const rules = coverRules.value ?? {};
  const sc: any = { ...(base.scene?.cover ?? {}) };
  // 旧 cover 规则只当默认值来源，不收窄可选范围（范围由 platform_config.scene.cover 决定）
  sc.defaults = {
    ratio: sc.defaults?.ratio ?? rules.ratios?.[0],
    resolution: sc.defaults?.resolution ?? rules.resolution,
    model: sc.defaults?.model ?? rules.model,
  };
  return { ...base, scene: { ...(base.scene ?? {}), cover: sc } };
});
const coverEff = computed(() => effectiveScene('cover', platformConfig.value, customModels.value));
const mediaOf = (m: string): 'video' | 'image' =>
  (resolveModelDef(m, customModels.value)?.usage ?? MODELS.find((x) => x.key === m)?.usage ?? 'image') as 'video' | 'image';
/** 封面清晰度按当前模型所属媒体切换；默认取图片档 */
const resolution = ref<ResolutionKey>(coverEff.value.defaults.resolution as ResolutionKey);
const resolutionOptions = computed(() => {
  const media = mediaOf(model.value);
  const keys = coverEff.value.resolutions[media] ?? [];
  const cap = builtinCap(model.value);
  const allowed = (configForScene('cover', model.value, customModels.value).resolutions[media] ?? [])
    .filter((r) => !Array.isArray(cap?.resolutions) || cap.resolutions.includes(r));
  return keys.map((r) => ({
    key: r,
    label: allowed.includes(r) ? resolutionLabel(r, media) : `${resolutionLabel(r, media)}（不支持）`,
    disabled: !allowed.includes(r),
    hint: '当前出图模型不支持这个清晰度',
  }));
});
/** 当前模型真正能生成的比例/清晰度（场景开放范围 ∩ 模型能力），UI 禁用与自动纠正共用这一份 */
const allowedRatios = computed(() => {
  const byModel = configForScene('cover', model.value, customModels.value).ratios;
  const cap = builtinCap(model.value);
  return coverEff.value.ratios.filter((r) => byModel.includes(r)
    && (!Array.isArray(cap?.ratios) || cap.ratios.includes(r)));
});
const allowedResolutions = computed(() => {
  const media = mediaOf(model.value);
  const byModel = configForScene('cover', model.value, customModels.value).resolutions[media] ?? [];
  const cap = builtinCap(model.value);
  return (coverEff.value.resolutions[media] ?? []).filter((r) => byModel.includes(r)
    && (!Array.isArray(cap?.resolutions) || cap.resolutions.includes(r)));
});
const compatNotice = ref('');
/**
 * 默认值/规则/切模型后若当前比例或清晰度不被模型支持，立即纠正到可生成的默认值，
 * 避免「默认组合点生成即报错」。纠正只动不兼容项，并把原因写到比例下方。
 */
const ensureCompatible = () => {
  const notes: string[] = [];
  if (allowedRatios.value.length && !allowedRatios.value.includes(ratio.value)) {
    const fallback = allowedRatios.value.includes(coverEff.value.defaults.ratio)
      ? coverEff.value.defaults.ratio
      : (allowedRatios.value.includes('3:4' as RatioKey) ? ('3:4' as RatioKey) : allowedRatios.value[0]);
    notes.push(`当前模型不支持 ${ratio.value}，已自动切换为 ${fallback}`);
    ratio.value = fallback;
  }
  if (allowedResolutions.value.length && !allowedResolutions.value.includes(resolution.value)) {
    const fallback = allowedResolutions.value.includes(coverEff.value.defaults.resolution)
      ? coverEff.value.defaults.resolution
      : allowedResolutions.value[0];
    notes.push(`当前模型不支持清晰度 ${resolution.value}，已自动切换为 ${fallback}`);
    resolution.value = fallback;
  }
  if (notes.length) compatNotice.value = `${notes.join('；')}。`;
};
/**
 * 出图模型下拉过滤（#21/#25）：封面是 AI 出图，只列 usage='image' 的模型；
 * cover 场景全集原本混入视频模型与全部自定义（含文本），在此过滤掉。
 * 分组内部仍是内置 / 各本地引擎分组 / 自定义。
 */
const modelUsageOf = (key: string) => resolveModelDef(key, customModels.value)?.usage;
const imageModelKeys = computed(() => coverEff.value.models.filter((k) => modelUsageOf(k) === 'image'));
const modelGroups = computed(() => modelOptionGroups(imageModelKeys.value, customModels.value));
const model = ref<ModelKey>(coverEff.value.defaults.model as ModelKey);
/**
 * 当前模型若是视频/文本等异类（规则默认值或旧记录带入），纠正到出图默认模型。
 * 未知 key 在自定义列表拉完前先放行，拉完后仍不在出图列表才纠正。
 */
const ensureImageModel = () => {
  const usage = modelUsageOf(model.value);
  const listed = imageModelKeys.value.includes(model.value);
  if (!((usage && usage !== 'image') || (customModelsLoaded.value && !listed))) return;
  const fallback = (imageModelKeys.value.includes(coverEff.value.defaults.model)
    ? coverEff.value.defaults.model
    : imageModelKeys.value[0]) as ModelKey | undefined;
  if (!fallback || fallback === model.value) return;
  compatNotice.value = `模型「${resolveModelDef(model.value, customModels.value)?.label ?? model.value}」不是出图模型，已自动切换为 ${resolveModelDef(fallback, customModels.value)?.label ?? fallback}。`;
  model.value = fallback;
};
const pickModel = (m: ModelKey) => {
  modelTouched.value = true;
  model.value = m;
  ensureImageModel();
  ensureCompatible();
};

const videoInput = ref<HTMLInputElement>();
const portraitInput = ref<HTMLInputElement>();
const scriptText = ref('');
const pickedContent = ref('');
/** 结果区跟随的内容线：URL 带的 ?content= 优先，其次是用户在母稿下拉里选中的那份稿件 */
const activeContentId = computed(() => fromContentId.value || pickedContent.value);
const titleMode = ref('ai');
const titles = ref<string[]>([]);
const coverTitle = ref('');
/** 封面「画面主体」规则是枚举 person/title/scene，落到可编辑的画面重点文案 */
const focusPreset: Record<string, string> = {
  person: '人物在左侧，右侧留出大字空间',
  title: '标题大字居中，人物弱化在后景',
  scene: '场景氛围为主，标题放上方',
};
const focus = ref('');
const focusTouched = ref(false);
/** 已选人物照片名（上传或历史人物）；空 = 无人物照片，画面指令走无人物改写（#15） */
const pickPortrait = ref('');
/** 指令自动调整提示（#15）：改写后明示，可手改；手改即清 */
const focusAutoNote = ref('');
/**
 * 无人物照片时把默认指令里的人物构图改写为无人物构图（#15）：
 * 否则指令说「人物在左侧」而画面根本没人，指令与成图落差大。
 * 只改程序带入的默认值（focusTouched=false）；用户手写的不动，只提示。
 * 有照片时不改。返回是否改动。
 */
const rewriteNoPersonFocus = (text: string): string => {
  let out = String(text ?? '');
  out = out
    .replace(/人物弱化在后景/g, '背景弱化、标题突出')
    .replace(/人物在左侧[，,、]?\s*右侧留出大字空间/g, '主体居中，四周留白放标题')
    .replace(/人物在右侧[，,、]?\s*左侧留出大字空间/g, '主体居中，四周留白放标题')
    .replace(/人物在(左侧|右侧|左边|右边|前景|后景|中间|中央)/g, '主体居中')
    .replace(/(左侧|右侧)留出大字空间/g, '四周留白放标题')
    .replace(/人物特写/g, '主体特写')
    .replace(/人物/g, '主体');
  return out;
};
const PERSON_FOCUS_RE = /人物/;
const applyFocusRewrite = () => {
  if (pickPortrait.value) return; // 有照片：指令照旧
  if (!PERSON_FOCUS_RE.test(focus.value)) return;
  if (focusTouched.value) {
    // 手写指令不擅自改，只提醒落差
    focusAutoNote.value = '未选人物照片，指令里仍有人物表述，成图可能没有人物；可手改成主体居中 / 留白放标题，或在下方上传照片。';
    return;
  }
  const next = rewriteNoPersonFocus(focus.value);
  if (next !== focus.value) {
    focus.value = next;
    focusAutoNote.value = '未选人物照片，已自动把默认画面指令改成无人物构图（主体居中 / 留白放标题）；可直接手改，上传照片后不再自动调整。';
  }
};
watch(pickPortrait, (v) => {
  if (v) focusAutoNote.value = '';
  else applyFocusRewrite();
});
/** 封面画幅统一从工作台有效场景派生，规则旧值用 normalizeRatio 归一 */
const ratioOptions = computed(() =>
  coverEff.value.ratios.map((r) => ({
    key: r,
    label: allowedRatios.value.includes(r) ? r : `${r}（不支持）`,
    ratio: r,
    disabled: !allowedRatios.value.includes(r),
    hint: '当前出图模型不支持这个画幅',
  })),
);
const ratio = ref<RatioKey>(coverEff.value.defaults.ratio as RatioKey);
const scriptError = ref('');
const titleError = ref('');
const ratioTouched = ref(false);
/** 从同流水线成片继承的画幅及其内容线 id：未手改时工作台默认不覆盖它 */
const inheritedRatio = ref<RatioKey | ''>('');
const inheritedFor = ref('');
const modelTouched = ref(false);
const resolutionTouched = ref(false);
const pickRatio = (v: string) => {
  const next = normalizeRatio(String(v));
  if (!allowedRatios.value.includes(next)) {
    compatNotice.value = `当前模型不支持 ${next}，请选未划线的画幅，或先切换出图模型。`;
    return;
  }
  ratioTouched.value = true;
  inheritedRatio.value = '';
  inheritedFor.value = '';
  compatNotice.value = '';
  ratio.value = next;
};
const pickResolution = (v: string) => {
  if (!allowedResolutions.value.includes(v as ResolutionKey)) {
    compatNotice.value = `当前模型不支持清晰度 ${v}，请选未划线的清晰度，或先切换出图模型。`;
    return;
  }
  resolutionTouched.value = true;
  resolution.value = v as ResolutionKey;
};
/**
 * 封面默认继承成片画幅：成片页按 content 把选项存 localStorage
 * （key = metadream:production-options:<workspaceId>:<contentId>，JSON 含 ratio），
 * 这里读同 content 的记录作封面默认；仍走 ensureCompatible 做模型兼容纠正。
 * 用户已手选画幅（ratioTouched）时绝不覆盖；无记录时保持现有默认。
 * 切到另一条线且该线无记录时，撤掉上一条线的继承值、回落工作台默认。
 */
const applyInheritedRatio = () => {
  if (ratioTouched.value) return;
  const cid = activeContentId.value;
  const wsId = workspace.value?.id ?? '';
  if (!cid || !wsId) return;
  if (inheritedFor.value === cid && inheritedRatio.value) return;
  let savedRatio = '';
  try {
    const raw = localStorage.getItem(`metadream:production-options:${wsId}:${cid}`);
    if (raw) savedRatio = String(JSON.parse(raw)?.ratio ?? '');
  } catch { /* 记录损坏时当无记录 */ }
  if (savedRatio) {
    const next = normalizeRatio(savedRatio);
    inheritedRatio.value = next;
    inheritedFor.value = cid;
    ratio.value = next;
    ensureCompatible();
  } else if (inheritedRatio.value && inheritedFor.value !== cid) {
    inheritedRatio.value = '';
    inheritedFor.value = '';
    ratio.value = coverEff.value.defaults.ratio;
    ensureCompatible();
  }
};
/* 不在 setup 期立即读 localStorage（SSR 无此对象且会水合不一致）：load() 与切线 watch 里触发 */

/** 工作台有效默认值回填：未手改的字段跟随 scene.cover.defaults / cover 规则 */
watch(coverEff, (eff) => {
  if (!ratioTouched.value && !inheritedRatio.value && (eff.ratios as readonly string[]).includes(eff.defaults.ratio)) ratio.value = eff.defaults.ratio;
  if (!modelTouched.value && eff.models.includes(eff.defaults.model)) model.value = eff.defaults.model;
  ensureImageModel();
  if (!resolutionTouched.value && (eff.resolutions[mediaOf(model.value)] ?? []).includes(eff.defaults.resolution)) {
    resolution.value = eff.defaults.resolution;
  }
  ensureCompatible();
}, { immediate: true });
watch(coverRules, (r) => {
  if (!r) return;
  if (!ratioTouched.value && !inheritedRatio.value && r.ratios?.[0]) {
    const normalized = normalizeRatio(String(r.ratios[0]));
    if (ratioOptions.value.some((o) => o.key === normalized)) ratio.value = normalized;
  }
  if (!focusTouched.value && r.focus && focusPreset[r.focus]) focus.value = focusPreset[r.focus];
  applyFocusRewrite(); // 默认指令带人物构图且无照片时改写为无人物构图（#15）
  if (!modelTouched.value && r.model && coverEff.value.models.includes(r.model)) model.value = r.model as ModelKey;
  ensureImageModel();
  if (!resolutionTouched.value && r.resolution) {
    const media = mediaOf(model.value);
    if ((coverEff.value.resolutions[media] ?? []).includes(r.resolution)) resolution.value = r.resolution;
  }
  ensureCompatible();
}, { immediate: true, deep: true });
const titleCount = computed(() => {
  const n = Number(coverRules.value?.title_count ?? 5);
  return Math.max(1, Math.min(10, Number.isFinite(n) ? n : 5));
});
/** 内容参考与标题生成共用同一份文稿：选母稿后按详情接口拉回正文（列表只有 excerpt，没有 body） */
const pickedBody = ref('');
watch(pickedContent, async (id) => {
  pickedBody.value = '';
  if (!id) return;
  try {
    const full = await api.get(`/workspaces/${workspace.value?.id}/contents/${id}`);
    pickedBody.value = String(full?.body ?? '');
  } catch { /* 详情拉不到时回落 excerpt，不阻塞手填 */ }
}, { immediate: true });
const resolvedScript = computed(() => {
  const pasted = String(scriptText.value ?? '').trim();
  if (pasted) return pasted;
  if (pickedBody.value.trim()) return pickedBody.value.trim();
  const c = contents.value.find((x) => x.id === pickedContent.value) as any;
  return String(c?.body ?? c?.excerpt ?? '').trim();
});

const ratioPixels = (key: string) => {
  const r = RATIOS.find((x) => x.key === normalizeRatio(String(key ?? '')));
  return r ? `${r.width}×${r.height}` : ratioLabel(String(key ?? ''));
};

const portraits = ref<any[]>([]);
const covers = ref<any[]>([]);
const contents = ref<any[]>([]);
/** 结果按「生成批次(run_id)」分组：一次生成的多比例图放在同一批里 */
const coverRuns = computed(() => {
  const groups: any[] = [];
  const byKey = new Map<string, any>();
  for (const c of covers.value) {
    const key = String(c.run_id || c.project_id || c.id || '');
    let g = byKey.get(key);
    if (!g) {
      g = { run_id: c.run_id, id: c.project_id || key, content_id: c.content_id || '', title: c.title || '封面批次', status: c.status || 'success', error: c.error || '', model: c.model || '', created_at: c.created_at || '', images: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    g.images.push(c);
  }
  return groups;
});
const fmtCoverTime = (s?: string) => (s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '');
/** 这个 query id 对应的母稿：加载后自动预选，让「随便进来」也带着上下文 */
const fromContent = computed(() => contents.value.find((c) => c.id === fromContentId.value) ?? null);
/**
 * 选了母稿＝内容线绑定完成，其余字段都从这条线继承：
 * - 文稿用 fromContent.body（resolvedScript 已按母稿取）；
 * - 标题：AI 出标题按钮已有文稿即可用；自己写则默认带出母稿标题，改不改随用户；
 * - 画面重点 / 人物 / 画幅 / 清晰度 / 出图模型：走工作台默认与规则，无需手配。
 * 只做「带入」，程序带入不算用户手改，之后工作台默认 watch 仍可覆盖未手改字段。
 */
watch(fromContent, (c) => {
  if (!c) return;
  if (!pickedContent.value) pickedContent.value = String(c.id);
  if (!String(coverTitle.value ?? '').trim()) coverTitle.value = String(c.title ?? '').slice(0, 40);
}, { immediate: true });
/** 初始即加载中：首屏数据回来前显示骨架/加载中，不闪「还没有封面」空状态（#27） */
const coversLoading = ref(true);
/** 并发拉取（首载 + 切线）时只有最后一次能关 loading，避免先回来的一次闪出空状态 */
let coversFetchSeq = 0;
const showCoversSkeleton = useDeferredLoading(coversLoading);
const quoteWsId = ref('');
/** 统一计价购物车：封面生图 + 技能 + 1080P 增值（条件项） */
const cart = usePricingCart({
  quoteUrl: () => (quoteWsId.value ? `/workspaces/${quoteWsId.value}/video-covers/quote` : null),
  payload: () => ({ skills: activeSkills.value, resolution: resolution.value }),
});
const quote = cart.serverQuote;
const syncCart = () => cart.sync([
  { id: 'base:cover', label: '封面生图', kind: 'fixed' },
  ...activeSkills.value.map((id) => ({ id: `skill:${id}`, label: `技能 · ${id}`, kind: 'fixed' as const })),
  { id: 'addon:resolution_1080p', label: '增值 · 1080P 高清', kind: 'fixed',
    visibleWhen: () => String(resolution.value).toLowerCase().includes('1080') },
]);
watch([activeSkills, resolution], syncCart);
const busy = ref(false);
const titleBusy = ref(false);

async function loadCovers(id: string) {
  const tid = activeContentId.value;
  const qs = tid ? `?content_id=${encodeURIComponent(tid)}` : '';
  return api.get<any[]>(`/workspaces/${id}/video-covers${qs}`);
}

const load = async () => {
  const seq = ++coversFetchSeq;
  coversLoading.value = true;
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) {
    if (seq === coversFetchSeq) coversLoading.value = false;
    return;
  }
  applyInheritedRatio();
  try {
    try { contents.value = await api.get(`/workspaces/${id}/contents`); } catch { contents.value = []; }
    try { covers.value = await loadCovers(id); } catch { covers.value = []; }
    try { portraits.value = await api.get(`/workspaces/${id}/visual-studio/cover-portraits`); } catch { portraits.value = []; }
    quoteWsId.value = id; syncCart(); await cart.refresh();
    try { await loadWorkspaceSettings(id); } catch { /* 规则加载失败时回落目录全集 */ }
    try {
      const list = await api.get<any>(`/workspaces/${id}/models`);
      customModels.value = Array.isArray(list?.custom) ? list.custom : [];
      builtinModels.value = Array.isArray(list?.builtin) ? list.builtin : [];
      customModelsLoaded.value = true;
      ensureImageModel();
      ensureCompatible();
    } catch { /* 模型列表加载失败不阻塞 */ }
  } finally {
    if (seq === coversFetchSeq) coversLoading.value = false;
  }
};

const genTitles = async () => {
  const id = workspace.value?.id;
  const text = resolvedScript.value;
  if (!text) {
    scriptError.value = '先选母稿或粘贴文稿，才能生成标题。';
    return;
  }
  scriptError.value = '';
  titleBusy.value = true;
  try {
    const res = await api.post(`/workspaces/${id}/video-covers/titles`, { text, count: titleCount.value, skills: activeSkills.value, workspace_id: id });
    titles.value = (res.titles ?? []).map((t: any) => (typeof t === 'string' ? t : t.title));
    const actual = Number(res.actualCount ?? res.count ?? titles.value.length);
    if (actual < titleCount.value) notify(`这次生成了 ${actual} 个标题方案，可再生成一次补充`);
    // 候选只供点选：已有主标题时不自动覆盖，避免原标题无声消失
    if (!String(coverTitle.value ?? '').trim()) coverTitle.value = titles.value[0] ?? '';
    titleError.value = '';
  } catch (e: any) {
    notify(e.message ?? '生成标题失败');
  } finally {
    titleBusy.value = false;
  }
};

const waitJob = async (id: string, jobId: string) => {
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 350));
    try {
      const job = await api.get(`/workspaces/${id}/jobs/${jobId}`);
      if (job.status === 'success') return true;
      if (job.status === 'failed' || job.status === 'cancelled') {
        notify(job.error ?? '生成失败，积分已退回');
        return false;
      }
    } catch { /* retry */ }
  }
  notify('生成超时，可在任务与成果里查看');
  return false;
};

/** 同源相对路径优先（经 web 代理，跨端口开发环境也不会指到错误源） */
const coverSrc = (c: any) => String(c?.path || c?.url || '');

const coverExt = (c: any) => {
  const m = String(coverSrc(c)).split(/[?#]/)[0].match(/\.(png|jpe?g|webp)$/i);
  return (m?.[1] ?? 'png').toLowerCase().replace('jpeg', 'jpg');
};
/** 下载只导出这一张已有图片，绝不按当前表单重新生成、不扣积分 */
const downloadCover = (c: any) => {
  const src = coverSrc(c);
  if (!src && !c?.download_path) {
    notify('这条封面是早期占位记录，重新生成后可下载');
    return;
  }
  const safeTitle = String(c.title || coverTitle.value || 'cover').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
  const filename = `封面-${safeTitle}-${String(c.ratio || ratio.value).replace(':', 'x')}.${coverExt(c)}`;
  const a = document.createElement('a');
  // 优先走后端下载接口（附件响应头，跨源也直接下载）；旧记录无 download_path 时回落图片直链
  a.href = c.download_path
    ? `${c.download_path}?filename=${encodeURIComponent(filename)}`
    : src;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  notify('已开始下载封面图');
};

/**
 * #25 封面改字（免费重渲染）：批次数据只有烧录了标题/副标题的成品图
 * （title/caption/focus/path/url/download_path，无无字底图、无副标题字段），
 * 因此是覆盖式改字——原图为底 + 遮罩带盖旧字 + 新标题排版，canvas 本地合成。
 * 若后端日后下发无字底图（base_path/clean_url）或 subtitle，优先使用、遮罩可调浅。
 * 原图经同源 download_path 取 blob 再画，避免跨源 canvas 污染导致 toBlob 失败。
 */
type EditPos = 'top' | 'center' | 'bottom';
const EDIT_TEMPLATES: Record<string, { label: string; pos: EditPos; align: string; sizeTier: string; mask: string }> = {
  bottom: { label: '底部大字', pos: 'bottom', align: 'left', sizeTier: 'lg', mask: 'deep' },
  top: { label: '顶部标题', pos: 'top', align: 'center', sizeTier: 'std', mask: 'mid' },
  center: { label: '居中海报', pos: 'center', align: 'center', sizeTier: 'xl', mask: 'mid' },
};
const editTemplateOptions = Object.entries(EDIT_TEMPLATES).map(([key, t]) => ({ key, label: t.label }));
const EDIT_MASK_ALPHA: Record<string, number> = { light: 0.38, mid: 0.58, deep: 0.78 };
const EDIT_SIZE_SCALE: Record<string, number> = { std: 1, lg: 1.18, xl: 1.38 };
const editCover = ref<any>(null);
const editTitle = ref('');
const editSubtitle = ref('');
const editTemplate = ref('bottom');
const editAlign = ref('left');
const editSizeTier = ref('lg');
const editMask = ref('deep');
const editBusy = ref(false);
const editError = ref('');
const editCanvas = ref<HTMLCanvasElement>();
let editImg: HTMLImageElement | null = null;
let editObjectUrl = '';

const pickEditTemplate = (key: string) => {
  const t = EDIT_TEMPLATES[key];
  if (!t) return;
  editTemplate.value = key;
  editAlign.value = t.align;
  editSizeTier.value = t.sizeTier;
  editMask.value = t.mask;
};

/** 按宽度测量断行（CJK 逐字贪心，尊重手动换行）；measure(text,size)=像素宽，抽出便于自检 */
const wrapTextLines = (text: string, maxWidth: number, size: number, measure: (t: string, s: number) => number): string[] => {
  const lines: string[] = [];
  for (const para of String(text ?? '').split('\n')) {
    let line = '';
    for (const ch of para) {
      if (line && measure(line + ch, size) > maxWidth) {
        lines.push(line.trimEnd());
        line = ch.trimStart();
      } else {
        line += ch;
      }
    }
    if (line.trim()) lines.push(line.trim());
  }
  return lines;
};
/** 截到 maxLines 行，溢出时末行加省略号且不超宽 */
const ellipsizeLines = (lines: string[], maxLines: number, maxWidth: number, size: number, measure: (t: string, s: number) => number): string[] => {
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last && measure(`${last}…`, size) > maxWidth) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last}…`;
  return kept;
};
/**
 * 主标题字号自适应：从 baseSize 起逐档缩小，优先 ≤3 行；
 * 缩到下限仍超行数则截断加省略号。保证每行 ≤ maxWidth、不溢出画布。
 */
const fitTitleLayout = (title: string, maxWidth: number, baseSize: number, measure: (t: string, s: number) => number) => {
  const minSize = Math.max(18, baseSize * 0.45);
  let size = baseSize;
  let lines = wrapTextLines(title, maxWidth, size, measure);
  while (lines.length > 3 && size > minSize) {
    size = Math.max(minSize, size * 0.9);
    lines = wrapTextLines(title, maxWidth, size, measure);
  }
  return { fontSize: size, lines: ellipsizeLines(lines, 3, maxWidth, size, measure) };
};

const drawEditedCover = () => {
  const canvas = editCanvas.value;
  if (!canvas || !editImg) return;
  const W = editImg.naturalWidth;
  const H = editImg.naturalHeight;
  if (!W || !H) return;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(editImg, 0, 0, W, H);
  const font = (weight: number, size: number) => `${weight} ${size}px "PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif`;
  const measure = (t: string, s: number) => {
    ctx.font = font(800, s);
    return ctx.measureText(t).width;
  };
  const padX = W * 0.07;
  const maxWidth = W - padX * 2;
  const title = fitTitleLayout(editTitle.value.trim() || '封面标题', maxWidth, W * 0.082 * (EDIT_SIZE_SCALE[editSizeTier.value] ?? 1), measure);
  const titleLineH = title.fontSize * 1.22;
  const subSize = Math.max(20, W * 0.036);
  const subLines = editSubtitle.value.trim()
    ? ellipsizeLines(wrapTextLines(editSubtitle.value.trim(), maxWidth, subSize, (t, s) => { ctx.font = font(500, s); return ctx.measureText(t).width; }), 2, maxWidth, subSize, (t, s) => { ctx.font = font(500, s); return ctx.measureText(t).width; })
    : [];
  const subLineH = subSize * 1.35;
  const gap = subLines.length ? title.fontSize * 0.32 : 0;
  const padY = W * 0.055;
  const bandH = padY * 2 + title.lines.length * titleLineH + gap + subLines.length * subLineH;
  const pos = EDIT_TEMPLATES[editTemplate.value]?.pos ?? 'bottom';
  const bandY = pos === 'top' ? 0 : pos === 'center' ? (H - bandH) / 2 : H - bandH;
  // 遮罩带盖住旧字（覆盖式改字）；居中版式用整幅压暗，旧字在上下时也一并压住
  ctx.fillStyle = `rgba(10,12,16,${EDIT_MASK_ALPHA[editMask.value] ?? 0.58})`;
  if (pos === 'center') ctx.fillRect(0, 0, W, H);
  else ctx.fillRect(0, bandY, W, bandH);
  const center = editAlign.value === 'center';
  ctx.textAlign = center ? 'center' : 'left';
  ctx.textBaseline = 'top';
  const x = center ? W / 2 : padX;
  let y = bandY + padY;
  ctx.fillStyle = '#ffffff';
  ctx.font = font(800, title.fontSize);
  for (const line of title.lines) {
    ctx.fillText(line, x, y);
    y += titleLineH;
  }
  if (subLines.length) {
    y += gap;
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.font = font(500, subSize);
    for (const line of subLines) {
      ctx.fillText(line, x, y);
      y += subLineH;
    }
  }
};

const closeCoverEditor = () => {
  editCover.value = null;
  editImg = null;
  editError.value = '';
  if (editObjectUrl) URL.revokeObjectURL(editObjectUrl);
  editObjectUrl = '';
};

const openCoverEditor = async (c: any) => {
  closeCoverEditor();
  editCover.value = c;
  editTitle.value = String(c.title ?? '');
  editSubtitle.value = String(c.subtitle ?? c.sub_title ?? '');
  pickEditTemplate('bottom');
  editBusy.value = true;
  try {
    // 优先无字底图（若后端日后下发），其次同源 download_path 取 blob，避开跨源污染
    const src = String(c.base_path || c.clean_url || c.download_path || coverSrc(c) || '');
    if (!src) throw new Error('no-src');
    const res = await fetch(src, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`http-${res.status}`);
    const blob = await res.blob();
    editObjectUrl = URL.createObjectURL(blob);
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('img-load'));
      img.src = editObjectUrl;
    });
    editImg = img;
    await nextTick();
    drawEditedCover();
  } catch {
    editImg = null;
    editError.value = '取原图失败，暂时无法改字预览。可先用上方「下载」保存原图，或稍后重试；改字本身免费，不会扣积分。';
  } finally {
    editBusy.value = false;
  }
};

watch([editTitle, editSubtitle, editTemplate, editAlign, editSizeTier, editMask], () => drawEditedCover());

const downloadEditedCover = () => {
  const canvas = editCanvas.value;
  if (!canvas || !editImg) return;
  drawEditedCover();
  try {
    canvas.toBlob((blob) => {
      if (!blob) {
        editError.value = '导出失败（图片跨源受限），请改用上方「下载」保存原图后重试。';
        return;
      }
      const safeTitle = String(editTitle.value.trim() || 'cover').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `封面-${safeTitle}-改字.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      notify('已下载改字版封面 · 改字免费，未扣积分');
    }, 'image/png');
  } catch {
    editError.value = '导出失败（图片跨源受限），请改用上方「下载」保存原图后重试。';
  }
};

const onPortrait = (e: Event) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) pickPortrait.value = file.name;
};

const generate = async () => {
  // 提交前拦截不兼容组合：自动纠正并让用户确认，不把后端英文报错甩给用户、更不先扣积分
  if (!allowedRatios.value.includes(ratio.value) || !allowedResolutions.value.includes(resolution.value)) {
    ensureCompatible();
    notify(compatNotice.value || '已切换到当前模型支持的画幅/清晰度，请确认后再次生成');
    return;
  }
  const script = resolvedScript.value;
  scriptError.value = script ? '' : '选一份母稿或粘贴本期文稿。';
  titleError.value = String(coverTitle.value ?? '').trim() ? '' : '填一个主标题，或点「生成标题方案」。';
  if (!script || !String(coverTitle.value ?? '').trim()) return;
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  busy.value = true;
  try {
    const res = await api.post(`/workspaces/${id}/video-covers`, {
      title: String(coverTitle.value).trim(),
      focus: focus.value,
      ratio: ratio.value,
      resolution: resolution.value,
      model: model.value,
      script,
      portrait: pickPortrait.value,
      skills: activeSkills.value,
      expected_credits: cart.total.value ?? undefined,
      idempotency_key: crypto.randomUUID(),
      // 挂到内容线：优先进度中心带的 ?content=，其次用户选的母稿
      content_id: fromContentId.value || pickedContent.value || undefined,
    });
    const ok = res.job_id ? await waitJob(id, res.job_id) : true;
    covers.value = await loadCovers(id);
    if (ok) notify(`封面已生成 · 消耗 ${res.credits ?? 4} 积分`);
  } catch (e: any) {
    notify(e.message ?? '生成失败');
  } finally {
    busy.value = false;
  }
};

watch(() => workspace.value?.id, load);
/** 结果区跟随内容线变化（URL 带参进入 / 用户在下拉里选了母稿）重新拉该线封面 */
watch(activeContentId, async (tid, old) => {
  if (tid === old) return;
  applyInheritedRatio();
  const id = workspace.value?.id;
  if (!id) return;
  const seq = ++coversFetchSeq;
  coversLoading.value = true;
  try { covers.value = await loadCovers(id); } catch { covers.value = []; } finally { if (seq === coversFetchSeq) coversLoading.value = false; }
});
onMounted(load);
</script>
