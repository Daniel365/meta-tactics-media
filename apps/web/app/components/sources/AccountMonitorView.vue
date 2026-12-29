<template>
  <div class="grid gap-3">
    <section class="grid gap-2 rounded-xl border border-border bg-card p-3.5">
      <header class="flex flex-wrap items-start justify-between gap-2">
        <div class="grid gap-0.5">
          <h2 class="text-[15px] font-semibold leading-snug sm:text-[16px]">监控博主（{{ accounts.length }} 位）</h2>
          <p class="text-[11.5px] leading-relaxed text-muted-foreground">
            盯住你加入的博主：谁发了新作、谁的哪条跑出来了、拆完一键变你的选题。
            {{ bm.syncSettings.value?.note ?? '' }}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <Segmented v-model="periodStr" :options="PERIODS" />
          <Button size="sm" variant="ghost" @click="emit('back')">← 返回发现对标博主</Button>
        </div>
      </header>

      <div class="flex flex-wrap items-center gap-1.5">
        <Segmented v-model="monitorTab" :options="MONITOR_TABS" />
        <button
          type="button"
          class="ml-auto inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11.5px] transition-colors hover:border-primary hover:text-primary"
          @click="addOpen = !addOpen"
        >{{ addOpen ? '收起' : '＋ 自己添加博主' }}</button>
      </div>

      <form v-if="addOpen" class="grid gap-2 rounded-lg border border-border/70 bg-secondary/25 p-2.5" @submit.prevent="submitAdd">
        <div class="grid gap-2 sm:grid-cols-[110px_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
          <Label label="平台">
            <Select v-model="form.platform" class="h-8 text-[12px]">
              <option value="">自动识别</option>
              <option value="douyin">抖音</option>
              <option value="xiaohongshu">小红书</option>
              <option value="wechat">公众号</option>
            </Select>
          </Label>
          <Label label="粘贴主页链接或账号">
            <Input v-model="form.url" class="h-8 text-[12px]" placeholder="抖音/小红书主页链接、抖音号、小红书 userId 或公众号名" />
          </Label>
          <Label label="昵称（可选）">
            <Input v-model="form.name" class="h-8 text-[12px]" placeholder="留空则按已采集数据回填" />
          </Label>
          <Button size="sm" type="submit" :disabled="adding || !form.url.trim()">{{ adding ? '保存中…' : '保存博主' }}</Button>
        </div>
        <p class="text-[10.5px] leading-relaxed text-muted-foreground">
          同步能力先说清：小红书有 userId 可每天自动同步 1 次；抖音暂不支持自动同步、作品靠既有采集匹配；公众号只手动添加、不自动监控，小红书无 userId 不能同步。
        </p>
      </form>
    </section>

    <BenchmarkIdentitySection :bm="bm" />

    <!-- 0 账号三步引导 -->
    <section v-if="!accounts.length && !accountsLoading" class="grid gap-3 rounded-xl border border-dashed border-border bg-card p-4">
      <h3 class="text-[13.5px] font-semibold">还没有监控博主，三步开始盯人</h3>
      <ol class="grid gap-2 text-[12px] leading-relaxed text-muted-foreground sm:grid-cols-3">
        <li class="rounded-lg border border-border/70 p-3"><strong class="text-foreground">1. 去 01 挑人</strong><br />在「发现对标博主」看系统推荐与赛道博主，点「加入监控」。</li>
        <li class="rounded-lg border border-border/70 p-3"><strong class="text-foreground">2. 自己粘贴添加</strong><br />点上方「＋ 自己添加博主」，粘贴主页链接自动识别平台。</li>
        <li class="rounded-lg border border-border/70 p-3"><strong class="text-foreground">3. 选题卡顺手加</strong><br />在选题卡作者旁点「＋对标」，边看选题边沉淀监控池。</li>
      </ol>
      <p class="text-[11px] text-muted-foreground">同步现实：小红书（有 userId）可自动同步；抖音自动同步暂不支持；公众号手动添加。加进来后这里回答三问：谁更新、谁起量、谁值得拆。</p>
      <Button size="sm" class="w-fit" @click="emit('back')">去 01 发现对标博主</Button>
    </section>

    <template v-else>
      <!-- 最新作品 / 爆款动态 -->
      <section v-if="monitorTab !== 'accounts'" class="grid gap-2.5 rounded-xl border border-border bg-card p-3.5">
        <header class="grid gap-0.5">
          <h3 class="text-[13.5px] font-semibold">{{ monitorTab === 'works' ? '最新作品 · 谁更新了' : '爆款动态 · 谁起量了' }}</h3>
          <p class="text-[11px] text-muted-foreground">{{ bm.feed.value?.note ?? '跨监控账号聚合，口径与账号列表一致。' }}</p>
        </header>
        <div v-if="bm.feedLoading.value" class="grid gap-2" aria-busy="true">
          <div v-for="n in 3" :key="n" class="h-20 animate-pulse rounded-lg bg-secondary/60" />
        </div>
        <p v-else-if="!feedWorks.length" class="rounded-md border border-dashed border-border px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
          <template v-if="monitorTab === 'works'">近 {{ periodDays }} 天监控博主还没有匹配到新作。抖音/公众号暂不支持自动同步，新作靠既有采集匹配；可以切到账号列表看谁待补采。</template>
          <template v-else>近 {{ periodDays }} 天还没有达到 1.5x 的作品。基线不足（同形态满 8 条才算倍数）的账号不会出现在这里，先积累作品。</template>
        </p>
        <div v-else class="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          <article v-for="(w, i) in feedWorks" :key="`${w.account_id}-${w.work_key}`" class="grid content-start gap-1.5">
            <ContentCard :item="{ ...w, author: w.account_name, author_avatar_url: w.account_avatar_url }" @open="openWorkPreview(feedWorks, i)" />
            <div class="flex flex-wrap items-center gap-1 text-[10.5px] text-muted-foreground">
              <button type="button" class="font-medium text-foreground hover:underline" @click="openDetailById(w.account_id, 'overview')">{{ w.account_name }}</button>
              <span>· {{ platformLabel(w.platform) }} · {{ w.time_basis === 'published_at' ? '发布' : '采集' }} {{ (w.effective_at ?? '').slice(0, 10) }}</span>
              <span v-if="w.multiplier !== null" class="rounded-full bg-primary/10 px-2 py-0.5 font-semibold text-primary" :title="w.multiplier_note">{{ w.multiplier }}x</span>
              <span class="tabular-nums">{{ w.metric_label }} {{ fmt(w.metric_value) }}</span>
            </div>
            <div class="flex flex-wrap gap-1.5">
              <a v-if="w.url" :href="w.url" target="_blank" class="inline-flex h-6 items-center rounded-md border border-border px-2 text-[10.5px] hover:border-accent">看原作 ↗</a>
              <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" @click="openDetailById(w.account_id, 'breakout')">拆解</Button>
              <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" @click="emit('derive', w)">做同题</Button>
            </div>
          </article>
        </div>
      </section>

      <!-- 账号列表 -->
      <section v-else class="grid gap-2.5 rounded-xl border border-border bg-card p-3.5">
        <div class="flex flex-wrap items-center gap-1.5">
          <div class="w-44 shrink-0"><SearchBox v-model="keyword" placeholder="搜博主昵称" /></div>
          <div class="w-28 shrink-0"><Select v-model="platformFilter" class="h-8 w-full text-[12px]">
            <option value="">全部平台</option>
            <option value="douyin">抖音</option>
            <option value="xiaohongshu">小红书</option>
            <option value="wechat">公众号</option>
          </Select></div>
          <div class="w-32 shrink-0"><Select v-model="sourceFilter" class="h-8 w-full text-[12px]">
            <option value="">全部来源</option>
            <option v-for="s in sourceOptions" :key="s" :value="s">{{ s }}</option>
          </Select></div>
          <div class="w-36 shrink-0"><Select v-model="syncFilter" class="h-8 w-full text-[12px]">
            <option value="">全部同步状态</option>
            <option value="monitoring">监控中</option>
            <option value="paused">已暂停</option>
            <option value="unsupported">暂不支持自动同步</option>
            <option value="error">上次同步失败</option>
          </Select></div>
          <span class="text-[11px] text-muted-foreground">当前排序：<span class="font-medium text-foreground">{{ sortLabel }}</span></span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5" aria-label="快捷排序">
          <span class="text-[11px] text-muted-foreground">快捷排序</span>
          <button
            v-for="q in MONITOR_QUICK_SORTS"
            :key="q.key"
            type="button"
            :class="cn('rounded-full px-2.5 py-1 text-[11px] transition-colors', quick === q.key ? 'bg-foreground font-medium text-background' : 'border border-border text-muted-foreground hover:text-foreground')"
            @click="applyQuick(q.key)"
          >{{ q.label }}</button>
          <button
            type="button"
            :class="cn('rounded-full px-2.5 py-1 text-[11px] transition-colors', !quick && !sort.key ? 'bg-foreground font-medium text-background' : 'border border-border text-muted-foreground hover:text-foreground')"
            @click="resetSort"
          >默认（新作优先）</button>
        </div>

        <div v-if="showAccountsSkeleton.value" class="grid gap-1.5" aria-busy="true">
          <div v-for="n in 4" :key="n" class="h-14 animate-pulse rounded-lg bg-secondary/60" />
        </div>
        <div v-else-if="accountsError.value && !accounts.length" class="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11.5px] text-destructive">
          监控博主加载失败：{{ accountsError.value }} ·
          <button type="button" class="underline" @click="bm.loadAccounts()">重试</button>
        </div>
        <p v-else-if="!filtered.length" class="rounded-md border border-dashed border-border px-3 py-2 text-[12px] text-muted-foreground">
          没有符合筛选的博主，换个平台/来源/关键词试试。
        </p>
        <Table v-else class="rounded-lg border border-border/70" table-class="min-w-[1180px] table-fixed">
          <TableCaption class="sr-only">监控博主列表，可按粉丝、中位表现、最高表现、已采作品、爆款、最近发布排序</TableCaption>
          <!-- 固定列宽：宽屏时 auto 布局会把数值列撑得过散、与表头对不上眼 -->
          <colgroup>
            <col class="w-9" /><col class="w-[190px]" /><col class="w-[75px]" /><col class="w-[115px]" />
            <col class="w-[115px]" /><col class="w-[90px]" /><col class="w-[100px]" /><col class="w-[85px]" />
            <col class="w-[160px]" /><col class="w-[230px]" />
          </colgroup>
          <TableHeader>
            <TableRow class="bg-secondary/40 hover:bg-secondary/40">
              <TableHead class="w-9"><span class="sr-only">对比勾选</span></TableHead>
              <TableHead
                v-for="col in columns"
                :key="col.label"
                :class="cn(col.numeric ? 'text-right' : '', col.key === 'actions' ? 'sticky right-0 bg-[color-mix(in_oklab,var(--secondary)_40%,var(--card))] shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.18)]' : '')"
                :aria-sort="col.sortKey ? ariaSort(col.sortKey) : undefined"
                :title="col.title"
              >
                <button
                  v-if="col.sortKey"
                  type="button"
                  class="inline-flex items-center gap-1 rounded px-0.5 py-0.5 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  :class="sort.key === col.sortKey ? 'font-semibold text-foreground' : ''"
                  @click="toggleSort(col.sortKey)"
                >
                  {{ col.label }}
                  <ArrowDown v-if="sort.key === col.sortKey && sort.dir === 'desc'" class="h-3 w-3" aria-hidden="true" />
                  <ArrowUp v-else-if="sort.key === col.sortKey" class="h-3 w-3" aria-hidden="true" />
                  <ArrowUpDown v-else class="h-3 w-3 opacity-50" aria-hidden="true" />
                </button>
                <template v-else>{{ col.label }}</template>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="a in sorted" :key="a.id" :data-monitor="a.id">
              <TableCell>
                <input
                  type="checkbox"
                  class="h-4 w-4"
                  :checked="compareIds.has(a.id)"
                  :disabled="!compareIds.has(a.id) && compareIds.size >= 5"
                  :title="compareIds.size >= 5 && !compareIds.has(a.id) ? '对比最多勾选 5 位' : '勾选加入横向对比（2-5 位）'"
                  @change="toggleCompare(a.id)"
                />
              </TableCell>
              <TableCell>
                <div class="flex items-start gap-2.5">
                  <span class="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-selected text-[13px] font-semibold text-muted-foreground">
                    <img v-if="a.avatar_url" :src="a.avatar_url" :alt="a.name" class="h-full w-full object-cover" loading="lazy" referrerpolicy="no-referrer" />
                    <template v-else>{{ a.name.slice(0, 1) }}</template>
                  </span>
                  <div class="grid min-w-0 gap-0.5">
                    <button type="button" class="block max-w-full truncate text-left text-[13px] font-semibold hover:underline" :title="a.name" @click="openDetail(a, 'overview')">
                      {{ a.name }}
                      <span v-if="isUnreadNew(a, seenAt)" class="ml-1 rounded-full bg-primary px-1.5 py-px text-[9.5px] font-medium text-primary-foreground">新作</span>
                    </button>
                    <span class="text-[10.5px] text-muted-foreground">
                      {{ platformLabel(a.platform) }} · {{ a.source_label }}
                      <template v-if="a.identity_id"> · 同人已合并</template>
                    </span>
                    <span v-if="!a.work_count" class="text-[10px] leading-snug text-muted-foreground">{{ noWorksReason(a) }}</span>
                  </div>
                </div>
              </TableCell>
              <TableCell class="text-right tabular-nums">
                <span v-if="a.follower_count" class="font-medium">{{ fmt(a.follower_count) }}</span>
                <span v-else class="text-muted-foreground" title="粉丝未取到，不假零">—</span>
              </TableCell>
              <TableCell class="text-right tabular-nums">
                <span v-if="a.median_performance !== null" class="font-medium">{{ fmt(a.median_performance) }}</span>
                <span v-else class="text-muted-foreground" :title="`${a.metric_label}未取到`">—</span>
                <span class="block text-[10px] text-muted-foreground">{{ a.metric_label }}中位</span>
              </TableCell>
              <TableCell class="text-right tabular-nums">
                <span v-if="a.best_performance !== null">{{ fmt(a.best_performance) }}</span>
                <span v-else class="text-muted-foreground">—</span>
                <a v-if="a.best_work?.url" :href="a.best_work.url" target="_blank" class="block max-w-[150px] truncate text-[10px] text-muted-foreground hover:underline" :title="a.best_work.title">代表作 ↗</a>
              </TableCell>
              <TableCell class="text-right tabular-nums">
                <span class="font-medium">{{ a.work_count }} 条</span>
                <span class="block text-[10.5px] text-muted-foreground">近 30 天 {{ a.recent_30d_count }} 条</span>
              </TableCell>
              <TableCell class="text-right tabular-nums">
                <template v-if="a.baseline_ready">
                  <span :class="a.outlier_count ? 'font-medium text-primary' : 'text-muted-foreground'">{{ a.outlier_count }} 条</span>
                  <span class="block text-[10.5px] text-muted-foreground">最高 {{ a.max_multiplier ? `${a.max_multiplier}x` : '—' }}</span>
                </template>
                <span v-else class="text-[11px] text-muted-foreground" :title="a.baseline_note">基线积累中 {{ a.baseline_sample }}/8</span>
              </TableCell>
              <TableCell class="tabular-nums">
                <span v-if="a.last_effective_at">{{ relativeDay(a.last_effective_at) }}</span>
                <span v-else class="text-muted-foreground">—</span>
                <span class="block text-[10px] text-muted-foreground">
                  {{ a.last_published_at ? '发布时间' : a.last_effective_at ? '采集时间' : '暂无作品' }}
                </span>
              </TableCell>
              <TableCell>
                <span :class="cn(syncBadgeClass(a), 'whitespace-nowrap')">{{ syncBadge(a) }}</span>
                <span v-if="a.last_error" class="block truncate text-[10px] text-destructive" :title="a.last_error">{{ a.last_error }}</span>
                <span v-else-if="a.sync_note" class="block truncate text-[10px] text-muted-foreground" :title="a.sync_note">{{ a.sync_note }}</span>
              </TableCell>
              <TableCell class="sticky right-0 bg-card shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.18)]">
                <div class="flex flex-nowrap items-center gap-1">
                  <Button size="sm" class="h-7 px-2.5 text-[11px]" @click="openDetail(a, 'overview')">查看</Button>
                  <Button size="sm" variant="ghost" class="h-7 px-2 text-[11px]" @click="openDetail(a, 'works')">作品</Button>
                  <Button
                    size="sm" variant="ghost" class="h-7 px-2 text-[11px]"
                    :disabled="!a.baseline_ready"
                    :title="a.baseline_ready ? '爆款 vs 普通对照与选题模式' : `还没有跑出来的作品：${a.baseline_note}`"
                    @click="openDetail(a, 'breakout')"
                  >拆解</Button>
                  <!-- 菜单不能留在表格里：横向滚动容器会裁切并产生纵向滚动把表头滚走，改 Teleport 固定定位 -->
                  <Button size="sm" variant="ghost" class="h-7 px-2 text-[11px]" :aria-expanded="moreId === a.id" @click="toggleMore(a, $event)">更多</Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <p class="text-[10.5px] leading-relaxed text-muted-foreground">
          中位/最高是平台原生口径（公众号阅读、抖音/小红书点赞），跨平台不直接比大小；爆款倍数按平台+形态、此前同形态中位为基线、满 8 条才算，累计口径。缺失显示「—」并沉底，不假零。默认序：未读新作优先 → 最近发布。
        </p>
      </section>
    </template>

    <!-- 「更多」菜单：Teleport 到 body 固定定位，避开表格滚动容器裁切 -->
    <Teleport to="body">
      <template v-if="moreAccount">
        <div class="fixed inset-0 z-40" @click="closeMore" />
        <div
          class="fixed z-50 grid w-44 gap-0.5 rounded-lg border border-border bg-card p-1 shadow-lg"
          :style="{ top: `${morePos.top}px`, right: `${morePos.right}px` }"
          role="menu"
        >
          <button
            type="button"
            class="rounded px-2 py-1.5 text-left text-[11.5px] hover:bg-secondary disabled:cursor-not-allowed disabled:text-muted-foreground"
            :disabled="moreAccount.sync_supported === false || syncing.has(moreAccount.id) || moreAccount.status === 'paused'"
            :title="moreAccount.status === 'paused' ? '已暂停，先恢复监控' : moreAccount.sync_note ?? ''"
            @click="sync(moreAccount)"
          >{{ moreAccount.sync_supported === false ? '同步补采（不支持）' : syncing.has(moreAccount.id) ? '同步中…' : '同步补采' }}</button>
          <button v-if="moreAccount.status !== 'paused'" type="button" class="rounded px-2 py-1.5 text-left text-[11.5px] hover:bg-secondary" @click="pause(moreAccount)">暂停监控</button>
          <button v-else type="button" class="rounded px-2 py-1.5 text-left text-[11.5px] hover:bg-secondary" @click="resume(moreAccount)">恢复监控</button>
          <a v-if="moreAccount.url" :href="moreAccount.url" target="_blank" class="rounded px-2 py-1.5 text-[11.5px] hover:bg-secondary" @click="closeMore">打开原主页 ↗</a>
          <span v-else class="rounded px-2 py-1.5 text-[11.5px] text-muted-foreground" title="没有主页链接">原主页未取到</span>
          <button type="button" class="rounded px-2 py-1.5 text-left text-[11.5px] text-destructive hover:bg-destructive/5" @click="askRemove(moreAccount)">移除监控</button>
        </div>
      </template>
    </Teleport>

    <!-- 对比浮条 + 矩阵 -->
    <div v-if="compareIds.size" class="sticky bottom-3 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card/95 px-3 py-2 shadow-lg backdrop-blur">
      <span class="text-[12px]">已勾选 {{ compareIds.size }} 位{{ compareIds.size < 2 ? '，再选 1 位可对比' : '' }}</span>
      <Button size="sm" :disabled="compareIds.size < 2" @click="compareOpen = true">横向对比</Button>
      <Button size="sm" variant="ghost" @click="compareIds.clear()">清空</Button>
    </div>
    <!-- 对比矩阵约占屏宽 60%，窄窗以 calc(100vw-3rem) 封顶防溢出（移动端保持全宽底部抽屉） -->
    <Dialog v-model="compareOpen" title="多账号横向对比" description="跨平台只比相对倍数与趋势；中位/最高为各平台原生口径，不直接比大小。" class="sm:w-[60vw] sm:max-w-[calc(100vw-3rem)]">
      <div class="overflow-x-auto">
        <table class="w-full min-w-[560px] text-[12px]">
          <thead>
            <tr class="border-b border-border text-left">
              <th class="px-2 py-1.5 font-medium text-muted-foreground">指标</th>
              <th v-for="a in compareAccounts" :key="a.id" class="px-2 py-1.5 font-semibold">{{ a.name }}<span class="block text-[10px] font-normal text-muted-foreground">{{ platformLabel(a.platform) }}</span></th>
              <th class="px-2 py-1.5 font-medium text-muted-foreground">监控池中位</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in compareRows" :key="row.label" class="border-b border-border/50">
              <td class="px-2 py-1.5 text-muted-foreground">{{ row.label }}</td>
              <td
                v-for="a in compareAccounts" :key="a.id"
                class="px-2 py-1.5 tabular-nums"
                :class="row.bestId === a.id ? 'font-semibold text-primary' : ''"
              >{{ row.value(a) }}</td>
              <td class="px-2 py-1.5 tabular-nums text-muted-foreground">{{ row.pool }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="mt-2 text-[11px] text-muted-foreground">每行高亮最优（同口径内）；份额与趋势叠加在数据积累后补，先看相对倍数判断是个案还是普遍。</p>
      <template #footer><Button size="sm" @click="compareOpen = false">关闭</Button></template>
    </Dialog>

    <!-- 移除二次确认 -->
    <Dialog v-model="removeOpen" title="移除监控？" :description="removeTarget ? `将移除「${removeTarget.name}」。已采作品与已建流水线保留，只是不再盯这个博主；快照历史保留。` : ''">
      <template #footer>
        <Button size="sm" variant="ghost" @click="removeOpen = false">取消</Button>
        <Button size="sm" :disabled="removing" @click="confirmRemove">{{ removing ? '移除中…' : '确认移除' }}</Button>
      </template>
    </Dialog>

    <!-- 最新作品/爆款动态卡详情：与选题页同一套 MediaPreview，关闭回列表原位置 -->
    <MediaPreview
      v-model:open="previewOpen"
      v-model:index="previewIndex"
      :items="previewItems"
      :workspace-id="workspace?.id"
    />

    <MonitorDetailDrawer
      v-model="detailOpen"
      :bm="bm"
      :account="detailAccount"
      :initial-section="detailSection"
      @extract="(a, w) => emit('extract', a, w)"
      @derive="(w) => emit('derive', w)"
    />
  </div>
</template>

<script setup lang="ts">
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { fmtStat } from '~/components/platform-content/types';
import type { MonitorAccount, MonitorWork } from '~/composables/useBenchmark';
import {
  MONITOR_QUICK_SORTS, MONITOR_SORT_LABELS, isUnreadNew, nextMonitorSort,
  quickSortMonitors, sortMonitors,
  type MonitorQuickSort, type MonitorSortKey, type MonitorSortState,
} from '~/components/sources/monitorSort';

const props = defineProps<{ bm: ReturnType<typeof useBenchmark>; focusId?: string }>();
const emit = defineEmits<{ back: []; extract: [MonitorAccount, MonitorWork]; derive: [MonitorWork] }>();

const { accounts, accountsError, accountsLoading, showAccountsSkeleton } = props.bm;
/* 动态卡点击/键盘 Enter·Space → 详情预览（卡外按钮不进卡片，不误触） */
const { workspace, previewOpen, previewIndex, previewItems, openWorkPreview } = useMonitorWorkPreview();
const route = useRoute();
const router = useRouter();

const MONITOR_TABS = [
  { key: 'accounts', label: '账号列表' },
  { key: 'works', label: '最新作品' },
  { key: 'outliers', label: '爆款动态' },
];
const PERIODS = [
  { key: '7', label: '近 7 天' },
  { key: '28', label: '近 28 天' },
  { key: '90', label: '近 90 天' },
];
const monitorTab = ref(String(route.query.monitor_tab ?? 'accounts'));
const periodDays = computed(() => props.bm.periodDays.value);
const periodStr = computed({
  get: () => String(periodDays.value),
  set: (v: string) => { void props.bm.loadAccounts(Number(v)); if (monitorTab.value !== 'accounts') void props.bm.loadFeed(Number(v)); },
});

const syncUrl = () => {
  const q: Record<string, string> = { ...route.query } as any;
  q.tab = 'accounts';
  q.view = '02';
  q.monitor_tab = monitorTab.value;
  if (detailAccount.value && detailOpen.value) q.account = detailAccount.value.id;
  else delete q.account;
  void router.replace({ query: q });
};
watch(monitorTab, (tab) => {
  syncUrl();
  if (tab !== 'accounts') void props.bm.loadFeed();
});

const feedWorks = computed(() =>
  monitorTab.value === 'works' ? props.bm.feed.value?.latest ?? [] : props.bm.feed.value?.outliers ?? []);

/* 筛选与排序 */
const keyword = ref('');
const platformFilter = ref('');
const sourceFilter = ref('');
const syncFilter = ref('');
const sourceOptions = computed(() => [...new Set(accounts.value.map((a) => a.source_label))]);
const filtered = computed(() => accounts.value.filter((a) =>
  (!keyword.value || a.name.includes(keyword.value.trim()))
  && (!platformFilter.value || a.platform === platformFilter.value)
  && (!sourceFilter.value || a.source_label === sourceFilter.value)
  && (!syncFilter.value || a.sync_status === syncFilter.value)));
const sort = ref<MonitorSortState>({ key: null, dir: 'desc' });
const quick = ref<MonitorQuickSort | ''>('');
const seenAt = ref<string | null>(null);
onMounted(() => {
  seenAt.value = localStorage.getItem('monitor_seen_at');
  if (monitorTab.value !== 'accounts') void props.bm.loadFeed();
  const accountId = String(route.query.account ?? props.focusId ?? '');
  if (accountId) {
    const hit = accounts.value.find((a) => a.id === accountId);
    if (hit) openDetail(hit, 'overview');
  }
  syncUrl();
});
const sorted = computed(() =>
  quick.value ? quickSortMonitors(filtered.value, quick.value) : sortMonitors(filtered.value, sort.value, seenAt.value));
const sortLabel = computed(() => {
  if (quick.value) return MONITOR_QUICK_SORTS.find((q) => q.key === quick.value)?.label ?? '';
  return sort.value.key
    ? `${MONITOR_SORT_LABELS[sort.value.key]}${sort.value.dir === 'desc' ? '降序' : '升序'}`
    : '默认（未读新作 → 最近发布）';
});
const toggleSort = (key: MonitorSortKey) => { quick.value = ''; sort.value = nextMonitorSort(sort.value, key); };
const applyQuick = (key: MonitorQuickSort) => { quick.value = key; sort.value = { key: null, dir: 'desc' }; };
const resetSort = () => { quick.value = ''; sort.value = { key: null, dir: 'desc' }; };
const ariaSort = (key: MonitorSortKey) =>
  sort.value.key === key ? (sort.value.dir === 'desc' ? 'descending' : 'ascending') : 'none';

const columns: Array<{ key: string; sortKey: MonitorSortKey | null; label: string; numeric?: boolean; title?: string }> = [
  { key: 'name', sortKey: null, label: '博主' },
  { key: 'fans', sortKey: 'follower_count', label: '粉丝数', numeric: true, title: '未取到显示 — 并沉底' },
  { key: 'median', sortKey: 'median_performance', label: '中位表现（平台口径）', numeric: true, title: '公众号阅读、其余点赞的中位数；跨平台不直接比大小' },
  { key: 'best', sortKey: 'best_performance', label: '最高表现（平台口径）', numeric: true },
  { key: 'works', sortKey: 'work_count', label: '已采作品', numeric: true, title: '与详情作品数同口径' },
  { key: 'outliers', sortKey: 'max_multiplier', label: '爆款（近周期）', numeric: true, title: '≥3x 条数与最高倍数；基线不足显示积累进度' },
  { key: 'recent', sortKey: 'last_effective_at', label: '最近发布', title: '无发布时间时按采集时间并标注' },
  { key: 'sync', sortKey: null, label: '同步状态' },
  { key: 'actions', sortKey: null, label: '操作' },
];

/* 详情抽屉 */
const detailOpen = ref(false);
const detailAccount = ref<MonitorAccount | null>(null);
const detailSection = ref('overview');
const openDetail = (a: MonitorAccount, section: string) => {
  detailAccount.value = a;
  detailSection.value = section;
  detailOpen.value = true;
  localStorage.setItem('monitor_seen_at', new Date().toISOString());
  syncUrl();
};
const openDetailById = (id: string | undefined, section: string) => {
  const hit = accounts.value.find((a) => a.id === id);
  if (hit) openDetail(hit, section);
};
watch(detailOpen, () => syncUrl());
watch(() => props.focusId, (id) => { if (id) openDetailById(id, 'overview'); });

/* 对比 */
const compareIds = reactive(new Set<string>());
const compareOpen = ref(false);
const toggleCompare = (id: string) => {
  if (compareIds.has(id)) compareIds.delete(id);
  else if (compareIds.size < 5) compareIds.add(id);
};
const compareAccounts = computed(() => accounts.value.filter((a) => compareIds.has(a.id)));
const poolMedian = (pick: (a: MonitorAccount) => number | null) => {
  const vals = accounts.value.map(pick).filter((n): n is number => n !== null).sort((x, y) => x - y);
  if (!vals.length) return '—';
  const m = Math.floor(vals.length / 2);
  return fmt(vals.length % 2 ? vals[m] : Math.round((vals[m - 1] + vals[m]) / 2));
};
const compareRows = computed(() => {
  const rows: Array<{ label: string; pick: (a: MonitorAccount) => number | null; render: (a: MonitorAccount) => string }> = [
    { label: '粉丝数', pick: (a) => a.follower_count, render: (a) => fmt(a.follower_count) },
    { label: `近 ${periodDays.value} 天发布`, pick: (a) => a.period_count, render: (a) => `${a.period_count} 条` },
    { label: '中位表现（平台口径）', pick: (a) => a.median_performance, render: (a) => `${fmt(a.median_performance)} ${a.metric_label}` },
    { label: '每万粉丝中位表现', pick: (a) => (a.follower_count && a.median_performance !== null ? Math.round((a.median_performance / a.follower_count) * 10000) : null), render: (a) => (a.follower_count && a.median_performance !== null ? fmt(Math.round((a.median_performance / a.follower_count) * 10000)) : '—') },
    { label: '爆款数（≥3x）', pick: (a) => a.outlier_count, render: (a) => (a.baseline_ready ? `${a.outlier_count} 条` : `基线 ${a.baseline_sample}/8`) },
    { label: '最高倍数', pick: (a) => a.max_multiplier, render: (a) => (a.max_multiplier ? `${a.max_multiplier}x` : '—') },
    { label: '已采作品', pick: (a) => a.work_count, render: (a) => `${a.work_count} 条` },
    { label: '数据完整度', pick: (a) => a.completeness_pct, render: (a) => (a.completeness_pct !== null ? `${a.completeness_pct}%` : '—') },
  ];
  return rows.map((r) => {
    const vals = compareAccounts.value.map((a) => ({ id: a.id, v: r.pick(a) })).filter((x) => x.v !== null);
    const bestId = vals.length ? vals.sort((x, y) => (y.v ?? 0) - (x.v ?? 0))[0].id : '';
    return { label: r.label, value: r.render, pool: poolMedian(r.pick), bestId };
  });
});

/* 更多菜单 / 同步 / 暂停 / 移除 */
const moreId = ref('');
const morePos = ref({ top: 0, right: 0 });
const moreAccount = computed(() => accounts.value.find((a) => a.id === moreId.value) ?? null);
const closeMore = () => { moreId.value = ''; };
const toggleMore = (a: MonitorAccount, e: MouseEvent) => {
  if (moreId.value === a.id) { closeMore(); return; }
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  // 菜单约 170px 高：下方放不下就翻到按钮上方
  morePos.value = {
    top: r.bottom + 176 > window.innerHeight ? Math.max(8, r.top - 176) : r.bottom + 4,
    right: Math.max(8, window.innerWidth - r.right),
  };
  moreId.value = a.id;
};
const onMoreKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMore(); };
watch(moreId, (id) => {
  if (id) {
    window.addEventListener('scroll', closeMore, true);
    window.addEventListener('resize', closeMore);
    window.addEventListener('keydown', onMoreKey);
  } else {
    window.removeEventListener('scroll', closeMore, true);
    window.removeEventListener('resize', closeMore);
    window.removeEventListener('keydown', onMoreKey);
  }
});
onBeforeUnmount(() => {
  window.removeEventListener('scroll', closeMore, true);
  window.removeEventListener('resize', closeMore);
  window.removeEventListener('keydown', onMoreKey);
});
const syncing = reactive(new Set<string>());
const sync = async (a: MonitorAccount) => {
  moreId.value = '';
  syncing.add(a.id);
  try { await props.bm.syncAccount(a.id); }
  catch (e: any) { notify(e?.message ?? '同步失败'); }
  finally { syncing.delete(a.id); }
};
const pause = async (a: MonitorAccount) => { moreId.value = ''; await props.bm.pauseAccount(a.id); };
const resume = async (a: MonitorAccount) => { moreId.value = ''; await props.bm.resumeAccount(a.id); };
const removeOpen = ref(false);
const removeTarget = ref<MonitorAccount | null>(null);
const removing = ref(false);
const askRemove = (a: MonitorAccount) => { moreId.value = ''; removeTarget.value = a; removeOpen.value = true; };
const confirmRemove = async () => {
  if (!removeTarget.value) return;
  removing.value = true;
  try {
    await props.bm.removeAccount(removeTarget.value.id);
    compareIds.delete(removeTarget.value.id);
    removeOpen.value = false;
  } catch (e: any) {
    notify(e?.message ?? '移除失败');
  } finally {
    removing.value = false;
  }
};

/* 自己添加 */
const addOpen = ref(false);
const adding = ref(false);
const form = reactive({ platform: '', url: '', name: '' });
const submitAdd = async () => {
  if (!form.url.trim()) return;
  adding.value = true;
  try {
    await props.bm.addAccount({ input: form.url.trim(), platform_hint: form.platform || undefined, name: form.name.trim() || undefined });
    form.url = '';
    form.name = '';
    addOpen.value = false;
  } catch (e: any) {
    notify(e?.message ?? '添加失败');
  } finally {
    adding.value = false;
  }
};

const fmt = fmtStat;
const platformLabel = (p: string) => ({ douyin: '抖音', xiaohongshu: '小红书', wechat: '公众号' } as Record<string, string>)[p] ?? p;
const relativeDay = (raw: string) => {
  const t = new Date(raw).getTime();
  const days = Math.floor((Date.now() - t) / 864e5);
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 30) return `${days} 天前`;
  return raw.slice(0, 10);
};
const noWorksReason = (a: MonitorAccount) =>
  a.sync_supported === false
    ? '暂无已采作品：该平台暂不支持自动同步，等既有采集匹配'
    : '暂无已采作品：等待首次同步，可在「更多」里同步补采';
const syncBadge = (a: MonitorAccount) =>
  a.status === 'paused' ? '已暂停'
    : a.syncing ? '同步中…'
      : a.last_error ? '上次同步失败'
        : a.sync_supported ? '监控中' : '暂不支持自动同步';
const syncBadgeClass = (a: MonitorAccount) => cn(
  'rounded-full px-2 py-0.5 text-[10.5px]',
  a.status === 'paused' ? 'bg-secondary text-muted-foreground'
    : a.last_error ? 'bg-destructive/10 text-destructive'
      : a.sync_supported ? 'bg-primary/10 text-primary' : 'bg-secondary text-muted-foreground',
);
</script>
