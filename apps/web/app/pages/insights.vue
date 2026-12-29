<template>
  <div class="page-stack">
    <PageHeader title="热点分析" description="这一批热点与采集结果怎么样、先看哪，点图就能去选题页挑。结论在前，图表是证据。">
      <template #actions>
        <Button variant="outline" @click="navigateTo('/sources')">去选题页挑素材</Button>
        <Button variant="primary" :disabled="collecting" @click="collect">
          {{ collecting ? '采集中…' : '按规则采集一批' }}
        </Button>
      </template>
    </PageHeader>

    <!-- 范围条：只有时间 + 平台，不做设定面板 -->
    <div class="sticky top-0 z-20 -mx-1 flex flex-wrap items-center gap-2 bg-background/95 px-1 py-2 backdrop-blur">
      <div class="flex gap-1" role="group" aria-label="时间范围">
        <button v-for="d in DAY_OPTIONS" :key="d.value" type="button"
          class="rounded-full border px-3 py-1.5 text-[12.5px] transition-colors"
          :class="days === d.value ? 'border-foreground bg-foreground font-semibold text-background' : 'border-border bg-card text-muted-foreground hover:text-foreground'"
          @click="setDays(d.value)">{{ d.label }}</button>
      </div>
      <span class="text-[12px] text-muted-foreground">平台</span>
      <button type="button" class="rounded-full border px-3 py-1.5 text-[12.5px]"
        :class="!selectedPlatforms.length ? 'border-foreground bg-secondary font-semibold' : 'border-border bg-card text-muted-foreground'"
        @click="selectedPlatforms = []">全部</button>
      <button v-for="p in platformOptions" :key="p.key" type="button"
        class="rounded-full border px-3 py-1.5 text-[12.5px] transition-colors"
        :class="selectedPlatforms.includes(p.key) ? 'border-foreground bg-secondary font-semibold' : 'border-border bg-card text-muted-foreground hover:text-foreground'"
        @click="togglePlatform(p.key)">{{ p.label }}</button>
      <span v-if="data" class="ml-auto text-[11.5px] text-muted-foreground">
        快照 {{ fmtTime(data.range.generated_at) }} · 样本 {{ data.range.sample_total }} 条（已入库口径，非全网）
      </span>
    </div>

    <p v-if="collectStatus" class="rounded-lg border border-border bg-card px-3 py-2 text-[12.5px]" role="status">{{ collectStatus }}</p>
    <p v-if="error" class="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12.5px] text-destructive" role="alert">
      {{ error }} <button type="button" class="underline" @click="load">重试</button>
    </p>

    <div v-if="loading && !data" class="grid gap-3 md:grid-cols-3" aria-busy="true" aria-label="正在加载热点分析">
      <div v-for="i in 3" :key="i" class="h-32 animate-pulse rounded-xl bg-secondary/60" />
      <div class="h-24 animate-pulse rounded-xl bg-secondary/60 md:col-span-3" />
      <div v-for="i in 4" :key="`c${i}`" class="h-64 animate-pulse rounded-xl bg-secondary/60 md:col-span-1" />
    </div>

    <!-- 空态引导：没数据不硬凑结论 -->
    <Card v-else-if="data && !data.range.sample_total" class="grid gap-2 p-6">
      <h2 class="font-serif text-[18px] font-bold">还没采集过，或这个范围里没有素材</h2>
      <p class="text-[13px] leading-relaxed text-muted-foreground">
        先去选题页配关键词采一批，这里就会有结论：哪类题材值得挑、哪个关键词真产出、多少条能直接用。
      </p>
      <div class="flex gap-2">
        <Button variant="primary" :disabled="collecting" @click="collect">{{ collecting ? '采集中…' : '按规则采集一批' }}</Button>
        <Button variant="outline" @click="navigateTo('/sources')">去选题页配规则</Button>
      </div>
    </Card>

    <template v-else-if="data">
      <!-- 结论卡 -->
      <section v-if="data.conclusions.length" class="grid gap-3 md:grid-cols-3" aria-label="结论">
        <Card v-for="(c, i) in data.conclusions" :key="i" class="flex flex-col gap-2 p-4">
          <span class="font-mono text-[10px] uppercase tracking-[0.14em] text-accent">{{ conclusionLabel(c.kind) }}</span>
          <p class="flex-1 text-[13.5px] leading-relaxed">{{ c.text }}</p>
          <div class="flex items-end justify-between gap-2">
            <span class="grid"><strong class="font-serif text-[22px] leading-none">{{ c.evidence.value }}</strong>
              <small class="text-[11px] text-muted-foreground">{{ c.evidence.label }}</small></span>
            <Button size="sm" variant="outline" @click="drill(c.drill)">{{ c.drill_label }} →</Button>
          </div>
        </Card>
      </section>
      <Card v-else class="p-4 text-[13px] text-muted-foreground">样本还太少，先多采一批再下结论。下面图表只报事实。</Card>

      <!-- KPI 带 -->
      <section class="flex flex-wrap gap-x-6 gap-y-2 rounded-xl border border-border bg-card px-4 py-3 text-[12.5px]" aria-label="规模与新鲜度">
        <span>入库 <b>{{ data.kpis.total }}</b> 条</span>
        <span>覆盖 <b>{{ data.kpis.platform_count }}</b> 个平台</span>
        <span>最新发布 <b>{{ fmtTime(data.kpis.latest_published_at) }}</b></span>
        <span>最近采集 <b>{{ fmtTime(data.kpis.last_collected_at) }}</b></span>
        <span>低粉爆款 <b>{{ data.kpis.low_fans_count }}</b> 条</span>
        <span>可直接用 <b>{{ Math.round(data.kpis.full_ratio * 100) }}%</b></span>
        <span v-if="data.kpis.published_at_missing" class="text-muted-foreground">发布时间未知 {{ data.kpis.published_at_missing }} 条</span>
      </section>

      <!-- 变化区（七点 P0-7）：与选题抽屉同源双窗聚合，全量主题表 -->
      <TrendChangeSection :workspace-id="workspace?.id ?? ''" @drill="drill" />

      <!-- 图8 热词区：结论区下方独立小区，异步加载不挡首屏；按赛道整理的趋势词，非官方热榜 -->
      <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5" aria-label="赛道热词">
        <header class="flex flex-wrap items-start justify-between gap-2">
          <div class="grid gap-0.5"><h3 class="text-[13.5px] font-semibold">你的赛道最近在聊什么词？</h3>
            <p class="text-[11px] text-muted-foreground">{{ hotWordsData?.source_note ?? '按你的赛道整理的趋势词，不是平台官方热榜；热度值只在同平台内可比' }}<span v-if="hotWordsData"> · 取词 {{ fmtTime(hotWordsData.generated_at) }}</span></p></div>
          <button type="button" class="shrink-0 text-[11.5px] text-muted-foreground hover:text-foreground" :disabled="hotWordsLoading" @click="loadHotWords">{{ hotWordsLoading ? '取词中…' : '重新取词' }}</button>
        </header>
        <div v-if="hotWordsLoading && !hotWordsData" class="flex flex-wrap gap-1.5" aria-busy="true" aria-label="正在取热词">
          <span v-for="i in 10" :key="i" class="h-7 w-24 animate-pulse rounded-full bg-secondary/60" />
        </div>
        <template v-else-if="hotWordRows.length">
          <!-- 按平台手风琴：默认第一组展开、允许多开；失败平台占一行不可展开 -->
          <Accordion v-for="row in hotWordRows" :key="row.platform"
            :title="row.platform_label"
            :preview="row.words.length ? `${row.words.length} 词 · ${row.preview}` : '本轮未取到'"
            :meta="row.words.length ? [row.source_labels, row.fetched_at ? `通道时间 ${fmtTime(row.fetched_at)}` : ''].filter(Boolean).join(' · ') : ''"
            :disabled="!row.words.length"
            :open="hotWordOpen.includes(row.platform)"
            @update:open="toggleHotWordGroup(row.platform, $event)">
            <div class="flex flex-wrap gap-1.5">
              <button v-for="w in row.words" :key="`${w.platform}-${w.word}`" type="button"
                class="rounded-full border border-border bg-card px-3 py-1.5 text-[12.5px] transition-colors hover:border-foreground"
                @click="drill({ keyword: w.word, platforms: [w.platform] })">
                {{ w.word }}<span v-if="w.hot_value != null" class="ml-1 text-[11px] text-muted-foreground">{{ fmtStat(Math.round(w.hot_value)) }}</span>
              </button>
            </div>
          </Accordion>
          <p v-if="hotWordsData?.reason" class="text-[11.5px] text-muted-foreground">{{ hotWordsData.reason }}</p>
          <p v-if="hotWordsData?.hot_words?.length" class="text-[11px] text-muted-foreground">点词去选题页按这个词挑素材；词是趋势线索，不等于已入库作品。</p>
        </template>
        <div v-else class="grid gap-1 py-4 text-center text-[12px] text-muted-foreground">
          <p>{{ hotWordsData?.reason ?? '趋势词本轮未取到，作品分析不受影响，可稍后重新取词。' }}
            <button type="button" class="underline" @click="loadHotWords">重试</button></p>
        </div>
      </section>

      <div class="grid gap-3 lg:grid-cols-2">
        <!-- 图1 平台构成：排行行（名称+比例条+数值+副信息，整行下钻） -->
        <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5">
          <header class="flex items-start justify-between gap-2">
            <div class="grid gap-0.5"><h3 class="text-[13.5px] font-semibold">这一批主要来自哪个平台？</h3>
              <p class="text-[11px] text-muted-foreground">样本 {{ data.range.sample_total }} 条 · 按入库条数排行 · 点行去选题页看该平台</p></div>
            <button type="button" class="shrink-0 text-[11.5px] text-muted-foreground hover:text-foreground" @click="drill({})">去选题页 →</button>
          </header>
          <ul v-if="data.by_platform.length" class="grid gap-1">
            <li v-for="p in data.by_platform" :key="p.platform">
              <button type="button" class="grid w-full gap-1 rounded-lg px-2 py-2 text-left transition-colors hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40" @click="drill({ platforms: [p.platform] })">
                <span class="flex items-baseline justify-between gap-2 text-[12.5px]">
                  <span class="font-medium">{{ p.label }}</span>
                  <span class="shrink-0 tabular-nums text-muted-foreground">{{ p.count }} 条 · {{ Math.round(p.share * 100) }}%</span>
                </span>
                <span class="h-2 overflow-hidden rounded bg-secondary" aria-hidden="true">
                  <span class="block h-full rounded bg-primary/80" :style="{ width: `${Math.max(2, p.share * 100)}%` }" />
                </span>
                <span class="text-[11px] text-muted-foreground">
                  <template v-if="p.median != null">{{ p.native_label }}中位数 {{ fmtStat(Math.round(p.median)) }}（覆盖 {{ Math.round(p.metric_coverage * 100) }}%）</template>
                  <template v-else>{{ p.native_label }}未取得</template>
                  · 低粉爆款 {{ p.low_fans_count }} 条
                </span>
              </button>
            </li>
          </ul>
          <p v-else class="py-8 text-center text-[12px] text-muted-foreground">这个范围没有素材</p>
          <p v-if="platformConclusion" class="border-t border-border/60 px-2 pt-2 text-[12px] font-medium">{{ platformConclusion }}</p>
        </section>

        <!-- 图2 关键词成效：排行行，默认前 8 + 展开；零产出词不被折叠藏掉 -->
        <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5">
          <header class="grid gap-0.5"><h3 class="text-[13.5px] font-semibold">哪个关键词真产出、哪个白配？</h3>
            <p class="text-[11px] text-muted-foreground">按入库条数排行；一条素材命中多个词会重复计数；零产出词也列出来。点行去选题页</p></header>
          <ul v-if="data.by_keyword.length" class="grid gap-1">
            <li v-for="k in visibleKeywords" :key="k.keyword">
              <button type="button" class="grid w-full gap-1 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40" :class="k.count ? '' : 'text-muted-foreground'" @click="drill({ keyword: k.keyword })">
                <span class="flex items-baseline justify-between gap-2 text-[12.5px]">
                  <span class="min-w-0 truncate font-medium">「{{ k.keyword }}」<span v-if="!k.count" class="font-normal"> · 未采到</span></span>
                  <span class="shrink-0 tabular-nums text-muted-foreground">{{ k.count }} 条</span>
                </span>
                <span class="h-1.5 overflow-hidden rounded bg-secondary" aria-hidden="true">
                  <span class="block h-full rounded" :class="k.count ? 'bg-primary/80' : 'bg-transparent'" :style="{ width: keywordBarWidth(k.count) }" />
                </span>
                <span v-if="k.count" class="text-[11px] text-muted-foreground">
                  <template v-if="k.median_native != null">{{ k.native_label }}中位数 {{ fmtStat(Math.round(k.median_native)) }} · </template>低粉爆款 {{ k.low_fans_count }} 条
                </span>
              </button>
            </li>
          </ul>
          <p v-else class="py-8 text-center text-[12px] text-muted-foreground">还没配采集关键词，去选题页采集规则里填。</p>
          <p v-if="hiddenZeroKeywords.length" class="px-2 text-[11.5px] text-muted-foreground">未采到：{{ hiddenZeroKeywords.map((k: any) => k.keyword).join('、') }}</p>
          <button v-if="data.by_keyword.length > 8" type="button" class="justify-self-start px-2 text-[11.5px] text-muted-foreground hover:text-foreground" :aria-expanded="keywordExpanded" @click="keywordExpanded = !keywordExpanded">
            {{ keywordExpanded ? '收起' : `展开全部 ${data.by_keyword.length} 个词` }}
          </button>
        </section>

        <!-- 图3 热度分布分位带 -->
        <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5">
          <header class="grid gap-0.5"><h3 class="text-[13.5px] font-semibold">热度是普遍高，还是靠一两条撑？</h3>
            <p class="text-[11px] text-muted-foreground">分平台原生指标，不跨平台混算；缺失不进分位。样本 &lt;10 只报中位数与最高</p></header>
          <div class="grid gap-3">
            <div v-for="p in data.by_platform" :key="p.platform" class="grid gap-1">
              <div class="flex flex-wrap justify-between gap-2 text-[12px]">
                <button type="button" class="font-medium hover:underline" @click="drill({ platforms: [p.platform], sort: 'heat' })">{{ p.label }} · {{ p.native_label }}</button>
                <span class="text-muted-foreground">中位数 {{ fmtStat(p.median == null ? null : Math.round(p.median)) }} · 最高 {{ fmtStat(p.max) }} · 覆盖 {{ Math.round(p.metric_coverage * 100) }}%（{{ p.metric_sample }}/{{ p.count }}）</span>
              </div>
              <div v-if="p.p75 != null && p.max" class="relative h-3 rounded bg-secondary" :aria-label="`${p.label}热度分位带`">
                <div class="absolute inset-y-0 rounded bg-primary/25" :style="{ left: pct(p.p25, p.max), width: widthPct(p.p25, p.p90, p.max) }" />
                <div class="absolute inset-y-0 w-0.5 bg-primary" :style="{ left: pct(p.median, p.max) }" />
              </div>
              <p v-else class="text-[11px] text-muted-foreground">{{ p.metric_sample ? '样本少，不画分位带' : '该指标未取得，无法判断热度' }}</p>
              <p v-if="p.p75 != null" class="text-[10.5px] text-muted-foreground">P25 {{ fmtStat(Math.round(p.p25 ?? 0)) }} · P75 {{ fmtStat(Math.round(p.p75)) }} · P90 {{ fmtStat(Math.round(p.p90 ?? 0)) }}（带宽按最高值缩放）</p>
            </div>
          </div>
        </section>

        <!-- 图4 发布时间 -->
        <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5">
          <header class="grid gap-0.5"><h3 class="text-[13.5px] font-semibold">这批内容什么时候发的、还新不新？</h3>
            <p class="text-[11px] text-muted-foreground">按原作发布时间分桶（不是采集时间）<span v-if="data.kpis.published_at_missing"> · 时间未知 {{ data.kpis.published_at_missing }} 条未进图</span></p></header>
          <VChart :spec="publishSpec" :height="200" aria-label="发布时间分布" empty-text="没有带发布时间的素材" />
        </section>
      </div>

      <!-- 图5 低粉散点 -->
      <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5">
        <header class="flex flex-wrap items-start justify-between gap-2">
          <div class="grid gap-0.5"><h3 class="text-[13.5px] font-semibold">小账号的爆款在哪？</h3>
            <p class="text-[11px] text-muted-foreground">粉丝 vs 点赞（对数轴）· 已画 {{ data.low_fans_points.length }}/{{ data.low_fans_points_total }} 条 · {{ data.kpis.fans_missing }} 条因缺粉丝数据未画 · 门槛粉丝 ≤{{ fmtStat(data.rules_snapshot.low_fans_max) }}、点赞 ≥{{ fmtStat(data.rules_snapshot.low_fans_min_likes) }}、赞粉比 ≥1</p></div>
          <Button size="sm" variant="outline" @click="drill({ kinds: ['低粉爆款'], sort: 'ratio' })">去挑低粉爆款 →</Button>
        </header>
        <VChart :spec="scatterSpec" :height="260" aria-label="粉丝点赞散点" empty-text="没有同时带粉丝和点赞数据的素材" @chart-click="onScatterClick" />
      </section>

      <div class="grid gap-3 lg:grid-cols-2">
        <!-- 图6 完整度 -->
        <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5">
          <header class="grid gap-0.5"><h3 class="text-[13.5px] font-semibold">多少条能直接用、缺什么？</h3>
            <p class="text-[11px] text-muted-foreground">完整=正文/图集/视频齐全；部分素材只有标题和摘要，缺正文/图集时可在卡片上补采</p></header>
          <div class="flex h-5 overflow-hidden rounded" role="img" :aria-label="`完整 ${data.completeness.by_level.full} 条，摘要 ${data.completeness.by_level.summary} 条，只有线索 ${data.completeness.by_level.stub} 条`">
            <div class="bg-primary" :style="{ width: levelPct('full') }" />
            <div class="bg-primary/40" :style="{ width: levelPct('summary') }" />
            <div class="bg-secondary" :style="{ width: levelPct('stub') }" />
          </div>
          <p class="text-[11.5px] text-muted-foreground">完整 {{ data.completeness.by_level.full }} · 摘要级 {{ data.completeness.by_level.summary }} · 只有线索 {{ data.completeness.by_level.stub }}</p>
          <ul class="grid gap-1 text-[12px]">
            <li v-for="m in data.completeness.missing_rank" :key="m.field" class="flex justify-between">
              <span>缺{{ missingLabel(m.field) }}</span><span class="text-muted-foreground">{{ m.count }} 条</span>
            </li>
          </ul>
          <ul class="grid gap-1 border-t border-border pt-2 text-[11.5px] text-muted-foreground">
            <li v-for="p in data.completeness.by_platform" :key="p.platform" class="flex justify-between gap-2">
              <button type="button" class="hover:underline" @click="drill({ platforms: [p.platform] })">{{ p.label }}</button>
              <span>完整 {{ p.full }}/{{ p.total }} · 线索 {{ p.stub }}</span>
            </li>
          </ul>
        </section>

        <!-- 图9 形态构成：热点线索单列，不与作品混算 -->
        <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5">
          <header class="grid gap-0.5"><h3 class="text-[13.5px] font-semibold">这批素材是什么形态？</h3>
            <p class="text-[11px] text-muted-foreground">样本 {{ data.range.sample_total }} 条 · 热点线索单列、不计入作品形态占比 · 点扇区或行去选题页</p></header>
          <div class="flex flex-wrap items-center gap-3">
            <div class="relative h-[148px] w-[148px] shrink-0">
              <VChart :spec="formSpec" :height="148" aria-label="形态构成环形图" empty-text="这个范围没有素材" @chart-click="onFormClick" />
              <div class="pointer-events-none absolute inset-0 grid place-content-center text-center">
                <strong class="text-[13px] font-semibold leading-none">{{ data.range.sample_total }} 条</strong>
                <span class="mt-1 text-[8.5px] leading-none text-muted-foreground">样本</span>
              </div>
            </div>
            <ul class="grid min-w-0 flex-1 gap-1">
              <li v-for="(f, i) in data.by_form" :key="f.form">
                <button type="button" class="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-selected" @click="drill({ forms: f.drill?.forms })">
                  <span class="h-2.5 w-2.5 shrink-0 rounded-sm" :style="{ background: formColor(i) }" />
                  <span class="min-w-0 flex-1 truncate text-[12px]">{{ f.label }}<span v-if="f.is_hotspot" class="text-muted-foreground">（线索，非作品）</span></span>
                  <span class="shrink-0 text-[11.5px] tabular-nums text-muted-foreground">{{ f.count }} 条 · {{ f.share_of_works == null ? '单列' : `作品内 ${Math.round(f.share_of_works * 100)}%` }}</span>
                </button>
              </li>
              <li v-if="!data.by_form?.some((f: any) => f.is_hotspot)" class="px-1.5 text-[11px] text-muted-foreground">热点线索 0 条（本样本没有纯线索形态，不画假扇区）</li>
            </ul>
          </div>
        </section>
      </div>

      <!-- 图7 近 N 批采集趋势/漏斗：读后端 collect_runs 落库 -->
      <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5">
        <header class="grid gap-0.5"><h3 class="text-[13.5px] font-semibold">最近几批采集都采了什么、过滤掉了什么？</h3>
          <p class="text-[11px] text-muted-foreground">近 {{ collectRuns.length }} 批（后端批次记录，时间=批次完成时间）；当前门槛：抖音点赞 ≥{{ data.rules_snapshot.platform_min_likes.douyin ?? '—' }}、小红书 ≥{{ data.rules_snapshot.platform_min_likes.xiaohongshu ?? '—' }}、公众号阅读 ≥{{ data.rules_snapshot.platform_min_reads.wechat ?? '—' }}</p></header>
        <template v-if="collectRuns.length">
          <VChart :spec="runsSpec" :height="190" aria-label="近几批采集新增更新过滤堆叠图" />
          <ul class="grid gap-1 text-[11.5px] text-muted-foreground">
            <li v-for="run in collectRuns" :key="run.id" class="flex flex-wrap justify-between gap-2 border-t border-border/60 pt-1">
              <span>{{ fmtTime(run.finished_at) }} · {{ runModeLabel(run.mode) }}<span v-if="run.degraded" class="text-destructive"> · 部分通道未取到</span></span>
              <span>返回 {{ run.fetched }} · 新增 {{ run.added }} · 更新 {{ run.updated }} · 过滤 {{ run.filtered_total }}</span>
            </li>
          </ul>
          <p class="pt-1 text-[12px] font-medium">最新一批漏斗（{{ fmtTime(latestRun.finished_at) }}）</p>
          <ul class="grid gap-1.5 text-[12.5px]">
            <li v-for="row in batchRows" :key="row.label" class="grid grid-cols-[110px_1fr_52px] items-center gap-2">
              <span>{{ row.label }}</span>
              <span class="h-2.5 rounded bg-secondary"><span class="block h-full rounded bg-primary/70" :style="{ width: batchPct(row.value) }" /></span>
              <span class="text-right tabular-nums">{{ row.value }}</span>
            </li>
          </ul>
          <p v-if="latestRun.channel_summary?.reason" class="text-[11.5px] text-muted-foreground">{{ latestRun.channel_summary.reason }}</p>
        </template>
        <template v-else-if="lastBatch">
          <p class="text-[11.5px] text-muted-foreground">后端暂无批次记录（旧版本采集），以下为本机留存的最近一批：{{ fmtTime(lastBatch.at) }} · 通道返回 {{ lastBatch.fetched ?? 0 }} 条</p>
          <ul class="grid gap-1.5 text-[12.5px]">
            <li v-for="row in batchRows" :key="row.label" class="grid grid-cols-[110px_1fr_52px] items-center gap-2">
              <span>{{ row.label }}</span>
              <span class="h-2.5 rounded bg-secondary"><span class="block h-full rounded bg-primary/70" :style="{ width: batchPct(row.value) }" /></span>
              <span class="text-right tabular-nums">{{ row.value }}</span>
            </li>
          </ul>
        </template>
        <p v-else class="py-6 text-center text-[12px] text-muted-foreground">还没有采集批次记录，点上方「按规则采集一批」后这里显示近几批趋势与过滤明细。</p>
      </section>

      <!-- P2 快照趋势：自己池子每日真实计数，有几天画几天，样本不足明示不合成 -->
      <SnapshotTrendSection :snap="snapshots" :loading="snapshotsLoading" />

      <!-- 图10 赛道升温：赛道三图唯一渲染处（§5），01 发现页只找人；下钻带赛道参数 -->
      <section id="sector-heating" class="grid scroll-mt-28 content-start gap-2" aria-label="赛道升温">
        <header class="flex flex-wrap items-start justify-between gap-2">
          <div class="grid gap-0.5"><h3 class="text-[13.5px] font-semibold">哪个赛道在升温？</h3>
            <p class="text-[11px] text-muted-foreground"><span v-if="summary">数据截至 {{ fmtTime(summary.as_of) }} · 近 {{ summary.window_days }} 天窗口 · {{ summary.method }}</span><span v-else>当前仅抖音样本</span></p></div>
          <button type="button" class="shrink-0 text-[11.5px] text-muted-foreground hover:text-foreground" @click="navigateTo({ path: '/sources', query: { tab: 'accounts', view: '01' } })">去发现对标博主 →</button>
        </header>
        <button v-if="candidates.length" type="button" class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/[0.04] px-3.5 py-2.5 text-left transition-colors hover:border-primary/60" @click="navigateTo({ path: '/sources', query: { tab: 'accounts', view: '01' } })">
          <span class="text-[12.5px]">发现 <b>{{ candidates.length }}</b> 位值得对标的作者<span class="text-muted-foreground">（从已采集选题作者聚合，理由带门槛；名单在对标页确认加入）</span></span>
          <span class="shrink-0 text-[11.5px] font-medium text-primary">去确认 →</span>
        </button>
        <div v-if="summaryLoading && !summary" class="grid gap-3 lg:grid-cols-2" aria-busy="true" aria-label="正在加载赛道升温">
          <div v-for="i in 2" :key="i" class="h-56 animate-pulse rounded-xl bg-secondary/60" />
        </div>
        <SectorCharts v-else-if="summary?.groups?.length" :groups="summary.groups" :best-group="summary.best_group" @drill="onSectorDrill" />
        <Card v-else class="flex flex-wrap items-center justify-between gap-2 p-4">
          <p class="text-[12.5px] text-muted-foreground">{{ summaryError ? `赛道升温暂未取到：${summaryError}` : '赛道样本还不够，先多采一批；对标页保留博主列表与黑马雷达。' }}</p>
          <Button size="sm" variant="outline" @click="navigateTo({ path: '/sources', query: { tab: 'accounts', view: '01' } })">去对标页 →</Button>
        </Card>
      </section>

      <!-- Top 素材：横向滚动轨道 + 横版卡；各平台第 1 名在前轮转，名次是组内名次非跨平台排名 -->
      <section class="grid gap-2" aria-label="先挑这几条">
        <header class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-[13.5px] font-semibold">先挑这几条</h3>
          <span class="flex items-center gap-1">
            <span class="text-[11px] text-muted-foreground">分平台按原生指标各取前列，不跨平台混排</span>
            <template v-if="topRailOverflow">
              <IconButton aria-label="向左滑动" title="向左滑动" :disabled="!topRailCanPrev" @click="scrollTopRail(-1)"><ChevronLeft /></IconButton>
              <IconButton aria-label="向右滑动" title="向右滑动" :disabled="!topRailCanNext" @click="scrollTopRail(1)"><ChevronRight /></IconButton>
            </template>
          </span>
        </header>
        <div v-if="topRailItems.length" ref="topRailRef"
          class="flex snap-x gap-2.5 overflow-x-auto scroll-smooth pb-1 scrollbar-none"
          data-top-rail
          :class="topRailCanNext ? '[mask-image:linear-gradient(to_right,black_calc(100%-40px),transparent)]' : ''"
          @scroll="syncTopRail">
          <div v-for="(item, idx) in topRailItems" :key="item.id" class="w-[85%] shrink-0 snap-start sm:w-[calc((100%-0.625rem)/2)] xl:w-[calc((100%-1.25rem)/3)]">
            <!-- 整卡点击弹详情（MediaPreview）；写稿走显式按钮，不占卡片点击 -->
            <ContentCard :item="item" layout="horizontal" class="h-full" @open="openTopPreview(idx)">
              <template #badges>
                <span class="truncate rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium leading-[14px] text-foreground/80">{{ item.rail_label }}</span>
              </template>
              <template #actions>
                <Button size="sm" variant="ghost" class="h-6 px-2 text-[11.5px]" @click.stop="navigateTo(`/writing?source=${item.id}`)">写这条</Button>
              </template>
            </ContentCard>
          </div>
        </div>
        <p v-else class="rounded-xl border border-border bg-card px-4 py-8 text-center text-[12px] text-muted-foreground">这个范围还没有可挑的素材，先采一批。</p>
      </section>
    </template>

    <!-- 先挑这几条详情：与选题页同一套 MediaPreview，整轨可上下切换 -->
    <MediaPreview
      v-model:open="topPreviewOpen"
      v-model:index="topPreviewIndex"
      :items="topPreviewItems"
      :workspace-id="workspace?.id"
    />
  </div>
</template>

<script setup lang="ts">
import { ChevronLeft, ChevronRight } from 'lucide-vue-next';
import ContentCard from '~/components/platform-content/ContentCard.vue';
import TrendChangeSection from '~/components/sources/TrendChangeSection.vue';
import Accordion from '~/components/ui/Accordion.vue';
import IconButton from '~/components/ui/IconButton.vue';
import SectorCharts from '~/components/sources/SectorCharts.vue';
import SnapshotTrendSection from '~/components/sources/SnapshotTrendSection.vue';
import { useBenchmark } from '~/composables/useBenchmark';
import { fmtStat } from '~/components/platform-content/types';
import { SOURCE_PLATFORMS } from '~/composables/useSourcesFilter';
import { chartAxes, chartColors, chartLegend, chartTooltip, seriesColors } from '~/utils/chart-theme';

const api = useApi();
const workspace = useWorkspace();
const route = useRoute();

const DAY_OPTIONS = [
  { value: 1, label: '近 24 小时' },
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
];
const days = ref([1, 7, 30].includes(Number(route.query.days)) ? Number(route.query.days) : 7);
const selectedPlatforms = ref<string[]>(String(route.query.platforms ?? '').split(',').filter(Boolean));
const platformOptions = SOURCE_PLATFORMS.filter((p) => p.key !== 'saved');
const data = ref<any>(null);
const loading = ref(true);
const error = ref('');
const collecting = ref(false);
const collectStatus = ref('');
const lastBatch = ref<any>(null);
const hotWordsData = ref<any>(null);
const hotWordsLoading = ref(false);
const hotWordOpen = ref<string[]>([]);
const keywordExpanded = ref(false);
const topRailRef = ref<HTMLElement | null>(null);
const topRailOverflow = ref(false);
const topRailCanPrev = ref(false);
const topRailCanNext = ref(false);
const { summary, summaryLoading, summaryError, loadSummary, candidates, loadCandidates, snapshots, snapshotsLoading, loadSnapshots } = useBenchmark();

const conclusionLabel = (kind: string) => ({ opportunity: '机会', keyword: '关键词成效', health: '数据健康' }[kind] ?? '结论');
const missingLabel = (f: string) => ({ body: '正文', cover: '封面', images: '图片数组', video: '视频直链', author_avatar: '作者头像', form_probe: '形态待探' }[f] ?? f);
const fmtTime = (v: any) => {
  if (!v) return '—';
  const t = new Date(v);
  if (Number.isNaN(t.getTime())) return '—';
  const diff = Date.now() - t.getTime();
  if (diff < 36e5) return `${Math.max(1, Math.round(diff / 6e4))} 分钟前`;
  if (diff < 864e5) return `${Math.round(diff / 36e5)} 小时前`;
  return `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};
const pct = (v: any, max: number) => `${Math.min(100, Math.max(0, ((Number(v) || 0) / max) * 100))}%`;
const widthPct = (a: any, b: any, max: number) => `${Math.max(1, ((Number(b) || 0) - (Number(a) || 0)) / max * 100)}%`;
const levelPct = (level: string) => {
  const total = data.value?.range.sample_total || 1;
  return `${((data.value?.completeness.by_level[level] ?? 0) / total) * 100}%`;
};

const resolveWs = async () => {
  if (workspace.value?.id) return workspace.value.id;
  try { await loadSession(); } catch { /* 未登录 */ }
  return workspace.value?.id ?? (await ensureWorkspace())?.id ?? '';
};

const load = async () => {
  const id = await resolveWs();
  if (!id) { loading.value = false; error.value = '未找到工作台，请刷新重试'; return; }
  loading.value = true;
  error.value = '';
  keywordExpanded.value = false;
  try {
    const qs = new URLSearchParams({ days: String(days.value) });
    if (selectedPlatforms.value.length) qs.set('platforms', selectedPlatforms.value.join(','));
    data.value = await api.get(`/workspaces/${id}/sources/analysis?${qs}`);
  } catch (e: any) {
    error.value = `加载失败：${e?.message ?? '未知错误'}`;
  } finally {
    loading.value = false;
  }
};
const setDays = (d: number) => { days.value = d; void load(); };
const togglePlatform = (key: string) => {
  selectedPlatforms.value = selectedPlatforms.value.includes(key)
    ? selectedPlatforms.value.filter((p) => p !== key)
    : [...selectedPlatforms.value, key];
  void load();
  void loadHotWords();
};

/** 热词单独接口异步取：慢通道不挡 analysis 首屏，失败只降级本区 */
const loadHotWords = async () => {
  if (hotWordsLoading.value) return;
  const id = await resolveWs();
  if (!id) return;
  hotWordsLoading.value = true;
  try {
    const qs = new URLSearchParams();
    if (selectedPlatforms.value.length) qs.set('platforms', selectedPlatforms.value.join(','));
    hotWordsData.value = await api.get(`/workspaces/${id}/sources/analysis/hot-words?${qs}`);
  } catch {
    // 错误原文不上屏（可能带上游字样），只给自有话术
    hotWordsData.value = { hot_words: [], degraded: true, reason: '趋势词本轮未取到，作品分析不受影响，可稍后重新取词。', generated_at: new Date().toISOString() };
  } finally {
    // 重新取词后展开态重置：默认第一组（有词的）展开，不持久化
    const first = hotWordRows.value.find((r: any) => r.words.length);
    hotWordOpen.value = first ? [first.platform] : [];
    hotWordsLoading.value = false;
  }
};
/** 热词手风琴行：per_platform 为序合并词组，失败/无词平台也占一行（不可展开），不整组消失 */
const hotWordRows = computed<any[]>(() => {
  const wordsByPlatform = new Map<string, any[]>();
  for (const w of hotWordsData.value?.hot_words ?? []) {
    if (!wordsByPlatform.has(w.platform)) wordsByPlatform.set(w.platform, []);
    wordsByPlatform.get(w.platform)!.push(w);
  }
  const rows: any[] = [];
  const seen = new Set<string>();
  const pushRow = (platform: string, platformLabel: string, fetchedAt: any) => {
    if (seen.has(platform)) return;
    seen.add(platform);
    const words = wordsByPlatform.get(platform) ?? [];
    const preview = [...words]
      .sort((a, b) => (b.hot_value ?? -1) - (a.hot_value ?? -1))
      .slice(0, 3).map((w) => w.word).join('、');
    rows.push({
      platform, platform_label: platformLabel, fetched_at: fetchedAt ?? words[0]?.fetched_at ?? null, words,
      preview: preview ? `${preview}${words.length > 3 ? '…' : ''}` : '',
      source_labels: [...new Set(words.map((w) => w.source_label).filter(Boolean))].join(' / '),
    });
  };
  for (const p of hotWordsData.value?.per_platform ?? []) pushRow(p.platform, p.platform_label, p.fetched_at);
  for (const [platform, words] of wordsByPlatform) pushRow(platform, words[0]?.platform_label ?? platform, null);
  return rows;
});
const toggleHotWordGroup = (platform: string, open: boolean) => {
  hotWordOpen.value = open
    ? [...new Set([...hotWordOpen.value, platform])]
    : hotWordOpen.value.filter((p) => p !== platform);
};
const onSectorDrill = (group: string, sub: string) => navigateTo({ path: '/sources', query: { tab: 'accounts', view: '01', sector: group, ...(sub ? { sub } : {}) } });

/** 图1 左卡结论脚注：与排行行同源（by_platform 已按条数降序） */
const platformConclusion = computed(() => {
  const top = data.value?.by_platform?.[0];
  if (!top) return '';
  return `${top.label}占 ${Math.round(top.share * 100)}%，是这一批的主力平台`;
});
/** 图2 默认前 8 行；被折叠的零产出词常驻一行明示，不藏「白配」证据 */
const visibleKeywords = computed<any[]>(() => {
  const list = data.value?.by_keyword ?? [];
  return keywordExpanded.value ? list : list.slice(0, 8);
});
const hiddenZeroKeywords = computed<any[]>(() =>
  keywordExpanded.value ? [] : (data.value?.by_keyword ?? []).slice(8).filter((k: any) => !k.count));
const keywordBarWidth = (count: number) => {
  const max = Math.max(1, ...(data.value?.by_keyword ?? []).map((k: any) => k.count));
  return count ? `${Math.max(2, (count / max) * 100)}%` : '0%';
};

/** 先挑轨道：各平台第 1 名在前、第 2 名次之轮转；名次徽标是组内名次，不是跨平台排名 */
const topRailItems = computed<any[]>(() => {
  const groups = new Map<string, any[]>();
  for (const item of data.value?.top_items ?? []) {
    if (!groups.has(item.platform)) groups.set(item.platform, []);
    groups.get(item.platform)!.push(item);
  }
  const lists = [...groups.values()];
  const out: any[] = [];
  for (let rank = 0; lists.some((l) => l[rank]); rank++) {
    for (const list of lists) {
      const item = list[rank];
      if (item) out.push({ ...item, rail_label: `${item.platform_label ?? item.platform}第 ${rank + 1}` });
    }
  }
  return out;
});
/** 先挑卡片点击弹详情：top_items 是 sources 行，打标走 source 详情解析 */
const topPreviewOpen = ref(false);
const topPreviewIndex = ref(0);
const topPreviewItems = ref<any[]>([]);
const openTopPreview = (idx: number) => {
  topPreviewItems.value = topRailItems.value.map((it) => ({ ...it, __preview_kind: 'source' }));
  topPreviewIndex.value = Math.min(Math.max(idx, 0), Math.max(topPreviewItems.value.length - 1, 0));
  topPreviewOpen.value = true;
};
const syncTopRail = () => {
  const el = topRailRef.value;
  if (!el) { topRailOverflow.value = false; topRailCanPrev.value = false; topRailCanNext.value = false; return; }
  topRailOverflow.value = el.scrollWidth > el.clientWidth + 4;
  topRailCanPrev.value = el.scrollLeft > 4;
  topRailCanNext.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
};
const scrollTopRail = (dir: number) => {
  const el = topRailRef.value;
  if (!el) return;
  // 一次翻一整排：宽屏 3 张、中屏 2 张，与响应式卡宽一致
  el.scrollBy({ left: dir * el.clientWidth, behavior: 'smooth' });
};
watch(topRailItems, async () => { await nextTick(); syncTopRail(); });

/** 下钻协议：筛选参数经 URL query 交给选题页（platforms/keyword/kinds/forms/days/sort）；无平台不传 platforms，不让选题页归一出「其他」 */
const drill = (d: any = {}) => {
  const query: Record<string, string> = {};
  const platforms = (d.platforms?.length ? d.platforms : selectedPlatforms.value)?.filter(Boolean);
  if (platforms?.length) query.platforms = platforms.join(',');
  if (d.keyword) query.keyword = d.keyword;
  if (d.kinds?.length) query.kinds = d.kinds.join(',');
  if (d.forms?.length) query.forms = d.forms.join(',');
  query.days = d.days ?? (days.value === 1 ? '近 24 小时' : `近 ${days.value} 天`);
  if (d.sort) query.sort = d.sort;
  navigateTo({ path: '/sources', query });
};
const datumOf = (params: any) => params?.datum?.datum ?? params?.datum ?? {};
const onScatterClick = (params: any) => { const id = datumOf(params).id; if (id) navigateTo(`/writing?source=${id}`); };

const collect = async () => {
  const id = await resolveWs();
  if (!id) { notify('采集失败：未找到工作台'); return; }
  collecting.value = true;
  collectStatus.value = '按规则采集中，正在调用采集通道…';
  try {
    const res = await api.post(`/workspaces/${id}/sources/collect`, { mode: 'rules' });
    const jobId = res?.job_id;
    if (!jobId) throw new Error('采集任务创建失败');
    let job: any = null;
    for (let i = 0; i < 90; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      job = await api.get(`/workspaces/${id}/jobs/${jobId}`);
      if (['success', 'failed', 'cancelled'].includes(job?.status)) break;
      collectStatus.value = `采集中…（${job?.stageLabel || job?.status || '进行中'}）`;
    }
    if (job?.status !== 'success') throw new Error(job?.error || '采集任务未完成，稍后刷新查看');
    const r = job.result ?? {};
    lastBatch.value = { ...r, at: new Date().toISOString() };
    try { localStorage.setItem('metadream:last-collect-batch', JSON.stringify(lastBatch.value)); } catch { /* noop */ }
    collectStatus.value = r.degraded || !(Number(r.added ?? 0) + Number(r.updated ?? 0))
      ? (r.reason || '本次采集没有新数据（采集免费，未扣积分）。')
      : `采集完成：新增 ${r.added ?? 0} 条、更新 ${r.updated ?? 0} 条。`;
    await load();
  } catch (e: any) {
    collectStatus.value = `采集失败：${e?.message ?? '未知错误'}`;
    notify(e?.message ?? '采集失败');
  } finally {
    collecting.value = false;
  }
};

const collectRuns = computed<any[]>(() => data.value?.collect_runs ?? []);
const latestRun = computed<any>(() => collectRuns.value[0] ?? null);
const runModeLabel = (mode: string) => ({ rules: '按规则采集', hot: '热点采集', keyword: '关键词采集' }[mode] ?? mode);
const batchRows = computed(() => {
  const r = latestRun.value ?? lastBatch.value ?? {};
  return [
    { label: '通道返回', value: Number(r.fetched ?? 0) },
    { label: '排除词过滤', value: Number(r.filtered_exclude ?? 0) },
    { label: '点赞门槛过滤', value: Number(r.filtered_min_likes ?? 0) },
    { label: '阅读门槛过滤', value: Number(r.filtered_min_reads ?? 0) },
    { label: '超期过滤', value: Number(r.filtered_days ?? 0) },
    { label: '失效/违规过滤', value: Number(r.filtered_unavailable ?? 0) },
    { label: '新增入库', value: Number(r.added ?? 0) },
    { label: '更新已有', value: Number(r.updated ?? 0) },
  ];
});
const batchPct = (v: number) => `${Math.min(100, (v / Math.max(1, Number((latestRun.value ?? lastBatch.value)?.fetched ?? 0))) * 100)}%`;
const formColor = (i: number) => seriesColors()[i % seriesColors().length];
const onFormClick = (params: any) => {
  const form = datumOf(params).form;
  const row = (data.value?.by_form ?? []).find((f: any) => f.form === form);
  if (row) drill({ forms: row.drill?.forms });
};

const publishSpec = computed<Record<string, any> | null>(() => {
  const buckets = data.value?.publish_buckets ?? [];
  if (!buckets.some((b: any) => b.total)) return null;
  const platforms: string[] = [...new Set(buckets.flatMap((b: any) => Object.keys(b.by_platform)))];
  const labelOf = (p: string) => data.value.by_platform.find((x: any) => x.platform === p)?.label ?? p;
  const values = buckets.flatMap((b: any) => platforms.map((p) => ({
    bucket: b.bucket, platform: p, name: labelOf(p), value: b.by_platform[p] ?? 0,
  }))).filter((v: any) => v.value > 0);
  return {
    type: 'bar', stack: true, background: 'transparent',
    data: [{ id: 'publish', values }], xField: 'bucket', yField: 'value', seriesField: 'name',
    axes: chartAxes(), legends: chartLegend(platforms.length > 1),
    tooltip: { ...chartTooltip, content: [{ key: '平台', value: 'name' }, { key: '条数', value: 'value' }] },
  };
});

const scatterSpec = computed<Record<string, any> | null>(() => {
  const points = data.value?.low_fans_points ?? [];
  if (!points.length) return null;
  const values = points.map((p: any) => ({
    ...p, fansText: `${fmtStat(p.fans)} 粉`, likesText: `${fmtStat(p.likes)} 赞`,
  }));
  return {
    type: 'scatter', background: 'transparent',
    data: [{ id: 'points', values }], xField: 'fans', yField: 'likes', seriesField: 'label',
    point: { style: { size: 7, opacity: (d: any) => (d.low_fans ? 0.95 : 0.45) } },
    axes: [
      { orient: 'bottom', type: 'log', label: { style: { fontSize: 10, fill: chartColors.axisText() }, formatMethod: (v: any) => fmtStat(Number(v)) }, grid: { visible: true, style: { stroke: chartColors.grid(), lineWidth: 1 } }, domainLine: { visible: false }, tick: { visible: false }, title: { visible: true, text: '粉丝', style: { fontSize: 11, fill: chartColors.axisText() } } },
      { orient: 'left', type: 'log', label: { style: { fontSize: 10, fill: chartColors.axisText() }, formatMethod: (v: any) => fmtStat(Number(v)) }, grid: { visible: true, style: { stroke: chartColors.grid(), lineWidth: 1 } }, domainLine: { visible: false }, tick: { visible: false }, title: { visible: true, text: '点赞', style: { fontSize: 11, fill: chartColors.axisText() } } },
    ],
    legends: chartLegend(true),
    tooltip: { ...chartTooltip, content: [{ key: '标题', value: 'title' }, { key: '粉丝', value: 'fansText' }, { key: '点赞', value: 'likesText' }] },
  };
});

const formSpec = computed<Record<string, any> | null>(() => {
  const list = data.value?.by_form ?? [];
  if (!list.length) return null;
  const values = list.map((f: any) => ({
    ...f, value: f.count, countText: `${f.count} 条`,
    shareText: f.share_of_works == null ? '线索单列' : `作品内 ${Math.round(f.share_of_works * 100)}%`,
  }));
  return {
    type: 'pie', background: 'transparent',
    data: [{ id: 'forms', values }], categoryField: 'form', valueField: 'value',
    outerRadius: 0.94, innerRadius: 0.62, padAngle: 0.02,
    color: { type: 'ordinal', domain: values.map((v: any) => v.form), range: values.map((_: any, i: number) => formColor(i)) },
    label: { visible: false }, legends: chartLegend(false),
    tooltip: { ...chartTooltip, content: [{ key: '形态', value: 'label' }, { key: '条数', value: 'countText' }, { key: '占比', value: 'shareText' }] },
  };
});

const runsSpec = computed<Record<string, any> | null>(() => {
  const runs = [...collectRuns.value].reverse();
  if (!runs.length) return null;
  const values = runs.flatMap((run: any) => [
    { batch: fmtTime(run.finished_at), name: '新增', value: run.added },
    { batch: fmtTime(run.finished_at), name: '更新', value: run.updated },
    { batch: fmtTime(run.finished_at), name: '过滤', value: run.filtered_total },
  ]);
  return {
    type: 'bar', stack: true, background: 'transparent',
    data: [{ id: 'runs', values }], xField: 'batch', yField: 'value', seriesField: 'name',
    color: { type: 'ordinal', domain: ['新增', '更新', '过滤'], range: [seriesColors()[0], seriesColors()[3], chartColors.grid()] },
    axes: chartAxes(), legends: chartLegend(true),
    tooltip: { ...chartTooltip, content: [{ key: '类别', value: 'name' }, { key: '条数', value: 'value' }] },
  };
});

watch(() => workspace.value?.id, (id, prev) => { if (id && id !== prev) { void load(); void loadHotWords(); void loadSummary(); void loadCandidates(); void loadSnapshots(); } });
/** 锚点直达（#trend-change / #sector-heating）：区块随异步数据渲染，重试定位到出现为止 */
const scrollToHash = () => {
  const id = route.hash.replace(/^#/, '');
  if (!id) return;
  let tries = 0;
  const tick = () => {
    const el = document.getElementById(id);
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (++tries < 20) setTimeout(tick, 300);
  };
  void nextTick(tick);
};
watch(() => route.hash, scrollToHash);
onBeforeUnmount(() => window.removeEventListener('resize', syncTopRail));
onMounted(() => {
  scrollToHash();
  window.addEventListener('resize', syncTopRail);
  try { lastBatch.value = JSON.parse(localStorage.getItem('metadream:last-collect-batch') ?? 'null'); } catch { lastBatch.value = null; }
  void load();
  void loadHotWords();
  void loadSummary();
  void loadCandidates();
  void loadSnapshots();
});
</script>
