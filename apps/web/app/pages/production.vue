<template>
  <div class="page-stack">
    <PageHeader eyebrow="STAGE 03 · 成片" title="成片" :description="`把定稿口播稿交给本机流水线，自动配音、打轴、按段落拼画面，输出 ${videoRatioKeys.join('、')} 共 ${videoRatioKeys.length} 种画幅成片。`">
      <template #actions>
        <SkillSelector v-model:skills="activeSkills" surface="production" label="技能" :no-default="true" />
        <ScopeBadge scope="workspace" /><Button size="sm" @click="reload(true)">刷新列表</Button>
      </template>
    </PageHeader>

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
              <Label v-if="allAvatarOptions.length" label="数字人">
                <!-- 统一走锚定选择框的下拉选择（搜索/筛选/试看，点击卡片即选用） -->
                <div
                  ref="avatarFieldRef"
                  class="flex cursor-pointer items-center gap-3 rounded-[12px] border border-border p-2.5 transition-colors hover:border-primary/50"
                  :class="avatarPickerOpen ? 'border-primary/60 ring-2 ring-primary/20' : ''"
                  role="button"
                  tabindex="0"
                  aria-haspopup="dialog"
                  :aria-expanded="avatarPickerOpen"
                  @click="avatarPickerOpen = !avatarPickerOpen"
                  @keydown.enter.prevent="avatarPickerOpen = !avatarPickerOpen"
                  @keydown.space.prevent="avatarPickerOpen = !avatarPickerOpen"
                >
                  <span class="relative h-14 w-11 shrink-0 overflow-hidden rounded-[8px] bg-secondary">
                    <img v-if="selectedAvatarImg" :src="selectedAvatarImg" :alt="selectedAvatar?.name" class="h-full w-full object-cover" @error="avatarImgBroken = true" />
                    <span v-else class="grid h-full w-full place-items-center text-[15px] font-semibold text-muted-foreground">{{ selectedAvatar?.name?.slice(0, 1) ?? '人' }}</span>
                  </span>
                  <span class="grid min-w-0 flex-1 gap-0.5">
                    <strong class="truncate text-[13.5px] font-semibold">{{ selectedAvatar?.name ?? '未选择数字人' }}</strong>
                    <small class="truncate text-[11px] text-muted-foreground">
                      {{ selectedAvatar ? `${selectedAvatar.source === 'gateway' ? '平台数字人' : '我的专属'} · 形象合成（非真口型）` : '点击选择框从下拉里选用' }}
                    </small>
                  </span>
                  <ChevronDown class="h-4 w-4 shrink-0 text-muted-foreground transition-transform" :class="avatarPickerOpen ? 'rotate-180' : ''" />
                </div>
                <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                  平台数字人与我的数字人均可出片：本地形象合成（形象图 + 配音 + 字幕 + 轻动效），非真口型驱动。形象与授权在「资源 › 数字人」里维护；没手选音色时用形象绑定的音色。
                </p>
              </Label>
              <div v-else class="rounded-[10px] border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[12px] leading-relaxed">
                还没有可用的数字人（平台数字人维护中，或我的数字人未启用/未确认授权/驱动不可用）。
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
              <!-- 统一走锚定选择框的下拉选择：左侧供应商、右侧模型，点击卡片即选用 -->
              <ModelPickerField :groups="modelGroups" :selected-key="form.model" @select="pickModel($event as ModelKey)" />
              <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground" data-generation-mode>
                <template v-if="form.visual === 'avatar'">本次生成方式：<strong class="font-medium text-foreground">AI 生成</strong>（数字人驱动形象口播，画面由所选数字人决定）。</template>
                <template v-else>本次生成方式：<strong class="font-medium text-foreground">本地合成</strong>（渐变背景 + 字幕烧录 + 缓慢推近，本机配音），不调用 AI 视频生成。</template>
                这里只列视频模型（决定可选画幅/清晰度范围）与单独分组的「字幕断句（文本）」模型；选文本模型时用它把口播稿拆成字幕短句，失败自动回落本地断句。平台模型由管理员在后台「模型中心」维护。
              </p>
            </Label>
            <Label label="音色">
              <!-- 统一走锚定选择框的下拉选择（搜索/筛选/试听，点击卡片即选用），与数字人同一形态 -->
              <div
                ref="voiceFieldRef"
                class="flex cursor-pointer items-center gap-3 rounded-[12px] border border-border p-2.5 transition-colors hover:border-primary/50"
                :class="voicePickerOpen ? 'border-primary/60 ring-2 ring-primary/20' : ''"
                role="button"
                tabindex="0"
                aria-haspopup="dialog"
                :aria-expanded="voicePickerOpen"
                @click="voicePickerOpen = !voicePickerOpen"
                @keydown.enter.prevent="voicePickerOpen = !voicePickerOpen"
                @keydown.space.prevent="voicePickerOpen = !voicePickerOpen"
              >
                <span class="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-rose-500/15 text-[15px] font-semibold text-rose-600">{{ voiceLabel(form.voice).slice(0, 1) }}</span>
                <span class="grid min-w-0 flex-1 gap-0.5">
                  <strong class="truncate text-[13.5px] font-semibold">{{ voiceLabel(form.voice) }}</strong>
                  <small class="truncate text-[11px] text-muted-foreground">{{ selectedVoice?.description || '可先试听再选用' }}</small>
                </span>
                <Button size="sm" variant="ghost" type="button" @click.stop="toggleVoicePreview">{{ previewingVoice ? '停止试听' : '试听' }}</Button>
                <ChevronDown class="h-4 w-4 shrink-0 text-muted-foreground transition-transform" :class="voicePickerOpen ? 'rotate-180' : ''" />
              </div>
            </Label>
            <p class="text-[11px] leading-relaxed text-muted">本机 macOS say 合成语音；声音不可用时自动降级为静音并在结果里标注。试听为浏览器试听，与成片音色不完全一致，不扣积分。</p>
            <Label label="字幕">
              <Segmented
                :model-value="form.visual === 'avatar' || form.subtitles ? 'on' : 'off'"
                :options="subtitleOptions"
                @update:model-value="form.subtitles = $event === 'on'"
              />
              <p v-if="form.visual === 'avatar'" class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                数字人路径暂不支持关闭字幕，成片将烧录字幕；切回「文稿画面」可恢复上次的字幕选择。
              </p>
              <p v-else-if="!form.subtitles && form.render_mode === 'openfilm'" class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                关闭字幕时暂不支持可编辑工程，将自动改用标准成片（不烧录字幕，也不提供字幕文件）。
              </p>
              <p v-else class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                {{ form.subtitles ? '字幕将烧录进画面，并同时输出 .srt 字幕文件。' : '画面不烧录字幕，也不提供字幕文件。' }}
              </p>
            </Label>
            <SkillSelector v-model:skills="activeSkills" surface="production" variant="inline" label="成片技能" :no-default="true" />
            <p class="text-[11px] leading-relaxed text-muted-foreground" data-skill-note>
              技能作用：勾选的技能随生成请求一并注入，选「字幕断句（文本）」模型时影响字幕断句策略（仍只断句、不改原文）；本地合成的画面动效与数字人驱动本身不因技能改变。
              成本：页面没有单独的技能计费项，总积分以「生成成片」按钮的报价为准（最多注入前 5 个）。
              <template v-if="!skillsTouched && productionSkills.length">已按{{ form.visual === 'avatar' ? '数字人' : '文稿画面' }}推荐默认开启 {{ activeSkills.length }} 个，手改后不再自动调整；冲突技能（如动效与无动效）互斥，开一个会自动关另一个。</template>
              <template v-else>冲突技能（如动效与无动效）互斥，开一个会自动关另一个。</template>
              <template v-if="coverSkillCount">列表中有 {{ coverSkillCount }} 个封面类技能与成片无关，默认不勾选。</template>
            </p>
            <div class="flex flex-wrap items-center gap-3">
              <Button
                variant="primary"
                size="lg"
                class="w-fit"
                :disabled="busy || !form.script.trim() || (form.visual === 'avatar' && !form.avatar_id)"
                @click="submit"
              >
                {{ busy ? '提交中…' : `生成成片${quoteLabel}` }}
              </Button>
              <p v-if="durationEstimate" class="text-[12px] leading-relaxed text-muted" data-duration-estimate>
                口播稿约 {{ durationEstimate.chars }} 字，预计时长{{ durationEstimate.label }}（按 4-5 字/秒估算，实际以配音为准）
              </p>
            </div>
            <p v-if="quote" class="text-[11px] leading-relaxed text-muted">
              {{ quote.breakdown?.[0]?.label }}<template v-if="quote.credits > 0 || quote.quota_cost">，生成失败或取消自动退回</template> · 当前余额 {{ quote.balance }} 积分
            </p>
            <PriceCart :cart="cart" />
            <p v-if="quote && form.visual === 'avatar'" class="text-[11px] leading-relaxed text-muted" data-quota-hint>
              <template v-if="quote.billing_mode === 'quota'">
                {{ quote.is_member ? '会员免费供给（数字人/音色全库）' : '非会员基础库' }} ·
                本月数字人额度剩余 {{ quote.quotas?.digital_human_minutes?.remaining ?? '—' }}/{{ quote.quotas?.digital_human_minutes?.limit ?? '—' }} 分钟 ·
                配音字数剩余 {{ quote.quotas?.tts_chars?.remaining ?? '—' }}/{{ quote.quotas?.tts_chars?.limit ?? '—' }} 字
                <template v-if="quote.basic_only_hint"> · {{ quote.basic_only_hint }}</template>
              </template>
              <template v-else>
                积分制计费<template v-if="quote.flagship"> · 旗舰模型 ×{{ quote.tier_coefficient }}，实际扣 {{ quote.credits }} 积分</template>
              </template>
              <template v-if="quote.flagship && quote.billing_mode === 'quota'"> · 所选模型为旗舰档（×{{ quote.tier_coefficient }}），额度制不额外扣积分</template>
            </p>
          </div>
        </Panel>

        <Panel title="产出说明" :description="form.visual === 'avatar' ? '当前为 AI 生成：数字人驱动形象口播 + 字幕烧录。' : form.subtitles ? '当前为本地合成：渐变背景 + 中文字幕烧录 + 缓慢推近动效。' : '当前为本地合成：渐变背景 + 缓慢推近动效，不烧录字幕。'">
          <ul class="grid gap-1.5 text-[12px] leading-relaxed text-muted">
            <li>· 每段口播生成独立静态画面，zoompan 缓慢推近后总装。</li>
            <li v-if="form.visual === 'avatar' || form.subtitles">· 同时输出 .srt 字幕文件，可下载后二次剪辑复用。</li>
            <li v-else>· 已关闭字幕：画面不烧录字幕，也不输出 .srt 字幕文件。</li>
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
                  <Button v-if="job.status === 'queued' || job.status === 'running'" size="sm" variant="ghost" :disabled="cancellingId === job.id" @click="cancelJob(job)">{{ cancellingId === job.id ? '取消中…' : '取消' }}</Button>
                  <Button size="sm" variant="ghost" :disabled="removingId === job.id" @click="removeJob(job)"><Trash2 class="h-3.5 w-3.5" />删除</Button>
                </div>
              </div>

              <div v-if="job.status === 'running' || job.status === 'queued'" class="grid gap-1">
                <div class="h-1.5 overflow-hidden rounded-full bg-secondary">
                  <div class="h-full rounded-full bg-primary transition-all" :style="{ width: `${job.progress}%` }" />
                </div>
                <small class="text-[11px] text-muted">{{ job.stageLabel || (job.status === 'queued' ? '排队中' : '合成中') }}<template v-if="job.status === 'running'"> · {{ job.progress }}%</template></small>
              </div>

              <small v-if="job.credits" class="text-[11px] text-muted">
                <template v-if="job.credits.cost > 0">本次消耗 {{ job.credits.cost }} 积分<template v-if="job.credits.refunded"> · 已退回</template><template v-else-if="job.status === 'failed' || job.status === 'cancelled'"> · 退分处理中</template></template>
                <template v-else-if="job.quota?.digital_human_minutes">本次扣额度 {{ job.quota.digital_human_minutes }} 分钟数字人 + {{ job.quota.tts_chars }} 字配音，不扣积分<template v-if="job.quota.refunded"> · 已退回</template></template>
                <template v-else>本次未扣积分（本机合成）</template>
              </small>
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
    <DigitalHumanPickerDialog
      v-model="avatarPickerOpen"
      :items="allAvatarOptions"
      :selected-id="form.avatar_id"
      :anchor="avatarFieldRef"
      @select="pickAvatar"
    />
    <VoicePickerDialog
      v-model="voicePickerOpen"
      :items="tts.selectable.value"
      :selected-key="form.voice"
      :anchor="voiceFieldRef"
      @select="pickVoice"
    />
</template>

<script setup lang="ts">
import { ChevronDown, Download, Scissors, Send, Trash2 } from 'lucide-vue-next';
import type { SkillItem } from '~/composables/useSkills';
import type { DigitalHuman } from '~/composables/useDigitalHumans';
import type { TtsVoice } from '~/composables/useTtsVoices';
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
/** 自定义模型列表是否已拉完：拉完前不把未知 key 当异类模型纠正，避免误伤未加载的自定义模型 */
const customModelsLoaded = ref(false);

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
/**
 * 模型下拉过滤（#21/#25）：成片只列视频模型；文本模型（本地引擎等）是字幕断句的
 * 实际入口（后端 segmentByModel 只认文本模型），过滤掉会丢断句功能，故保留但
 * 单独分组标注「字幕断句（文本）」，不与视频模型混列。图片等异类模型不出现。
 * 分组内部仍是内置 / 各本地引擎分组 / 自定义。
 */
const modelUsageOf = (key: string) => resolveModelDef(key, customModels.value)?.usage;
const modelGroups = computed(() => {
  const videoKeys = videoEff.value.models.filter((k) => modelUsageOf(k) === 'video');
  const textKeys = videoEff.value.models.filter((k) => modelUsageOf(k) === 'text');
  return [
    ...modelOptionGroups(videoKeys, customModels.value),
    ...modelOptionGroups(textKeys, customModels.value).map((g) => ({
      ...g,
      label: `字幕断句（文本）· ${g.label}`,
    })),
  ];
});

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

/*
 * 环节技能（#22）：勾选的技能随成片请求注入断句模型。SkillSelector 只管勾选 UI
 * （已传 no-default），默认开启集与冲突互斥由页面层按画面来源决定，见下方技能逻辑。
 */
const activeSkills = ref<string[]>([]);
const productionSkills = ref<SkillItem[]>([]);
/** 用户手改过勾选后，推荐默认集不再覆盖 */
const skillsTouched = ref(false);
const stageOn = computed(() => stageEnabled('production'));

interface Job {
  id: string;
  title: string;
  status: 'queued' | 'running' | 'success' | 'failed' | 'cancelled';
  stage?: string;
  stageLabel?: string;
  credits?: { cost: number; balanceAfter?: number; refunded?: boolean };
  billing_mode?: string;
  quota?: { digital_human_minutes: number; tts_chars: number; refunded?: boolean };
  refunded?: boolean;
  progress: number;
  ratio: string;
  resolution?: string;
  model?: string;
  voice: string;
  avatar_id?: string;
  avatar_name?: string;
  /** 是否烧录字幕；旧任务无此字段，按 true 理解 */
  subtitles?: boolean;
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
const selectedVoice = computed(() => tts.selectable.value.find((v) => v.key === form.voice));
const voicePickerOpen = ref(false);
const voiceFieldRef = ref<HTMLElement | null>(null);
const pickVoice = (v: TtsVoice) => { form.voice = v.key; voiceTouched.value = true; stopVoicePreview(); };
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
  /** 是否烧录字幕（默认开）；数字人路径不支持关闭，提交时强制为 true 且开关禁用 */
  subtitles: true,
});

/**
 * 时长估算：按口播稿非空白字数 ÷ 4-5 字/秒给区间（快读为下限、慢读为上限）。
 * 空稿返回 null，模板据此不显示；随 form.script 输入实时更新（computed）。
 */
const estimateDuration = (script: string): { chars: number; lowSec: number; highSec: number; label: string } | null => {
  const chars = String(script ?? '').replace(/\s+/g, '').length;
  if (!chars) return null;
  const lowSec = Math.max(1, Math.ceil(chars / 5));
  const highSec = Math.max(lowSec, Math.ceil(chars / 4));
  const fmt = (sec: number) => (sec < 60 ? `${sec} 秒` : `${Math.floor(sec / 60)} 分${sec % 60 ? ` ${sec % 60} 秒` : ''}`);
  return { chars, lowSec, highSec, label: lowSec === highSec ? `约 ${fmt(lowSec)}` : `约 ${fmt(lowSec)}-${fmt(highSec)}` };
};
const durationEstimate = computed(() => estimateDuration(form.script));

/** 字幕开关选项：数字人路径两项都禁用（驱动侧暂不支持无字幕），文稿画面可自由开关 */
const subtitleOptions = computed(() => {
  const avatarLocked = form.visual === 'avatar';
  return [
    { key: 'on', label: '烧录字幕', disabled: avatarLocked, hint: '数字人路径暂不支持关闭字幕' },
    { key: 'off', label: '不烧录', disabled: avatarLocked, hint: '数字人路径暂不支持关闭字幕' },
  ];
});

/**
 * 音色试听：后端 tts-voices 只有列表/默认/CRUD，没有试听合成接口，
 * 故用浏览器 speechSynthesis 念一句固定文案（不触发任何扣积分合成）。
 * 尽量按所选音色名匹配浏览器音色，匹配不到就用中文音色；与成片音色不完全一致（页面已标注）。
 */
const VOICE_PREVIEW_TEXT = '你好，这是音色试听。欢迎使用元弈梦媒。';
const previewingVoice = ref(false);
const stopVoicePreview = () => {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  previewingVoice.value = false;
};
const toggleVoicePreview = () => {
  if (previewingVoice.value) { stopVoicePreview(); return; }
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    notify('当前浏览器不支持语音试听，可直接生成成片听实际音色。');
    return;
  }
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(VOICE_PREVIEW_TEXT);
  utter.lang = 'zh-CN';
  const baseName = String(form.voice ?? '').replace(/[（(].*$/, '').trim().toLowerCase();
  const voices = window.speechSynthesis.getVoices();
  utter.voice = voices.find((v) => baseName && v.name.toLowerCase().includes(baseName))
    ?? voices.find((v) => v.lang?.toLowerCase().startsWith('zh'))
    ?? null;
  utter.onend = () => { previewingVoice.value = false; };
  utter.onerror = () => { previewingVoice.value = false; };
  previewingVoice.value = true;
  window.speechSynthesis.speak(utter);
};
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
  // 异类模型（图片等，如旧 localStorage 恢复值）不进成片：纠正到场景默认模型。
  // 未知 key 在自定义列表拉完前先放行，拉完后仍不在可选列表才纠正。
  const usage = modelUsageOf(m);
  const listed = modelGroups.value.some((g) => g.options.some((o) => o.key === m));
  if ((usage && usage !== 'video' && usage !== 'text') || (customModelsLoaded.value && !listed)) {
    const fallback = (videoEff.value.models.find((k) => modelUsageOf(k) === 'video') ?? videoEff.value.defaults.model) as ModelKey;
    compatNotice.value = `模型「${modelLabelOf(m) || m}」不是视频/字幕断句模型，已自动切换为 ${modelLabelOf(fallback)}。`;
    m = fallback;
  }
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
const allAvatarOptions = computed(() => dh.selectable.value);
const avatarPickerOpen = ref(false);
const avatarFieldRef = ref<HTMLElement | null>(null);
const selectedAvatar = computed(() => allAvatarOptions.value.find((a) => a.id === form.avatar_id));
const avatarImgBroken = ref(false);
watch(() => form.avatar_id, () => { avatarImgBroken.value = false; });
const selectedAvatarImg = computed(() => {
  const url = selectedAvatar.value?.image_url;
  if (!url || avatarImgBroken.value) return '';
  return url.startsWith('http') || url.startsWith('/api') ? url : `/api${url}`;
});
const pickAvatar = (a: DigitalHuman) => { form.avatar_id = a.id; };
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
  if (form.avatar_id && allAvatarOptions.value.some((a) => a.id === form.avatar_id)) return;
  const def = dh.defaultAvatar.value;
  const byDefault = def.id ? allAvatarOptions.value.find((a) => a.id === def.id) : undefined;
  form.avatar_id = byDefault?.id ?? allAvatarOptions.value[0]?.id ?? '';
};
/**
 * 技能默认与冲突互斥（#22）。本地副本没有具体技能 id/名称清单，故按技能的
 * 名称/id 与挂载面分类，不写死 id：
 * - 封面类（名称含封面/cover/海报/出图，或只挂 cover 面）与成片无关，默认不勾选；
 * - 文稿画面默认排除数字人/形象类，数字人默认排除动效/转场类（画面由驱动决定）；
 * - 其余已启用技能默认开启（后端最多注入前 5 个，默认集同样封顶 5）。
 * 冲突判定：动效↔无动效/静态、快节奏↔慢节奏，以及「无X/不X/关闭X ↔ X」式反义命名。
 */
const skillApi = useSkills();
const skillNameOf = (id: string) => productionSkills.value.find((s) => s.id === id)?.name ?? id;
const isCoverSkill = (s: SkillItem) =>
  /封面|cover|海报|出图|生图/i.test(`${s.id} ${s.name}`)
  || (!!s.mountedSurfaces?.includes('cover') && !s.mountedSurfaces?.includes('production'));
const coverSkillCount = computed(() => productionSkills.value.filter(isCoverSkill).length);
const isAvatarSkill = (s: SkillItem) => /数字人|形象|avatar|真人出镜/i.test(`${s.id} ${s.name}`);
const isMotionSkill = (s: SkillItem) => /动效|动画|推近|转场|zoom|motion/i.test(`${s.id} ${s.name}`);
const isNoMotionSkill = (s: SkillItem) => /无动效|无动画|无转场|静态|静止/i.test(`${s.id} ${s.name}`);
const ANTONYM_GROUPS: Array<[RegExp, RegExp]> = [
  [/快节奏|快剪|快速/, /慢节奏|慢剪|舒缓/],
];
const skillsConflict = (a: SkillItem, b: SkillItem) => {
  // 动效 ↔ 无动效/静态（无动效本身也含「动效」字样，须先排除否定形）
  if ((isMotionSkill(a) && !isNoMotionSkill(a) && isNoMotionSkill(b))
    || (isMotionSkill(b) && !isNoMotionSkill(b) && isNoMotionSkill(a))) return true;
  const na = `${a.id} ${a.name}`;
  const nb = `${b.id} ${b.name}`;
  if (ANTONYM_GROUPS.some(([x, y]) => (x.test(na) && y.test(nb)) || (y.test(na) && x.test(nb)))) return true;
  // 反义命名：「无字幕」↔「字幕样式」、「关闭动效」↔「推近动效」（同为否定形不算冲突）
  const coreOf = (name: string) => name.replace(/^(无|不|关闭|禁用|取消)/, '').trim();
  const ca = coreOf(a.name);
  const cb = coreOf(b.name);
  if (ca !== a.name && cb === b.name && ca.length >= 2 && b.name.includes(ca)) return true;
  if (cb !== b.name && ca === a.name && cb.length >= 2 && a.name.includes(cb)) return true;
  return false;
};
const recommendedSkills = (visual: 'script' | 'avatar'): string[] => {
  const pool = productionSkills.value.filter((s) => {
    if (isCoverSkill(s)) return false;
    if (visual === 'script' && isAvatarSkill(s)) return false;
    if (visual === 'avatar' && (isMotionSkill(s) || isNoMotionSkill(s))) return false;
    return true;
  });
  const picked: SkillItem[] = [];
  for (const s of pool) {
    // 冲突对只留一个：文稿画面优先动效类（本地合成有推近动效），其余按列表顺序先到先得
    const clashIdx = picked.findIndex((p) => skillsConflict(p, s));
    if (clashIdx >= 0) {
      if (visual === 'script' && isNoMotionSkill(picked[clashIdx]) && isMotionSkill(s) && !isNoMotionSkill(s)) {
        picked[clashIdx] = s;
      }
      continue;
    }
    picked.push(s);
    if (picked.length >= 5) break;
  }
  return picked.map((s) => s.id);
};
/** 程序化设置勾选的指纹：watch 靠它区分推荐默认集与用户手改 */
let programmaticSkillsKey = '';
const setActiveSkills = (ids: string[]) => {
  programmaticSkillsKey = ids.join(',');
  activeSkills.value = ids;
};
const applySkillDefaults = () => {
  if (skillsTouched.value || !productionSkills.value.length) return;
  setActiveSkills(recommendedSkills(form.visual));
};
const loadProductionSkills = async () => {
  try {
    productionSkills.value = ((await skillApi.list('production')).skills ?? []).filter((s) => s.enabled);
  } catch {
    productionSkills.value = [];
    return;
  }
  // 用户已手改的勾选只做有效性过滤，不被推荐集覆盖
  if (skillsTouched.value) {
    setActiveSkills(activeSkills.value.filter((id) => productionSkills.value.some((s) => s.id === id)));
  } else {
    applySkillDefaults();
  }
};
watch(activeSkills, (next, prev) => {
  if (next.join(',') === programmaticSkillsKey) return;
  skillsTouched.value = true;
  const added = next.filter((id) => !(prev ?? []).includes(id));
  if (!added.length) return;
  const byId = (id: string) => productionSkills.value.find((s) => s.id === id);
  const removed: string[] = [];
  let kept = [...next];
  for (const id of added) {
    const skill = byId(id);
    if (!skill) continue;
    for (const otherId of kept.filter((x) => x !== id)) {
      const other = byId(otherId);
      if (other && skillsConflict(skill, other)) removed.push(otherId);
    }
    kept = kept.filter((x) => !removed.includes(x));
  }
  if (removed.length) {
    setActiveSkills(kept);
    notify(`技能冲突互斥：已开启「${added.map(skillNameOf).join('、')}」，自动关闭「${removed.map(skillNameOf).join('、')}」`);
  }
});
/** 切画面来源且未手改时，推荐默认集随之切换 */
watch(() => form.visual, () => applySkillDefaults());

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
    customModelsLoaded.value = true;
    // 列表齐了再复核当前模型：恢复值若是异类/已删除模型，此时才纠正
    pickModel(form.model as ModelKey);
  } catch { /* 模型列表加载失败不阻塞 */ }
};
const jobs = ref<Job[]>([]);
/** 生成报价：只认后端 /production/quote 口径，取不到就不标数字，绝不写死 */
const quoteWsId = ref('');
/** 统一计价购物车：成片基础 + 技能 + 字幕/1080P 条件增值项，后端 quote 校准 */
const cart = usePricingCart({
  quoteUrl: () => (quoteWsId.value ? `/workspaces/${quoteWsId.value}/production/quote` : null),
  payload: () => ({
    avatar_id: form.visual === 'avatar' ? form.avatar_id : undefined,
    voice: form.voice, model: form.model, script: form.script,
    skills: activeSkills.value, resolution: form.resolution, subtitles: form.subtitles,
  }),
});
const quote = cart.serverQuote;
const quoteLabel = computed(() => {
  if (cart.total.value === null) return '';
  return cart.total.value > 0 ? ` · ${cart.total.value} 积分` : ' · 不扣积分';
});
const syncCart = () => cart.sync([
  { id: 'base:production', label: form.visual === 'avatar' ? '数字人口播成片' : '文稿画面合成', kind: 'fixed' },
  ...activeSkills.value.map((id) => ({ id: `skill:${id}`, label: `技能 · ${id}`, kind: 'fixed' as const })),
  { id: 'addon:subtitles', label: '增值 · 字幕', kind: 'fixed', visibleWhen: () => !!form.subtitles },
  { id: 'addon:resolution_1080p', label: '增值 · 1080P 高清', kind: 'fixed',
    visibleWhen: () => String(form.resolution).toLowerCase().includes('1080') },
  { id: 'addon:lip_sync', label: '增值 · 真口型驱动', kind: 'per_unit', unit: '10秒',
    dependencies: ['base:production'], visibleWhen: () => form.visual === 'avatar' && !!(form as any).lip_sync },
]);
async function loadQuote() {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  quoteWsId.value = id;
  syncCart();
  await cart.refresh();
}
watch(
  () => [form.visual, form.avatar_id, form.voice, form.model, form.script, form.resolution, form.subtitles, activeSkills.value],
  () => { void loadQuote(); },
);
const listLoading = ref(false);
const busy = ref(false);
const error = ref('');
const showListSkeleton = useDeferredLoading(listLoading);

const fmtTime = (s?: string) => (s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '');
const fmtSize = (n?: number) => (n ? `${(n / 1024).toFixed(1)} KB` : '');
const statusLabel = (s: Job['status']) => ({ queued: '排队中', running: '合成中', success: '已完成', failed: '失败', cancelled: '已取消' })[s] ?? s;
const statusTone = (s: Job['status']): 'accent' | 'muted' | 'success' | 'danger' =>
  ({ queued: 'muted', running: 'accent', success: 'success', failed: 'danger', cancelled: 'muted' } as const)[s] ?? 'muted';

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
      // 数字人路径不支持关闭字幕：强制烧录，避免后端拒绝；文稿画面按开关
      subtitles: form.visual === 'avatar' ? true : form.subtitles,
      avatar_id: form.visual === 'avatar' ? form.avatar_id : undefined,
      render_mode: form.visual === 'avatar' ? 'legacy' : form.render_mode,
      source_id: sourceQuery.value.job || sourceQuery.value.content || sourceQuery.value.topic || undefined,
      source_type: sourceType.value || undefined,
      content_id: sourceQuery.value.content || undefined,
      topic_id: sourceQuery.value.topic || undefined,
      skills: activeSkills.value,
      expected_credits: cart.total.value ?? undefined,
      idempotency_key: crypto.randomUUID(),
    });
    jobs.value = [job, ...jobs.value];
    // 不清空口播稿/标题：清空会让「生成成片」因无稿被禁用，用户还得刷新重填才能再生成一版
    notify(job.credits?.cost
      ? `成片任务已提交，消耗 ${job.credits.cost} 积分，余额 ${job.credits.balanceAfter ?? ''}，正在后台合成`
      : '成片任务已提交（未扣积分），正在后台合成');
    void loadQuote();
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

const cancellingId = ref('');
async function cancelJob(job: Job) {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  cancellingId.value = job.id;
  try {
    const updated = await api.post<Job>(`/workspaces/${id}/production/jobs/${job.id}/cancel`, {});
    jobs.value = jobs.value.map((j) => (j.id === job.id ? { ...j, ...updated } : j));
    notify(updated.credits?.cost ? `已取消，${updated.credits.cost} 积分已退回` : '已取消，未扣积分');
    void loadQuote();
    await reload();
  } catch (e) {
    error.value = e instanceof Error ? e.message : '取消失败';
  } finally {
    cancellingId.value = '';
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
    if (typeof saved.subtitles === 'boolean') form.subtitles = saved.subtitles;
    // 恢复的组合若与当前模型不兼容，立即纠正而不是等生成报错
    pickModel(form.model as ModelKey);
  } catch { /* 旧数据损坏时用默认值 */ }
};
watch(
  () => [form.ratio, form.resolution, form.model, form.voice, form.visual, form.render_mode, form.avatar_id, form.subtitles],
  () => {
    try {
      localStorage.setItem(optionsKey(), JSON.stringify({
        ratio: form.ratio, resolution: form.resolution, model: form.model, voice: form.voice,
        visual: form.visual, render_mode: form.render_mode, avatar_id: form.avatar_id,
        subtitles: form.subtitles,
      }));
    } catch { /* 存储不可用时静默 */ }
  },
);

watch(() => workspace.value?.id, (id) => { if (id) restoreOptions(); });
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  restoreOptions();
  void loadProductionSkills();
  void loadSceneConfig();
  void loadVoices();
  void dh.load(workspace.value?.id ?? '');
  void prefillFromRoute();
  void loadQuote();
  void reload();
  timer = setInterval(() => {
    if (jobs.value.some((j) => j.status === 'queued' || j.status === 'running')) void reload();
  }, 3000);
});
onUnmounted(() => { if (timer) clearInterval(timer); stopVoicePreview(); });
</script>
