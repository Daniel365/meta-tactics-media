<template>
  <div class="page-stack">
    <!-- ① 页面标题区：大标题 + 副标题 + 使用手册链接 + 右上深色主按钮 -->
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="grid gap-1">
        <h1 class="font-serif text-[24px] font-bold leading-[1.2] sm:text-[28px]">选题</h1>
        <p class="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
          {{ searchQuery ? (listLoading && !items.length ? `正在搜索“${searchQuery}”…` : `搜索“${searchQuery}”的结果 · 命中 ${filtered.length} 条素材`) : '挑选参考内容，提取全文，再进入成稿。' }}
          <a href="/help" class="ml-1 underline decoration-border underline-offset-4 transition-colors hover:text-foreground">查看行业创作者使用手册 ↗</a>
        </p>
        <p v-if="collectScheduleText" class="text-[11.5px] text-muted-foreground" data-collect-schedule>{{ collectScheduleText }}</p>
      </div>
      <!-- 新建流水线引导：从 /today「新建流水线」进来时，明确告诉用户这条线停在哪、下一步干嘛 -->
      <div v-if="newPipelineId" class="grid w-full min-w-0 gap-2 sm:w-auto sm:min-w-[420px]">
        <div class="flex flex-wrap items-center gap-2 rounded-[10px] border border-accent/40 bg-accent/5 px-3 py-2 text-[12px]" data-new-pipeline-hint>
          <span class="font-semibold text-accent">新流水线已创建</span>
          <span class="text-muted-foreground">这条线停在「选题」段，选一条素材，或直接写个标题立项。</span>
          <!-- #4：与顶栏 Dialog 同名入口一致——先展开标题输入、立项点亮选题段，再去成稿，不再点了直跳 -->
          <Button size="sm" variant="outline" :aria-expanded="titleFormOpen" aria-controls="sources-title-form" @click="titleFormOpen = !titleFormOpen">写个标题立项</Button>
          <span class="font-mono text-[10.5px] text-muted-foreground/70">线 ID {{ newPipelineId.slice(0, 8) }}</span>
        </div>
        <form v-if="titleFormOpen" id="sources-title-form" class="grid gap-2 rounded-[10px] border border-border bg-card px-3 py-3" @submit.prevent="submitTitleProject">
          <label class="text-[12px] font-medium" for="sources-pipeline-title">标题</label>
          <Input
            id="sources-pipeline-title"
            v-model="manualTitle"
            autofocus
            maxlength="160"
            placeholder="例如：为什么你的口播留不住人"
            @input="titleError = ''"
          />
          <p class="text-[11px] leading-relaxed text-muted-foreground">已有想法先定标题，选题段直接点亮，再去成稿写正文。</p>
          <p v-if="titleError" class="text-[11.5px] text-destructive" role="alert">{{ titleError }}</p>
          <div class="flex justify-end gap-2">
            <Button size="sm" variant="ghost" :disabled="titleBusy" @click="titleFormOpen = false">收起</Button>
            <Button size="sm" variant="primary" type="submit" :disabled="titleBusy">{{ titleBusy ? '立项中…' : '立项并去成稿' }}</Button>
          </div>
        </form>
      </div>
      <!-- 素材库入口只在下方 SOURCE 卡里保留一个：标题区不再重复放「打开素材库」 -->
      <div class="flex flex-wrap items-center gap-2">
        <Button v-if="searchQuery" size="sm" variant="ghost" @click="clearSearch">清除搜索</Button>
        <Button size="sm" variant="outline" @click="navigateTo('/insights')">热点分析 →</Button>
      </div>
    </div>


    <!-- ② SOURCE · 选题来源 + 4 张等宽白卡（参考站形态：粗体标题 + 一行灰字，无图标） -->
    <div class="grid gap-1.5">
      <p class="font-mono text-[10.5px] uppercase tracking-[0.14em] text-muted-foreground">SOURCE · 选题来源</p>
      <div class="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <button
          v-for="s in sourceCards"
          :key="s.key"
          type="button"
          :aria-pressed="s.active"
          :class="cn(
            'grid content-start gap-0.5 rounded-xl border bg-card px-3 py-2.5 text-left transition-all',
            s.active ? 'border-foreground bg-secondary/40 shadow-sm ring-2 ring-foreground/15' : 'border-border hover:border-ring/60',
          )"
          @click="onSourceCard(s.key)"
        >
          <span class="flex items-center justify-between gap-2">
            <strong class="text-[13px] font-semibold leading-snug">{{ s.label }}</strong>
            <span v-if="s.active" class="shrink-0 rounded-full bg-foreground px-1.5 py-0.5 text-[10px] font-medium leading-none text-background">当前</span>
          </span>
          <span class="text-[11px] leading-snug text-muted-foreground">{{ s.desc }}</span>
        </button>
      </div>
      <!-- #6/#7：选中态确认文案，四个入口（含雷达内的今日选题推荐）统一走这一行 -->
      <p class="text-[12px] leading-relaxed text-muted-foreground" aria-live="polite">
        当前：<b class="font-semibold text-foreground">{{ currentEntry.label }}</b> · {{ currentEntry.desc }}
      </p>
    </div>

    <!-- ③ 非雷达视图给一个返回入口；雷达内不再放胶囊 tab——
         选题推荐已收进筛选旁「选题推荐」右侧抽屉（双窗变化简报） -->
    <div v-if="tab !== 'radar'" class="flex flex-wrap items-center gap-2 text-[12.5px]">
      <button
        type="button"
        class="inline-flex items-center gap-1 rounded-full border border-border bg-card px-3 py-1.5 text-muted-foreground transition-colors hover:text-foreground"
        @click="tab = 'radar'"
      >
        <ChevronLeft class="h-3.5 w-3.5" />返回选题雷达
      </button>
      <span class="text-muted-foreground/80">{{ tab === 'accounts' ? '对标账号' : tab === 'library' ? '素材库' : '视频情报采集' }}</span>
    </div>

    <!-- ④ 热点与采集结果（选题雷达视图）：看板直接呈现，
         选题推荐收进筛选旁「选题推荐」右侧抽屉，不再压在看板上方 -->
    <template v-if="tab === 'radar'">

      <!--
        结果条 + 筛选入口：吸顶。
        选题页不做左侧常驻筛选栏——筛选控件全部在右侧抽屉里，由这一条的「筛选」按钮打开。
      -->
      <div class="sticky top-0 z-20 -mx-1 bg-background/95 px-1 py-1 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <!-- 首拉未回来时不显示「共 0 条」假计数，先占位骨架条 -->
        <div v-if="listLoading && !items.length" class="h-9 animate-pulse rounded-lg bg-secondary/60" aria-busy="true" role="status" aria-label="正在加载选题列表" />
        <SourceFilterBar
          v-else
          :active-count="activeCount"
          :total="items.length"
          :visible="boardItems.length"
          :active-chips="activeChips"
          :sort="filters.sort"
          @open="filterDrawerOpen = true"
          @open-topics="topicDrawerOpen = true"
          @remove="removeChip"
          @clear="resetFilters"
          @sort="filters.sort = $event"
        />
      </div>

      <!-- 看板：默认展开，列表直接可见（收起只是可选动作） -->
      <CollapsibleModule
        title="热点与采集结果"
        description="按关键词与规则采集后的素材在这里排序、筛选并加入选题篮。"
        :badge="listLoading && !items.length ? '加载中…' : `${boardItems.length} 条`"
      >
        <template #actions>
          <Button size="sm" :disabled="busy" @click="refresh">刷新</Button>
        </template>

        <!--
          判定口径说明。门槛来自工作台采集规则，必须摆出来——
          否则用户看到角标不出现，会以为是采集坏了，其实是自己把门槛调高了。
        -->
        <p v-if="collectStatus" class="mb-2 rounded-lg px-2.5 py-2 text-[11.5px] leading-relaxed" :class="collectStatus.kind === 'error' ? 'border border-destructive/30 bg-destructive/8 text-destructive' : 'bg-secondary/50 text-muted-foreground'" data-collect-status aria-live="polite">
          {{ collectStatus.text }}
        </p>
        <p v-else-if="collectQuote?.channel?.configured === false" class="mb-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-amber-700">
          采集通道未配置：{{ collectQuote.channel.reason }}
        </p>
        <!-- 采集规则没回来前不摆默认门槛数字冒充真实规则 -->
        <p v-if="collectQuote?.rules" class="mb-2 flex items-start gap-1.5 rounded-lg bg-secondary/40 px-2.5 py-1.5 text-[10.5px] leading-relaxed text-muted-foreground" data-board-explainer>
          <span aria-hidden="true">ⓘ</span>
          <span>
            <b class="text-foreground">低粉爆款</b>：0 &lt; 粉丝 ≤ {{ fmtNum(collectQuote?.rules?.low_fans_max ?? 10000) }}、点赞 ≥ {{ fmtNum(collectQuote?.rules?.low_fans_min_likes ?? 1000) }}，且赞粉比 ≥ 1（点赞 ÷ 粉丝）。
            缺粉丝数或缺点赞的素材不参与判定，卡片显示「—」。<b class="text-foreground">赞粉比</b>与榜单热度分开展示。
          </span>
        </p>

        <div v-if="listError && !boardItems.length" class="mb-3 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-[11.5px] text-destructive">
          加载失败：{{ listError }} · <button type="button" class="underline" @click="refresh">重试</button>
        </div>

        <div class="grid content-start gap-2.5">
          <!--
            批选操作条。参考站在批选后给的是「批量提取 N 条」，我们原来只有「批量加入收藏」，
            而提取全文恰恰是最常批量的动作（一屏十条，逐条点太慢）。两个都保留；
            加入素材库走 batch-save 幂等置 1，已加入的不会被 toggle 反向取消。
          -->
          <div v-if="batchIds.length" class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-secondary/40 px-2.5 py-1.5 text-[11.5px]" data-batch-bar>
            已批选 {{ batchIds.length }} 条
            <Button size="sm" variant="dark" class="h-7 text-[11.5px]" :disabled="batchBusy" @click="batchExtract">
              {{ batchBusyKind === 'extract' ? '排队中…' : `批量提取 ${batchIds.length} 条` }}
            </Button>
            <Button size="sm" class="h-7 text-[11.5px]" :disabled="batchBusy" data-batch-save-to-library @click="batchSave">{{ batchBusyKind === 'save' ? '加入中…' : '批量加入素材库' }}</Button>
            <Button size="sm" variant="ghost" class="h-7 text-[11.5px]" @click="batchIds = []">清空选择</Button>
          </div>

          <!--
            #12：首拉期间（含 useDeferredLoading 延迟窗内）只要还没数据就显示骨架，
            不先闪真实空状态；已有数据刷新时保留列表，不整屏换骨架。
          -->
          <div v-if="(listLoading || showListSkeleton) && !boardItems.length" aria-busy="true" role="status" aria-label="正在加载选题列表">
            <SkeletonCards :count="9" :cols-class="cn('grid-cols-2 sm:grid-cols-3', gridColsClass())" />
          </div>
          <template v-else>
            <!-- 低密度大封面卡：手机 2 列、平板 3 列、桌面列数取自工作台设置（默认 6，可在设置里改） -->
            <div v-if="boardItems.length" :class="cn('grid grid-cols-2 gap-3 sm:grid-cols-3', gridColsClass())" data-board>
              <!-- 卡片只 emit 动作（PRD §4.2）：分析类动作交给 SourceActionDrawer，卡片高度不变 -->
              <SourceBoardCard
                v-for="(item, i) in boardItems"
                :key="item.id"
                :item="item"
                :platform-label="platformLabel(item.platform || 'other')"
                :checked="batchIds.includes(item.id)"
                :saving="savingIds.includes(String(item.id))"
                @open="openPreview('radar', i)"
                @action="onCardAction"
                @save="toggleSave"
                @batch="toggleBatch"
                @enriched="onEnriched"
              />
            </div>
            <Empty
              v-else
              :mark="items.length ? '筛' : '题'"
              :title="listError ? '选题加载失败' : items.length ? '没有符合筛选条件的选题' : '这个工作台还没有选题数据'"
              :description="listError
                ? '点上方「重试」重新加载；若一直失败，检查 API 是否正常运行。'
                : items.length
                  ? '有采集结果，但被当前筛选条件全部排除了。'
                  : '选题雷达要先用采集规则告诉它抓什么，再到系统设置确认采集通道可用；两步完成后点「按规则采集」就会显示抓到的素材。'"
            >
              <div v-if="!listError && items.length" class="flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="outline" @click="resetFilters">清除筛选</Button>
              </div>
              <div v-else-if="!listError" class="grid justify-items-center gap-2">
                <div class="flex flex-wrap justify-center gap-2">
                  <Button size="sm" variant="dark" @click="goCollectRules">去配置采集规则</Button>
                  <Button size="sm" variant="outline" @click="goCollectChannels">检查采集通道</Button>
                  <Button size="sm" variant="ghost" :disabled="busy" @click="collect('rules')">按规则采集一批</Button>
                </div>
                <p v-if="!collectQuote?.rules?.keywords?.length" class="max-w-md text-[11px] leading-relaxed text-amber-600">
                  当前工作台还没保存采集关键词：点「去配置采集规则」填好关键词并立即保存，再按规则采集；直接采集只会抓热榜。
                </p>
              </div>
            </Empty>
          </template>

            <!-- 视频情报：降级为文字级次要入口，能力完整保留 -->
            <button
              type="button"
              class="mt-1 inline-flex w-fit items-center gap-1 rounded-md px-1 py-1 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              @click="tab = 'videoIntel'"
            >
              视频情报采集（今日热榜 / 关键词 / 对标账号 / 链接解析）<ChevronRight class="h-3 w-3" />
            </button>
        </div>
      </CollapsibleModule>
    </template>

    <!-- 对标账号：01 赛道地图与对标博主发现 / 02 已监控账号作品与深度拆解 -->
    <template v-else-if="tab === 'accounts'">
      <!--
        #15 密度：BenchmarkPanel 不在本组可改文件内，在页面层把区域字号/行高放大一档
        （正文 12.5px、行高 1.75、按钮/输入最小高度、表格行上下内边距），不改其功能。
      -->
      <div
        class="grid gap-2.5 text-[13.5px] leading-[1.7] [&_button]:min-h-9 [&_input]:min-h-9 [&_li]:leading-[1.75] [&_p]:text-[12.5px] [&_p]:leading-[1.75] [&_td]:py-2.5 [&_th]:py-2.5"
        data-benchmark-density
      >
        <div class="grid gap-1">
          <h2 class="text-[16px] font-semibold leading-snug">对标账号</h2>
          <p class="max-w-2xl text-[12.5px] leading-relaxed text-muted-foreground">
            「对标」就是看同类账号的爆款作品，学他们怎么选题、怎么开场，再把能借鉴的切口用到自己的账号。
          </p>
        </div>
        <BenchmarkPanel :initial-view="benchmarkView" />
      </div>
    </template>

    <!-- 素材库：与选题雷达/对标账号平级的切换组件（复用 LibraryBrowser） -->
    <template v-else-if="tab === 'library'">
      <LibraryBrowser embedded @go-sources="tab = 'radar'" />
    </template>

    <!-- 视频情报（能力保留，入口降级） -->
    <template v-else-if="tab === 'videoIntel'">
      <Panel
        title="视频情报"
        :description="viLoading && !viCount ? '抖音视频情报加载中…今日热榜、关键词跟踪、对标账号与粘贴链接四种入口。' : `抖音视频情报 · 采集适配器 ${vi.adapter ?? '—'} · 共 ${viCount} 条。今日热榜、关键词跟踪、对标账号与粘贴链接四种入口。`"
      >
        <template #actions>
          <Button size="sm" :disabled="viBusy" @click="loadVideoIntel">刷新</Button>
          <Button size="sm" variant="ghost" @click="tab = 'radar'">返回选题雷达</Button>
        </template>

        <!--
          数据新鲜度与通道状态。
          库存数据会让页面看起来一切正常，所以必须把「这批数据是什么时候抓的」摆出来，
          否则用户以为刷一下就有新数据，实际上通道早就断了。
        -->
        <div class="mb-3 flex flex-wrap items-center gap-2 text-[11.5px]">
          <span class="rounded-full bg-muted px-2 py-0.5 text-muted-foreground">
            数据抓取于 {{ viFetchedLabel }}
          </span>
          <span
            v-if="viChannel && viChannel.available === false"
            class="rounded-full bg-amber-500/10 px-2 py-0.5 text-amber-600"
            :title="viChannel.reason"
          >
            采集通道不可用 · 当前为库存数据
          </span>
          <span
            v-else-if="viChannel?.fallback"
            class="rounded-full bg-muted px-2 py-0.5 text-muted-foreground"
            :title="viChannel.reason"
          >
            已降级到 {{ viChannel.name }}
          </span>
          <span v-else-if="viChannel" class="rounded-full bg-emerald-500/10 px-2 py-0.5 text-emerald-600">
            通道正常 · {{ viChannel.name }}
          </span>
        </div>
        <p v-if="viChannel?.available === false && viChannel.reason" class="mb-3 text-[11.5px] leading-relaxed text-amber-600">
          {{ viChannel.reason }}
        </p>

        <div class="mb-3 flex flex-wrap gap-1.5 border-b border-border pb-2">
          <button v-for="v in viViews" :key="v.key" type="button" :class="cn('rounded-full px-3 py-1 text-[12.5px] transition-colors', viView === v.key ? 'bg-foreground font-medium text-background' : 'text-muted hover:bg-selected')" @click="viView = v.key">{{ v.label }}</button>
        </div>

        <!-- 采集操作区 -->
        <div class="mb-3 grid gap-2 rounded-[12px] border border-border p-3.5 sm:grid-cols-2">
          <Label label="抓今日热榜"><div class="flex items-center gap-2"><Input v-model.number="viMax" type="number" min="1" max="50" class="w-20" /><Button size="sm" :disabled="viBusy" @click="viFetch('hot-board', { max_items: viMax })">抓取热榜</Button></div></Label>
          <Label label="关键词跟踪"><div class="flex items-center gap-2"><Input v-model="viKeywords" placeholder="逗号分隔" class="flex-1" /><Button size="sm" :disabled="viBusy" @click="viFetch('keywords', { keywords: viKeywords.split(/[,，]/).map(s=>s.trim()).filter(Boolean), max_items: viMax })">按词抓取</Button></div></Label>
          <Label label="对标账号"><div class="flex items-center gap-2"><Select v-model="viAccountId" class="h-8 w-40 text-[12px]"><option value="">全部账号</option><option v-for="a in vi.accounts ?? []" :key="a.id" :value="a.id">{{ a.name }}</option></Select><Button size="sm" :disabled="viBusy" @click="viFetch('accounts', { account_ids: viAccountId ? [viAccountId] : (vi.accounts ?? []).map(a=>a.id), max_items: viMax })">抓账号作品</Button></div></Label>
          <Label label="粘贴作品链接"><div class="flex items-center gap-2"><Input v-model="viUrl" placeholder="https://www.douyin.com/video/…" class="flex-1" /><Button size="sm" :disabled="viBusy" @click="viFetch('url', { url: viUrl })">解析链接</Button></div></Label>
        </div>
        <p v-if="viJob" class="mb-3 text-[11.5px] text-muted">采集任务 {{ viJob }}：<b :class="viJobDone ? 'text-accent' : 'text-muted'">{{ viJobDone ? '已完成' : '进行中…' }}</b></p>

        <!-- 视频卡片列表：首拉未回来前只显示骨架，不先闪空状态 -->
        <div v-if="(viLoading || showViSkeleton) && !viList.length" aria-busy="true" role="status" aria-label="正在加载视频情报">
          <SkeletonCards :count="8" :cols-class="gridColsClass()" />
        </div>
        <template v-else>
          <!-- 与选题雷达、素材库共用平台内容卡 ContentCard -->
          <div v-if="viList.length" :class="cn('grid grid-cols-2 gap-2.5 md:grid-cols-3', gridColsClass())" data-video-intel-list>
            <ContentCard
              v-for="(v, i) in viList"
              :key="v.aweme_id ?? v.id"
              :item="{ ...v, form: 'short_video', platform: 'douyin' }"
              @open="openPreview('videoIntel', i)"
            >
              <template #badges>
                <span class="rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">抖音 · {{ viSourceLabel(v.source) }}</span>
                <span v-if="v.status === 'new'" class="rounded bg-rose-500 px-1.5 py-0.5 text-[10px] font-semibold text-white">新</span>
              </template>
              <template #actions>
                <button type="button" class="rounded-md px-1.5 py-1 text-[11.5px] hover:bg-secondary" @click.stop="viOpenDetail(v)">摘要/拆解</button>
                <button type="button" class="rounded-md px-1.5 py-1 text-[11.5px] text-primary hover:bg-secondary" @click.stop="viToInspiration(v)">转选题</button>
                <a v-if="v.url" :href="v.url" target="_blank" rel="noopener" class="ml-auto rounded-md px-1.5 py-1 text-[11.5px] text-muted-foreground hover:bg-secondary hover:text-foreground" @click.stop>原视频 ↗</a>
              </template>
            </ContentCard>
          </div>
          <Empty v-else mark="情" title="这个分组还没有视频" description="点上方任一采集入口抓一批视频情报。" />
        </template>

        <!-- 详情抽屉 -->
        <div v-if="viDetail" class="mt-4 grid gap-2 rounded-[12px] border border-accent bg-selected/40 p-3.5">
          <div class="flex items-center justify-between"><strong class="text-[13.5px]">{{ viDetail.title }}</strong><button type="button" class="text-[12px] text-muted hover:text-ink" @click="viDetail = null">关闭</button></div>
          <div class="grid gap-2 sm:grid-cols-2">
            <div><p class="font-mono text-[10.5px] uppercase tracking-wider text-muted">摘要</p><p class="whitespace-pre-wrap text-[12px] leading-relaxed">{{ viSummary || '点「生成摘要」' }}</p><Button size="sm" class="mt-1" :disabled="viBusy" @click="viGen('summary')">生成摘要</Button></div>
            <div><p class="font-mono text-[10.5px] uppercase tracking-wider text-muted">结构拆解</p><p class="whitespace-pre-wrap text-[12px] leading-relaxed">{{ viBreakdown || '点「生成拆解」' }}</p><Button size="sm" class="mt-1" :disabled="viBusy" @click="viGen('breakdown')">生成拆解</Button></div>
          </div>
        </div>
      </Panel>
    </template>

    <MediaPreview
      v-model:open="previewOpen"
      v-model:index="previewIndex"
      :items="previewItems"
      :workspace-id="workspace?.id"
      @saved-change="syncSavedChange"
    />

    <LibraryImportDrawer v-model="importOpen" @imported="onImported" />

    <!--
      选题操作抽屉：选题拆解 / 文案分析 / 数据 三个 tab 共用。
      页面持有它（而不是卡片自己持有），关掉抽屉卡片回到原样；
      抽屉内的「按这个切口写稿」「带入成稿改写」由页面接线到成稿页。
    -->
    <SourceActionDrawer
      v-model:open="actionDrawerOpen"
      :item="drawerItem"
      :kind="actionKind"
      :workspace-id="workspace?.id"
      :extracting="Boolean(actionItem && extractJobs.isRunning(String(actionItem.id)))"
      :extracting-since="actionItem ? (taskOf(actionItem)?.startedAt ?? 0) : 0"
      :extract-error="actionItem ? (taskOf(actionItem)?.error ?? '') : ''"
      :track="profileTrack"
      @write="onCardAngle"
      @rewrite="onCardRewrite"
      @extract="extractTranscript"
      @saved-change="syncSavedChange"
    />

    <!-- 右侧筛选抽屉：与页面共享 useSourcesFilter 的 filters ref（P0 红线：单一状态源） -->
    <FilterDrawer
      v-model:open="filterDrawerOpen"
      :filters="filters"
      :active-chips="activeChips"
      :active-count="activeCount"
      :count-by-platform="countByPlatform"
      :count-by-taxonomy="countByTaxonomy"
      :collecting="busy"
      :saving="savingRules"
      :rules="collectQuote?.rules"
      :channel="collectQuote?.channel"
      :collect-status="collectStatus"
      @update:filters="filters = $event"
      @remove="removeChip"
      @reset="resetFilters"
      @collect="collect"
      @save-rules="saveCollectRules"
    />

    <!--
      选题推荐右侧抽屉（七点 P0-7 五层行动简报）：入口在筛选按钮旁。
      数据走 sources/trend 双窗聚合，旧飙升合成环比/曲线已下线。
    -->
    <SideDrawer
      v-model="topicDrawerOpen"
      title="选题推荐"
      description="先看这期变了什么，再挑一条直接写稿。"
      size="xl"
      storage-key="sources-topics"
      data-testid="topic-drawer"
    >
      <TopicTrendDrawer
        :workspace-id="workspace?.id ?? ''"
        :open="topicDrawerOpen"
        :topics="topics"
        :topics-loading="topicBusy || showTopicsSkeleton || !topicsLoaded"
        @write="(title) => navigateTo(toWriting(`topic=${encodeURIComponent(title)}`))"
        @drill="onTrendDrill"
      />
    </SideDrawer>
  </div>
</template>

<script setup lang="ts">
import { ChevronLeft, ChevronRight, Plus } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { registerSourcesFilterBridge, unregisterSourcesFilterBridge, normalizeSourcesFilterPatch, useSourcesFilter } from '~/composables/useSourcesFilter';
import SourceFilterBar from '~/components/sources/SourceFilterBar.vue';
import FilterDrawer from '~/components/sources/FilterDrawer.vue';
import SourceBoardCard from '~/components/sources/SourceBoardCard.vue';
import type { SourceActionKind } from '~/components/sources/SourceBoardCard.vue';
import SourceActionDrawer from '~/components/sources/SourceActionDrawer.vue';
import ContentCard from '~/components/platform-content/ContentCard.vue';
import { fmtStat } from '~/components/platform-content/types';
import BenchmarkPanel from '~/components/sources/BenchmarkPanel.vue';
import TopicTrendDrawer from '~/components/sources/TopicTrendDrawer.vue';
import { applySavedState, useLibrarySave, type SavedChange } from '~/composables/useLibrarySave';

const { setSaved, batchSetSaved, ensureSavedForWrite } = useLibrarySave();
/** 加入/移出在飞的卡片 id：原按钮 loading，防连点 */
const savingIds = ref<string[]>([]);

const api = useApi();
const workspace = useWorkspace();
const route = useRoute();
/** 流水线共享数据：抽屉点「带入成稿改写 →」时标记选题段完成，顶栏上下文条随之刷新 */
const pipeline = usePipeline(computed(() => String(workspace.value?.id ?? '')));

const tab = ref(String(route.query.tab ?? 'radar'));
/* 雷达内只剩看板一个视图；旧 ?view=topics 直达改为打开选题推荐抽屉（见 onMounted） */
const view = ref('board');
/** 对标账号内部视图：01 赛道地图 / 02 已监控账号（URL ?view=02 可直达） */
const benchmarkView = computed<'sector' | 'monitors'>(() => (String(route.query.view ?? '') === '02' ? 'monitors' : 'sector'));
const busy = ref(false);
/* 初始即视为加载中：首拉回来前显示骨架，不先闪「0 条 / 空状态」 */
const listLoading = ref(true);
const listError = ref('');
const showListSkeleton = useDeferredLoading(listLoading);
const topicBusy = ref(false);
const showTopicsSkeleton = useDeferredLoading(topicBusy);
const items = ref<any[]>([]);

/**
 * 提取任务的全局跟踪（见 useExtractJobs）。
 *
 * 轮询放在全局而不是页面里，是因为原来用 `void pollExtract(...)`，
 * 循环绑在组件闭包上：用户点完就切去别的页，组件卸载 → 循环消失，
 * 但后端 job 还在跑，回来时页面既不知道有这条任务也不会主动去查。
 * 现在轮询活在全局状态里，页面只读结果；进页面时再 resume() 一次，
 * 把刷新/换设备期间漏掉的任务接回来。
 */
const extractJobs = useExtractJobs();
/** 素材列表里这一条对应的提取任务（含失败原因、降级说明） */
const taskOf = (item: any) => extractJobs.taskOf(String(item?.id ?? ''));

/* drawerItem 定义在 actionItem 之后（见文件后段）：它依赖 actionItem，
   放在前面会踩 TDZ —— setup 里 const 不提升，运行时直接报错 */
const topics = ref<any[]>([]);
const topicsLoaded = ref(false);
const collectQuote = ref<any>(null);
/** 定时同步状态：上次/下次同步明示，不做实时假象 */
const collectSchedule = ref<any>(null);
const fmtSyncTime = (v: any) => {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  const today = new Date();
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return sameDay ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${d.getMonth() + 1}-${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const collectScheduleText = computed(() => {
  const s = collectSchedule.value;
  if (!s) return '';
  if (!s.configured_enabled) return '定时同步已关闭，素材只在手动采集时更新';
  if (!s.is_target_workspace) return '当前工作台不在定时同步范围内，素材只在手动采集时更新';
  const last = s.last_sync_at ? `上次同步 ${fmtSyncTime(s.last_sync_at)}` : '尚未同步过';
  const next = s.running ? '正在同步…' : s.next_sync_at ? `下次同步 ${fmtSyncTime(s.next_sync_at)}` : '';
  return [last, next].filter(Boolean).join(' · ');
});
const savingRules = ref(false);
/** 最近一次采集的状态/结果/失败原因；抽屉与看板共用，关抽屉也能看到 */
const collectStatus = ref<{ kind: 'info' | 'error' | 'success'; text: string } | null>(null);
const topicQuote = ref<any>(null);
const importOpen = ref(false);
/** 右侧筛选抽屉开合（纯 UI 状态，关闭不清空筛选） */
const filterDrawerOpen = ref(false);
/** 选题推荐右侧抽屉开合（入口在筛选按钮旁，五层行动简报） */
const topicDrawerOpen = ref(false);

/** 从 /today「新建流水线」进来时带的空线 id：整页写稿出口都要把它带上，复用同一条线 */
const newPipelineId = computed(() => String(route.query.content ?? ''));
/** 所有「去成稿」出口统一走这里：新流水线场景下把 content= 带上，写回同一条空线 */
const toWriting = (query = '') => {
  const q = String(query ?? '').replace(/^\?/, '');
  const parts = [q];
  const hasContent = /(^|&)content=/.test(q);
  if (newPipelineId.value && !hasContent) {
    // 新流水线从「选题」起步：没显式带 mode 时默认按主题原创（写标题立项），别落到默认的单篇改写
    if (!/(^|&)mode=/.test(q)) parts.push('mode=original');
    parts.push(`content=${encodeURIComponent(newPipelineId.value)}`);
  }
  return `/writing?${parts.filter(Boolean).join('&')}`;
};

/**
 * #4 写个标题立项（与顶栏 Dialog 同名入口行为一致）：
 * 点击只展开内联标题输入；保存时对当前线（route ?content=，即 newPipelineId）
 * 调 completeSource title-only 立项、点亮选题段，成功才带 content+topic 去成稿，
 * 失败 notify 并留在本页（表单与已填标题保留，可直接重试）。
 * resolveWorkspaceId 定义在文件后段，闭包在点击时才求值，此时 setup 已完成。
 */
const titleFormOpen = ref(false);
const manualTitle = ref('');
const titleError = ref('');
const titleBusy = ref(false);
const submitTitleProject = async () => {
  if (titleBusy.value) return;
  const title = manualTitle.value.trim();
  if (!title) {
    titleError.value = '请先写个标题再立项。';
    return;
  }
  titleBusy.value = true;
  titleError.value = '';
  try {
    const wsId = await resolveWorkspaceId();
    if (!wsId) {
      notify('立项失败：未找到工作台，请重试');
      return;
    }
    // completeSource 失败时后端返回 { ok:false }（HTTP 200），usePipeline 以空 id 表示失败，必须判空
    const threadId = await usePipeline(wsId).completeSource({ threadId: newPipelineId.value, title });
    if (!threadId) {
      notify('标题立项失败，请重试');
      return;
    }
    // topic 带入成稿页预填「选题或主题」，标题不用再敲一遍
    await navigateTo(toWriting(`mode=original&content=${encodeURIComponent(threadId)}&topic=${encodeURIComponent(title)}`));
  } catch (e: any) {
    notify(e?.message ?? '标题立项失败，请重试');
  } finally {
    titleBusy.value = false;
  }
};

/** 全局搜索回显：来源为 URL ?q=，跳页与刷新都能还原 */
const searchQuery = ref(String(route.query.q ?? ''));
const clearSearch = () => {
  searchQuery.value = '';
  if (route.query.q) navigateTo({ path: route.path, query: { ...route.query, q: undefined } });
  else load();
};

/** 选题抽屉下钻：变化卡/主题表点开后关抽屉，按关键词/平台筛选题列表（与 insights 下钻同协议） */
const onTrendDrill = (d: any = {}) => {
  topicDrawerOpen.value = false;
  // 同页下钻直接写筛选 state（query 只在 onMounted 应用一次，同页改 query 不会生效）
  const patch = normalizeSourcesFilterPatch({
    ...(d.keyword ? { keyword: String(d.keyword) } : {}),
    platforms: (d.platforms ?? []).join(','),
    kinds: (d.kinds ?? []).join(','),
  });
  if (Object.keys(patch).length) Object.assign(filters.value, patch);
};

/**
 * 来源卡。参考站是四张：选题雷达 / 对标账号 / 导入素材 / 素材库。
 * 「导入素材」我们原来藏在素材库内部，用户第一屏看不到自己贴链接的入口，这里补成平级卡。
 */
/** #6/#7 四入口一句话用途说明：来源卡、当前确认行与雷达内胶囊 tab 共用同一份文案，避免漂移 */
const ENTRY_DESC = {
  radar: '发现热点与采集结果，挑一条素材进入成稿。',
  topics: '按你的赛道看这期变化，挑一条直接写稿。',
  accounts: '看同类账号的爆款作品，学他们怎么选题。',
  import: '贴链接、解析文章、粘文案或上传文件，把自己的素材收进素材库。',
  library: '你挑中的素材都在这里，复用全文与知识。',
  videoIntel: '抓今日热榜、关键词与账号作品做视频情报。',
} as const;
const sourceCards = computed(() => [
  { key: 'radar', label: '选题雷达', desc: ENTRY_DESC.radar, active: tab.value === 'radar' && !importOpen.value },
  { key: 'accounts', label: '对标账号', desc: ENTRY_DESC.accounts, active: tab.value === 'accounts' && !importOpen.value },
  { key: 'import', label: '导入素材', desc: ENTRY_DESC.import, active: importOpen.value },
  { key: 'library', label: '素材库', desc: ENTRY_DESC.library, active: tab.value === 'library' && !importOpen.value },
]);
/** 当前入口确认文案：导入抽屉打开时以导入为准；今日推荐已收进抽屉，不再是独立视图 */
const currentEntry = computed(() => {
  if (importOpen.value) return { label: '导入素材', desc: ENTRY_DESC.import };
  if (tab.value === 'accounts') return { label: '对标账号', desc: ENTRY_DESC.accounts };
  if (tab.value === 'library') return { label: '素材库', desc: ENTRY_DESC.library };
  if (tab.value === 'videoIntel') return { label: '视频情报采集', desc: ENTRY_DESC.videoIntel };
  return { label: '选题雷达', desc: ENTRY_DESC.radar };
});
const onSourceCard = (key: string) => {
  if (key === 'import') {
    importOpen.value = true;
    return;
  }
  tab.value = key;
  if (key === 'radar') view.value = 'board';
};

/** 选题分类树已并入筛选抽屉，主区只保留一份筛选结果 */

const viViews = [
  { key: 'hot', label: '今日热榜' },
  { key: 'keyword', label: '关键词' },
  { key: 'account', label: '账号作品' },
  { key: 'url', label: '链接解析' },
];
const vi = ref<any>({});
const viView = ref('hot');
const viBusy = ref(false);
/* 初始即加载中：首拉回来前视频情报区显示骨架，不先闪空状态/0 条 */
const viLoading = ref(true);
const showViSkeleton = useDeferredLoading(viLoading);
const viMax = ref(10);
const viKeywords = ref('AI 自动化, 企业工作台');
const viAccountId = ref('');
const viUrl = ref('');
const viJob = ref('');
const viJobDone = ref(false);
const viDetail = ref<any>(null);
const previewOpen = ref(false);
const previewIndex = ref(0);
const previewItems = ref<any[]>([]);
const openPreview = (kind: 'radar' | 'videoIntel', index: number) => {
  // 雷达卡片来自 sources 表：打标后 VideoPreview 走 POST /preview 带 source 解析播放/评论；
  // 视频情报卡片来自 video_intel 表，走 GET /preview。
  previewItems.value = kind === 'radar'
    ? boardItems.value.map((it) => ({ ...it, __preview_kind: 'source' }))
    : [...viList.value];
  previewIndex.value = index;
  previewOpen.value = true;
};
const viSummary = ref('');
const viBreakdown = ref('');
const viCount = computed(() => {
  const d = vi.value;
  return (d?.hot_board?.length ?? 0) + (d?.accounts_videos?.length ?? 0) + (d?.url_videos?.length ?? 0) + Object.values(d?.keyword_groups ?? {}).reduce((n: number, a: any) => n + (Array.isArray(a) ? a.length : 0), 0);
});

/** 采集通道状态（后端 channelStatus）：不可用时页面必须说清楚，否则库存数据会让人误以为一切正常 */
const viChannel = computed(() => (vi.value as any)?.channel ?? null);

/**
 * 数据抓取时间。取后端 `fetched_at`（库里最新一条的抓取时间），
 * 不是 `updated_at`（接口调用时刻）——后者每刷新一次就变成「刚刚」，会把库存说成新数据。
 */
const viFetchedLabel = computed(() => {
  const raw = (vi.value as any)?.fetched_at;
  if (!raw) return '暂无数据';
  const t = new Date(raw);
  if (Number.isNaN(t.getTime())) return String(raw);
  const days = Math.floor((Date.now() - t.getTime()) / 86400000);
  const abs = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  if (days <= 0) return `${abs}（今天）`;
  return `${abs}（${days} 天前）`;
});
const viList = computed(() => {
  const d = vi.value;
  if (viView.value === 'hot') return d?.hot_board ?? [];
  if (viView.value === 'keyword') return Object.values(d?.keyword_groups ?? {}).flat();
  if (viView.value === 'account') return d?.accounts_videos ?? [];
  return d?.url_videos ?? [];
});
const viSourceLabel = (s: string) => ({ hot_board: '热榜', keyword: '关键词', account: '账号', url: '链接' }[s] ?? s ?? '—');
const fmtNum = fmtStat;

/** 参考站式本地筛选：选题/来源/类型 + 平台多选 + 关键词含历史 + 三种排序；不改后端 */
const { filters, filtered, activeChips, activeCount, platformLabel, countByPlatform, countByTaxonomy, removeChip, reset: resetFilters } = useSourcesFilter(items);

/** 筛选结果直接就是看板列表（分类树已并入抽屉，不再二次叠加） */
const boardItems = computed(() => filtered.value);


/** 批选：批量加入走 batch-save 幂等置 1（已加入的不会被反向取消） */
const batchIds = ref<string[]>([]);
const batchBusy = ref(false);
const batchBusyKind = ref<'' | 'save' | 'extract'>('');
/** 手动重新补采结果合并回列表行（保留列表专属的分析字段，不整表刷新） */
const onEnriched = (res: any) => {
  const idx = items.value.findIndex((it) => String(it.id) === String(res?.id));
  if (idx < 0) return;
  const old = items.value[idx];
  items.value[idx] = {
    ...old, ...res,
    data_analysis: old.data_analysis,
    low_fans: old.low_fans,
    selection_eligibility: old.selection_eligibility,
  };
};
const toggleBatch = (item: any) => {
  batchIds.value = batchIds.value.includes(item.id)
    ? batchIds.value.filter((x) => x !== item.id)
    : [...batchIds.value, item.id];
};
const batchSave = async () => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id || !batchIds.value.length || batchBusy.value) return;
  const ids = [...batchIds.value];
  batchBusy.value = true;
  batchBusyKind.value = 'save';
  try {
    const updated = await batchSetSaved({ workspaceId: id, ids, saved: true, saved_from: 'batch' });
    // 状态即时同步回列表行，不整表刷新（刷新会丢批选与滚动位置）
    const now = new Date().toISOString();
    for (const item of items.value) {
      if (!ids.includes(item.id)) continue;
      if (!item.saved) item.saved_at = now;
      item.saved = true;
      item.saved_from = item.saved_from ?? 'batch';
    }
    notify(updated > 0 ? `已加入素材库 ${updated} 条` : '所选素材已在素材库');
    batchIds.value = [];
  } catch (e: any) {
    notify(e.message ?? '批量加入素材库失败');
  } finally {
    batchBusy.value = false;
    batchBusyKind.value = '';
  }
};

/**
 * 批量提取全文：一次请求把整批排进队列，后端逐条建 job。
 * 已有真正文的会被后端跳过（不重复扣分），所以这里把整批都传上去，不做前端预筛。
 */
const batchExtract = async () => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id || !batchIds.value.length) return;
  const ids = [...batchIds.value];
  batchBusy.value = true;
  batchBusyKind.value = 'extract';
  try {
    const res = await api.post(`/workspaces/${id}/sources/extract/batch`, { source_ids: ids, seconds: 1800 });
    const queued = Number(res?.queued ?? 0);
    const skipped = Number(res?.skipped ?? 0);
    const failed = Number(res?.failed ?? 0);
    const parts = [`已排队 ${queued} 条`];
    if (skipped) parts.push(`${skipped} 条已有全文`);
    if (failed) parts.push(`${failed} 条排队失败`);
    notify(parts.join('，'));
    batchIds.value = [];
    // 逐条登记到全局跟踪器：轮询不随页面卸载而消失
    for (const r of res?.results ?? []) {
      if (!r?.job_id) continue;
      const item = items.value.find((i) => i.id === r.source_id);
      extractJobs.track(id, { sourceId: String(r.source_id), jobId: String(r.job_id), title: String(item?.title ?? r.title ?? '') });
    }
  } catch (e: any) {
    notify(e.message ?? '批量提取失败');
  } finally {
    batchBusy.value = false;
    batchBusyKind.value = '';
  }
};

/** Copilot setFilter bridge：真实写入当前页筛选 state，保留现有 UI 与其他筛选逻辑 */
const copilotFilterBridge = (params: any) => {
  const patch = normalizeSourcesFilterPatch(params ?? {});
  Object.assign(filters.value, patch);
  if (patch.platforms) tab.value = 'radar';
  if (patch.platforms || patch.forms || patch.angle || patch.days || patch.keyword || patch.sort) view.value = 'board';
};

/**
 * 采集规则由工作台设置统一定义，这里只回填「采集触点」两个字段（关键词、每平台条数）。
 *
 * 不再把「采集平台」「回看天数」写进看板筛选，三条原因：
 *  1. 采集规则说的是「去采什么」，看板筛选是「看已采的」——两件事；
 *  2. applyRules 每次 load() 都会跑，用户手动改过的筛选（包括「清除全部」）一刷新就被覆盖；
 *  3. 回看天数（默认 7 天）会把更早采到的素材默认筛掉：104 条只显示 68 条，
 *     素材稍旧一点的工作台打开就是「共 0 条选题」。
 */
const applyRules = (r: any) => {
  if (!r) return;
  if (Array.isArray(r.keywords) && r.keywords.length) filters.value.keywords = r.keywords.join(', ');
  if (r.per_platform) filters.value.limit = r.per_platform;
};

/** 并发去重：onMounted 与 workspace watch 会同时触发，重复请求既浪费又会互相覆盖错误态 */
let inflight: Promise<void> | null = null;

/**
 * 当前工作台解析：以 /auth/me 的归属为准。
 * 不用 ensureWorkspace 的「列表第一个」兜底——/workspaces 返回的列表在部分账号下会混入
 * 非本账号的工作台，直接取第一个会拿到 403。这里宁可多一次 /auth/me。
 */
const resolveWorkspaceId = async (): Promise<string> => {
  const current = useWorkspace();
  if (current.value?.id) return current.value.id;
  try {
    await loadSession();
    if (current.value?.id) return current.value.id;
  } catch { /* 未登录 */ }
  const ws = await ensureWorkspace();
  return ws?.id ?? '';
};

const load = async () => {
  if (inflight) return inflight;
  inflight = (async () => {
    const id = await resolveWorkspaceId();
    // 没工作台时结束初始骨架态，不能让列表无限停在加载中
    if (!id) { listLoading.value = false; return; }
    listLoading.value = true;
    listError.value = '';
    try {
      try {
        items.value = await api.get(`/workspaces/${id}/sources`);
      } catch (e: any) {
        // 只有确实没数据时才让错误条占据版面；有旧数据就保留旧数据，避免闪烁
        if (!items.value.length) items.value = [];
        listError.value = e.message ?? '加载失败';
      }
      try { collectQuote.value = await api.post(`/workspaces/${id}/sources/collect/quote`, {}); } catch { collectQuote.value = null; }
      try { collectSchedule.value = await api.get(`/workspaces/${id}/sources/collect/schedule-status`); } catch { collectSchedule.value = null; }
      if (collectQuote.value?.rules) applyRules(collectQuote.value.rules);
      try { topicQuote.value = await api.post(`/workspaces/${id}/sources/topics/quote`, {}); } catch { topicQuote.value = { credits: 0 }; }
      const q = searchQuery.value;
      if (q) {
        filters.value.keyword = q;
        // 后端 keyword 仅覆盖 title/author/fulltext；历史关键词由本地筛选兜底
      }
    } finally {
      listLoading.value = false;
    }
  })().finally(() => { inflight = null; });
  return inflight;
};

const refresh = async () => { busy.value = true; await load(); busy.value = false; notify('已刷新选题雷达'); };

/** 空态引导：直达配置页，别让用户对着空列表发懵 */
const goCollectRules = () => { filterDrawerOpen.value = true; };
const goCollectChannels = () => notify('采集通道由平台管理员在后台「系统运维」维护，如持续无数据请联系管理员'); 

/** 立即保存采集规则：落库后回填 collectQuote，抽屉回显与采集都读保存值 */
const saveCollectRules = async (rules: any) => {
  const id = await resolveWorkspaceId();
  if (!id) { notify('保存失败：未找到工作台'); return; }
  savingRules.value = true;
  try {
    const res = await api.put(`/workspaces/${id}/sources/collect/rules`, rules);
    if (collectQuote.value) {
      collectQuote.value = { ...collectQuote.value, rules: res.rules, channel: res.channel };
    }
    applyRules(res.rules);
    collectStatus.value = { kind: 'success', text: `采集规则已保存：${res.rules.keywords.length} 个关键词、排除词 ${res.rules.exclude.length} 个、${res.rules.days ? `近 ${res.rules.days} 天` : '不限时间'}、抖音最低点赞 ${res.rules.platform_min_likes?.douyin ?? 1000}、小红书 ${res.rules.platform_min_likes?.xiaohongshu ?? 100}、公众号最低阅读 ${res.rules.platform_min_reads?.wechat ?? 1000}、每平台最多入库 ${res.rules.per_platform} 条。现在可以点「按规则采集」。` };
    notify('采集规则已保存');
  } catch (e: any) {
    collectStatus.value = { kind: 'error', text: `保存采集规则失败：${e?.message ?? '未知错误'}` };
    notify(e?.message ?? '保存采集规则失败');
  } finally {
    savingRules.value = false;
  }
};

/**
 * 采集是异步任务：提交后轮询 job 到终态再报结果。
 * 旧实现提交完立刻 load + 报「采集完成」，任务还在跑/已经失败都看不到，
 * 用户只看到列表没变化，以为规则采集坏了。
 */
const collect = async (mode: 'rules' | 'hot' = 'rules') => {
  const id = await resolveWorkspaceId();
  if (!id) { notify('采集失败：未找到工作台'); return; }
  busy.value = true;
  collectStatus.value = { kind: 'info', text: mode === 'hot' ? '热点采集中，正在调用采集通道…' : '按规则采集中，正在按已保存规则调用采集通道…' };
  try {
    const res = await api.post(`/workspaces/${id}/sources/collect`, { mode });
    const jobId = res?.job_id;
    if (!jobId) throw new Error('采集任务创建失败');
    let job: any = null;
    for (let i = 0; i < 90; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      job = await api.get(`/workspaces/${id}/jobs/${jobId}`);
      if (job?.status === 'success' || job?.status === 'failed' || job?.status === 'cancelled') break;
      collectStatus.value = { kind: 'info', text: `采集中…（${job?.stageLabel || job?.status || '进行中'}）` };
    }
    if (!job || (job.status !== 'success' && job.status !== 'failed' && job.status !== 'cancelled')) {
      collectStatus.value = { kind: 'info', text: '采集任务仍在后台运行，稍后刷新列表查看结果。' };
      return;
    }
    if (job.status !== 'success') {
      const msg = job.error || '采集任务失败（采集免费，未扣积分）';
      collectStatus.value = { kind: 'error', text: `采集失败：${msg}` };
      notify(`采集失败：${msg}`);
      return;
    }
    const r = job.result ?? {};
    await load();
    if (r.degraded || (Number(r.added ?? 0) + Number(r.updated ?? 0) === 0)) {
      // 通道未配置/被规则滤光/返回 0 条在后端已分开说明，这里原样展示，不报假成功
      collectStatus.value = { kind: 'error', text: r.reason || '本次采集没有新数据（采集免费，未扣积分）。' };
      notify('本次采集没有新数据，原因见页面提示');
      return;
    }
    const filtered = Number(r.filtered_exclude ?? 0) + Number(r.filtered_min_likes ?? 0) + Number(r.filtered_min_reads ?? 0) + Number(r.filtered_days ?? 0) + Number(r.filtered_unavailable ?? 0);
    const parts = [`采集完成：新增 ${r.added ?? 0} 条、更新 ${r.updated ?? 0} 条（通道返回 ${r.fetched ?? 0} 条`];
    if (Number(r.filtered_unavailable ?? 0)) parts.push(`失效/下架/违规过滤 ${r.filtered_unavailable} 条`);
    if (filtered) parts.push(`规则过滤 ${filtered} 条`);
    if (r.errors?.length) parts.push(`部分失败：${r.errors.slice(0, 2).join('；')}`);
    collectStatus.value = { kind: 'success', text: `${parts.join('，')}）。` };
    notify(`采集完成，新增 ${r.added ?? 0} 条`);
  } catch (e: any) {
    collectStatus.value = { kind: 'error', text: `采集失败：${e?.message ?? '未知错误'}` };
    notify(e?.message ?? '采集失败');
  } finally {
    busy.value = false;
  }
};

const onImported = () => { importOpen.value = false; notify('导入完成'); void load(); };

/** 详情/抽屉里加入移出后，同步回选题列表与预览列表同一条，不刷新丢状态 */
const syncSavedChange = (change: SavedChange) => {
  for (const list of [items.value, previewItems.value]) {
    const hit = list.find((i) => String(i.source_id ?? i.id) === change.id);
    if (hit) applySavedState(hit, change);
  }
  if (actionItem.value && String(actionItem.value.id) === change.id) applySavedState(actionItem.value, change);
};

/** 选题卡加入/移出素材库：幂等设定（saved_from=topic_card），状态即时同步 */
const toggleSave = async (item: any) => {
  const wsId = workspace.value?.id ?? (await ensureWorkspace())?.id;
  const sid = String(item?.id ?? '');
  if (!wsId || !sid || savingIds.value.includes(sid)) return;
  savingIds.value = [...savingIds.value, sid];
  try {
    const change = await setSaved({
      workspaceId: wsId,
      id: sid,
      saved: !item.saved,
      saved_from: 'topic_card',
      item,
    });
    syncSavedChange(change);
    notify(change.saved ? '已加入素材库' : '已移出素材库');
  } catch (e: any) {
    notify(e.message ?? '操作失败');
  } finally {
    savingIds.value = savingIds.value.filter((x) => x !== sid);
  }
};

const extractTranscript = async (item: any) => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;

  // 先把抽屉打开并落在全文 tab：用户点完必须立刻有东西可看
  actionItem.value = item;
  actionKind.value = 'fulltext';
  actionDrawerOpen.value = true;

  // 已经有真正文：直接看，不重新排队也不重复扣分
  if (item.has_fulltext || isRealFulltext(item.fulltext)) return;
  // 已经在跑（不管是本次点击还是 resume 恢复的），不重复提交
  if (extractJobs.isRunning(String(item.id))) return;

  try {
    const res = await api.post(`/workspaces/${id}/sources/${item.id}/extract`, { seconds: 1800 });
    const jobId = res?.job_id;
    if (!jobId) throw new Error('转写任务创建失败');
    // 登记到全局跟踪器：轮询不依赖本组件是否还活着
    extractJobs.track(id, { sourceId: String(item.id), jobId: String(jobId), title: String(item.title ?? '') });
    notify('已加入提取队列，全文会显示在「全文」里');
  } catch (e: any) {
    notify(e?.message ?? '提取失败');
  }
};

/** 后端口径同步：文案兜底（带「原链接：」且很短）不算真全文 */
const isRealFulltext = (text: unknown) => {
  const t = String(text ?? '').trim();
  return t.length > 40 && !(t.includes('原链接：') && t.length < 2000);
};

/**
 * 选题操作抽屉：页面持有，卡片只 emit `action`。
 * 「数据」也走同一个抽屉（tab=data），不再是卡片里就地展开。
 */
const actionDrawerOpen = ref(false);
const actionKind = ref<SourceActionKind>('angles');
const actionItem = ref<any>(null);

/**
 * 抽屉里展示用的素材：把全局任务里刚拿到的全文合并进来。
 *
 * 不直接读列表行是因为列表行可能还没被 watch 回写（比如任务在别的页面跑完、
 * 刚切回来），那一下抽屉会显示「还没有全文」，和实际的完成状态对不上。
 */
const drawerItem = computed(() => {
  const item = actionItem.value;
  if (!item) return null;
  const task = extractJobs.taskOf(String(item.id));
  if (!task?.fulltext) return item;
  return { ...item, fulltext: task.fulltext, has_fulltext: !task.partial && isRealFulltext(task.fulltext) };
});

/** 当前赛道：热点+行业切入的行业默认值 */
const profileTrack = computed(() => String(workspace.value?.track ?? ''));

/**
 * 卡片「⋯」→ 打开抽屉。批选不再走这条路：封面右上角的勾选框直接 emit('batch')。
 * 落到哪个 tab 由调用方给（⋯ 默认 angles），抽屉内部可自由互切。
 */
const onCardAction = ({ kind, item }: { kind: SourceActionKind; item: any }) => {
  actionItem.value = item;
  actionKind.value = kind;
  actionDrawerOpen.value = true;
};

/**
 * 抽屉「按这个切口写稿」→ 进成稿页。
 *
 * pkg 带上切口的全部可拍字段（PRD §4.7）：title/angle/method/treatment/on_screen/
 * theme/audience/contents/rules。上一版只带 borrowed/how/hook，成稿页拿不到
 * 「具体做法 / 主拍法 / 镜头内容」，补出来的稿子和切口对不上。
 */
const onCardAngle = async ({ item, topic }: { item: any; topic: any }) => {
  // 写动作自动加入明示：未加入先加入素材库并 toast，再进成稿
  const wsId = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (await ensureSavedForWrite({ workspaceId: wsId, item })) {
    syncSavedChange({ id: String(item.id), saved: true, saved_at: item.saved_at ?? null, saved_from: item.saved_from ?? 'write_action' });
  }
  const title = topic?.title || item?.title || '';
  const pkg = encodeURIComponent(JSON.stringify({
    title,
    angle: topic?.angle ?? '',
    method: topic?.method ?? '',
    treatment: topic?.treatment ?? '',
    on_screen: topic?.on_screen ?? '',
    theme: topic?.theme ?? '',
    audience: topic?.audience ?? '',
    contents: Array.isArray(topic?.contents) ? topic.contents : [],
    rules: Array.isArray(topic?.rules) ? topic.rules : [],
    // 兼容旧字段：history pkg 与成稿页既有读取逻辑都认这两个
    borrowed: topic?.angle ?? '',
    how: topic?.method ?? '',
    hook: topic?.on_screen ?? '',
    evidence: topic?.evidence ?? '',
  }));
  actionDrawerOpen.value = false;
  navigateTo(toWriting(`mode=original&source=${item?.id ?? ''}&topic=${encodeURIComponent(title)}&pkg=${pkg}`));
};

/** 抽屉「文案分析 · 带入成稿改写」→ 带原文进成稿页改写。
 *  点击同时标记流水线「选题」段完成（与成稿页「保存定稿」同一路径：写主表 → recomputeProgress）。*/
const markSourceDone = async (item: any, titleOverride?: string): Promise<string> => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id || !item?.id) return '';
  try {
    return await pipeline.completeSource({
      threadId: newPipelineId.value || undefined,
      sourceId: String(item.id),
      title: titleOverride || String(item?.title ?? ''),
    });
  } catch (e: any) {
    notify(e?.message ?? '标记选题完成失败');
    return '';
  }
};

const onCardRewrite = async (item: any) => {
  // 写动作自动加入明示：未加入先加入素材库并 toast，再带入成稿
  const wsId = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (await ensureSavedForWrite({ workspaceId: wsId, item })) {
    syncSavedChange({ id: String(item.id), saved: true, saved_at: item.saved_at ?? null, saved_from: item.saved_from ?? 'write_action' });
  }
  actionDrawerOpen.value = false;
  const sourceId = String(item?.id ?? '');
  const title = String(item?.title ?? '');
  const threadId = await markSourceDone(item, title);
  if (!threadId && sourceId) {
    // 极端情况：标记失败仍照常带入成稿，避免卡住用户
    navigateTo(toWriting(`mode=rewrite&source=${encodeURIComponent(sourceId)}&topic=${encodeURIComponent(title)}`));
    return;
  }
  const query = `mode=rewrite&source=${encodeURIComponent(sourceId)}&topic=${encodeURIComponent(title)}`
    + (threadId ? `&content=${encodeURIComponent(threadId)}` : '');
  navigateTo(toWriting(query));
};

const refreshTopics = async () => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  topicBusy.value = true;
  try {
    const res = await api.post(`/workspaces/${id}/sources/topics`, {});
    topics.value = res.topics ?? [];
    topicsLoaded.value = true;
  } catch (e: any) {
    // 失败也要结束骨架态并落到真实空状态，不能因 topicsLoaded 恒 false 无限转圈
    topicsLoaded.value = true;
    notify(e.message ?? '刷新失败');
  } finally {
    topicBusy.value = false;
  }
};

// 切换工作台后旧推荐不再有效，重新拉一次；否则会一直显示上一个台的选题
watch(() => workspace.value?.id, () => {
  topicsLoaded.value = false;
  topics.value = [];
});

/* 今日推荐改抽屉后按需加载：打开抽屉才拉，不进页面就白跑一次推荐生成 */
watch(topicDrawerOpen, (open) => {
  if (open && !topicsLoaded.value) void refreshTopics();
});

const loadVideoIntel = async () => {
  const id = workspace.value?.id;
  if (!id) { viLoading.value = false; return; }
  viLoading.value = true;
  try { vi.value = await api.get(`/workspaces/${id}/video-intel/feed`); } catch { vi.value = {}; }
  finally { viLoading.value = false; }
};

const viFetch = async (kind: string, body: any) => {
  const id = workspace.value?.id;
  if (!id) return;
  viBusy.value = true;
  viJobDone.value = false;
  try {
    const res = await api.post(`/workspaces/${id}/video-intel/fetch/${kind}`, body);
    viJob.value = res?.job_id ?? '';
    if (res?.job_id) {
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const st = await api.get(`/workspaces/${id}/video-intel/fetch/status/${res.job_id}`);
        if (st?.status === 'done' || st?.status === 'error') { viJobDone.value = true; break; }
      }
    }
    await loadVideoIntel();
    notify('采集完成');
  } catch (e: any) {
    notify(e.message ?? '采集失败');
  } finally {
    viBusy.value = false;
  }
};

const viOpenDetail = async (v: any) => {
  viDetail.value = v;
  viSummary.value = v.summary ?? '';
  viBreakdown.value = v.breakdown ?? '';
};

const viGen = async (kind: 'summary' | 'breakdown') => {
  const id = workspace.value?.id;
  if (!id || !viDetail.value) return;
  viBusy.value = true;
  try {
    const res = await api.post(`/workspaces/${id}/video-intel/videos/${viDetail.value.id}/${kind}`, {});
    if (kind === 'summary') { viSummary.value = res.summary; viDetail.value.summary = res.summary; }
    else { viBreakdown.value = res.breakdown; viDetail.value.breakdown = res.breakdown; }
  } catch (e: any) { notify(e.message ?? '生成失败'); }
  finally { viBusy.value = false; }
};

const viToInspiration = async (v: any) => {
  const id = workspace.value?.id;
  if (!id) return;
  try {
    const res = await api.post(`/workspaces/${id}/video-intel/videos/${v.id}/to-inspiration`, {});
    if (res?.content_id) navigateTo(toWriting(`source=${encodeURIComponent(res.content_id)}`));
    else notify('已转为选题灵感');
  } catch (e: any) { notify(e.message ?? '转换失败'); }
};

watch(() => route.query.q, (q) => {
  searchQuery.value = String(q ?? '');
  void load();
});
/**
 * 提取完成后把结果写回列表行。
 *
 * 轮询活在全局，页面只读 tasks。任务在别处（或本次页面存活期间）完成时，
 * 这里把 fulltext 落到 items 上，卡片和抽屉立刻显示全文，不用等手动刷新。
 */
watch(
  () => extractJobs.tasks.value,
  (tasks) => {
    for (const [sourceId, task] of Object.entries(tasks)) {
      if (task.status === 'running') continue;
      const idx = items.value.findIndex((i) => String(i.id) === sourceId);
      if (idx < 0) continue;
      const row = items.value[idx];
      // 只写正文和状态，避免整行替换把后端刚返回的字段冲掉
      if (task.fulltext && row.fulltext !== task.fulltext) {
        items.value[idx] = {
          ...row,
          fulltext: task.fulltext,
          has_fulltext: !task.partial && isRealFulltext(task.fulltext),
        };
      }
    }
  },
  { deep: true },
);

/** 进页面 / 换工作台：把后端仍在跑、前端没跟踪的提取任务接回来 */
const resumeExtractJobs = async () => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (id) await extractJobs.resume(id);
};

watch(() => workspace.value?.id, () => { load(); loadVideoIntel(); void resumeExtractJobs(); });
onMounted(() => {
  registerSourcesFilterBridge(copilotFilterBridge);
  /* 热点分析下钻：platforms/keyword/kinds/forms/days/sort 经 URL query 进同一套筛选 state；无平台传空串，归一化不得变「其他」 */
  const drillPatch = normalizeSourcesFilterPatch({
    platforms: String(route.query.platforms ?? ''),
    keyword: String(route.query.keyword ?? ''),
    kinds: String(route.query.kinds ?? ''),
    forms: String(route.query.forms ?? ''),
    days: String(route.query.days ?? ''),
    sort: String(route.query.sort ?? ''),
  });
  if (Object.keys(drillPatch).length) Object.assign(filters.value, drillPatch);
  /* 旧直达链接 ?view=topics：今日推荐已收进抽屉，进页面直接打开抽屉 */
  if (route.query.view === 'topics') topicDrawerOpen.value = true;
  load();
  loadVideoIntel();
  void resumeExtractJobs();
});
onBeforeUnmount(() => unregisterSourcesFilterBridge(copilotFilterBridge));
</script>
