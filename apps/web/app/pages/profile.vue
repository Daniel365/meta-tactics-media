<template>
  <div class="page-stack text-[14px]">
    <PageHeader
      eyebrow="用户授权分析"
      title="我的画像"
      description="你授权、系统分析、结论附出处、画像可纠正、随时可撤回。连了知识库不等于允许分析。"
    >
      <template #actions>
        <Badge tone="success">基础分析 免费</Badge>
        <Badge tone="outline">深度 会员</Badge>
        <Badge tone="outline">积分</Badge>
      </template>
    </PageHeader>

    <div v-if="error && !state" class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-[13px] text-destructive">
      {{ error }}<button class="ml-2 underline" @click="loadAll">重试</button>
    </div>
    <Panel v-else-if="!state" title="正在读取授权状态…">
      <div class="min-h-[240px]"><SkeletonRows :rows="5" /></div>
    </Panel>

    <template v-else>
      <Segmented v-model="tab" :options="tabs" />

      <!-- 授权 -->
      <template v-if="tab === 'auth'">
        <Panel title="允许分析" description="独立授权 · 默认关 · 拨动即时生效。开启后系统按工作流批量读取你勾选的范围，蒸馏画像并生成简报。">
          <template #actions>
            <Switch
              :model-value="state.allow_analysis"
              :disabled="saving"
              label="允许分析"
              @update:model-value="onToggleAllow"
            />
          </template>
          <p v-if="state.profile_readonly" class="text-[13px] text-amber-600">
            授权已撤回，画像保留只读不再更新；重新开启后恢复分析。
          </p>
          <p class="text-[13px] text-muted-foreground">{{ state.analysis_mode_label }}</p>
        </Panel>

        <Panel title="信任四问" description="开启前一屏说清。">
          <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div v-for="q in state.trust_questions" :key="q.key" class="rounded-lg border border-border bg-background/60 p-3">
              <h3 class="mb-1 text-[14px] font-semibold">{{ q.title }}</h3>
              <p class="text-[13px] leading-relaxed text-muted-foreground">{{ q.body }}</p>
            </div>
          </div>
        </Panel>

        <Panel
          title="分析范围"
          description="三级层级：数据源 → 分组 → 内容类型。勾父级自动带上子级，取消子级父级变半选；无全选默认，敏感项标红默认不勾、需单独勾选；分析范围不得大于连接范围。"
        >
          <div class="mb-3 flex flex-wrap items-center gap-2">
            <SearchBox v-model="treeQuery" class="min-w-0 flex-1" placeholder="搜索数据源、文件夹、账号、类型…" />
            <Button size="sm" @click="forceOpen = true">全部展开</Button>
            <Button size="sm" @click="forceOpen = false">全部收起</Button>
          </div>
          <div class="rounded-xl border border-border bg-background/60 p-2">
            <AnalysisScopeTree
              v-for="node in state.scope_tree"
              :key="node.node_id"
              :node="node"
              :selected="selected"
              :query="treeQuery"
              :force-open="forceOpen"
              @toggle="onToggleLeaves"
            />
          </div>
          <div class="mt-3 rounded-lg border border-dashed border-border p-3">
            <p class="text-[13px] text-muted-foreground">
              已选摘要：<template v-if="selectedSummary.leaf_count">
                {{ selectedSummary.leaf_count }} 类 · 共 {{ selectedSummary.item_count }} 条
              </template><template v-else>尚未勾选任何范围</template>
            </p>
            <div v-if="selectedSummary.leaves.length" class="mt-2 flex flex-wrap gap-1.5">
              <Badge v-for="l in selectedSummary.leaves" :key="l.node_id" :tone="l.is_sensitive ? 'danger' : 'muted'">
                {{ l.display_name }} {{ l.item_count === null ? '条数未知' : `${l.item_count} 条` }}<template v-if="l.counts_toward_total === false">（不重复计入）</template>
              </Badge>
            </div>
          </div>
          <div class="mt-4 flex flex-wrap items-center gap-2">
            <Button variant="primary" :disabled="!canRun || starting" @click="startRun('basic')">
              {{ starting ? '正在开始…' : '开始首次分析' }}
            </Button>
            <Button :disabled="!canRun || starting" @click="startRun('deep')">深度蒸馏</Button>
            <span class="text-[12px] text-muted-foreground">{{ runHint }}</span>
          </div>
        </Panel>

        <Panel title="画像正本回写" description="回写 Obsidian 需单独授权，未开不强写；同时需要连接器回写档开启。">
          <template #actions>
            <Switch
              :model-value="state.writeback_enabled"
              :disabled="saving"
              label="画像回写授权"
              @update:model-value="(v: boolean) => saveSettings({ writeback_enabled: v })"
            />
          </template>
          <Button size="sm" :disabled="writingBack" @click="doWriteback">
            {{ writingBack ? '回写中…' : '立即回写画像正本' }}
          </Button>
          <p v-if="writebackMsg" class="mt-2 text-[13px] text-muted-foreground">{{ writebackMsg }}</p>
        </Panel>
      </template>

      <!-- 工作流 -->
      <template v-if="tab === 'run'">
        <Panel title="分析工作流" description="五步固定流水线，进度可见可取消；同一时间只跑一条，重复触发合并；失败不扣费。">
          <template #actions>
            <Button size="sm" :disabled="!runningRun" @click="cancelRun">取消</Button>
            <Button size="sm" variant="primary" :disabled="!canRun || starting" @click="startRun('basic')">
              {{ starting ? '正在开始…' : '开始分析' }}
            </Button>
          </template>
          <p class="mb-3 text-[13px] text-muted-foreground">
            范围：{{ selectedSummary.leaf_count ? `${selectedSummary.leaf_count} 类共 ${selectedSummary.item_count} 条` : '尚未开启授权或勾选范围' }}
            · {{ state.analysis_mode_label }}
          </p>
          <div class="mb-4 h-2 overflow-hidden rounded-full bg-secondary">
            <div class="h-full bg-primary transition-all" :style="{ width: `${progress}%` }" />
          </div>
          <div v-if="currentRun" class="grid gap-1">
            <div
              v-for="(step, i) in currentRun.steps"
              :key="step.key"
              class="flex items-start gap-3 border-b border-dashed border-border py-3 last:border-0"
            >
              <span
                class="grid size-6 shrink-0 place-items-center rounded-full border text-[12px]"
                :class="step.status === 'done' ? 'border-success bg-success text-white'
                  : step.status === 'running' ? 'animate-pulse border-primary text-primary'
                    : 'border-border text-muted-foreground'"
              >{{ step.status === 'done' ? '✓' : i + 1 }}</span>
              <div class="min-w-0">
                <p class="font-medium">{{ step.label }}
                  <span class="text-[12px] font-normal text-muted-foreground">
                    {{ step.status === 'running' ? '进行中…' : step.status === 'done' ? '完成' : '待运行' }}
                  </span>
                </p>
                <p class="text-[13px] text-muted-foreground">{{ step.detail || step.description }}</p>
              </div>
            </div>
            <p v-if="currentRun.error" class="text-[13px] text-destructive">{{ currentRun.error }}</p>
            <p v-if="currentRun.degraded?.length" class="text-[13px] text-amber-600">
              降级明示：{{ currentRun.degraded.join('；') }}
            </p>
            <p v-if="currentRun.status === 'succeeded'" class="text-[13px] text-success">
              分析完成：画像已更新，简报已生成（{{ currentRun.channel_label }}通道
              <template v-if="currentRun.charged_credits">，扣 {{ currentRun.charged_credits }} 积分</template>
              <template v-else>，未扣积分</template>）。
              <button class="underline" @click="tab = 'brief'">去看简报</button>
            </p>
          </div>
          <p v-else class="text-[13px] text-muted-foreground">还没跑过分析。开启授权、勾选范围后点「开始分析」。</p>
        </Panel>

        <Panel title="运行记录与审计" description="系统何时分析了你什么，随时可查。">
          <div v-if="runs.length" class="overflow-x-auto">
            <table class="w-full text-left text-[13px]">
              <thead><tr class="border-b border-border text-muted-foreground">
                <th class="py-2 pr-3 font-medium">时间</th><th class="py-2 pr-3 font-medium">触发</th>
                <th class="py-2 pr-3 font-medium">模式</th><th class="py-2 pr-3 font-medium">数据量</th>
                <th class="py-2 pr-3 font-medium">通道</th><th class="py-2 pr-3 font-medium">积分</th>
                <th class="py-2 font-medium">状态</th>
              </tr></thead>
              <tbody>
                <tr v-for="r in runs" :key="r.id" class="border-b border-border/60 last:border-0">
                  <td class="py-2 pr-3 tabular-nums">{{ fmtTime(r.created_at) }}</td>
                  <td class="py-2 pr-3">{{ triggerLabel(r.trigger) }}</td>
                  <td class="py-2 pr-3">{{ modeLabel(r.mode) }}</td>
                  <td class="py-2 pr-3 tabular-nums">{{ r.item_count ?? '—' }} 条</td>
                  <td class="py-2 pr-3"><Badge tone="outline">{{ r.channel_label }}</Badge></td>
                  <td class="py-2 pr-3 tabular-nums">{{ r.charged_credits }}</td>
                  <td class="py-2">{{ statusLabel(r.status) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="text-[13px] text-muted-foreground">暂无运行记录。</p>
        </Panel>
      </template>

      <!-- 画像 -->
      <template v-if="tab === 'profile'">
        <Panel title="我的画像" description="显式条目 · 附出处 · 中置信待确认 · 可改可删，删掉的不会被下次蒸馏悄悄加回。">
          <template #actions>
            <Button size="sm" :disabled="exporting" @click="exportProfile('markdown')">导出 Markdown</Button>
            <Button size="sm" :disabled="exporting" @click="exportProfile('json')">导出 JSON</Button>
            <Button size="sm" variant="destructive" :disabled="!profileItems.length" @click="clearProfile">删除全部画像</Button>
          </template>
          <div v-if="!profileItems.length" class="py-8 text-center text-[13px] text-muted-foreground">
            还没有画像。开启授权跑一轮分析后，这里逐条展示结论、出处与置信度。
          </div>
          <template v-for="cat in categories" :key="cat.key">
            <div v-if="itemsOf(cat.key).length" class="mb-5 last:mb-0">
              <h3 class="mb-2 text-[14px] font-semibold">{{ cat.label }}</h3>
              <div
                v-for="item in itemsOf(cat.key)"
                :key="item.id"
                class="mb-2 rounded-lg border border-border bg-background/60 p-3"
              >
                <div class="flex flex-wrap items-center gap-2">
                  <Badge :tone="item.confidence_level === 'high' ? 'success' : 'outline'">
                    {{ item.confidence_level === 'high' ? '高置信 · 已生效' : item.status === 'pending' ? '中置信 · 待确认' : '已确认 · 生效' }}
                  </Badge>
                  <span v-if="item.user_edited" class="text-[12px] text-muted-foreground">你改过的口径</span>
                  <span class="ml-auto flex gap-1.5">
                    <Button v-if="item.status === 'pending'" size="sm" variant="primary" @click="confirmItem(item)">确认生效</Button>
                    <Button size="sm" @click="editItem(item)">改</Button>
                    <Button size="sm" variant="destructive" @click="deleteItem(item)">删</Button>
                  </span>
                </div>
                <p class="mt-2 leading-relaxed">{{ item.content }}</p>
                <div class="mt-2 border-t border-dashed border-border pt-2 text-[12px] text-muted-foreground">
                  <p v-for="(e, i) in item.evidence" :key="i">
                    出处：{{ e.source_label }}《{{ e.title }}》<template v-if="e.excerpt">「{{ e.excerpt }}」</template>
                  </p>
                </div>
              </div>
            </div>
          </template>
          <div v-if="negations.length" class="mt-4 rounded-lg border border-dashed border-border p-3">
            <p class="text-[13px] font-medium">否定清单（{{ negations.length }} 条，蒸馏不会加回）</p>
            <p v-for="n in negations" :key="n.id" class="mt-1 text-[12px] text-muted-foreground">{{ n.content }}</p>
          </div>
        </Panel>
      </template>

      <!-- 简报 -->
      <template v-if="tab === 'brief'">
        <template v-if="brief">
          <Panel title="行动简报" :description="`生成于 ${fmtTime(brief.created_at)} · 数据完整度见下方明示`">
            <p class="text-[15px] font-semibold leading-relaxed">{{ brief.conclusion }}</p>
            <p class="mt-2 text-[13px] text-muted-foreground">
              {{ brief.completeness?.note || '' }}
              <template v-if="brief.completeness?.total_items !== undefined">
                本轮 {{ brief.completeness.total_items }} 条，新增/变更 {{ brief.completeness.incremental_new ?? '—' }} 条。
              </template>
            </p>
            <p v-if="brief.completeness?.deep" class="mt-1 text-[13px] text-muted-foreground">
              {{ brief.completeness.deep.semantic_note }}
            </p>
          </Panel>
          <Panel title="主推选题" description="3 条主推，理由带出处可回查，一键进素材库。">
            <TopicList :topics="brief.main_topics" @join="joinTopic" @ignore="ignoreTopic" />
          </Panel>
          <Panel v-if="brief.backup_topics?.length" title="备选选题" description="5 条备选，克制不堆。">
            <TopicList :topics="brief.backup_topics" @join="joinTopic" @ignore="ignoreTopic" />
          </Panel>
          <Panel v-if="brief.completeness?.deep?.evolution_timeline?.length" title="观点演化时间线" description="按月看主题与立场变化（关键词模式）。">
            <div v-for="m in brief.completeness.deep.evolution_timeline" :key="m.month" class="border-b border-dashed border-border py-2 last:border-0">
              <p class="font-medium">{{ m.month }} <span class="text-[12px] font-normal text-muted-foreground">{{ m.item_count }} 条</span></p>
              <p class="text-[13px] text-muted-foreground">
                主题：{{ m.top_themes.map((t: any) => t.theme).join('、') || '—' }}
              </p>
              <p v-for="(s, i) in m.stance_excerpts" :key="i" class="text-[13px] text-muted-foreground">立场：「{{ s }}」</p>
            </div>
          </Panel>
        </template>
        <Panel v-else title="行动简报">
          <p class="py-6 text-center text-[13px] text-muted-foreground">还没有简报。跑一轮分析后，结论先行的一页简报会出现在这里。</p>
        </Panel>
      </template>

      <!-- 缺口与风格 -->
      <template v-if="tab === 'gap'">
        <div class="grid gap-4 lg:grid-cols-2">
          <Panel title="缺口分析" description="有料没写 / 热点没料 / 风险点，缺口量化明示。">
            <template v-if="brief?.gaps?.length">
              <div v-for="g in brief.gaps" :key="g.theme + g.kind" class="border-b border-dashed border-border py-3 last:border-0">
                <p class="font-medium">{{ g.title }}
                  <Badge v-if="g.gap_score !== null" tone="outline">缺口 {{ g.gap_score }}</Badge>
                  <Badge v-if="g.benchmark_multiple" tone="muted">对标爆款 {{ g.benchmark_multiple }} 倍</Badge>
                </p>
                <p class="mt-1 text-[13px] text-muted-foreground">{{ g.reason }}</p>
              </div>
            </template>
            <p v-else class="text-[13px] text-muted-foreground">跑一轮分析后，这里列机会、缺口与风险。</p>
            <template v-if="brief?.cross?.filter((c: any) => c.kind === 'opportunity').length">
              <h3 class="mb-1 mt-4 text-[14px] font-semibold">机会点</h3>
              <div v-for="c in brief.cross.filter((x: any) => x.kind === 'opportunity')" :key="c.theme" class="py-2">
                <p class="font-medium">{{ c.title }}</p>
                <p class="text-[13px] text-muted-foreground">{{ c.reason }}</p>
              </div>
            </template>
          </Panel>
          <Panel title="风格一致性报告" description="成稿 vs 风格样本偏离点，只提示不擅自改稿。">
            <template v-if="brief?.style_report">
              <div class="flex items-end gap-6">
                <div>
                  <p class="text-[28px] font-bold leading-none tabular-nums">
                    {{ brief.style_report.score === null ? '—' : brief.style_report.score }}
                  </p>
                  <p class="mt-1 text-[12px] text-muted-foreground">风格一致性（样本 {{ brief.style_report.sample_count }} 篇）</p>
                </div>
                <div>
                  <p class="text-[28px] font-bold leading-none tabular-nums">{{ brief.style_report.deviations?.length ?? 0 }}</p>
                  <p class="mt-1 text-[12px] text-muted-foreground">偏离点</p>
                </div>
              </div>
              <p v-for="(d, i) in brief.style_report.deviations" :key="i" class="mt-2 text-[13px] text-muted-foreground">{{ d }}</p>
              <p class="mt-2 text-[13px] text-muted-foreground">{{ brief.style_report.note }}</p>
              <Button class="mt-3" size="sm" @click="askAssistantStyle">让助手按样本重写</Button>
            </template>
            <p v-else class="text-[13px] text-muted-foreground">跑一轮分析后生成风格报告；样本不足时明示不编造分数。</p>
          </Panel>
        </div>
      </template>

      <!-- 定时周报 -->
      <template v-if="tab === 'weekly'">
        <Panel title="定时周报" description="每周自动跑分析，简报进通知与助手对话。需先开启允许分析授权。">
          <template #actions>
            <Badge tone="outline">会员</Badge><Badge tone="outline">积分</Badge>
            <Switch
              :model-value="weekly.enabled"
              :disabled="savingWeekly"
              label="定时周报"
              @update:model-value="(v: boolean) => saveWeekly({ enabled: v })"
            />
          </template>
          <div class="flex flex-wrap items-center gap-3">
            <label class="flex items-center gap-2 text-[13px]">时间
              <select v-model.number="weekly.day" class="h-8 rounded-lg border border-input bg-background px-2 text-[13px]" @change="saveWeekly({})">
                <option v-for="(d, i) in ['周一', '周二', '周三', '周四', '周五', '周六', '周日']" :key="d" :value="i + 1">{{ d }}</option>
              </select>
              <select v-model="weekly.time" class="h-8 rounded-lg border border-input bg-background px-2 text-[13px]" @change="saveWeekly({})">
                <option v-for="t in ['08:00', '09:00', '12:00', '20:00']" :key="t" :value="t">{{ t }}</option>
              </select>
            </label>
            <label class="flex items-center gap-2 text-[13px]">静默时段
              <select v-model="quietPreset" class="h-8 rounded-lg border border-input bg-background px-2 text-[13px]" @change="saveQuiet">
                <option value="night">夜间不推（22:00–08:00）</option>
                <option value="none">不静默</option>
              </select>
            </label>
            <Button size="sm" variant="primary" :disabled="savingWeekly" @click="saveWeekly({})">
              {{ savingWeekly ? '保存中…' : '保存设置' }}
            </Button>
          </div>
          <p class="mt-3 text-[13px] text-muted-foreground">
            增量跳过：无新数据跳过明示 0 成本。连续失败 3 次自动暂停并通知。
            <template v-if="weekly.next_run_at">下次运行 {{ fmtTime(weekly.next_run_at) }}。</template>
            <template v-if="weekly.last_run_at">上次 {{ fmtTime(weekly.last_run_at) }}。</template>
          </p>
          <p v-if="weekly.paused" class="mt-2 text-[13px] text-destructive">
            定时周报已因连续失败 {{ weekly.fail_streak }} 次暂停，未扣费。
            <button class="underline" @click="saveWeekly({ enabled: true, resume: true })">恢复</button>
          </p>
        </Panel>
        <Panel title="助手一句话触发" description="在助手对话里说「分析一下我最近该写什么」，走确认卡与预算护栏，产物回同一对话。">
          <Button size="sm" @click="navigateTo('/agent')">去助手对话</Button>
        </Panel>
      </template>
    </template>

    <!-- 撤回二选一 -->
    <div v-if="revokeOpen" class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" @click.self="revokeOpen = false">
      <div class="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl">
        <h2 class="text-[16px] font-semibold">撤回允许分析？</h2>
        <p class="mt-2 text-[13px] leading-relaxed text-muted-foreground">
          关掉后定时分析立即停、助手不再引用画像。已产出的画像与简报二选一：
        </p>
        <div class="mt-4 grid gap-2">
          <Button variant="destructive" :disabled="saving" @click="doRevoke('delete')">
            {{ saving ? '处理中…' : '删除画像与简报（推荐）' }}
          </Button>
          <Button :disabled="saving" @click="doRevoke('keep_readonly')">保留只读，不再更新</Button>
          <Button variant="ghost" @click="revokeOpen = false">取消</Button>
        </div>
      </div>
    </div>

    <!-- 改写画像 -->
    <div v-if="editing" class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" @click.self="editing = null">
      <div class="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl">
        <h2 class="text-[16px] font-semibold">改写这条画像</h2>
        <p class="mt-1 text-[13px] text-muted-foreground">改后系统按你的口径，蒸馏不再覆盖。</p>
        <textarea
          v-model="editText"
          rows="4"
          class="mt-3 w-full rounded-lg border border-input bg-background p-3 text-[14px] outline-none focus:ring-2 focus:ring-primary/40"
        />
        <div class="mt-4 flex justify-end gap-2">
          <Button variant="ghost" @click="editing = null">取消</Button>
          <Button variant="primary" :disabled="saving" @click="saveEdit">{{ saving ? '保存中…' : '保存' }}</Button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 我的画像 · 用户授权分析工作流（P0+P1+P2 用户端）：
 * 授权开关+信任四问+范围三级树、五步进度可取消、画像六类附出处可改可删、
 * 简报 3 主推+5 备选一键进素材库、缺口与风格、定时周报。
 * 发起按钮只写业务动作不展示积分；加载改原按钮状态。
 */
definePageMeta({ title: '我的画像' });

const api = useApi();
const workspace = useWorkspace();

const tabs = [
  { key: 'auth', label: '授权开启' },
  { key: 'run', label: '分析工作流' },
  { key: 'profile', label: '画像页' },
  { key: 'brief', label: '行动简报' },
  { key: 'gap', label: '缺口与风格' },
  { key: 'weekly', label: '定时周报' },
];
const tab = ref('auth');
const state = ref<any>(null);
const error = ref('');
const saving = ref(false);
const starting = ref(false);
const exporting = ref(false);
const writingBack = ref(false);
const writebackMsg = ref('');
const treeQuery = ref('');
const forceOpen = ref<boolean | null>(null);
const selected = ref<string[]>([]);
const runs = ref<any[]>([]);
const currentRun = ref<any>(null);
const profileItems = ref<any[]>([]);
const categories = ref<any[]>([]);
const negations = ref<any[]>([]);
const brief = ref<any>(null);
const weekly = ref<any>({ enabled: false, day: 1, time: '08:00', quiet_start: '22:00', quiet_end: '08:00' });
const quietPreset = ref('night');
const savingWeekly = ref(false);
const revokeOpen = ref(false);
const editing = ref<any>(null);
const editText = ref('');
let pollTimer: ReturnType<typeof setInterval> | null = null;

const selectedSummary = computed(() => {
  const leaves: any[] = [];
  const walk = (nodes: any[]) => nodes.forEach((n) => {
    if (n.children?.length) walk(n.children);
    else if (selected.value.includes(n.node_id)) leaves.push(n);
  });
  walk(state.value?.scope_tree ?? []);
  return {
    leaf_count: leaves.length,
    item_count: leaves.filter((l) => l.counts_toward_total !== false)
      .reduce((n, l) => n + (l.item_count ?? 0), 0),
    leaves,
  };
});
const canRun = computed(() => !!state.value?.allow_analysis && selected.value.length > 0);
const runningRun = computed(() => currentRun.value?.status === 'running' ? currentRun.value : null);
const progress = computed(() => {
  if (!currentRun.value) return 0;
  if (currentRun.value.status === 'succeeded') return 100;
  const steps = currentRun.value.steps ?? [];
  const done = steps.filter((s: any) => s.status === 'done').length;
  const running = steps.some((s: any) => s.status === 'running') ? 0.5 : 0;
  return Math.round(((done + running) / Math.max(1, steps.length)) * 100);
});
const runHint = computed(() => {
  if (!state.value?.allow_analysis) return '先打开允许分析（须你本人开启）';
  if (!selected.value.length) return '至少勾一项范围';
  const q = state.value.quotes?.basic;
  return q ? `已选 ${selectedSummary.value.leaf_count} 类共 ${selectedSummary.value.item_count} 条 · ${q.reason}` : '';
});

const fmtTime = (v: string) => String(v ?? '').replace('T', ' ').slice(0, 16);
const triggerLabel = (t: string) => ({ manual: '手动', weekly: '定时周报', assistant: '助手' } as any)[t] ?? t;
const modeLabel = (m: string) => ({ basic: '基础分析', deep: '深度蒸馏', weekly: '周报' } as any)[m] ?? m;
const statusLabel = (s: string) => ({
  running: '进行中', succeeded: '成功', failed: '失败（未扣费）', cancelled: '已取消（未扣费）',
} as any)[s] ?? s;
const itemsOf = (cat: string) => profileItems.value.filter((i) => i.category === cat);

async function loadAll() {
  error.value = '';
  try {
    const [st, runList, profile, latest] = await Promise.all([
      api.get<any>('/analysis/state'),
      api.get<any>('/analysis/runs?limit=20'),
      api.get<any>('/analysis/profile'),
      api.get<any>('/analysis/briefs/latest'),
    ]);
    state.value = st;
    selected.value = [...(st.selected_leaf_ids ?? [])];
    weekly.value = { ...weekly.value, ...st.weekly };
    quietPreset.value = weekly.value.quiet_start === weekly.value.quiet_end ? 'none' : 'night';
    runs.value = runList.runs ?? [];
    currentRun.value = st.last_run ?? runs.value[0] ?? null;
    profileItems.value = profile.items ?? [];
    categories.value = profile.categories ?? [];
    negations.value = profile.negations ?? [];
    brief.value = latest.brief ?? null;
    if (currentRun.value?.status === 'running') startPolling(currentRun.value.id);
  } catch (e: any) {
    error.value = e?.message ?? '读取失败';
  }
}

async function saveSettings(patch: Record<string, any>) {
  saving.value = true;
  try {
    const st = await api.put<any>('/analysis/settings', patch);
    state.value = st;
    selected.value = [...(st.selected_leaf_ids ?? selected.value)];
    if (st.revoke_result) {
      const d = st.revoke_result.deleted;
      notify(st.revoke_result.keep_readonly
        ? '已撤回授权，画像保留只读'
        : `已撤回授权，删除画像 ${d.profile} 条、简报 ${d.briefs} 份`);
      await loadAll();
    }
    return st;
  } catch (e: any) {
    notify(e?.message ?? '保存失败');
    await loadAll();
    return null;
  } finally {
    saving.value = false;
  }
}

function onToggleAllow(v: boolean) {
  if (v) {
    void saveSettings({ allow_analysis: true }).then(() => notify('允许分析已开启，即时生效'));
  } else {
    revokeOpen.value = true;
  }
}

async function doRevoke(mode: 'delete' | 'keep_readonly') {
  revokeOpen.value = false;
  await saveSettings({ allow_analysis: false, revoke_profile: mode });
}

let saveScopeTimer: ReturnType<typeof setTimeout> | null = null;
function onToggleLeaves(ids: string[], on: boolean) {
  const before = new Set(selected.value);
  if (on) ids.forEach((id) => before.add(id));
  else ids.forEach((id) => before.delete(id));
  selected.value = [...before];
  // 敏感项未随父级勾选时明示
  const sensitiveUnselected = (state.value?.scope_tree ? collectSensitive(state.value.scope_tree) : [])
    .filter((id: string) => !selected.value.includes(id));
  if (on && sensitiveUnselected.length && ids.length > 1) {
    notify('敏感项未随父级勾选，需单独勾');
  }
  if (saveScopeTimer) clearTimeout(saveScopeTimer);
  saveScopeTimer = setTimeout(() => {
    void saveSettings({ selected_leaf_ids: selected.value });
  }, 400);
}
function collectSensitive(nodes: any[]): string[] {
  return nodes.flatMap((n) => n.children?.length
    ? collectSensitive(n.children)
    : n.is_sensitive && !n.is_disabled ? [n.node_id] : []);
}

async function startRun(mode: string) {
  starting.value = true;
  try {
    // 先落范围再跑，保证服务端按最新勾选校验
    await saveSettings({ selected_leaf_ids: selected.value });
    const result = await api.post<any>('/analysis/runs', {
      mode, workspace_id: workspace.value?.id,
    });
    currentRun.value = result.run;
    tab.value = 'run';
    notify(result.merged ? result.message : '分析已开始，五步进度实时可见');
    startPolling(result.run.id);
  } catch (e: any) {
    notify(e?.message ?? '开始分析失败，未扣费');
  } finally {
    starting.value = false;
  }
}

function startPolling(runId: string) {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    try {
      const run = await api.get<any>(`/analysis/runs/${runId}`);
      currentRun.value = run;
      if (run.status !== 'running') {
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = null;
        await loadAll();
        if (run.status === 'succeeded') notify('分析完成，去看画像与简报');
      }
    } catch { /* 轮询失败下轮重试 */ }
  }, 1200);
}

async function cancelRun() {
  if (!runningRun.value) return;
  try {
    currentRun.value = await api.post<any>(`/analysis/runs/${runningRun.value.id}/cancel`, {});
    notify('已取消，未跑部分不扣费');
    await loadAll();
  } catch (e: any) {
    notify(e?.message ?? '取消失败');
  }
}

async function confirmItem(item: any) {
  await api.put(`/analysis/profile/${item.id}`, { action: 'confirm' });
  notify('已确认生效');
  await loadAll();
}
function editItem(item: any) {
  editing.value = item;
  editText.value = item.content;
}
async function saveEdit() {
  if (!editing.value || !editText.value.trim()) return;
  saving.value = true;
  try {
    await api.put(`/analysis/profile/${editing.value.id}`, { content: editText.value.trim() });
    editing.value = null;
    notify('已按你的口径更新');
    await loadAll();
  } finally {
    saving.value = false;
  }
}
async function deleteItem(item: any) {
  const r = await api.del<any>(`/analysis/profile/${item.id}`);
  notify(r.message ?? '已删除');
  await loadAll();
}
async function clearProfile() {
  if (!confirm(`删除全部 ${profileItems.value.length} 条画像？删掉的不会被下次蒸馏加回。`)) return;
  const r = await api.post<any>('/analysis/profile/clear', {});
  notify(r.message);
  await loadAll();
}

async function exportProfile(format: 'markdown' | 'json') {
  exporting.value = true;
  try {
    const r = await api.get<any>(`/analysis/profile/export?format=${format}`);
    const content = format === 'json' ? JSON.stringify(r, null, 2) : r.content;
    const blob = new Blob([content], { type: format === 'json' ? 'application/json' : 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = format === 'json' ? '我的画像.json' : '我的画像.md';
    a.click();
    URL.revokeObjectURL(url);
    notify('已导出，带出处');
  } finally {
    exporting.value = false;
  }
}

async function joinTopic(topic: any) {
  try {
    const r = await api.post<any>(
      `/analysis/briefs/${brief.value.id}/topics/${topic.topic_key}/join-library`,
      { workspace_id: workspace.value?.id },
    );
    notify(r.duplicate ? '已在素材库' : '已加入素材库，理由带出处可回查');
    await loadAll();
  } catch (e: any) {
    notify(e?.message ?? '加入失败');
  }
}
async function ignoreTopic(topic: any) {
  await api.post(`/analysis/briefs/${brief.value.id}/topics/${topic.topic_key}/ignore`, {});
  notify('已忽略该选题');
  await loadAll();
}

async function saveWeekly(patch: Record<string, any>) {
  savingWeekly.value = true;
  try {
    const r = await api.put<any>('/analysis/weekly', {
      enabled: weekly.value.enabled,
      day: weekly.value.day,
      time: weekly.value.time,
      quiet_start: weekly.value.quiet_start,
      quiet_end: weekly.value.quiet_end,
      ...patch,
    });
    weekly.value = { ...weekly.value, ...r.weekly };
    notify(weekly.value.enabled ? '周报设置已保存' : '周报已关闭');
  } catch (e: any) {
    notify(e?.message ?? '保存失败');
    await loadAll();
  } finally {
    savingWeekly.value = false;
  }
}
function saveQuiet() {
  if (quietPreset.value === 'none') {
    weekly.value.quiet_start = '00:00';
    weekly.value.quiet_end = '00:00';
  } else {
    weekly.value.quiet_start = '22:00';
    weekly.value.quiet_end = '08:00';
  }
  void saveWeekly({});
}

async function doWriteback() {
  writingBack.value = true;
  writebackMsg.value = '';
  try {
    const r = await api.post<any>('/analysis/writeback', {});
    writebackMsg.value = r.ok ? `已回写：${r.path}${r.conflict ? '（手改冲突另存副本）' : ''}` : r.message;
    notify(writebackMsg.value);
  } catch (e: any) {
    writebackMsg.value = e?.message ?? '回写失败';
  } finally {
    writingBack.value = false;
  }
}

function askAssistantStyle() {
  void navigateTo('/agent');
  notify('到助手对话里说「按我的风格样本重写最近一篇」，只提示不擅自改稿');
}

onMounted(loadAll);
onBeforeUnmount(() => { if (pollTimer) clearInterval(pollTimer); });
</script>
