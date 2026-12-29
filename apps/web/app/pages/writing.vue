<template>
  <div class="page-stack">
    <PageHeader :title="`成稿 · ${modeLabel}`" description="选择或粘贴原稿，说明怎么改，核对结果后定稿并进入一稿多吃。">
      <template #actions>
        <SkillSelector v-model:skills="activeSkills" surface="writing" label="技能" :no-default="true" />
        <Segmented v-model="mode" :options="modeOptions" aria-label="写稿模式" />
        <Button size="sm" @click="notify('按选题发起研究：先在选题页选中素材')">按选题发起研究</Button>
        <Button size="sm" @click="historyOpen = true">历史稿件</Button>
      </template>
    </PageHeader>


    <StageNotice v-if="!stageOn" index="02" label="成稿" />

    <div class="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-border bg-selected/40 px-3.5 py-2.5">
      <span class="text-[12px] font-semibold">稿件保留 {{ retentionDays }} 天</span>
      <span class="text-[11.5px] text-muted">稿件自创建起保留 {{ retentionDays }} 天，到期后自动清理。请提前下载或复制。</span>
    </div>

    <div class="grid gap-4 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)] xl:grid-cols-[420px_minmax(0,1fr)]">
      <div class="grid content-start gap-4">
        <Panel>
          <template #header><h2 class="flex items-center gap-2 text-[15px] font-bold"><span class="font-mono text-[11px] text-accent">1</span>原稿</h2></template>
          <div class="grid gap-3">
            <p v-if="sourceLoading" class="text-[11.5px] text-muted">正在带入原文…</p>
            <p v-else-if="sourceHint" class="rounded-[8px] bg-selected/50 px-2.5 py-1.5 text-[11.5px] text-muted" data-source-hint>{{ sourceHint }}</p>
            <template v-if="mode === 'rewrite'">
              <Segmented v-model="sourceMode" :options="[{ key: 'existing', label: '选已有原稿' }, { key: 'input', label: '自己输入文案' }]" />
              <Label v-if="sourceMode === 'existing'" label="请选择原稿">
                <Select v-model="pickedContent">
                  <option value="">请选择已保存的稿件</option>
                  <option v-for="c in contents" :key="c.id" :value="c.id">{{ c.title }}</option>
                </Select>
                <p v-if="draftError" class="mt-1.5 text-[11.5px] text-danger" role="alert">{{ draftError }}</p>
              </Label>
              <Label v-else label="粘贴原稿">
                <Textarea v-model="draftText" rows="10" maxlength="8000" placeholder="粘贴原稿全文，最多 8000 字" smart target-id="writing.draftText" field-hint="原稿全文" ai-mode="polish" />
                <p v-if="draftError" class="mt-1.5 text-[11.5px] text-danger" role="alert">{{ draftError }}</p>
              </Label>
            </template>
            <template v-else-if="mode === 'original'">
              <Label label="选题或主题">
                <Input v-model="topic" maxlength="160" placeholder="例如：为什么你的口播留不住人" smart target-id="writing.topic" field-hint="选题或主题" ai-mode="expand" />
                <p v-if="topicError" class="mt-1.5 text-[11.5px] text-danger" role="alert">{{ topicError }}</p>
              </Label>
              <Label label="补充要求（可选）"><Textarea v-model="draftText" rows="8" maxlength="8000" placeholder="受众、场景、必须提到的点" smart target-id="writing.draftText" field-hint="补充要求" ai-mode="polish" /></Label>
            </template>
            <template v-else>
              <Label label="开头（必填）">
                <Textarea v-model="draftText" rows="8" maxlength="8000" placeholder="粘贴已有的开头，AI 会继续往下写" smart target-id="writing.draftText" field-hint="续写开头" ai-mode="fix" />
                <p v-if="draftError" class="mt-1.5 text-[11.5px] text-danger" role="alert">{{ draftError }}</p>
              </Label>
            </template>
          </div>
        </Panel>

        <Panel>
          <template #header><h2 class="flex items-center gap-2 text-[15px] font-bold"><span class="font-mono text-[11px] text-accent">2</span>想怎么改？</h2></template>
          <div class="grid gap-3">
            <p class="text-[11.5px] leading-relaxed text-muted">改写会逐字保留原稿开头，从后面的正文开始改。</p>
            <ChipGroup
              :model-value="goal"
              :options="goals.map((g) => ({ key: g, label: g }))"
              aria-label="改稿目的"
              @update:model-value="pickGoal(String($event))"
            />
            <Label label="篇幅">
              <ChipGroup
                :model-value="length"
                :options="lengthOptions"
                aria-label="篇幅"
                @update:model-value="pickLength(String($event))"
              />
            </Label>
            <details class="rounded-[10px] border border-border px-3 py-2" open>
              <summary class="cursor-pointer text-[12px] font-semibold text-muted">更多改稿选项（改稿技能、个人 IP、换案例、规避词）</summary>
              <div class="mt-2.5 grid gap-2.5">
                <div class="grid gap-1.5">
                  <div class="flex flex-wrap items-center gap-2 text-[12px] text-muted">
                    改稿技能
                    <span class="text-[10.5px] opacity-70">已挂载 {{ activeSkills.length }}/{{ writingSkills.length }}</span>
                  </div>
                  <p class="text-[11.5px] leading-relaxed text-muted">勾选即挂载：生成时会按这些技能的写法来写，不额外扣积分，消耗按下方显示的本次消耗计。</p>
                  <SkillSelector v-model:skills="activeSkills" surface="writing" variant="inline" label="改稿技能" :no-default="true" />
                </div>
                <label class="flex items-center gap-1.5 text-[12px]"><input v-model="useIp" type="checkbox" class="accent-[var(--accent)]" @change="useIpTouched = true" />结合个人 IP 素材 · {{ useIp ? '已启用' : '未启用' }}</label>
                <Label label="换案例（可选）"><Input v-model="swapCase" placeholder="例如：把健身案例换成职场案例" smart target-id="writing.swapCase" field-hint="换案例要求" ai-mode="polish" /></Label>
                <Label label="指定规避词"><Input v-model="avoid" placeholder="逗号或换行分隔，可选" smart target-id="writing.avoid" :supports-ai="false" field-hint="规避词表" @input="avoidTouched = true" /></Label>
              </div>
            </details>
            <Label label="模型">
              <!-- 成稿模型选择：文本模型下拉（左供应商右模型），不选跟随成稿默认路由 -->
              <ModelPickerField :groups="writingModelGroups" :selected-key="writingModel" title="选择成稿模型" description="左侧选供应商，点击模型卡片即选用；选「跟随成稿默认路由」则按后台模型路由走。" @select="pickWritingModel" />
              <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">只列文本模型；自带 Key / 本机桥接模型不扣平台积分，报价随所选模型实时重算（后端核对）。</p>
            </Label>
            <Label label="补充修改要求（可选）"><Textarea v-model="extra" rows="3" maxlength="2000" placeholder="还有别的想强调的点" smart target-id="writing.extra" field-hint="补充修改要求" ai-mode="polish" /></Label>
            <div v-if="durationConflict && conflictPromptOpen" class="grid gap-2 rounded-[10px] border border-warning/50 bg-warning/10 px-3 py-2.5" role="alert" data-duration-conflict>
              <p class="text-[12px] leading-relaxed">
                检测到时长要求「{{ durationConflict.label }}」（约 {{ durationConflict.seconds }} 秒），口播约需 {{ durationConflict.targetLow }}–{{ durationConflict.targetHigh }} 字，与当前篇幅「{{ durationConflict.currentLabel }}」可能冲突。推荐篇幅：「{{ durationConflict.recommendedLabel }}」。
              </p>
              <div class="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" @click="applyRecommendedLength">改为「{{ durationConflict.recommendedLabel }}」并生成</Button>
                <Button size="sm" @click="continueDespiteConflict">按当前篇幅继续生成</Button>
                <Button size="sm" variant="outline" @click="conflictPromptOpen = false">先不生成</Button>
              </div>
            </div>
            <p class="text-[11.5px] text-muted" aria-live="polite">本次消耗 <b class="text-ink">{{ quote?.credits ?? 0 }}</b> 积分 · 三版 {{ variantQuote?.credits ?? 0 }} 积分<template v-if="quote?.flagship"> · 旗舰模型 ×{{ quote.tier_coefficient }}（已含在实际扣分内）</template><template v-if="quote?.daily_free_applied"> · 每日免费额度内，本次不扣积分</template></p>
            <PriceCart :cart="cart" />
            <div class="flex flex-wrap gap-2">
              <Button variant="primary" :disabled="busy" @click="start(false)">{{ busy ? '生成中…' : startLabel }}</Button>
              <Button :disabled="busy" @click="start(true)">生成三版</Button>
              <span v-if="draftSavedAt" class="self-center text-[11px] text-muted">草稿已自动保存 {{ draftSavedAt }}</span>
            </div>
            <p v-if="busy" class="text-[11.5px] text-muted">改写多时较慢：任务在后台进行，可离开本页，右上角「进度」可查看进度。</p>
          </div>
        </Panel>
      </div>

      <div class="grid content-start gap-4">
        <Panel>
          <template #header>
            <div class="grid gap-0.5">
              <h2 class="line-clamp-1 text-[15px] font-bold">{{ displayTitle }}</h2>
              <p class="text-[11.5px] text-muted">{{ result ? modeLabel : '结果生成后会显示在这里' }}<span v-if="result && restoredFrom" class="ml-2 rounded-full border border-accent/40 bg-selected px-2 py-0.5 font-semibold text-accent" data-restored-from>{{ restoredFrom }}</span></p>
            </div>
          </template>
          <template #actions>
            <Segmented v-model="resultView" :options="[{ key: 'diff', label: '查看高亮' }, { key: 'edit', label: '编辑定稿' }]" />
          </template>

          <div v-if="!result" class="grid gap-3 sm:grid-cols-2">
            <div class="rounded-[10px] bg-selected/40 p-3">
              <h3 class="text-[12.5px] font-semibold">原文</h3>
              <pre class="mt-1 whitespace-pre-wrap font-sans text-[12px] leading-relaxed text-muted">{{ draftText || '选择已有原稿或输入文案后，在这里查看全文。' }}</pre>
            </div>
            <div class="rounded-[10px] bg-selected/40 p-3">
              <h3 class="text-[12.5px] font-semibold">改写后</h3>
              <p class="mt-1 text-[12px] leading-relaxed text-muted">选择改稿目的，点击「开始改写」。</p>
              <p class="mt-1 text-[12px] leading-relaxed text-muted">左右对照：绿色为新增，红色删除线为删减。</p>
            </div>
          </div>

          <div v-else class="grid gap-3">
            <div v-if="resultView === 'edit'" class="grid gap-2 rounded-[12px] border border-accent/50 bg-selected/40 p-2.5" data-result-edit>
              <div class="flex flex-wrap items-center gap-2 px-0.5">
                <span class="rounded-full border border-accent/40 bg-selected px-2 py-0.5 text-[11px] font-semibold text-accent">编辑中</span>
                <span class="text-[11.5px] text-muted">直接修改正文，改完点下方「保存定稿」</span>
                <span v-if="finalSaveLabel" class="ml-auto text-[11.5px]" :class="finalDirty ? 'text-warning' : 'text-muted'">{{ finalSaveLabel }}</span>
              </div>
              <Textarea v-model="result.body" rows="26" maxlength="20000" smart target-id="writing.resultBody" field-hint="定稿正文" ai-mode="polish" />
            </div>
            <div v-else class="grid gap-3 sm:grid-cols-2">
              <div class="rounded-[10px] bg-selected/40 p-3">
                <h4 class="text-[12.5px] font-semibold">原文</h4>
                <pre class="mt-1 whitespace-pre-wrap font-sans text-[12.5px] leading-[1.85]">{{ draftText || '（无原稿）' }}</pre>
              </div>
              <div class="rounded-[10px] bg-selected/40 p-3">
                <h4 class="text-[12.5px] font-semibold">改写后</h4>
                <p class="mt-1 whitespace-pre-wrap break-words font-sans text-[12.5px] leading-[1.9]">
                  <template v-for="(seg, si) in resultHighlightSegments" :key="si"><mark v-if="seg.hit" :class="cn('rounded px-0.5 font-semibold', seg.hit.level === 'block' ? 'bg-danger/20 text-danger' : seg.hit.level === 'warn' ? 'bg-warning/20 text-warning' : 'bg-selected text-accent')">{{ seg.text }}</mark><template v-else>{{ seg.text }}</template></template>
                </p>
              </div>
            </div>
            <ul v-if="result.changelog?.length" class="grid gap-1 pl-4 text-[11.5px] text-muted">
              <li v-for="c in result.changelog" :key="c" class="list-disc">{{ c }}</li>
            </ul>
          </div>

          <!-- 检测对象：有结果查结果，没结果先查原稿，改写前就能发现问题 -->
          <div class="mt-3 border-t border-border pt-3">
            <CompliancePanel ref="compliancePanel" :text="complianceText" :content-id="result?.content_id ?? ''" @update:verdict="onVerdict" @replace="applyReplace" />
          </div>

          <div class="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <Button variant="primary" :disabled="!result || !canFinal" @click="saveFinal">保存定稿</Button>
            <span v-if="finalSaveLabel" class="text-[11.5px]" :class="finalDirty ? 'text-warning' : 'text-muted'" aria-live="polite">{{ finalSaveLabel }}</span>
            <Button :disabled="!result?.content_id || !canFinal" data-inline-publish @click="continueFlow('publish')"><Send class="h-3.5 w-3.5" />一键发布</Button>
            <Button :disabled="!result || !canFinal" @click="continueFlow('repurpose')">进入一稿多吃 →</Button>
            <Button
              variant="outline"
              :disabled="!result?.content_id || !canFinal"
              @click="continueFlow('production')"
            >去成片 →</Button>
            <span v-if="result && !canFinal" class="text-[11.5px] text-danger" data-final-blocked>有必拦项，先按建议改完再定稿</span>
            <span v-else-if="!result" class="text-[11.5px] text-muted">生成结果后可定稿</span>
          </div>
        </Panel>
      </div>
    </div>

    <SideDrawer
      v-model="historyOpen"
      size="md"
      storage-key="writing-history"
      title="历史稿件"
      :description="historyTab === 'versions' ? '本流水线保存过的版本，点击先预览，确认后才恢复。' : '全部保存过的稿件，点击先预览，确认后才载入。'"
    >
      <!-- #11：带 content 时默认看本流水线版本，可切全部；无 content 保持全局列表并说明 -->
      <div v-if="currentContentId" class="mb-3">
        <Segmented
          v-model="historyTab"
          :options="[{ key: 'versions', label: '本流水线版本' }, { key: 'all', label: '全部稿件' }]"
          aria-label="历史稿件范围"
          @update:model-value="switchHistoryTab"
        />
      </div>
      <p v-else class="mb-3 rounded-[8px] bg-selected/50 px-2.5 py-1.5 text-[11.5px] text-muted" data-history-global-note>
        当前未关联流水线，显示全部稿件；从流水线进入成稿后，这里默认只看本流水线的版本。
      </p>

      <template v-if="historyTab === 'versions' && currentContentId">
        <SkeletonRows v-if="showVersionsSkeleton" :count="4" />
        <div v-else-if="versionsError" class="grid gap-2">
          <p class="text-[12.5px] text-danger" role="alert">{{ versionsError }}</p>
          <div><Button size="sm" variant="secondary" @click="loadVersions">重试</Button></div>
        </div>
        <template v-else-if="versions.length">
          <div class="mb-2 flex items-center justify-between text-[11.5px] text-muted-foreground">
            <span>本流水线共 {{ versions.length }} 个版本 · 新到旧</span>
            <span>点版本预览，不会直接覆盖</span>
          </div>
          <ul class="grid gap-1.5" data-version-list>
            <li v-for="v in versions" :key="v.id">
              <button
                type="button"
                class="flex w-full flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-[10px] border px-2.5 py-2 text-left hover:border-border hover:bg-selected"
                :class="historyPreview?.id === v.id ? 'border-accent bg-selected' : 'border-transparent'"
                :data-version-no="v.version_no"
                @click="previewVersion(v)"
              >
                <span class="rounded-full border border-accent/40 bg-selected px-1.5 py-px font-mono text-[11px] font-bold text-accent">v{{ v.version_no }}</span>
                <strong class="min-w-0 flex-1 truncate text-[12.5px] font-semibold">{{ v.title || '（无标题）' }}</strong>
                <span v-if="v.is_current" class="text-[11px] font-semibold text-accent">当前稿</span>
                <span class="text-[11.5px] text-muted-foreground">{{ v.label || (v.status === 'final' ? '定稿' : '生成稿') }} · {{ v.chars }} 字</span>
                <span class="font-mono text-[11px] text-muted-foreground">· {{ fmtHistoryTime(v.created_at) }}</span>
              </button>
            </li>
          </ul>
        </template>
        <div v-else class="grid gap-2">
          <p class="text-[12.5px] text-muted-foreground">本流水线还没有保存过的版本。生成或保存定稿后，版本会出现在这里。</p>
          <div><Button size="sm" variant="secondary" @click="switchHistoryTab('all')">查看全部稿件</Button></div>
        </div>
      </template>

      <template v-else>
        <SkeletonRows v-if="showContentsSkeleton" :count="5" />
        <template v-else-if="contents.length">
          <div class="mb-2 flex items-center justify-between text-[11.5px] text-muted-foreground">
            <span>共 {{ contents.length }} 篇 · 按更新时间倒序</span>
            <span v-if="visibleContents.length < contents.length">已显示 {{ visibleContents.length }}</span>
          </div>
          <ul class="grid gap-1.5" data-history-list>
            <li v-for="c in visibleContents" :key="c.id">
              <button
                type="button"
                class="flex w-full flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-[10px] border px-2.5 py-2 text-left hover:border-border hover:bg-selected"
                :class="historyPreview?.id === c.id ? 'border-accent bg-selected' : 'border-transparent'"
                :data-history-id="c.id"
                @click="previewContent(c)"
              >
                <strong class="min-w-0 flex-1 truncate text-[12.5px] font-semibold">{{ c.title }}</strong>
                <span v-if="c.id === currentContentId" class="text-[11px] font-semibold text-accent">本流水线</span>
                <span class="text-[11.5px] text-muted-foreground">{{ modeLabelOf(c.mode) }}</span>
                <span class="font-mono text-[11px] text-muted-foreground">· {{ fmtHistoryTime(c.updated_at) }}</span>
              </button>
            </li>
          </ul>
          <div v-if="visibleContents.length < contents.length" class="mt-2">
            <Button size="sm" variant="secondary" data-history-more @click="historyLimit += HISTORY_PAGE">再显示 20 条</Button>
          </div>
        </template>
        <p v-else class="text-[12.5px] text-muted-foreground">还没有保存过的稿件。</p>
      </template>

      <!-- 预览 + 恢复确认：点击只预览，确认覆盖后才载入 -->
      <div v-if="historyPreview" class="mt-3 grid gap-2 rounded-[12px] border border-border bg-selected/30 p-3" data-history-preview>
        <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <strong class="min-w-0 flex-1 truncate text-[13px] font-bold">{{ historyPreview.title || '（无标题）' }}</strong>
          <span class="text-[11.5px] text-muted">{{ historyPreview.meta }}</span>
        </div>
        <pre class="max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-sans text-[12.5px] leading-[1.85]">{{ historyPreview.body || '（正文为空）' }}</pre>
        <div v-if="restoreConfirm" class="grid gap-2 rounded-[10px] border border-warning/50 bg-warning/10 px-3 py-2.5" role="alert" data-restore-confirm>
          <p class="text-[12px] leading-relaxed">将覆盖当前编辑内容：右侧结果区的稿子会被替换为这一{{ historyPreview.kind === 'version' ? '版' : '篇' }}，未保存的修改会丢失。确定{{ historyPreview.kind === 'version' ? '恢复' : '载入' }}吗？</p>
          <div class="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" data-restore-yes @click="restorePreview">确认{{ historyPreview.kind === 'version' ? '恢复' : '载入' }}，覆盖当前内容</Button>
            <Button size="sm" variant="outline" @click="restoreConfirm = false">取消</Button>
          </div>
        </div>
        <div v-else class="flex flex-wrap gap-2">
          <Button size="sm" variant="primary" data-restore-start @click="restoreConfirm = true">{{ historyPreview.kind === 'version' ? '恢复此版本' : '载入这篇稿件' }}</Button>
          <Button size="sm" variant="secondary" @click="closePreview">关闭预览</Button>
        </div>
      </div>

      <template #footer>
        <Button size="sm" variant="secondary" @click="historyOpen = false">关闭</Button>
      </template>
    </SideDrawer>

    <PublishDrawer v-model="publishOpen" source-type="content" :source-id="result?.content_id ?? ''" />
  </div>
</template>

<script setup lang="ts">
import { Send } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import type { SkillItem } from '~/composables/useSkills';
import { readComplianceJob, saveComplianceJob, clearComplianceJob, highlightSegments, type ComplianceHit, type ComplianceReport } from '~/composables/useCompliance';

const api = useApi();
const { pollJob } = useJobPolling();

/* 环节技能：这里不只是「显示几个」，而是真的能勾选并让 AI 按技能正文改稿 */
const skillApi = useSkills();
const writingSkills = ref<SkillItem[]>([]);
/** 勾选的技能 id，随请求以 skills[] 传给后端注入 SKILL.md 正文；页头 SkillSelector 与正文 ChipGroup 共用这一份状态 */
const activeSkills = ref<string[]>([]);
/** 成稿模型：'' = 跟随成稿默认路由；选了则随请求传 model，后端按该模型生成并计费 */
const writingModel = ref('');
const modelsApi = useModels();
const writingModelGroups = computed(() => {
  const groupLabel = new Map(modelsApi.groups.value.map((g) => [g.key, g.label]));
  const byProvider = new Map<string, { label: string; options: any[] }>();
  const push = (label: string, option: any) => {
    const g = byProvider.get(label) ?? { label, options: [] };
    g.options.push(option);
    byProvider.set(label, g);
  };
  push('默认', { key: '', label: '跟随成稿默认路由', usage: 'text', description: '按后台模型路由的成稿环节配置' });
  for (const m of modelsApi.modelsOfKind('text', writingModel.value)) {
    const provider = (m.group_key && groupLabel.get(m.group_key)) || m.provider || MODE_LABEL[m.mode] || '文本模型';
    push(provider, {
      key: m.key,
      label: m.label,
      usage: 'text',
      hint: provider,
      enabled: m.enabled && m.engine_enabled !== false,
      description: `${MODE_LABEL[m.mode] ?? m.mode}${m.enabled && m.engine_enabled !== false ? '' : ' · 已停用'}`,
    });
  }
  return [...byProvider.values()];
});
const pickWritingModel = (key: string) => { writingModel.value = key; };
const loadWritingModels = async () => {
  const ws = await ensureWorkspace().catch(() => null);
  await modelsApi.load(ws?.id ?? '').catch(() => {});
};
const loadSkills = async () => {
  try {
    writingSkills.value = ((await skillApi.list('writing')).skills ?? []).filter((s) => s.enabled);
    // 规则配了默认 Skill（按 id 或名称）就用它；没配则默认勾上成稿环节的全部技能
    const preferred = writingRules.value?.skills ?? [];
    const preferredIds = writingSkills.value
      .filter((s) => preferred.includes(s.id) || preferred.includes(s.name))
      .map((s) => s.id);
    if (!activeSkills.value.length) {
      activeSkills.value = preferredIds.length ? preferredIds : writingSkills.value.map((s) => s.id);
    } else {
      activeSkills.value = activeSkills.value.filter((id) => writingSkills.value.some((s) => s.id === id));
    }
  } catch {
    writingSkills.value = [];
  }
};
const stageOn = computed(() => stageEnabled('writing'));
const workspace = useWorkspace();
const route = useRoute();

const modeOptions = [
  { key: 'rewrite', label: '单篇改写' },
  { key: 'original', label: '按主题原创' },
  { key: 'continuation', label: '按原稿开头续写' },
];
const goals = ['更适合口播', '理顺逻辑', '重构表达', '展开讲清楚', '内容延伸'];
/** 篇幅：与上方「改稿目的」同款胶囊单选，不再是下拉 */
const lengthOptions = [
  { key: 'keep', label: '维持原有篇幅' },
  { key: 'shorter', label: '更短' },
  { key: 'longer', label: '略长，补足解释' },
];

const mode = ref(String(route.query.mode ?? 'rewrite'));
const modeLabel = computed(() => modeOptions.find((m) => m.key === mode.value)?.label ?? '单篇改写');
const sourceMode = ref('input');
const pickedContent = ref('');
const draftText = ref('');
const topic = ref(String(route.query.topic ?? ''));
const goal = ref('更适合口播');
const writingRules = computed(() => useWorkspaceSettings().value[workspace.value?.id ?? '']?.writing ?? {});
/** 规则里配了默认目标就用它，用户手改后不再覆盖 */
const goalTouched = ref(false);
const pickGoal = (g: string) => {
  goalTouched.value = true;
  goal.value = g;
};
/** 篇幅倾向同理：规则给默认值，手选后不再覆盖 */
const length = ref('keep');
const lengthTouched = ref(false);
const pickLength = (v: string) => {
  lengthTouched.value = true;
  length.value = v;
};
/** 稿件保留天数来自工作台规则 retention_days（缺省 30） */
const retentionDays = computed(() => {
  const n = Number(writingRules.value?.retention_days ?? 30);
  return Math.max(1, Math.min(365, Number.isFinite(n) ? n : 30));
});
const useIp = ref(false);
const useIpTouched = ref(false);
const swapCase = ref('');
const avoid = ref('');
const avoidTouched = ref(false);
const extra = ref('');
const topicError = ref('');
const draftError = ref('');
const startLabel = computed(() => (mode.value === 'original' ? '开始生成' : mode.value === 'continuation' ? '继续写' : '开始改写'));

/**
 * 成稿草稿自动保存（localStorage 按 content 分键 + 后端双写，B5）：
 * 经流程条去选题再回来、刷新、误关页面都不丢模式/主题/补充要求；
 * 带 content 时同步到后端，换设备打开同一条线可恢复。
 * 无 content 参数时只存本机 'new' 键、不调接口；「新建」入口会先建流水线带 content 进入，
 * 所以新任务不会读到上一条的草稿。
 * 冲突取 updatedAt/savedAt 较新者；后端失败静默，本机草稿照常。
 */
const draftSavedAt = ref('');
const draftRestored = ref(false);
const draftKey = (contentId?: string) =>
  `metadream:writing-draft:${workspace.value?.id ?? ''}:${contentId || String(route.query.content ?? '') || 'new'}`;
const draftFields = () => ({
  mode: mode.value, sourceMode: sourceMode.value, pickedContent: pickedContent.value,
  draftText: draftText.value, topic: topic.value, goal: goal.value, length: length.value,
  extra: extra.value, swapCase: swapCase.value, avoid: avoid.value, useIp: useIp.value,
  activeSkills: activeSkills.value, writingModel: writingModel.value,
});
const fmtDraftTime = (t: number) =>
  new Date(t).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
/** 本机草稿的保存时间（恢复时读入），与后端 updatedAt 比新旧 */
let localDraftSavedAt = 0;
/** 后端恢复完成前不保存：避免规则默认值/空表单先把后端较新的草稿覆盖掉 */
let draftHydrated = false;
let draftDirtyBeforeHydrate = false;
let lastDraftSignature = '';
let draftSaveTimer: ReturnType<typeof setTimeout> | undefined;
let draftSyncTimer: ReturnType<typeof setTimeout> | undefined;

/** 防抖双写后端；无 content/工作台时不调接口，失败不打扰（本机已存） */
const syncDraftRemote = (contentId: string, fields: ReturnType<typeof draftFields>, savedAt: number) => {
  const wsId = workspace.value?.id;
  if (!wsId || !contentId) return;
  clearTimeout(draftSyncTimer);
  draftSyncTimer = setTimeout(() => {
    void api.put(`/workspaces/${wsId}/pipeline/${encodeURIComponent(contentId)}/draft`, {
      draft: fields, updatedAt: new Date(savedAt).toISOString(),
    }).catch(() => { /* 离线/失败静默，下次编辑或本地较新恢复时会再推 */ });
  }, 800);
};

const saveDraft = (contentId?: string) => {
  const targetId = contentId || String(route.query.content ?? '');
  const fields = draftFields();
  const signature = JSON.stringify(fields);
  // 显式存到另一条线（生成结果 content_id）时即使内容没变也要落一份
  const explicitOther = !!contentId && contentId !== String(route.query.content ?? '');
  if (!explicitOther && signature === lastDraftSignature) return;
  lastDraftSignature = signature;
  const savedAt = Date.now();
  localDraftSavedAt = savedAt;
  try {
    localStorage.setItem(draftKey(contentId), JSON.stringify({ ...fields, savedAt }));
    draftSavedAt.value = fmtDraftTime(savedAt);
  } catch { /* 存储不可用时静默 */ }
  if (targetId) syncDraftRemote(targetId, fields, savedAt);
};

const applyDraft = (d: any, savedAt: number) => {
  if (!d || typeof d !== 'object') return;
  if (d.mode) mode.value = d.mode;
  if (d.sourceMode) sourceMode.value = d.sourceMode;
  if (d.pickedContent) pickedContent.value = d.pickedContent;
  if (typeof d.draftText === 'string' && d.draftText) draftText.value = d.draftText;
  if (typeof d.topic === 'string' && d.topic) topic.value = d.topic;
  if (d.goal) { goal.value = d.goal; goalTouched.value = true; }
  if (d.length) { length.value = d.length; lengthTouched.value = true; }
  if (typeof d.extra === 'string') extra.value = d.extra;
  if (typeof d.swapCase === 'string') swapCase.value = d.swapCase;
  if (typeof d.avoid === 'string' && d.avoid) { avoid.value = d.avoid; avoidTouched.value = true; }
  if (typeof d.useIp === 'boolean') { useIp.value = d.useIp; useIpTouched.value = true; }
  if (Array.isArray(d.activeSkills) && d.activeSkills.length) activeSkills.value = d.activeSkills;
  if (typeof d.writingModel === 'string') writingModel.value = d.writingModel;
  draftRestored.value = true;
  if (savedAt) {
    localDraftSavedAt = savedAt;
    draftSavedAt.value = fmtDraftTime(savedAt);
  }
  // 恢复本身不算编辑：记下签名，watch 触发的 saveDraft 会因无变化跳过
  lastDraftSignature = JSON.stringify(draftFields());
};

const restoreDraft = () => {
  try {
    const raw = localStorage.getItem(draftKey());
    if (!raw) return;
    const d = JSON.parse(raw);
    applyDraft(d, Number(d.savedAt) || 0);
  } catch { /* 旧草稿损坏时按空稿开始 */ }
};

/**
 * 挂载恢复以后端为准、本机兜底：后端较新则套用并回写本机；
 * 本机较新（离线编辑过）则保留本机并推回后端。无 content 时不调接口。
 * 只跑一次（按工作台+content 记键），避免工作台 watch 重跑覆盖正在编辑的内容。
 */
let remoteDraftKey = '';
const restoreRemoteDraft = async () => {
  const contentId = String(route.query.content ?? '');
  if (!contentId) { draftHydrated = true; return; }
  const ws = await ensureWorkspace().catch(() => null);
  const wsId = ws?.id || workspace.value?.id;
  const key = `${wsId ?? ''}:${contentId}`;
  if (remoteDraftKey === key) { draftHydrated = true; return; }
  // 工作台还没就绪：先不放行保存，等 workspace watch 再调一次，避免本地时间戳抢先变新
  if (!wsId) return;
  remoteDraftKey = key;
  try {
    const res = await Promise.race([
      api.get(`/workspaces/${wsId}/pipeline/${encodeURIComponent(contentId)}/draft`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('draft timeout')), 3000)),
    ]) as any;
    const remoteAt = Date.parse(String(res?.updatedAt ?? '')) || 0;
    if (res?.ok && res.draft && remoteAt > localDraftSavedAt) {
      applyDraft(res.draft, remoteAt);
      try {
        localStorage.setItem(draftKey(), JSON.stringify({ ...draftFields(), savedAt: remoteAt }));
      } catch { /* 本机回写失败不影响本次恢复 */ }
    } else if (localDraftSavedAt > remoteAt && lastDraftSignature) {
      // 本机较新：推回后端，让其他设备也能拿到
      syncDraftRemote(contentId, draftFields(), localDraftSavedAt);
    }
  } catch { /* 后端不可用时用本机草稿 */ } finally {
    draftHydrated = true;
    // 恢复期间用户/默认值改过表单：现在补存一次（本机+后端）
    if (draftDirtyBeforeHydrate) { draftDirtyBeforeHydrate = false; saveDraft(); }
  }
};

watch([mode, sourceMode, pickedContent, draftText, topic, goal, length, extra, swapCase, avoid, useIp, activeSkills, writingModel], () => {
  topicError.value = '';
  draftError.value = '';
  if (!draftHydrated) { draftDirtyBeforeHydrate = true; return; }
  clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => saveDraft(), 400);
}, { deep: true });
watch(writingRules, (r) => {
  if (!r) return;
  if (!goalTouched.value && r.default_goal && goals.includes(r.default_goal)) goal.value = r.default_goal;
  if (!lengthTouched.value && r.length) length.value = r.length;
  if (!useIpTouched.value && typeof r.use_ip === 'boolean') useIp.value = r.use_ip;
  if (!avoidTouched.value && Array.isArray(r.avoid_words)) avoid.value = r.avoid_words.join(', ');
}, { immediate: true, deep: true });
const busy = ref(false);
const result = ref<any>(null);
const publishOpen = ref(false);
const openPublish = () => {
  if (result.value?.content_id) publishOpen.value = true;
};
const resultView = ref('diff');
/**
 * 定稿保存状态（#14）：保存成功记下时间与正文快照，按钮旁显示「已保存 HH:MM」；
 * 之后正文再被改动（手改或按合规建议替换）与快照不一致，标识变「有未保存修改」。
 * 换一份新结果（重新生成/载入历史）时重置，避免把上一份的保存状态套到新稿上。
 */
const finalSavedAt = ref('');
const finalSavedBody = ref<string | null>(null);
const finalDirty = computed(
  () => !!result.value && finalSavedBody.value !== null && String(result.value.body ?? '') !== finalSavedBody.value,
);
const finalSaveLabel = computed(() =>
  !result.value || finalSavedBody.value === null ? '' : finalDirty.value ? '有未保存修改' : `已保存 ${finalSavedAt.value}`,
);
watch(() => result.value, () => {
  finalSavedAt.value = '';
  finalSavedBody.value = null;
});
const variantQuote = ref<any>(null);
const quoteWsId = ref('');
/** 统一计价购物车：基础写稿 + 勾选技能逐项，后端 quote 校准 */
const cart = usePricingCart({
  quoteUrl: () => (quoteWsId.value ? `/workspaces/${quoteWsId.value}/writing/quote` : null),
  payload: () => payload(false),
});
const quote = cart.serverQuote;
const syncCart = () => cart.sync([
  { id: 'base:writing', label: '单篇写稿', kind: 'fixed' },
  ...activeSkills.value.map((id) => ({
    id: `skill:${id}`,
    label: `技能 · ${writingSkills.value.find((x: any) => x.id === id)?.name ?? id}`,
    kind: 'fixed' as const,
  })),
]);
const contents = ref<any[]>([]);
const contentsLoading = ref(false);
const showContentsSkeleton = useDeferredLoading(contentsLoading);
const historyOpen = ref(false);
/** 历史稿件一次显示 20 条，纯前端分页（接口本身就限 100 条） */
const HISTORY_PAGE = 20;
const historyLimit = ref(HISTORY_PAGE);
const visibleContents = computed(() => contents.value.slice(0, historyLimit.value));

/**
 * #11 历史稿件版本语义：带 content（结果区已关联或 URL 带 content=）时，
 * 抽屉默认只看本流水线的版本列表（pipeline/:id/versions），可切「全部稿件」
 * 保留旧的全局列表；无 content 时保持全局列表并在抽屉里说明。
 * 点击版本/稿件只预览，恢复/载入前二次确认覆盖，恢复后标识来源版本。
 */
const currentContentId = computed(
  () => String(result.value?.content_id ?? '') || String(route.query.content ?? ''),
);
const historyTab = ref<'versions' | 'all'>('all');
const versions = ref<any[]>([]);
const versionsLoading = ref(false);
const showVersionsSkeleton = useDeferredLoading(versionsLoading);
const versionsError = ref('');
/** 预览中的版本/稿件：{ kind, id, contentId, versionNo?, title, body, status, meta, createdAt } */
const historyPreview = ref<any>(null);
const restoreConfirm = ref(false);
/** 恢复/载入后在结果区标识来源（如「来源版本：v3 · 定稿 · 2 小时前」），新生成时清除 */
const restoredFrom = ref('');

const loadVersions = async () => {
  const wsId = workspace.value?.id;
  const cid = currentContentId.value;
  if (!wsId || !cid) { versions.value = []; return; }
  versionsLoading.value = true;
  versionsError.value = '';
  try {
    const r = await api.get(`/workspaces/${wsId}/pipeline/${encodeURIComponent(cid)}/versions`);
    if (r?.ok === false) throw new Error(r.message ?? '版本列表加载失败');
    versions.value = Array.isArray(r?.versions) ? r.versions : [];
  } catch (e: any) {
    versions.value = [];
    versionsError.value = e?.message ?? '版本列表加载失败，可切到「全部稿件」查看。';
  } finally {
    versionsLoading.value = false;
  }
};

const closePreview = () => {
  historyPreview.value = null;
  restoreConfirm.value = false;
};

const switchHistoryTab = (tab: string) => {
  historyTab.value = tab === 'versions' ? 'versions' : 'all';
  closePreview();
  if (historyTab.value === 'versions') void loadVersions();
};

watch(historyOpen, (v) => {
  if (!v) return;
  historyLimit.value = HISTORY_PAGE;
  closePreview();
  // 每次打开按当前上下文定默认视图：有流水线看版本，没有看全部
  historyTab.value = currentContentId.value ? 'versions' : 'all';
  if (historyTab.value === 'versions') void loadVersions();
});

const previewVersion = (v: any) => {
  restoreConfirm.value = false;
  historyPreview.value = {
    kind: 'version',
    id: v.id,
    contentId: v.content_id || currentContentId.value,
    versionNo: v.version_no,
    title: v.title,
    body: v.body,
    status: v.status,
    label: v.label,
    createdAt: v.created_at,
    meta: `v${v.version_no} · ${v.label || (v.status === 'final' ? '定稿' : '生成稿')} · ${v.chars ?? String(v.body ?? '').length} 字 · ${fmtHistoryTime(v.created_at)}${v.is_current ? ' · 当前稿' : ''}`,
  };
};

const previewContent = async (c: any) => {
  restoreConfirm.value = false;
  try {
    const full = await api.get(`/workspaces/${workspace.value.id}/contents/${encodeURIComponent(c.id)}`);
    historyPreview.value = {
      kind: 'content',
      id: c.id,
      contentId: full.id ?? c.id,
      title: full.title ?? c.title,
      body: full.body ?? '',
      status: full.status,
      createdAt: full.updated_at ?? c.updated_at,
      meta: `${modeLabelOf(full.mode ?? c.mode)} · ${String(full.body ?? '').length} 字 · ${fmtHistoryTime(full.updated_at ?? c.updated_at)}`,
    };
  } catch (e: any) {
    notify(e?.message ?? '稿件加载失败');
  }
};

/** 确认覆盖后才真正载入；恢复后标识来源版本，并切到编辑视图方便接着改 */
const restorePreview = () => {
  const p = historyPreview.value;
  if (!p) return;
  result.value = { title: p.title, body: p.body, content_id: p.contentId, status: p.status ?? 'draft' };
  if (p.kind === 'content') draftText.value = '';
  restoredFrom.value = p.kind === 'version'
    ? `来源版本：v${p.versionNo} · ${p.label || (p.status === 'final' ? '定稿' : '生成稿')} · ${fmtHistoryTime(p.createdAt)}`
    : `来源稿件：《${p.title || '无标题'}》`;
  resultView.value = 'edit';
  historyOpen.value = false;
  closePreview();
  notify(p.kind === 'version' ? `已恢复 v${p.versionNo}，保存定稿后会记为新版本` : '已载入稿件');
};
/** 历史稿件时间：最近显示相对时间，超过 30 天显示日期 */
const fmtHistoryTime = (iso?: string | null) => {
  const t = new Date(String(iso ?? '')).getTime();
  if (!Number.isFinite(t)) return '时间未知';
  const min = Math.round((Date.now() - t) / 6e4);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.round(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.round(hour / 24);
  if (day < 30) return `${day} 天前`;
  return new Date(t).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
};

const displayTitle = computed(() => {
  const t = String(result.value?.title ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '标题与正文';
  return t.length > 26 ? `${t.slice(0, 26)}…` : t;
});

const modeLabelOf = (m: string) => (m === 'rewrite' ? '单篇改写' : m === 'original' ? '按主题原创' : m === 'continuation' ? '开头续写' : m);

/**
 * 字段名对齐后端 WritingDto：goals[] / requirements / skills[]。
 * 之前发的是 goal（单数）、extra、swap_case，后端一律忽略 —— 用户选的改稿目的其实没进 prompt。
 */
const payload = (variants = false) => ({
  mode: mode.value,
  // 从 /today「新建流水线」进来时带 content=：把新生成的成稿写回这条空线，避免重复建线
  content_id: String(route.query.content ?? '') || undefined,
  source_id: sourceMode.value === 'existing' ? pickedContent.value : undefined,
  text: draftText.value,
  topic: topic.value,
  goals: [goal.value, ...(swapCase.value.trim() ? [`换案例：${swapCase.value.trim()}`] : [])],
  length: length.value,
  requirements: extra.value,
  use_ip: useIp.value,
  avoid: avoid.value.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean),
  skills: activeSkills.value,
  model: writingModel.value || undefined,
  // 只传选择意图；预估价仅供后端核对，实际扣费后端重算
  expected_credits: variants ? variantQuote.value?.credits : cart.total.value ?? undefined,
  idempotency_key: crypto.randomUUID(),
  variants,
});

const refreshQuote = async () => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  quoteWsId.value = id;
  syncCart();
  try {
    await cart.refresh();
    variantQuote.value = await api.post(`/workspaces/${id}/writing/quote`, payload(true));
  } catch { /* noop */ }
};

const loadContents = async () => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  contentsLoading.value = true;
  try { contents.value = await api.get(`/workspaces/${id}/contents`); } catch { contents.value = []; }
  finally { contentsLoading.value = false; }
};

const waitJob = async (id: string, jobId: string) => {
  // 改写多 / 走桥接模型时十几秒不够：轮询窗口给足（约 10 分钟），期间可在右上角「进度」看到这条任务
  const job = await pollJob<any>(id, jobId, {
    interval: 800,
    maxAttempts: 750,
    onSuccess: (j) => {
      restoredFrom.value = '';
      result.value = normalize(j.result);
      notify(`生成完成 · 消耗 ${j.credits} 积分`);
      saveComplianceJob(id, result.value?.content_id ?? '', jobId);
      clearComplianceJob(id, String(route.query.content ?? ''));
    },
    onFailure: (j) => {
      notify(j?.error ?? '生成失败，积分已退回');
      clearComplianceJob(id, String(route.query.content ?? ''));
    },
    onTimeout: () => notify('生成较慢，任务仍在后台进行，可在右上角「进度」查看'),
  });
  return job;
};

/** 跨页面/刷新后从 localStorage 恢复上次未完成的生成任务。 */
const resumeRunningJob = async () => {
  const id = workspace.value?.id;
  const stored = id ? readComplianceJob(id, String(route.query.content ?? '')) : null;
  if (!id || !stored || result.value) return;
  busy.value = true;
  try {
    const job = await pollJob<any>(id, stored, {
      interval: 800,
      maxAttempts: 750,
      immediate: true,
      onSuccess: (j) => {
        result.value = normalize(j.result);
        notify('已恢复并加载上次生成结果');
      },
      onFailure: () => clearComplianceJob(id, String(route.query.content ?? '')),
    });
    if (job?.status === 'success' || job?.status === 'failed' || job?.status === 'cancelled') clearComplianceJob(id, String(route.query.content ?? ''));
  } finally {
    busy.value = false;
  }
};

const normalize = (r: any) => {
  if (!r) return null;
  if (Array.isArray(r.variants) && r.variants.length) {
    return {
      title: r.title,
      body: r.variants.map((v: any, i: number) => `【第 ${i + 1} 版 · ${v.angle ?? '切口 ' + (i + 1)}】\n${v.body ?? v.text ?? ''}`).join('\n\n'),
      changelog: r.changelog ?? [],
      content_id: r.content_id,
    };
  }
  const c = r.content ?? r;
  return { title: c.title, body: c.body, changelog: c.changelog ?? [], content_id: c.content_id ?? c.id, source_text: c.source_text };
};

/**
 * 参数冲突提示（#9）：补充要求/主题里写了时长（如「60秒口播」「1分钟」「90s」），
 * 篇幅却选了明显对不上的档位时，生成前拦截一次，给推荐篇幅一键改或继续生成。
 * 口播按约 4–5 字/秒估算目标字数；篇幅只有 keep/shorter/longer 三档，
 * 有原稿字数（改写粘贴模式）时按目标/原稿比例映射，没有时按目标字数绝对值映射。
 * 扫描位置：extra 恒扫；original 模式的补充要求在 draftText、主题在 topic，一并扫。
 * 改写模式的 draftText 是原稿本身，里面提到时长不算要求，不扫。
 */
const CN_DIGITS: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** 阿拉伯数字（含小数）或简单中文数字（十五/六十/六十五/一百二十）→ 数值 */
const parseCnNum = (raw: string): number | null => {
  const s = raw.trim();
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (!/^[零一二两三四五六七八九十百]+$/.test(s)) return null;
  let total = 0;
  let pending: number | null = null;
  for (const ch of s) {
    if (ch in CN_DIGITS) { pending = CN_DIGITS[ch]; continue; }
    total += (pending ?? 1) * (ch === '十' ? 10 : 100);
    pending = null;
  }
  return total + (pending ?? 0);
};

interface DurationHit { seconds: number; label: string }
/** 从一段文本里解析第一个时长要求；「前3秒/开头3秒」是钩子表述不是总时长，跳过 */
const parseDurationSeconds = (text: string): DurationHit | null => {
  const src = String(text ?? '');
  if (!src) return null;
  const NUM = String.raw`(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百]+)`;
  const patterns: { re: RegExp; toSeconds: (m: RegExpExecArray) => number | null }[] = [
    // 范围：60-90秒 / 1~2分钟，按上限估
    { re: new RegExp(String.raw`(${NUM})\s*[-~～到至]\s*(${NUM})\s*(分钟|秒)`, 'g'),
      toSeconds: (m) => { const n = parseCnNum(m[2]); return n === null ? null : n * (m[3] === '分钟' ? 60 : 1); } },
    // 1分30秒 / 一分半
    { re: new RegExp(String.raw`(${NUM})\s*分\s*(${NUM})\s*秒`, 'g'),
      toSeconds: (m) => { const a = parseCnNum(m[1]); const b = parseCnNum(m[2]); return a === null || b === null ? null : a * 60 + b; } },
    { re: new RegExp(String.raw`(${NUM})\s*分半`, 'g'),
      toSeconds: (m) => { const n = parseCnNum(m[1]); return n === null ? null : n * 60 + 30; } },
    { re: /半分钟/g, toSeconds: () => 30 },
    { re: new RegExp(String.raw`(${NUM})\s*分钟`, 'g'),
      toSeconds: (m) => { const n = parseCnNum(m[1]); return n === null ? null : n * 60; } },
    // 60秒（秒杀/秒懂等词组不算时长）
    { re: new RegExp(String.raw`(${NUM})\s*秒(?![杀懂回变差])`, 'g'),
      toSeconds: (m) => parseCnNum(m[1]) },
    // 90s / 90 sec
    { re: new RegExp(String.raw`(${NUM})\s*(?:seconds?|secs?|s)(?![a-z])`, 'gi'),
      toSeconds: (m) => parseCnNum(m[1]) },
  ];
  const hits: (DurationHit & { index: number; end: number })[] = [];
  for (const { re, toSeconds } of patterns) {
    for (let m = re.exec(src); m; m = re.exec(src)) {
      const before = src.slice(Math.max(0, m.index - 4), m.index);
      if (/(?:前|第|开头|开场)$/.test(before)) continue;
      const seconds = toSeconds(m);
      if (seconds === null || !Number.isFinite(seconds)) continue;
      hits.push({ seconds: Math.round(seconds), label: m[0].trim(), index: m.index, end: m.index + m[0].length });
    }
  }
  // 按出现位置取第一个；同位置取更长的（1分30秒 胜过里面的 30秒）
  hits.sort((a, b) => a.index - b.index || b.end - a.end);
  const hit = hits.find((h) => h.seconds >= 8 && h.seconds <= 3600);
  return hit ? { seconds: hit.seconds, label: hit.label } : null;
};

const durationConflict = computed(() => {
  const sources = mode.value === 'original'
    ? [topic.value, draftText.value, extra.value]
    : [extra.value];
  const hit = sources.map(parseDurationSeconds).find(Boolean);
  if (!hit) return null;
  const target = hit.seconds * 4.5; // 口播约 4–5 字/秒，取中值判档
  const baseline = mode.value === 'rewrite' && sourceMode.value === 'input'
    ? draftText.value.replace(/\s/g, '').length
    : 0;
  const recommended = baseline >= 50
    ? target / baseline >= 1.4 ? 'longer' : target / baseline <= 0.65 ? 'shorter' : 'keep'
    : target >= 450 ? 'longer' : target <= 160 ? 'shorter' : 'keep';
  if (recommended === length.value) return null;
  const labelOf = (key: string) => lengthOptions.find((o) => o.key === key)?.label ?? key;
  return {
    ...hit,
    targetLow: hit.seconds * 4,
    targetHigh: hit.seconds * 5,
    recommended,
    recommendedLabel: labelOf(recommended),
    currentLabel: labelOf(length.value),
    // 同一组合只拦截一次：用户选继续后放行；改了文本/篇幅/时长则重新判
    signature: `${mode.value}|${hit.seconds}|${length.value}|${sources.join('\n')}`,
  };
});
const conflictPromptOpen = ref(false);
const pendingVariants = ref(false);
const dismissedConflict = ref('');
const applyRecommendedLength = () => {
  const conflict = durationConflict.value;
  if (!conflict) return;
  pickLength(conflict.recommended);
  conflictPromptOpen.value = false;
  void start(pendingVariants.value);
};
const continueDespiteConflict = () => {
  const conflict = durationConflict.value;
  if (conflict) dismissedConflict.value = conflict.signature;
  conflictPromptOpen.value = false;
  void start(pendingVariants.value);
};

const start = async (variants: boolean) => {
  // 必填字段级校验：错误贴在字段下方，不再只靠 toast
  topicError.value = mode.value === 'original' && !topic.value.trim() ? '请填写选题或主题。' : '';
  draftError.value =
    mode.value === 'rewrite' && sourceMode.value === 'existing' && !pickedContent.value
      ? '请选择一份已保存的原稿，或切换到「自己输入文案」。'
      : mode.value !== 'original' && !(mode.value === 'rewrite' && sourceMode.value === 'existing') && !draftText.value.trim()
        ? mode.value === 'continuation' ? '请粘贴已有的开头。' : '请粘贴原稿全文。'
        : '';
  if (topicError.value || draftError.value) return;
  // 时长与篇幅冲突：先拦截一次展示推荐篇幅，用户改推荐值或明确继续后才放行
  const conflict = durationConflict.value;
  if (conflict && dismissedConflict.value !== conflict.signature) {
    pendingVariants.value = variants;
    conflictPromptOpen.value = true;
    notify(`时长要求与篇幅可能冲突：约 ${conflict.seconds} 秒口播约需 ${conflict.targetLow}–${conflict.targetHigh} 字`);
    return;
  }
  conflictPromptOpen.value = false;
  saveDraft();
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  busy.value = true;
  try {
    const res = await api.post(`/workspaces/${id}/writing`, payload(variants));
    // 提交即落 jobId：刷新/离开页面后回来还能续上（resumeRunningJob 按同一个 key 读）
    if (res.job_id) saveComplianceJob(id, String(route.query.content ?? ''), res.job_id);
    if (res.variants) {
      result.value = normalize(res);
      notify(`已生成三版 · 消耗 ${res.credits} 积分`);
    } else if (res.job_id) {
      await waitJob(id, res.job_id);
    }
    await loadContents();
    if (result.value?.content_id) saveDraft(String(result.value.content_id));
  } catch (e: any) {
    notify(e.message ?? '生成失败');
  } finally {
    busy.value = false;
  }
};

/** 有必拦命中时不允许定稿：发布环节会被平台直接拦，不如在成稿就改掉 */
const canFinal = ref(true);

/** 检测对象：优先查改写结果，还没生成就先查原稿，让人在点「开始改写」之前就看到风险 */
const complianceText = computed(() => {
  const body = String(result.value?.body ?? '').trim();
  return body || String(draftText.value ?? '');
});
const onVerdict = (v: string | null) => {
  canFinal.value = v !== 'blocked';
};

const compliancePanel = ref<{ run: () => Promise<void>; report: ComplianceReport | null } | null>(null);
const resultHighlightSegments = computed(() =>
  result.value?.body && compliancePanel.value?.report
    ? highlightSegments(String(result.value.body), compliancePanel.value.report.hits)
    : [{ text: String(result.value?.body ?? '') }],
);

/** 按命中词 index/length 替换正文；仍按 report.hits 的原坐标，从后往前改避免偏移。 */
const applyReplace = async ({ index, length, replacement }: { index: number; length: number; replacement: string }) => {
  const report = compliancePanel.value?.report;
  const hit = report?.hits.find((h: ComplianceHit) => h.index === index && h.length === length);
  if (!hit || index < 0 || length <= 0) return;
  if (result.value?.body) {
    result.value.body = result.value.body.slice(0, index) + replacement + result.value.body.slice(index + length);
  } else {
    draftText.value = draftText.value.slice(0, index) + replacement + draftText.value.slice(index + length);
  }
  notify(`已按建议替换「${hit.word}」为「${replacement}」`);
  await nextTick();
  await compliancePanel.value?.run();
};

/**
 * 定稿落库：写一条 revisions 把 status 置为 final，流水线的「成稿」段据此判 done。
 * 以前只有点「保存定稿」才落库；点「一键发布 / 进入一稿多吃 / 去成片」同样是往下走，
 * 这条稿子已经被后续环节消费了，理应一并标记为完成。所以三个出口都先静默定稿。
 * silent=true 时不弹「已保存定稿版本」，避免往下走时被提示打断。
 */
const finalize = async (silent = false): Promise<boolean> => {
  if (!result.value?.content_id) return false;
  // 已定稿且正文没再改过才跳过；定稿后又编辑过的要再落一版，否则「已保存」标识会骗人
  if (result.value.status === 'final' && finalSavedBody.value === String(result.value.body ?? '')) return true;
  if (!canFinal.value) return false; // 有必拦项时不绕过违禁词门禁
  try {
    await api.post(`/workspaces/${workspace.value.id}/contents/${result.value.content_id}/revisions`, { body: result.value.body, label: '定稿' });
    result.value.status = 'final';
    finalSavedBody.value = String(result.value.body ?? '');
    finalSavedAt.value = fmtDraftTime(Date.now());
    saveDraft(String(result.value.content_id));
    if (!silent) notify('已保存定稿版本');
    return true;
  } catch (e: any) {
    if (!silent) notify(e.message ?? '保存失败');
    return false;
  }
};
const saveFinal = () => finalize();

/** 往下走的三个出口：先静默定稿，再执行各自动作 */
const continueFlow = async (target: 'publish' | 'repurpose' | 'production') => {
  if (!result.value) return;
  await finalize(true);
  if (target === 'publish') return openPublish();
  if (target === 'repurpose') return navigateTo(`/repurpose?content=${encodeURIComponent(result.value.content_id)}&from=writing`);
  return navigateTo(`/production?content=${encodeURIComponent(result.value.content_id)}&source=writing&title=${encodeURIComponent(String(result.value.title ?? displayTitle))}`);
};

/**
 * 从选题页带原文进来。
 * 选题页给的 query 有三种：source=<sources.id|contents.id>、pkg=<base64 JSON 含 hook/storyboard/samples>、
 * 只有 topic（推荐选题条目）。以前这里完全没读 source/pkg，所以「点过来原文是空的」。
 */
const sourceLoading = ref(false);
const sourceHint = ref('');
const sourceKind = ref<'content' | 'source' | ''>('');

/**
 * 选题包 → 原稿文本。
 *
 * 选题拆解抽屉给的包现在带齐了切口的可拍字段（PRD §4.7）：
 * title / angle / method / treatment / on_screen / theme / audience / contents / rules。
 * 只读 title+hook 时，成稿页拿到的是一句标题，补出来的稿子和切口对不上——
 * 所以这里按「选题 → 切口 → 具体做法 → 主拍法 → 镜头 → 受众 → 内容 → 规则」
 * 的顺序拼成补充要求，让模型直接照着这个切口写。
 * 推荐选题卡片（rising）仍走旧的 hook/storyboard/samples 形状，两条都认。
 */
const composeFromPkg = (raw: string): string => {
  try {
    const json = JSON.parse(decodeURIComponent(raw));
    const list = (v: any) => (Array.isArray(v) ? v.map((x: any) => String(typeof x === 'string' ? x : x?.text ?? '')).filter(Boolean) : []);
    const parts: string[] = [];
    if (json.title) parts.push(`选题：${json.title}`);
    // 切口四要素（新字段优先，缺了退回旧字段，历史链接照样能用）
    if (json.angle || json.borrowed) parts.push(`衍生角度：${json.angle || json.borrowed}`);
    if (json.method || json.how) parts.push(`具体做法：${json.method || json.how}`);
    if (json.treatment) parts.push(`主拍法：${json.treatment}`);
    if (json.on_screen) parts.push(`镜头里要给观众看什么：${json.on_screen}`);
    if (json.theme) parts.push(`主题：${json.theme}`);
    if (json.audience) parts.push(`受众与场景：${json.audience}`);
    const contents = list(json.contents);
    if (contents.length) parts.push(`包含内容：\n${contents.map((x) => `- ${x}`).join('\n')}`);
    const rules = list(json.rules);
    if (rules.length) parts.push(`制作规则：\n${rules.map((x) => `- ${x}`).join('\n')}`);
    if (json.hook && !json.on_screen) parts.push(`开场钩子：${json.hook}`);
    if (json.evidence) parts.push(`原作依据：${json.evidence}`);
    if (Array.isArray(json.storyboard) && json.storyboard.length) {
      parts.push(`分镜建议：\n${json.storyboard.map((x: any, i: number) => `${i + 1}. ${typeof x === 'string' ? x : x?.text ?? x?.shot ?? ''}`).join('\n')}`);
    }
    if (Array.isArray(json.samples) && json.samples.length) {
      parts.push(`参考样本：\n${json.samples.map((x: any) => `- ${typeof x === 'string' ? x : x?.title ?? ''}`).join('\n')}`);
    }
    if (json.heat || json.growth) parts.push(`热度：${json.heat ?? '-'} / 增长：${json.growth ?? '-'}`);
    return parts.filter(Boolean).join('\n\n');
  } catch {
    return '';
  }
};

const loadRouteSource = async () => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;

  const pkg = String(route.query.pkg ?? '');
  if (pkg) {
    const text = composeFromPkg(pkg);
    if (text) {
      sourceMode.value = 'input';
      draftText.value = text;
      sourceHint.value = '已按选题包带入开场钩子与分镜，可直接改写。';
    }
  }

  // 从流水线上下文条点回成稿：按 content 把那条稿子载入结果区，直接可重新编辑
  const contentId = String(route.query.content ?? '');
  if (contentId) {
    try {
      const full = await api.get(`/workspaces/${id}/contents/${encodeURIComponent(contentId)}`);
      // 空线（新建流水线停在选题段，尚无稿件）不载入结果区，按空稿开始写。
      // 判据只看正文是否非空：有标题但没正文（选题立项后的线）不能伪装成已有稿件。
      if (String(full?.body ?? '').trim()) {
        result.value = { title: full.title, body: full.body, content_id: full.id ?? full.content_id ?? contentId };
        if (!draftRestored.value) draftText.value = full.source_text ?? '';
        sourceHint.value = `已从流水线载入稿件《${full.title}》，可直接编辑定稿。`;
        resultView.value = 'edit';
      } else if (!draftRestored.value) {
        topic.value = String(full?.title ?? '').trim();
        sourceHint.value = '新流水线已创建，从选题开始写稿。';
      } else if (String(route.query.from ?? '') === 'benchmark_report') {
        sourceHint.value = '已从对标拆解报告带入角度与证据（来源标记：对标拆解），补充要求里可改，借切口不照搬原文。';
      } else {
        sourceHint.value = '已恢复上次未写完的草稿，继续编辑即可。';
      }
    } catch { /* 稿件不存在时按空稿处理，不阻塞页面 */ }
  }

  const sid = String(route.query.source ?? '');
  if (!sid) {
    if (!pkg && route.query.topic) sourceHint.value = '已带入选题标题，原文需要先采集或粘贴。';
    return;
  }

  sourceLoading.value = true;
  try {
    const r = await api.get(`/workspaces/${id}/writing/source/${encodeURIComponent(sid)}`);
    sourceMode.value = 'input';
    draftText.value = r.text || '';
    sourceKind.value = r.kind;
    if (r.kind === 'source') {
      sourceHint.value = r.has_fulltext
        ? `已带入选题原文（${r.title}）。`
        : `选题「${r.title}」还没转写正文，已先带入标题；可回选题页点「提取文案」后再来。`;
    } else {
      sourceHint.value = `已带入原稿（${r.title}）。`;
    }
    if (!topic.value && r.title) topic.value = r.title;
  } catch (e: any) {
    sourceHint.value = e?.message ?? '带入选题原文失败，可手动粘贴。';
  } finally {
    sourceLoading.value = false;
  }
};

watch([mode, goal, length, useIp, swapCase, avoid, extra, pickedContent, draftText, activeSkills, writingModel], refreshQuote);
watch(() => workspace.value?.id, async () => {
  if (!draftRestored.value) restoreDraft();
  await restoreRemoteDraft();
  try { await loadWorkspaceSettings(workspace.value?.id); } catch { /* 规则加载失败时用默认值 */ }
  await loadSkills();
  await loadWritingModels();
  await loadContents();
  await refreshQuote();
  await resumeRunningJob();
});
onMounted(async () => {
  restoreDraft();
  // 后端草稿先恢复（较新者胜），再带入选题原文/pkg——显式带入仍可覆盖草稿
  await restoreRemoteDraft();
  try { await loadWorkspaceSettings(workspace.value?.id); } catch { /* 规则加载失败时用默认值 */ }
  await loadContents();
  await loadRouteSource();
  await loadSkills();
  await loadWritingModels();
  await refreshQuote();
  await resumeRunningJob();
});
</script>
