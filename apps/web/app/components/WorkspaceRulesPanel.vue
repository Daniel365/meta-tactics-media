<template>
  <div class="grid gap-4">
    <Panel
      title="这套工具台从哪来"
      :description="`当前工作台基于「${settings?.template_label ?? '空白工作台'}」模板：${settings?.template_summary ?? '所有阶段都打开，规则用中性默认值。'}`"
    >
      <div class="grid gap-3">
        <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <button
            v-for="t in templates"
            :key="t.key"
            type="button"
            :class="
              cn(
                'grid gap-1 rounded-lg border p-2.5 text-left transition-colors',
                settings?.template === t.key ? 'border-primary bg-primary/8' : 'border-border hover:bg-secondary/60',
              )
            "
            @click="applyTemplate(t.key)"
          >
            <span class="flex items-center justify-between gap-2">
              <strong class="text-[12.5px] font-semibold">{{ t.label }}</strong>
              <span class="font-mono text-[10px] text-muted-foreground">{{ t.stages_count }} 步</span>
            </span>
            <small class="text-[11px] leading-snug text-muted-foreground">{{ t.summary }}</small>
          </button>
        </div>
        <p class="text-[11px] leading-relaxed text-muted-foreground">
          换模板只会把下面六组规则重置成该模板的默认值，不会动已经采到的素材和稿件。
        </p>
      </div>
    </Panel>

    <Panel title="阶段开关" description="关掉的阶段会从侧栏消失，对应页面也会提示未启用。每个工作台各管各的。">
      <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <button
          v-for="s in stageList"
          :key="s.key"
          type="button"
          :class="
            cn(
              'flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors',
              isOn(s.key) ? 'border-primary/40 bg-primary/6' : 'border-border bg-secondary/40',
            )
          "
          @click="toggleStage(s.key)"
        >
          <span
            :class="
              cn(
                'grid h-6 w-6 shrink-0 place-items-center rounded-md font-mono text-[10.5px] font-semibold',
                isOn(s.key) ? 'bg-primary text-primary-foreground' : 'bg-border text-muted-foreground',
              )
            "
          >{{ s.index }}</span>
          <span class="min-w-0 flex-1">
            <strong class="block truncate text-[12.5px] font-semibold">{{ s.label }}</strong>
            <small class="block truncate text-[10.5px] text-muted-foreground">{{ isOn(s.key) ? '已启用' : '已关闭' }}</small>
          </span>
          <span :class="cn('h-4 w-7 shrink-0 rounded-full p-0.5 transition-colors', isOn(s.key) ? 'bg-primary' : 'bg-border')">
            <span :class="cn('block h-3 w-3 rounded-full bg-white transition-transform', isOn(s.key) && 'translate-x-3')" />
          </span>
        </button>
      </div>
    </Panel>

    <Panel title="列表展示" description="选题雷达与视频情报的卡片每行放几张。手机上固定 2 列、平板固定 3 列，这里只调桌面列数。">
      <div class="grid gap-3 sm:grid-cols-2">
        <Label label="桌面每行卡片数（2~8）">
          <Input v-model.number="display.grid_columns" type="number" min="2" max="8" />
        </Label>
        <p class="self-end text-[11px] leading-relaxed text-muted-foreground">
          默认 4 列。调大更紧凑、调小每张更大；改动只影响当前这套工具台。
        </p>
      </div>
    </Panel>

    <!-- 01 选题 -->
    <Panel v-if="isOn('sources')" title="01 选题 · 采集规则" description="决定选题雷达抓什么：关键词、排除词、发布时间范围与分平台门槛（抖音最低点赞等）。">
      <div class="grid gap-3">
        <div class="grid gap-2">
          <span class="text-[12px] font-medium text-muted-foreground">采集平台</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="p in platformOptions"
              :key="p.key"
              type="button"
              :class="
                cn(
                  'rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                  collect.platforms?.includes(p.key)
                    ? 'border-primary bg-primary/10 font-semibold text-primary'
                    : 'border-border text-muted-foreground hover:text-foreground',
                )
              "
              @click="togglePlatform(p.key)"
            >{{ p.label }}</button>
          </div>
        </div>

        <Label label="采集关键词（用逗号或换行分隔）">
          <textarea v-model="keywordsText" rows="2" class="w-full rounded-md border border-border bg-card px-2 py-1.5 text-[12.5px] text-foreground" placeholder="AI 写作, 自媒体, 口播" />
        </Label>

        <Label label="排除词（用逗号分隔）">
          <Input v-model="excludeText" placeholder="直播, 带货" />
        </Label>

        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Label label="发布时间范围">
            <select v-model.number="collect.days" class="h-9 w-full rounded-md border border-border bg-card px-2 text-[12.5px] text-foreground">
              <option :value="1">近 1 天</option>
              <option :value="3">近 3 天</option>
              <option :value="7">近 7 天</option>
              <option :value="14">近 14 天</option>
              <option :value="30">近 30 天</option>
              <option :value="0">不限时间</option>
            </select>
          </Label>
          <Label label="抖音最低点赞">
            <select v-model.number="collect.platform_min_likes.douyin" class="h-9 w-full rounded-md border border-border bg-card px-2 text-[12.5px] text-foreground">
              <option :value="0">不限</option>
              <option :value="100">100 赞</option>
              <option :value="500">500 赞</option>
              <option :value="1000">1000 赞</option>
              <option :value="5000">5000 赞</option>
              <option :value="10000">10000 赞</option>
            </select>
          </Label>
          <Label label="小红书最低点赞"><Input v-model.number="collect.platform_min_likes.xiaohongshu" type="number" min="0" step="50" /></Label>
          <Label label="公众号最低阅读"><Input v-model.number="collect.platform_min_reads.wechat" type="number" min="0" step="100" /></Label>
          <Label label="视频号最低点赞"><Input v-model.number="collect.platform_min_likes.wechat_channels" type="number" min="0" step="50" /></Label>
          <Label label="每平台最多入库"><Input v-model.number="collect.per_platform" type="number" min="1" max="50" /></Label>
          <Label label="低粉爆款粉丝上限"><Input v-model.number="collect.low_fans_max" type="number" min="0" /></Label>
          <Label label="低粉爆款点赞下限"><Input v-model.number="collect.low_fans_min_likes" type="number" min="0" /></Label>
        </div>
      </div>
    </Panel>

    <!-- 02 成稿 -->
    <Panel v-if="isOn('writing')" title="02 成稿 · 写作规则" description="写稿时默认按这套偏好走，改这里比每次手填省事。">
      <div class="grid gap-3">
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Label label="默认目标">
            <Select v-model="writing.default_goal">
              <option v-for="g in goalOptions" :key="g" :value="g">{{ g }}</option>
            </Select>
          </Label>
          <Label label="篇幅倾向">
            <Select v-model="writing.length">
              <option value="keep">保持原长</option>
              <option value="shorter">更短更利落</option>
              <option value="longer">更长更完整</option>
            </Select>
          </Label>
          <Label label="默认版本数"><Input v-model.number="writing.variants" type="number" min="1" max="3" /></Label>
          <Label label="稿件保留天数"><Input v-model.number="writing.retention_days" type="number" min="1" max="365" /></Label>
          <Label label="引用运营档案">
            <Select :model-value="writing.use_ip ? '1' : '0'" @update:model-value="writing.use_ip = $event === '1'">
              <option value="1">使用定位与风格</option>
              <option value="0">不使用</option>
            </Select>
          </Label>
          <Label label="默认 Skill"><Input v-model="skillsText" placeholder="口播钩子, 长文结构" /></Label>
        </div>
        <Label label="禁用词（逗号分隔）">
          <Input v-model="avoidText" placeholder="最, 第一, 绝对" />
        </Label>
      </div>
    </Panel>

    <!-- 03 成片 -->
    <Panel v-if="isOn('production')" title="03 成片 · 剪辑规则" description="先圈定这个环节开放哪些画幅/清晰度/模型，再定默认值；不勾 = 该场景全部开放。">
      <template #actions>
        <NuxtLink to="/settings?tab=services" class="text-[11.5px] text-primary hover:underline">管理生成模型</NuxtLink>
      </template>
      <div class="grid gap-4">
        <div class="grid gap-2">
          <span class="text-[12px] font-medium text-muted-foreground">可选画幅（不勾 = 全部开放）</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="r in videoRatioOptions"
              :key="r"
              type="button"
              :class="cn('rounded-full border px-2.5 py-1 font-mono text-[11.5px] transition-colors', platformConfig.scene.video?.ratios?.includes(r) ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border text-muted-foreground hover:text-foreground')"
              @click="toggleSceneValue('video', 'ratios', r)"
            ><RatioGlyph :ratio="r" :size="12" class="mr-1.5" />{{ r }}</button>
          </div>
        </div>
        <div class="grid gap-2">
          <span class="text-[12px] font-medium text-muted-foreground">可选清晰度（不勾 = 全部开放）</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="o in videoResolutionOptions"
              :key="o.key"
              type="button"
              :class="cn('rounded-full border px-2.5 py-1 text-[11.5px] transition-colors', platformConfig.scene.video?.resolutions?.video?.includes(o.key) ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border text-muted-foreground hover:text-foreground')"
              @click="toggleSceneResolution('video', 'video', o.key)"
            >{{ o.label }}</button>
          </div>
        </div>
        <div class="grid gap-2">
          <span class="text-[12px] font-medium text-muted-foreground">可选模型（不勾 = 全部开放）</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="o in videoModelOptions"
              :key="o.key"
              type="button"
              :class="cn('rounded-full border px-2.5 py-1 text-[11.5px] transition-colors', platformConfig.scene.video?.models?.includes(o.key) ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border text-muted-foreground hover:text-foreground')"
              @click="toggleSceneValue('video', 'models', o.key)"
            >{{ o.label }}</button>
          </div>
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <Label label="默认画幅">
            <Select :model-value="videoEff.defaults.ratio" @update:model-value="setSceneDefault('video', 'ratio', $event as string)">
              <option v-for="r in videoEff.ratios" :key="r" :value="r">{{ r }}</option>
            </Select>
          </Label>
          <Label label="默认清晰度">
            <Select :model-value="videoEff.defaults.resolution" @update:model-value="setSceneDefault('video', 'resolution', $event as string)">
              <option v-for="o in videoResolutionOptions.filter((x) => videoEff.resolutions.video?.includes(x.key))" :key="o.key" :value="o.key">{{ o.label }}</option>
            </Select>
          </Label>
          <Label label="默认模型">
            <ModelPickerField :groups="videoModelGroups" :selected-key="videoEff.defaults.model" title="选择成片默认模型" @select="setSceneDefault('video', 'model', $event)" />
          </Label>
        </div>
      </div>
    </Panel>

    <!-- 04 封面 -->
    <Panel v-if="isOn('cover')" title="04 视频封面 · 出图规则" description="先圈定开放画幅与模型，再定默认画幅、主体和标题数量。">
      <div class="grid gap-4">
        <div class="grid gap-2">
          <span class="text-[12px] font-medium text-muted-foreground">可选画幅（不勾 = 全部开放）</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="r in ratioOptions"
              :key="r"
              type="button"
              :class="
                cn(
                  'rounded-full border px-2.5 py-1 font-mono text-[11.5px] transition-colors',
                  platformConfig.scene.cover?.ratios?.includes(r)
                    ? 'border-primary bg-primary/10 font-semibold text-primary'
                    : 'border-border text-muted-foreground hover:text-foreground',
                )
              "
              @click="toggleSceneValue('cover', 'ratios', r)"
            ><RatioGlyph :ratio="r" :size="12" class="mr-1.5" />{{ r }}</button>
          </div>
        </div>
        <div class="grid gap-2">
          <span class="text-[12px] font-medium text-muted-foreground">可选模型（不勾 = 全部开放）</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="o in coverModelOptions"
              :key="o.key"
              type="button"
              :class="
                cn(
                  'rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                  platformConfig.scene.cover?.models?.includes(o.key)
                    ? 'border-primary bg-primary/10 font-semibold text-primary'
                    : 'border-border text-muted-foreground hover:text-foreground',
                )
              "
              @click="toggleSceneValue('cover', 'models', o.key)"
            >{{ o.label }}</button>
          </div>
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <Label label="默认画幅">
            <Select :model-value="coverEff.defaults.ratio" @update:model-value="setCoverDefault('ratio', $event as string)">
              <option v-for="r in coverEff.ratios" :key="r" :value="r">{{ r }}</option>
            </Select>
          </Label>
          <Label label="默认清晰度">
            <Select :model-value="coverEff.defaults.resolution" @update:model-value="setCoverDefault('resolution', $event as string)">
              <option v-for="o in coverResolutionOptions(coverMedia).filter((x) => coverEff.resolutions[coverMedia]?.includes(x.key))" :key="o.key" :value="o.key">{{ o.label }}</option>
            </Select>
          </Label>
          <Label label="默认模型">
            <ModelPickerField :groups="coverModelGroups" :selected-key="coverEff.defaults.model" title="选择封面默认模型" @select="setCoverDefault('model', $event)" />
          </Label>
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <Label label="画面主体">
            <Select v-model="cover.focus">
              <option value="person">人物</option>
              <option value="title">标题字</option>
              <option value="scene">场景</option>
            </Select>
          </Label>
          <Label label="标题条数"><Input v-model.number="cover.title_count" type="number" min="1" max="10" /></Label>
          <Label label="风格描述"><Input v-model="cover.style" placeholder="大字标题 + 人物抠图" smart target-id="workspaceRules.coverStyle" field-hint="封面风格描述" ai-mode="polish" /></Label>
        </div>
      </div>
    </Panel>

    <!-- 05 一稿多吃 -->
    <Panel v-if="isOn('repurpose')" title="05 一稿多吃 · 产出规则" description="定稿后默认转成哪些形态、图卡用什么画幅/模型/数量/主题色。">
      <div class="grid gap-4">
        <div class="grid gap-2">
          <div class="grid gap-2">
            <span class="text-[12px] font-medium text-muted-foreground">默认产出</span>
            <div class="flex flex-wrap gap-1.5">
              <button
                v-for="f in formatOptions"
                :key="f.key"
                type="button"
                :class="
                  cn(
                    'rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                    repurpose.formats?.includes(f.key)
                      ? 'border-primary bg-primary/10 font-semibold text-primary'
                      : 'border-border text-muted-foreground hover:text-foreground',
                  )
                "
                @click="toggleFormat(f.key)"
              >{{ f.label }}</button>
            </div>
          </div>
        </div>
        <div class="grid gap-2">
          <span class="text-[12px] font-medium text-muted-foreground">可选图卡画幅（不勾 = 全部开放）</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="r in imageRatioOptions"
              :key="r"
              type="button"
              :class="
                cn(
                  'rounded-full border px-2.5 py-1 font-mono text-[11.5px] transition-colors',
                  platformConfig.scene.image?.ratios?.includes(r)
                    ? 'border-primary bg-primary/10 font-semibold text-primary'
                    : 'border-border text-muted-foreground hover:text-foreground',
                )
              "
              @click="toggleSceneValue('image', 'ratios', r)"
            ><RatioGlyph :ratio="r" :size="12" class="mr-1.5" />{{ r }}</button>
          </div>
        </div>
        <div class="grid gap-2">
          <span class="text-[12px] font-medium text-muted-foreground">可选图卡清晰度（不勾 = 全部开放）</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="o in imageResolutionOptions"
              :key="o.key"
              type="button"
              :class="
                cn(
                  'rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                  platformConfig.scene.image?.resolutions?.image?.includes(o.key)
                    ? 'border-primary bg-primary/10 font-semibold text-primary'
                    : 'border-border text-muted-foreground hover:text-foreground',
                )
              "
              @click="toggleSceneResolution('image', 'image', o.key)"
            >{{ o.label }}</button>
          </div>
        </div>
        <div class="grid gap-2">
          <span class="text-[12px] font-medium text-muted-foreground">可选图卡模型（不勾 = 全部开放）</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="o in imageModelOptions"
              :key="o.key"
              type="button"
              :class="
                cn(
                  'rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                  platformConfig.scene.image?.models?.includes(o.key)
                    ? 'border-primary bg-primary/10 font-semibold text-primary'
                    : 'border-border text-muted-foreground hover:text-foreground',
                )
              "
              @click="toggleSceneValue('image', 'models', o.key)"
            >{{ o.label }}</button>
          </div>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <Label label="图卡画幅">
            <Select :model-value="imageEff.defaults.ratio" @update:model-value="setImageDefault('ratio', $event as string)">
              <option v-for="r in imageEff.ratios" :key="r" :value="r">{{ ratioPrefix(r) }} {{ r }}</option>
            </Select>
          </Label>
          <Label label="图卡清晰度">
            <Select :model-value="imageEff.defaults.resolution" @update:model-value="setImageDefault('resolution', $event as string)">
              <option v-for="o in imageResolutionOptions.filter((x) => imageEff.resolutions.image?.includes(x.key))" :key="o.key" :value="o.key">{{ o.label }}</option>
            </Select>
          </Label>
        </div>
        <Label label="图卡模型">
          <ModelPickerField :groups="imageModelGroups" :selected-key="imageEff.defaults.model" title="选择图卡模型" @select="setImageDefault('model', $event)" />
        </Label>
        <div class="grid gap-3 sm:grid-cols-3">
          <Label label="图卡数量"><Input v-model.number="repurpose.image_count" type="number" min="0" max="12" /></Label>
          <Label label="文章类型">
            <Select :model-value="normalizeArticleType(repurpose.article_type)" @update:model-value="repurpose.article_type = $event as string">
              <option v-for="t in ARTICLE_TYPES" :key="t.key" :value="t.key">{{ t.label }}</option>
            </Select>
          </Label>
          <Label label="主题色">
            <Select v-model="repurpose.theme">
              <option value="plum">书卷紫</option>
              <option value="blue">沉稳蓝</option>
              <option value="green">清爽绿</option>
              <option value="amber">暖琥珀</option>
            </Select>
          </Label>
        </div>
      </div>
    </Panel>

    <!-- 06 复盘 -->
    <Panel v-if="isOn('review')" title="06 复盘 · 指标规则" description="复盘看哪几个指标、统计多长窗口。">
      <div class="grid gap-3">
        <div class="grid gap-3 sm:grid-cols-2">
          <Label label="统计窗口（天）"><Input v-model.number="review.window_days" type="number" min="1" max="90" /></Label>
          <Label label="自动同步（偏好）">
            <Select :model-value="review.auto_sync ? '1' : '0'" @update:model-value="review.auto_sync = $event === '1'">
              <option value="1">开启</option>
              <option value="0">关闭</option>
            </Select>
          </Label>
        </div>
        <Label label="指标（逗号分隔）">
          <Input v-model="metricsText" placeholder="播放, 完播, 点赞, 涨粉" />
        </Label>
      </div>
    </Panel>

    <div class="sticky bottom-0 -mx-1 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card/95 px-3 py-2.5 backdrop-blur">
      <span v-if="settings" class="text-[11.5px] text-muted-foreground" role="status">
        {{ dirty ? '有未保存的改动' : `规则已同步${settings?.updated_at ? ` · ${settings.updated_at.slice(0, 16).replace('T', ' ')}` : ''}` }}
      </span>
      <span v-else class="text-[11.5px] text-muted-foreground">规则加载中…</span>
      <div class="flex gap-2">
        <Button variant="ghost" :disabled="!dirty || saving" @click="reset">还原</Button>
        <Button variant="primary" :disabled="!dirty || saving" @click="save">{{ saving ? '保存中…' : '保存规则' }}</Button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
import {
  PLATFORMS,
  SCENE_CONFIG,
  RATIOS,
  effectiveScene,
  MODELS,
  normalizePlatform,
  normalizePlatformConfig,
  modelLabel,
  modelOptionGroups,
  resolutionLabel,
  resolveModelDef,
  ARTICLE_TYPES,
  normalizeArticleType,
  type CustomModelDef,
  type ModelKey,
  type RatioKey,
  type ResolutionKey,
  type SceneKey,
} from '~/constants/catalog';
import { WORKSPACE_STAGES } from '~/types/pipeline';

const api = useApi();
const workspace = useWorkspace();
const cache = useWorkspaceSettings();

const settings = ref<any>(null);
const templates = useWorkspaceTemplates();
const saving = ref(false);
const dirty = ref(false);
let hydrating = false;

const stageList = WORKSPACE_STAGES;
/** 平台与选项一律从统一目录派生；01 采集 与 05 产出共用 enabledPlatforms 一份清单 */
const platformOptions = PLATFORMS.filter((p) => p.kind !== 'virtual' && p.key !== 'other').map((p) => ({ key: p.key, label: p.label }));
const goalOptions = ['更适合口播', '理顺逻辑', '重构表达', '保留原味'];
/** 封面规则可选画幅：场景契约 cover 全集 */
const ratioOptions = SCENE_CONFIG.cover.ratios as readonly string[];
/** 一稿多吃产出格式：与 01 采集共用同一份平台清单，标签从 catalog 取 */
const formatOptions = PLATFORMS.filter((p) => p.kind !== 'virtual' && p.key !== 'other').map((p) => ({
  key: p.key,
  label: `${p.label}${p.key === 'wechat' ? '长文' : p.key === 'xiaohongshu' ? '图文' : '视频'}`,
}));
/** 成片/封面/图卡的场景选项 */
const videoRatioOptions = SCENE_CONFIG.video.ratios;
const videoResolutionOptions = (SCENE_CONFIG.video.resolutions.video ?? []).map((r) => ({ key: r, label: resolutionLabel(r, 'video') }));
const customModels = ref<CustomModelDef[]>([]);
const videoModelOptions = computed(() => [
  ...SCENE_CONFIG.video.models.map((m) => ({ key: m, label: modelLabel(m), custom: false })),
  ...customModels.value.filter((m) => m.usage === 'video' || m.usage === 'text').map((m) => ({ key: m.key, label: m.label, custom: true })),
]);
const coverResolutionOptions = (media: 'video' | 'image') =>
  (SCENE_CONFIG.cover.resolutions[media] ?? []).map((r) => ({ key: r, label: resolutionLabel(r, media) }));
const coverModelOptions = computed(() => [
  ...SCENE_CONFIG.cover.models.map((m) => ({ key: m, label: modelLabel(m), custom: false })),
  ...customModels.value.map((m) => ({ key: m.key, label: m.label, custom: true })),
]);
const imageRatioOptions = SCENE_CONFIG.image.ratios;
const imageResolutionOptions = (SCENE_CONFIG.image.resolutions.image ?? []).map((r) => ({ key: r, label: resolutionLabel(r, 'image') }));
const imageModelOptions = computed(() => [
  ...SCENE_CONFIG.image.models.map((m) => ({ key: m, label: modelLabel(m), custom: false })),
  ...customModels.value.filter((m) => m.usage === 'image' || m.usage === 'text').map((m) => ({ key: m.key, label: m.label, custom: true })),
]);
const modelMedia = (m: string): 'video' | 'image' =>
  (resolveModelDef(m, customModels.value)?.usage ?? MODELS.find((x) => x.key === m)?.usage ?? 'image') as 'video' | 'image';

/** 工作台有效场景：目录全集 ∩ platform_config.scene 收窄；默认值同理 */
const pcForScene = computed(() => ({ enabledPlatforms: platformConfig.value.enabledPlatforms as any, scene: platformConfig.value.scene as any }));
const videoEff = computed(() => effectiveScene('video', pcForScene.value, customModels.value));
const coverEff = computed(() => effectiveScene('cover', pcForScene.value, customModels.value));
const imageEff = computed(() => effectiveScene('image', pcForScene.value, customModels.value));
/** 默认模型下拉分组：内置 / 各本地引擎分组 / 自定义 */
const videoModelGroups = computed(() => modelOptionGroups(videoEff.value.models, customModels.value));
const coverModelGroups = computed(() => modelOptionGroups(coverEff.value.models, customModels.value));
const imageModelGroups = computed(() => modelOptionGroups(imageEff.value.models, customModels.value));
const coverMedia = computed<'video' | 'image'>(() => modelMedia(coverEff.value.defaults.model));

/** 原生 option 的方向前缀：竖 ▯ / 横 ▭ / 方 □ */
const ratioPrefix = (key: string): string => {
  const c = RATIOS.find((x) => x.key === key)?.category;
  return c === 'vertical' ? '▯' : c === 'horizontal' ? '▭' : '□';
};

const collect = ref<any>({ platforms: [], keywords: [], per_platform: 10, low_fans_max: 10000, low_fans_min_likes: 1000, days: 7, exclude: [], platform_min_likes: { douyin: 1000, xiaohongshu: 100, wechat_channels: 0 }, platform_min_reads: { wechat: 1000 } });
const writing = ref<any>({ default_goal: '理顺逻辑', length: 'keep', variants: 1, use_ip: true, avoid_words: [], retention_days: 30, skills: [] });
const cover = ref<any>({ ratios: ['3:4'], focus: 'title', style: '', title_count: 3, resolution: SCENE_CONFIG.cover.defaults.resolution, model: SCENE_CONFIG.cover.defaults.model });
const repurpose = ref<any>({ formats: ['wechat'], image_count: 3, theme: 'plum', article_type: '', ratios: [SCENE_CONFIG.image.defaults.ratio], resolution: SCENE_CONFIG.image.defaults.resolution, model: SCENE_CONFIG.image.defaults.model });
const review = ref<any>({ window_days: 7, metrics: [], auto_sync: false });
const display = ref<any>({ grid_columns: 6 });
const stages = ref<Record<string, boolean>>({});
/** 01 采集 与 05 产出共用这一份平台清单，任何一处点选两处同步 */
const platformConfig = ref<{ enabledPlatforms: string[]; scene: Record<string, any> }>({ enabledPlatforms: [], scene: {} });

const keywordsText = ref('');
const excludeText = ref('');
const avoidText = ref('');
const skillsText = ref('');
const metricsText = ref('');

const isOn = (key: string) => stages.value[key] !== false;

const hydrate = (s: any) => {
  hydrating = true;
  settings.value = s;
  stages.value = { ...(s?.stages ?? {}) };
  const pc = normalizePlatformConfig({ platform_config: s?.platform_config, collect: s?.collect, repurpose: s?.repurpose });
  platformConfig.value = { enabledPlatforms: [...pc.enabledPlatforms], scene: { ...(pc.scene ?? {}) } };
  collect.value = {
    ...collect.value, ...(s?.collect ?? {}), platforms: [...platformConfig.value.enabledPlatforms],
    platform_min_likes: { douyin: 1000, xiaohongshu: 100, wechat_channels: 0, ...(s?.collect?.platform_min_likes ?? {}) },
    platform_min_reads: { wechat: 1000, ...(s?.collect?.platform_min_reads ?? {}) },
  };
  writing.value = { ...writing.value, ...(s?.writing ?? {}) };
  cover.value = { ...cover.value, ...(s?.cover ?? {}) };
  repurpose.value = { ...repurpose.value, ...(s?.repurpose ?? {}), formats: [...platformConfig.value.enabledPlatforms] };
  review.value = { ...review.value, ...(s?.review ?? {}) };
  display.value = { ...display.value, ...(s?.display ?? {}) };
  keywordsText.value = (collect.value.keywords ?? []).join(', ');
  excludeText.value = (collect.value.exclude ?? []).join(', ');
  avoidText.value = (writing.value.avoid_words ?? []).join(', ');
  skillsText.value = (writing.value.skills ?? []).join(', ');
  metricsText.value = (review.value.metrics ?? []).join(', ');
  dirty.value = false;
  nextTick(() => { hydrating = false; });
};

const load = async () => {
  const id = workspace.value?.id;
  if (!id) return;
  try {
    await loadWorkspaceTemplates();
  } catch { /* noop */ }
  try {
    const s = await loadWorkspaceSettings(id, true);
    let list: any = null;
    try {
      list = await api.get<any>(`/workspaces/${id}/models`);
    } catch { /* 模型列表加载失败不阻塞规则编辑 */ }
    // 先把模型列表放进 state，再 hydrate 让 role=status 出现时下拉已含自定义模型
    customModels.value = Array.isArray(list?.custom) ? list.custom : [];
    hydrate(s);
  } catch (e: any) {
    notify(e?.message ?? '规则加载失败');
  }
};

const touch = () => {
  dirty.value = true;
};

const toggleStage = (key: string) => {
  stages.value = { ...stages.value, [key]: !isOn(key) };
  touch();
};

/** 一份清单驱动两处 UI：01 采集平台 与 05 默认产出同时更新 */
const togglePlatform = (key: string) => {
  const list: string[] = platformConfig.value.enabledPlatforms ?? [];
  const next = list.includes(key) ? list.filter((x) => x !== key) : [...list, key];
  platformConfig.value.enabledPlatforms = next;
  collect.value.platforms = [...next];
  repurpose.value.formats = [...next];
  touch();
};

const toggleRatio = (r: string) => {
  const list: string[] = cover.value.ratios ?? [];
  const next = list.includes(r) ? list.filter((x) => x !== r) : [...list, r];
  cover.value.ratios = next.length ? next : [r];
  touch();
};

/** 05 产出点选同步回同一份 platform_config */
const toggleFormat = (key: string) => {
  const norm = normalizePlatform(key);
  const list: string[] = platformConfig.value.enabledPlatforms ?? [];
  const next = list.includes(norm) ? list.filter((x) => x !== norm) : [...list, norm];
  platformConfig.value.enabledPlatforms = next;
  collect.value.platforms = [...next];
  repurpose.value.formats = [...next];
  touch();
};

const toggleSceneValue = (scene: SceneKey, field: 'ratios' | 'models', value: string) => {
  const cfg = platformConfig.value.scene[scene] ?? {};
  const list: string[] = [...(cfg[field] ?? [])];
  cfg[field] = list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
  platformConfig.value.scene = { ...platformConfig.value.scene, [scene]: cfg };
  touch();
};

const setSceneResolution = (scene: SceneKey, media: 'video' | 'image', value: string) => {
  const cfg = platformConfig.value.scene[scene] ?? {};
  cfg.resolutions = { ...(cfg.resolutions ?? {}), [media]: value ? [value] : [] };
  platformConfig.value.scene = { ...platformConfig.value.scene, [scene]: cfg };
  touch();
};

const setSceneModel = (scene: SceneKey, value: string) => {
  const cfg = platformConfig.value.scene[scene] ?? {};
  cfg.models = value ? [value] : [];
  platformConfig.value.scene = { ...platformConfig.value.scene, [scene]: cfg };
  touch();
};

/** 切换某场景某媒体的可选清晰度（不勾 = 全部开放） */
const toggleSceneResolution = (scene: SceneKey, media: 'video' | 'image', value: string) => {
  const cfg = platformConfig.value.scene[scene] ?? {};
  const list: string[] = [...(cfg.resolutions?.[media] ?? [])];
  cfg.resolutions = { ...(cfg.resolutions ?? {}), [media]: list.includes(value) ? list.filter((x) => x !== value) : [...list, value] };
  platformConfig.value.scene = { ...platformConfig.value.scene, [scene]: cfg };
  touch();
};

/** 设置某场景的默认值（写 platform_config.scene[scene].defaults） */
const setSceneDefault = (scene: SceneKey, field: 'ratio' | 'resolution' | 'model', value: string) => {
  const cfg = platformConfig.value.scene[scene] ?? {};
  cfg.defaults = { ...(cfg.defaults ?? {}), [field]: value };
  platformConfig.value.scene = { ...platformConfig.value.scene, [scene]: cfg };
  touch();
};

/** 封面默认值：写 scene.cover.defaults，并同步旧 cover 规则字段（保持模型引用可追踪） */
const setCoverDefault = (field: 'ratio' | 'resolution' | 'model', value: string) => {
  setSceneDefault('cover', field, value);
  if (field === 'ratio') cover.value.ratios = [value];
  else cover.value[field] = value;
};

/** 图卡默认值：写 scene.image.defaults，并同步旧 repurpose 规则字段 */
const setImageDefault = (field: 'ratio' | 'resolution' | 'model', value: string) => {
  setSceneDefault('image', field, value);
  if (field === 'ratio') repurpose.value.ratios = [value];
  else repurpose.value[field] = value;
};

const split = (v: string) => v.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);

const save = async () => {
  const id = workspace.value?.id;
  if (!id) return;
  saving.value = true;
  try {
    const s = await saveWorkspaceSettings(
      {
        stages: stages.value,
        platform_config: {
          enabledPlatforms: platformConfig.value.enabledPlatforms.map((k) => normalizePlatform(k)),
          scene: platformConfig.value.scene,
        },
        collect: { ...collect.value, keywords: split(keywordsText.value), exclude: split(excludeText.value) },
        writing: { ...writing.value, avoid_words: split(avoidText.value), skills: split(skillsText.value) },
        cover: cover.value,
        repurpose: repurpose.value,
        review: { ...review.value, metrics: split(metricsText.value) },
        display: display.value,
      },
      id,
    );
    hydrate(s);
    notify('这套工作台的规则已保存');
  } catch (e: any) {
    notify(e?.message ?? '保存失败');
  } finally {
    saving.value = false;
  }
};

const reset = () => {
  hydrate(settings.value);
};

const applyTemplate = async (key: string) => {
  const id = workspace.value?.id;
  if (!id || settings.value?.template === key) return;
  try {
    const s = await applyWorkspaceTemplate(key, id);
    if (!s) return;
    hydrate(s);
    notify('已按模板重置规则');
  } catch (e: any) {
    notify(e?.message ?? '重置失败');
  }
};

watch(
  [collect, writing, cover, repurpose, review, display],
  () => {
    if (settings.value && !hydrating) dirty.value = true;
  },
  { deep: true },
);

watch(() => workspace.value?.id, load);
/** 左上角切换器或其它入口按模板重置后，本页立刻跟上同一份缓存；未保存的本地改动会被新模板覆盖 */
watch(
  () => cache.value[workspace.value?.id ?? ''],
  (s) => {
    if (s && s !== settings.value) hydrate(s);
  },
);
onMounted(load);
</script>
