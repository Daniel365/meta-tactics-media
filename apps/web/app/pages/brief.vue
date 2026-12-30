<template>
  <div class="page-stack text-[14px]">
    <PageHeader
      eyebrow="用户授权分析"
      title="作战简报"
      description="今天发什么、为什么、怎么做、别发什么。画像是后台燃料；授权独立默认关，范围你亲手勾，随时可撤回。"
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

      <!-- 分析设置：授权/范围/回写/本周定时单入口 -->
      <template v-if="tab === 'settings'">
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

        <Panel title="本周作战简报" description="每周定时生成：上周对账 + 这周排期 + 对标异动，进通知与助手对话。需先开启允许分析授权。">
          <template #actions>
            <Badge tone="outline">会员</Badge><Badge tone="outline">积分</Badge>
            <Switch
              :model-value="weekly.enabled"
              :disabled="savingWeekly"
              label="本周作战简报定时"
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
          <p v-if="decision" class="mt-3 text-[13px] text-muted-foreground">
            最近一期：上轮推荐 {{ decision.reconciliation.previous_recommended }} 条、
            已发布 {{ decision.reconciliation.published }} 条；
            {{ decision.inventory.warning }}；
            对标异动 {{ decision.benchmark_reuse.author_dynamics.length }} 项。
          </p>
          <p class="mt-3 text-[13px] text-muted-foreground">
            增量跳过：无新数据跳过明示 0 成本。连续失败 3 次自动暂停并通知。
            <template v-if="weekly.next_run_at">下次运行 {{ fmtTime(weekly.next_run_at) }}。</template>
            <template v-if="weekly.last_run_at">上次 {{ fmtTime(weekly.last_run_at) }}。</template>
          </p>
          <p v-if="weekly.paused" class="mt-2 text-[13px] text-destructive">
            本周作战简报已因连续失败 {{ weekly.fail_streak }} 次暂停，未扣费。
            <button class="underline" @click="saveWeekly({ enabled: true, resume: true })">恢复</button>
          </p>
        </Panel>
        <Panel title="助手一句话触发" description="在助手对话里说「分析一下我最近该写什么」，走确认卡与预算护栏，产物回同一对话。">
          <Button size="sm" @click="navigateTo('/agent')">去助手对话</Button>
        </Panel>
      </template>

      <!-- 运行记录：五步历史审计 -->
      <template v-if="tab === 'runs'">
        <Panel title="运行记录" description="五步固定流水线，进度可见可取消；同一时间只跑一条，重复触发合并；失败不扣费。">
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
              分析完成：今日作战简报已生成，画像已更新为后台燃料（{{ currentRun.channel_label }}通道
              <template v-if="currentRun.charged_credits">，扣 {{ currentRun.charged_credits }} 积分</template>
              <template v-else>，未扣积分</template>）。
              <button class="underline" @click="tab = 'brief'">去看今日简报</button>
            </p>
          </div>
          <p v-else class="text-[13px] text-muted-foreground">还没跑过分析。开启授权、勾选范围后点「开始分析」。</p>
        </Panel>

        <Panel title="历史审计" description="系统何时分析了你什么、每步结果如何，随时可查。">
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
          <details v-for="r in runs" :key="`audit-${r.id}`" class="mt-2 rounded-lg border border-border bg-background/60 p-3">
            <summary class="cursor-pointer text-[13px] font-medium">
              {{ fmtTime(r.created_at) }} · {{ modeLabel(r.mode) }} · {{ statusLabel(r.status) }} · 五步审计
            </summary>
            <ol class="mt-2 grid gap-1">
              <li v-for="(step, i) in r.steps" :key="step.key" class="text-[13px] text-muted-foreground">
                {{ i + 1 }}. {{ step.label }} — {{ step.status === 'done' ? '完成' : step.status === 'running' ? '进行中' : '待运行' }}
                <template v-if="step.detail">：{{ step.detail }}</template>
              </li>
            </ol>
            <p class="mt-2 text-[12px] text-muted-foreground">
              范围 {{ r.scope_leaf_ids?.length ?? 0 }} 类 · 数据 {{ r.item_count ?? '—' }} 条 ·
              {{ r.channel_label }}通道 · 扣 {{ r.charged_credits }} 积分
              <template v-if="r.degraded?.length"> · 降级：{{ r.degraded.join('；') }}</template>
              <template v-if="r.error"> · 错误：{{ r.error }}</template>
            </p>
          </details>
        </Panel>
      </template>

      <!-- 画像 -->
      <template v-if="tab === 'profile'">
        <Panel title="画像理解" description="系统对你的理解：画像六类是后台燃料，喂给作战简报做决策；显式条目附出处，中置信待确认，可改可删，删掉的不会被下次蒸馏悄悄加回。">
          <template #actions>
            <Button size="sm" :disabled="exporting" @click="exportProfile('markdown')">导出 Markdown</Button>
            <Button size="sm" :disabled="exporting" @click="exportProfile('json')">导出 JSON</Button>
            <Button size="sm" variant="destructive" :disabled="!profileItems.length" @click="clearProfile">删除全部画像</Button>
          </template>
          <div v-if="!profileItems.length" class="py-8 text-center text-[13px] text-muted-foreground">
            还没有画像。开启授权跑一轮分析后，这里逐条展示结论、出处与置信度。
          </div>
          <details v-else>
            <summary class="cursor-pointer py-1 font-medium">展开画像六类（{{ profileItems.length }} 条 · 附出处）</summary>
            <div class="mt-3">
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
            </div>
          </details>
          <div v-if="negations.length" class="mt-4 rounded-lg border border-dashed border-border p-3">
            <p class="text-[13px] font-medium">否定清单（{{ negations.length }} 条，蒸馏不会加回）</p>
            <p v-for="n in negations" :key="n.id" class="mt-1 text-[12px] text-muted-foreground">{{ n.content }}</p>
          </div>
        </Panel>
      </template>

      <!-- 简报：今日/本周切换，无开关；定时配置在分析设置 -->
      <template v-if="tab === 'brief'">
        <Segmented v-model="period" :options="periods" />
        <template v-if="period === 'week'">
          <Panel title="本周作战简报" description="上周对账 + 这周排期 + 对标异动。定时开关与时间在「分析设置」里统一配置，这里只看简报。">
            <template v-if="decision">
              <p class="text-[13px] leading-relaxed text-muted-foreground">
                上轮推荐 {{ decision.reconciliation.previous_recommended }} 条 ·
                已加入素材库 {{ decision.reconciliation.joined_library }} 条 ·
                已发布 {{ decision.reconciliation.published }} 条。{{ decision.reconciliation.note }}
              </p>
              <p class="mt-2 text-[13px] leading-relaxed text-muted-foreground">
                库存：可发 {{ decision.inventory.ready_count }} 条 · 素材 {{ decision.inventory.material_count }} 条 ·
                库存 {{ decision.inventory.inventory_days }} 天。{{ decision.inventory.warning }}
              </p>
              <p class="mt-2 text-[13px] leading-relaxed text-muted-foreground">
                这周排期：主推「{{ decision.main_topic?.title || '—' }}」
                <template v-if="decision.backup_topics?.length">
                  ，备选 {{ decision.backup_topics.map((t: any) => t.title).join('；') }}
                </template>。
              </p>
              <p class="mt-2 text-[13px] leading-relaxed text-muted-foreground">
                对标异动 {{ decision.benchmark_reuse.author_dynamics.length }} 项
                <template v-if="decision.benchmark_reuse.author_dynamics.length">
                  ：{{ decision.benchmark_reuse.author_dynamics.map((d: any) => `${d.author}（${d.note}）`).join('；') }}
                </template>。
              </p>
            </template>
            <p v-else class="text-[13px] text-muted-foreground">还没有简报数据，先跑一轮分析生成。</p>
            <p class="mt-3 text-[12px] text-muted-foreground">
              本周定时{{ weekly.enabled ? '已开启' : '未开启' }}
              <template v-if="weekly.next_run_at"> · 下次 {{ fmtTime(weekly.next_run_at) }}</template>
              <template v-if="weekly.last_run_at"> · 上次 {{ fmtTime(weekly.last_run_at) }}</template>
              <button class="ml-2 underline" @click="tab = 'settings'">去分析设置</button>
            </p>
          </Panel>
        </template>
        <template v-else-if="brief && decision">
          <Panel
            :title="`今日作战简报 · ${fmtDate(brief.created_at)}`"
            description="结论先行 · 一页读完 · 画像是后台燃料，这里只给今天发什么的决策"
          >
            <template #actions>
              <Button size="sm" :disabled="!canRun || starting" @click="startRun('basic')">
                {{ starting ? '正在开始…' : '重新分析' }}
              </Button>
            </template>
            <p class="text-[15px] font-semibold leading-relaxed">{{ decision.headline }}</p>
            <p class="mt-2 text-[13px] text-muted-foreground">
              {{ brief.completeness?.note || '' }}
              <template v-if="brief.completeness?.total_items !== undefined">
                本轮授权范围 {{ brief.completeness.total_items }} 条，新增/变更 {{ brief.completeness.incremental_new ?? '—' }} 条。
              </template>
              <template v-if="brief.completeness?.degraded?.length">
                降级明示：{{ brief.completeness.degraded.join('；') }}
              </template>
            </p>
          </Panel>

          <Panel v-if="displayMain" :title="displayMain.role_label" description="为什么能火、你有没有料、怎么做，一屏说清">
            <div class="flex flex-wrap items-center gap-1.5">
              <Badge tone="accent">{{ displayMain.form_label }}</Badge>
              <Badge v-if="displayMain.benchmark_multiple" tone="muted">对标相对表现 {{ displayMain.benchmark_multiple }} 倍</Badge>
              <Badge tone="outline">意图：{{ displayMain.monetization_label }}</Badge>
              <Badge v-if="displayMain.joined_library" tone="success">已进素材库</Badge>
            </div>
            <h2 class="mt-2 text-[19px] font-bold leading-snug">{{ displayMain.title }}</h2>
            <div class="mt-3 grid gap-3 sm:grid-cols-2">
              <div class="rounded-lg border border-border bg-background/60 p-3">
                <h3 class="mb-1 font-semibold">为什么能火</h3>
                <p class="text-[13px] leading-relaxed text-muted-foreground">{{ displayMain.why_fire }}</p>
              </div>
              <div class="rounded-lg border border-border bg-background/60 p-3">
                <h3 class="mb-1 font-semibold">你有料</h3>
                <p class="text-[13px] leading-relaxed text-muted-foreground">{{ displayMain.material_note }}</p>
              </div>
              <div class="rounded-lg border border-border bg-background/60 p-3">
                <h3 class="mb-1 font-semibold">怎么做</h3>
                <p class="text-[13px] leading-relaxed text-muted-foreground">
                  {{ displayMain.how_to }}。预计 {{ displayMain.cost_minutes }} 分钟（{{ displayMain.cost_note }}），
                  建议 {{ displayMain.publish_time }} 发（{{ displayMain.publish_time_basis }}）。
                </p>
              </div>
              <div class="rounded-lg border border-border bg-background/60 p-3">
                <h3 class="mb-1 font-semibold">搜索词埋点</h3>
                <p class="text-[13px] leading-relaxed text-muted-foreground">
                  标题/正文埋：{{ displayMain.search_terms.join('、') }}。{{ displayMain.validation.search }}；
                  {{ displayMain.validation.differentiation }}。
                </p>
              </div>
            </div>
            <p class="mt-3 text-[13px]">
              这条意图：<span class="font-semibold">{{ displayMain.monetization_label }}</span>
              <span class="text-muted-foreground">（{{ displayMain.intent_reason }}）</span>
            </p>
            <div class="mt-3 flex flex-wrap gap-2">
              <Button variant="primary" :disabled="busyTopic === displayMain.topic_key" @click="toPipeline(displayMain)">
                {{ busyTopic === displayMain.topic_key ? '进流水线中…' : '一键进流水线' }}
              </Button>
              <Button :disabled="decisionTopics.length < 2" @click="swapMain">换一条</Button>
              <Button
                :disabled="busyTopic === displayMain.topic_key || displayMain.joined_library"
                @click="joinTopic(displayMain)"
              >
                {{ displayMain.joined_library ? '已在素材库' : '加入素材库' }}
              </Button>
            </div>
          </Panel>
          <Panel v-else title="今天发这条">
            <p class="text-[13px] text-muted-foreground">本轮依据不足以硬凑主推，补授权范围或资料后再跑。</p>
          </Panel>

          <Panel v-if="decision.backup_topics?.length" title="备选三条" description="稳妥保底、蹭热点抢窗口、长尾吃搜索，分工不堆同类">
            <TopicList
              :topics="decision.backup_topics"
              @join="joinTopic"
              @ignore="ignoreTopic"
              @select="selectMain"
            />
          </Panel>

          <Panel v-if="decision.avoid_list?.length" title="别发" description="帮你避坑和帮你选一样值钱">
            <div v-for="a in decision.avoid_list" :key="a.theme + a.verdict" class="border-b border-dashed border-border py-2.5 last:border-0">
              <p class="font-medium">
                <Badge tone="danger">{{ a.verdict }}</Badge> {{ a.title }}
              </p>
              <p class="mt-1 text-[13px] text-muted-foreground">{{ a.reason }} {{ a.cost_note }}。</p>
            </div>
          </Panel>

          <div class="grid gap-4 lg:grid-cols-2">
            <Panel title="账号诊断" description="漏斗定位一句话，数据不够诚实标缺什么">
              <p class="font-medium leading-relaxed">{{ decision.account_diagnosis.headline }}</p>
              <div class="mt-3 flex flex-wrap items-center gap-1.5 text-[12px]">
                <template v-for="(f, i) in decision.account_diagnosis.funnel" :key="f.stage">
                  <span v-if="i" class="text-muted-foreground">→</span>
                  <span
                    class="rounded-lg border px-2 py-1"
                    :class="f.status === 'leak'
                      ? 'border-destructive/50 bg-destructive/10 font-semibold text-destructive'
                      : f.status === 'unknown'
                        ? 'border-dashed border-border text-muted-foreground'
                        : 'border-border bg-background/60'"
                    :title="f.note"
                  >{{ f.stage }}{{ f.status === 'leak' ? ' ← 漏在这' : f.status === 'unknown' ? ' 未知' : '' }}</span>
                </template>
              </div>
              <p v-for="f in decision.account_diagnosis.funnel" :key="`n-${f.stage}`" class="mt-1.5 text-[12px] text-muted-foreground">
                {{ f.stage }}：{{ f.note }}
              </p>
              <template v-if="decision.account_diagnosis.longitudinal_anomalies?.length">
                <h3 class="mb-1 mt-4 font-semibold">纵向异常（与自己中位比）</h3>
                <p v-for="a in decision.account_diagnosis.longitudinal_anomalies" :key="a.title" class="text-[13px] text-muted-foreground">
                  《{{ a.title }}》点赞 {{ a.likes }}，是你中位的 {{ a.multiple }} 倍
                </p>
              </template>
              <h3 class="mb-1 mt-4 font-semibold">同类水位参照</h3>
              <p class="text-[13px] leading-relaxed text-muted-foreground">
                {{ decision.account_diagnosis.peer_water_level.note }}
              </p>
              <p class="mt-2 text-[12px] text-amber-600">
                缺项：{{ decision.account_diagnosis.missing.join('；') }}。缺什么补什么，不拿估算糊弄。
              </p>
            </Panel>

            <Panel title="对标复用评估" description="相对倍数、结构拆解、可复制性四项核对、生命周期">
              <p class="mb-2 text-[13px] text-muted-foreground">{{ decision.benchmark_reuse.note }}</p>
              <div v-for="b in decision.benchmark_reuse.items" :key="b.title" class="border-b border-dashed border-border py-3 last:border-0">
                <p class="font-medium">
                  {{ b.author ? `${b.author} · ` : '' }}《{{ b.title }}》
                  <Badge v-if="b.relative_multiple" tone="muted">{{ b.relative_multiple }} 倍</Badge>
                  <Badge :tone="b.replicability.verdict === '可复用' ? 'success' : b.replicability.verdict === '放弃' ? 'danger' : 'outline'">
                    {{ b.replicability.verdict }}
                  </Badge>
                </p>
                <p class="mt-1 text-[13px] text-muted-foreground">
                  {{ b.form_label }} · 点赞 {{ b.likes }} · {{ b.multiple_basis }}。{{ b.lifecycle }}。
                </p>
                <p class="mt-1 text-[13px] text-muted-foreground">
                  结构：{{ b.structure.hook }}；{{ b.structure.interaction }}；{{ b.structure.transferable }}。
                </p>
                <div class="mt-2 grid gap-1.5 sm:grid-cols-2">
                  <p v-for="c in b.replicability.checks" :key="c.key" class="text-[12px]" :class="c.pass ? 'text-muted-foreground' : 'text-destructive'">
                    {{ c.pass ? '✓' : '✗' }} {{ c.label }}：{{ c.note }}
                  </p>
                </div>
              </div>
              <p v-if="!decision.benchmark_reuse.items?.length" class="text-[13px] text-muted-foreground">
                本轮没有可评估的对标作品（范围未纳入或指标缺失），不编造拆解。
              </p>
              <template v-if="decision.benchmark_reuse.author_dynamics?.length">
                <h3 class="mb-1 mt-4 font-semibold">对标异动</h3>
                <p v-for="d in decision.benchmark_reuse.author_dynamics" :key="d.author" class="text-[13px] text-muted-foreground">
                  {{ d.author }}：{{ d.note }}（作品 {{ d.work_count }} 条，近 7 天 {{ d.recent_7d_count }} 条）
                </p>
              </template>
            </Panel>

            <Panel title="变现意图" description="哪类内容带意图、配比缺什么；真归因未接通明示">
              <p class="text-[13px] text-amber-600">{{ decision.monetization.attribution_note }}</p>
              <div class="mt-3 flex flex-wrap gap-1.5">
                <Badge v-for="m in decision.monetization.intent_mix" :key="m.intent" tone="outline">
                  {{ m.label }} {{ m.count }} 条
                </Badge>
              </div>
              <p class="mt-2 text-[13px] font-medium">{{ decision.monetization.mix_gap }}</p>
              <div v-if="decision.monetization.content_classes?.length" class="mt-3 overflow-x-auto">
                <table class="w-full text-left text-[13px]">
                  <thead><tr class="border-b border-border text-muted-foreground">
                    <th class="py-2 pr-3 font-medium">内容类</th>
                    <th class="py-2 pr-3 font-medium">流量（点赞中位）</th>
                    <th class="py-2 font-medium">意图 / 归因</th>
                  </tr></thead>
                  <tbody>
                    <tr v-for="c in decision.monetization.content_classes" :key="c.content_class" class="border-b border-border/60 last:border-0">
                      <td class="py-2 pr-3">{{ c.content_class }}（{{ c.item_count }} 条）</td>
                      <td class="py-2 pr-3 tabular-nums">{{ c.traffic_median_likes ?? '—' }}</td>
                      <td class="py-2 text-muted-foreground">{{ c.intent_note }} · 归因未接通</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </Panel>

            <Panel title="对账与库存" description="上轮推荐 vs 实际、库存天数与断更预警、风格只留偏离点">
              <p class="text-[13px] text-muted-foreground">
                <span class="font-medium text-foreground">上轮对账：</span>
                推荐 {{ decision.reconciliation.previous_recommended }} 条，
                加入素材库 {{ decision.reconciliation.joined_library }} 条，
                已发布 {{ decision.reconciliation.published }} 条。{{ decision.reconciliation.note }}。
              </p>
              <p v-for="r in decision.reconciliation.rows" :key="r.title" class="mt-1.5 text-[13px] text-muted-foreground">
                《{{ r.title }}》{{ r.note }}
              </p>
              <p class="mt-3 text-[13px] text-muted-foreground">
                <span class="font-medium text-foreground">库存：</span>{{ decision.inventory.warning }}
                <span class="block text-[12px]">{{ decision.inventory.basis }}；素材 {{ decision.inventory.material_count ?? '—' }} 条，已发布 {{ decision.inventory.published_count ?? '—' }} 条。</span>
              </p>
              <h3 class="mb-1 mt-4 font-semibold">风格偏离点（不打分）</h3>
              <template v-if="decision.style_deviations?.length">
                <p v-for="d in decision.style_deviations" :key="d" class="text-[13px] text-muted-foreground">{{ d }}</p>
                <Button class="mt-2" size="sm" @click="askAssistantStyle">让助手按样本重写</Button>
              </template>
              <p v-else class="text-[13px] text-muted-foreground">
                {{ brief.style_report?.note || '暂无偏离点，或风格样本不足不编造。' }}
              </p>
            </Panel>
          </div>

          <Panel v-if="brief.completeness?.deep?.evolution_timeline?.length" title="观点演化（深度）" description="按月看主题与立场变化（关键词模式）">
            <div v-for="m in brief.completeness.deep.evolution_timeline" :key="m.month" class="border-b border-dashed border-border py-2 last:border-0">
              <p class="font-medium">{{ m.month }} <span class="text-[12px] font-normal text-muted-foreground">{{ m.item_count }} 条</span></p>
              <p class="text-[13px] text-muted-foreground">主题：{{ m.top_themes.map((t: any) => t.theme).join('、') || '—' }}</p>
            </div>
          </Panel>

          <Panel title="系统对你的理解" description="画像是后台燃料，喂给简报做决策，不占首屏">
            <details>
              <summary class="cursor-pointer py-1 font-medium">展开画像六类（附出处，可改可删）</summary>
              <p class="mt-2 text-[13px] text-muted-foreground">
                当前画像 {{ state.profile_total }} 条。结论、出处、置信度与否定清单都在折叠区里管理，
                删掉的不会被下次蒸馏悄悄加回。
              </p>
              <Button class="mt-2" size="sm" @click="tab = 'profile'">打开画像理解</Button>
            </details>
          </Panel>
        </template>
        <Panel v-else title="作战简报">
          <div class="py-6 text-center">
            <p class="text-[14px] font-medium">还没有今日简报</p>
            <p class="mx-auto mt-1 max-w-md text-[13px] leading-relaxed text-muted-foreground">
              先在分析设置里亲手开启允许分析并勾选范围，跑一轮后这里直接告诉你今天发什么、为什么、怎么做、别发什么。
            </p>
            <div class="mt-4 flex flex-wrap justify-center gap-2">
              <Button v-if="canRun" variant="primary" :disabled="starting" @click="startRun('basic')">
                {{ starting ? '正在开始…' : '开始分析生成简报' }}
              </Button>
              <Button @click="tab = 'settings'">去分析设置</Button>
            </div>
          </div>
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
 * 今日作战简报 · 用户授权分析（自媒体人决策版）：
 * 首屏主推 1 条+备选三分工+别发、账号诊断、对标复用、变现意图、对账库存；
 * 授权开关+范围三级树、五步进度、画像降折叠区、本周作战简报定时。
 * 发起按钮只写业务动作不展示积分；加载改原按钮状态。
 */
definePageMeta({ title: '作战简报' });

const api = useApi();
const workspace = useWorkspace();

const tabs = [
  { key: 'brief', label: '简报' },
  { key: 'profile', label: '画像理解' },
  { key: 'runs', label: '运行记录' },
  { key: 'settings', label: '分析设置' },
];
const route = useRoute();
const legacyTab: Record<string, string> = {
  brief: 'brief', today: 'brief', weekly: 'brief', week: 'brief',
  profile: 'profile', auth: 'settings', settings: 'settings',
  run: 'runs', runs: 'runs', workflow: 'runs',
};
const tab = ref(legacyTab[String(route.query.tab ?? '')] ?? 'brief');
const period = ref(
  ['weekly', 'week'].includes(String(route.query.tab ?? ''))
  || String(route.query.period ?? '') === 'week' ? 'week' : 'today');
const periods = [
  { key: 'today', label: '今日' },
  { key: 'week', label: '本周' },
];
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
    item_count: leaves
      .filter((l) => !l.is_disabled && l.counts_toward_total !== false)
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
const fmtDate = (v: string) => String(v ?? '').slice(0, 10);
const decision = computed(() => brief.value?.decision_brief ?? null);
const decisionTopics = computed<any[]>(() => [
  ...(decision.value?.main_topic ? [decision.value.main_topic] : []),
  ...(decision.value?.backup_topics ?? []),
]);
const mainIndex = ref(0);
const displayMain = computed(() => decisionTopics.value[
  Math.min(mainIndex.value, Math.max(0, decisionTopics.value.length - 1))] ?? null);
const busyTopic = ref('');
function swapMain() {
  if (decisionTopics.value.length < 2) return;
  mainIndex.value = (mainIndex.value + 1) % decisionTopics.value.length;
  notify(`已换主推：${displayMain.value?.title ?? ''}`);
}
function selectMain(topic: any) {
  const idx = decisionTopics.value.findIndex((t) => t.topic_key === topic.topic_key);
  if (idx >= 0) mainIndex.value = idx;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
const triggerLabel = (t: string) => ({ manual: '手动', weekly: '本周作战简报', assistant: '助手' } as any)[t] ?? t;
const modeLabel = (m: string) => ({ basic: '基础分析', deep: '深度蒸馏', weekly: '本周作战简报' } as any)[m] ?? m;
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
    tab.value = 'runs';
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
        if (run.status === 'succeeded') notify('分析完成，去看今日作战简报');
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
  busyTopic.value = topic.topic_key;
  try {
    const r = await api.post<any>(
      `/analysis/briefs/${brief.value.id}/topics/${topic.topic_key}/join-library`,
      { workspace_id: workspace.value?.id },
    );
    notify(r.duplicate ? '已在素材库' : '已加入素材库，理由带出处可回查');
    await loadAll();
    return r;
  } catch (e: any) {
    notify(e?.message ?? '加入失败');
    return null;
  } finally {
    busyTopic.value = '';
  }
}

/** 一键进流水线：先入素材库拿 source_id，再 completeSource 立项点亮选题段，带料进成稿页 */
async function toPipeline(topic: any) {
  busyTopic.value = topic.topic_key;
  try {
    let sourceId = topic.source_id ?? '';
    if (!sourceId) {
      const r = await api.post<any>(
        `/analysis/briefs/${brief.value.id}/topics/${topic.topic_key}/join-library`,
        { workspace_id: workspace.value?.id },
      );
      sourceId = r.source_id ?? '';
    }
    const wsId = workspace.value?.id;
    if (!wsId || !sourceId) {
      notify('进流水线失败：未找到工作台或素材，请重试');
      return;
    }
    const threadId = await usePipeline(wsId).completeSource({
      sourceId: String(sourceId), title: String(topic.title ?? ''),
    });
    if (!threadId) {
      notify('进流水线失败，请重试（选题已在素材库）');
      await loadAll();
      return;
    }
    notify('已带料进流水线，选题段已点亮');
    await navigateTo(
      `/writing?mode=original&source=${encodeURIComponent(sourceId)}`
      + `&content=${encodeURIComponent(threadId)}&topic=${encodeURIComponent(topic.title ?? '')}`,
    );
  } catch (e: any) {
    notify(e?.message ?? '进流水线失败');
  } finally {
    busyTopic.value = '';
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
    notify(weekly.value.enabled ? '本周作战简报设置已保存' : '本周作战简报定时已关闭');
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
