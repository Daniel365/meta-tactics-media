<template>
  <SideDrawer
    :model-value="modelValue"
    size="xl"
    :min-width="420"
    :max-width="1100"
    storage-key="monitor-detail"
    :title="account ? `${account.name} · ${platformLabel(account.platform)}` : '博主详情'"
    :description="account ? `${account.source_label} · ${account.sync_note ?? ''}` : ''"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="account" class="grid gap-3 text-[13px]">
      <div class="flex flex-wrap items-center gap-1.5">
        <Segmented v-model="section" :options="SECTIONS" />
        <span class="ml-auto flex flex-wrap gap-1.5">
          <Button size="sm" variant="ghost" class="h-7 px-2 text-[11px]" :disabled="syncing || account.sync_supported === false" :title="account.sync_note ?? ''" @click="sync">
            {{ account.sync_supported === false ? '暂不支持同步' : syncing ? '同步中…' : '同步补采' }}
          </Button>
          <a v-if="account.url" :href="account.url" target="_blank" class="inline-flex h-7 items-center rounded-md border border-border px-2 text-[11px] hover:border-accent">原主页 ↗</a>
        </span>
      </div>

      <div v-if="loading && !report" class="grid gap-2" aria-busy="true">
        <div v-for="n in 4" :key="n" class="h-16 animate-pulse rounded-lg bg-secondary/60" />
      </div>
      <p v-else-if="!report" class="rounded-md border border-dashed border-border px-3 py-2 text-[12px] text-muted-foreground">
        详情加载失败或暂无数据。
        <button type="button" class="underline" @click="reload">重试</button>
      </p>

      <!-- 概览 -->
      <template v-else-if="section === 'overview'">
        <section class="grid gap-1 rounded-xl border border-primary/30 bg-primary/[0.04] p-3">
          <h4 class="text-[12px] font-semibold text-muted-foreground">一句结论（规则生成，可追溯）</h4>
          <p class="text-[14px] font-medium leading-relaxed">{{ report.conclusion.text }}</p>
          <p class="text-[11px] text-muted-foreground">证据：{{ report.conclusion.evidence.join(' · ') }}</p>
        </section>
        <section class="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div v-for="m in metrics" :key="m.label" class="grid gap-0.5 rounded-lg border border-border/70 px-2.5 py-2">
            <span class="text-[10.5px] text-muted-foreground">{{ m.label }}</span>
            <strong class="text-[15px] tabular-nums">{{ m.value }}</strong>
            <span v-if="m.hint" class="text-[10px] leading-snug text-muted-foreground">{{ m.hint }}</span>
          </div>
        </section>
        <section class="grid gap-1.5 rounded-lg border border-border/70 p-3">
          <h4 class="text-[12.5px] font-semibold">作品表现散点（横轴时间 · 纵轴{{ account.metric_label }} · 爆款高亮）</h4>
          <div v-if="scatterPoints.length" class="relative h-36 rounded-md bg-secondary/30">
            <span
              v-for="pt in scatterPoints"
              :key="pt.work_key"
              class="absolute h-2 w-2 -translate-x-1/2 translate-y-1/2 rounded-full"
              :class="pt.is_outlier ? 'bg-primary ring-2 ring-primary/30' : 'bg-muted-foreground/50'"
              :style="{ left: `${pt.x}%`, bottom: `${pt.y}%` }"
              :title="`${pt.title} · ${fmt(pt.metric_value)} ${account.metric_label}${pt.multiplier ? ` · ${pt.multiplier}x` : ''} · ${pt.at.slice(0, 10)}${pt.time_basis === 'fetched_at' ? '（采集时间）' : ''}`"
            />
          </div>
          <p v-else class="text-[11.5px] text-muted-foreground">暂无带时间的作品，散点画不出来（不合成假点）。</p>
          <p class="text-[10.5px] text-muted-foreground">孤立高点是单条爆款，整体抬升才是账号在涨；累计口径，老作品积累时间更长。</p>
        </section>
        <section class="grid gap-1.5 rounded-lg border border-border/70 p-3">
          <h4 class="text-[12.5px] font-semibold">粉丝 / 表现快照（真实点）</h4>
          <template v-if="report.snapshot_trend?.trend_ready">
            <div class="flex h-20 items-end gap-1">
              <span
                v-for="pt in report.snapshot_trend.points"
                :key="pt.day"
                class="min-w-2 flex-1 rounded-t bg-primary/60"
                :style="{ height: `${snapshotHeight(pt.median_likes)}%` }"
                :title="`${pt.day} · 中位${account.metric_label} ${pt.median_likes ?? '未取到'} · ${pt.follower_count ? `${fmt(pt.follower_count)} 粉` : '粉丝未取到'}`"
              />
            </div>
            <p class="text-[11px] text-muted-foreground">{{ report.snapshot_trend.note }}</p>
          </template>
          <p v-else class="text-[11.5px] leading-relaxed text-muted-foreground">
            {{ report.snapshot_trend?.note ?? '快照不足 2 天，不画趋势线；每天自动埋点，积累后显示真实变化。' }}
          </p>
        </section>
        <section v-if="report.milestones.length" class="grid gap-1.5 rounded-lg border border-border/70 p-3">
          <h4 class="text-[12.5px] font-semibold">里程碑</h4>
          <ul class="grid gap-1">
            <li v-for="(m, i) in report.milestones" :key="i" class="flex flex-wrap gap-2 text-[11.5px]">
              <span class="tabular-nums text-muted-foreground">{{ m.at.slice(0, 10) }}</span>
              <a v-if="m.url" :href="m.url" target="_blank" class="hover:underline">{{ m.label }} ↗</a>
              <span v-else>{{ m.label }}</span>
            </li>
          </ul>
        </section>
      </template>

      <!-- 作品 -->
      <template v-else-if="section === 'works'">
        <div class="flex flex-wrap items-center gap-1.5">
          <Segmented v-model="workSort" :options="WORK_SORTS" />
          <label class="inline-flex items-center gap-1 text-[11.5px] text-muted-foreground">
            <input v-model="onlyOutliers" type="checkbox" class="h-3.5 w-3.5" /> 只看爆款（≥3x）
          </label>
          <Select v-model="workForm" class="h-7 w-28 text-[11.5px]">
            <option value="">全部形态</option>
            <option value="short_video">视频</option>
            <option value="card_note">图文笔记</option>
            <option value="rich_article">长文</option>
          </Select>
          <span class="ml-auto text-[11px] tabular-nums text-muted-foreground">共 {{ worksTotal }} 条</span>
        </div>
        <div v-if="worksLoading" class="grid gap-2" aria-busy="true">
          <div v-for="n in 3" :key="n" class="h-[164px] animate-pulse rounded-xl bg-secondary/60" />
        </div>
        <p v-else-if="!works.length" class="rounded-md border border-dashed border-border px-3 py-2 text-[12px] text-muted-foreground">
          {{ emptyWorksNote }}
        </p>
        <!-- 横向形态：单列横卡行（左 112px 通高统一封面、右标题指标），与爆款拆解同用 ContentCard horizontal 变体；整卡点击弹详情 -->
        <div v-else class="grid gap-2">
          <article v-for="(w, i) in works" :key="w.work_key" class="grid content-start gap-1">
            <ContentCard :item="{ ...w, author: account.name, author_avatar_url: account.avatar_url }" layout="horizontal" @open="openWorkPreview(works, i, account.name, account.avatar_url)" />
            <div class="flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-0.5">
              <span v-if="w.multiplier !== null" class="rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] font-semibold text-primary" :title="w.multiplier_note">
                {{ w.multiplier }}x{{ levelLabel(w.outlier_level) }}
              </span>
              <span v-else class="rounded-full bg-secondary px-2 py-0.5 text-[10.5px] text-muted-foreground" :title="w.multiplier_note">
                基线 {{ w.baseline_sample }}/8
              </span>
              <span class="text-[10.5px] tabular-nums text-muted-foreground">
                {{ w.metric_label }} {{ fmt(w.metric_value) }} · {{ w.time_basis === 'published_at' ? '发布' : '采集' }} {{ (w.effective_at ?? '').slice(0, 10) || '时间未取到' }}
              </span>
              <span class="ml-auto flex flex-wrap gap-1">
                <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" @click="emit('extract', account, w)">拆解这条</Button>
                <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" :disabled="handoffBusy.has(`w-${w.work_key}`)" @click="handoff(w, 'writing')">
                  {{ handoffBusy.has(`w-${w.work_key}`) ? '建选题中…' : '加入选题' }}
                </Button>
                <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" :disabled="handoffBusy.has(`r-${w.work_key}`)" @click="handoff(w, 'repurpose')">
                  {{ handoffBusy.has(`r-${w.work_key}`) ? '带入中…' : '一稿多吃' }}
                </Button>
              </span>
            </div>
          </article>
        </div>
        <div v-if="worksTotal > pageSize" class="flex items-center justify-center gap-2 text-[11.5px]">
          <Button size="sm" variant="ghost" :disabled="page <= 1 || worksLoading" @click="page -= 1">上一页</Button>
          <span class="tabular-nums text-muted-foreground">{{ page }} / {{ Math.ceil(worksTotal / pageSize) }}</span>
          <Button size="sm" variant="ghost" :disabled="page * pageSize >= worksTotal || worksLoading" @click="page += 1">下一页</Button>
        </div>
      </template>

      <!-- 爆款拆解 -->
      <template v-else-if="section === 'breakout'">
        <p class="text-[11.5px] leading-relaxed text-muted-foreground">{{ report.breakout.note }}</p>
        <div class="grid gap-3 sm:grid-cols-2">
          <section class="grid content-start gap-2">
            <h4 class="text-[12.5px] font-semibold">爆款 ≥3x（{{ report.breakout.outliers.length }}）</h4>
            <p v-if="!report.breakout.outliers.length" class="rounded-md border border-dashed border-border px-2.5 py-2 text-[11.5px] text-muted-foreground">
              {{ account.baseline_ready ? '暂无 ≥3x 爆款。' : `基线积累中（${account.baseline_sample}/8），满 8 条同形态作品开始算倍数。` }}
            </p>
            <article v-for="(w, i) in report.breakout.outliers" :key="w.work_key" class="grid gap-1">
              <ContentCard :item="{ ...w, author: account.name, author_avatar_url: account.avatar_url }" layout="horizontal" @open="openWorkPreview(report.breakout.outliers, i, account.name, account.avatar_url)" />
              <p class="text-[10.5px] text-muted-foreground">{{ w.multiplier }}x · {{ w.multiplier_note }}</p>
              <div class="flex flex-wrap gap-1.5">
                <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" @click="emit('extract', account, w)">拆解这条</Button>
                <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" @click="handoff(w, 'writing')">做同题</Button>
              </div>
            </article>
          </section>
          <section class="grid content-start gap-2">
            <h4 class="text-[12.5px] font-semibold">普通 ≤0.5x 对照（{{ report.breakout.lows.length }}）</h4>
            <p v-if="!report.breakout.lows.length" class="rounded-md border border-dashed border-border px-2.5 py-2 text-[11.5px] text-muted-foreground">
              暂无 ≤0.5x 对照样本（基线不足或表现都很接近中位）。
            </p>
            <article v-for="(w, i) in report.breakout.lows" :key="w.work_key" class="grid gap-1">
              <ContentCard :item="{ ...w, author: account.name, author_avatar_url: account.avatar_url }" layout="horizontal" @open="openWorkPreview(report.breakout.lows, i, account.name, account.avatar_url)" />
              <p class="text-[10.5px] text-muted-foreground">{{ w.multiplier }}x · {{ w.metric_label }} {{ fmt(w.metric_value) }}</p>
            </article>
          </section>
        </div>
        <section class="grid gap-1.5">
          <h4 class="text-[12.5px] font-semibold">选题模式表（他常做什么、什么真有效）</h4>
          <Table class="rounded-lg border border-border/70" table-class="min-w-[640px]">
            <TableHeader>
              <TableRow class="bg-secondary/40 hover:bg-secondary/40">
                <TableHead>选题簇</TableHead>
                <TableHead class="text-right">发布数</TableHead>
                <TableHead class="text-right">占比</TableHead>
                <TableHead class="text-right">中位{{ account.metric_label }}</TableHead>
                <TableHead class="text-right">最高倍数</TableHead>
                <TableHead class="text-right">爆款率</TableHead>
                <TableHead>趋势</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="t in report.breakout.topic_patterns" :key="t.topic">
                <TableCell>
                  <span class="font-medium">{{ t.topic }}</span>
                  <a v-if="t.sample_url" :href="t.sample_url" target="_blank" class="block max-w-[220px] truncate text-[10.5px] text-muted-foreground hover:underline">{{ t.sample_title }} ↗</a>
                </TableCell>
                <TableCell class="text-right tabular-nums">{{ t.work_count }}</TableCell>
                <TableCell class="text-right tabular-nums">{{ t.share_pct }}%</TableCell>
                <TableCell class="text-right tabular-nums">{{ fmt(t.median_performance) }}</TableCell>
                <TableCell class="text-right tabular-nums">{{ t.max_multiplier !== null ? `${t.max_multiplier}x` : '—' }}</TableCell>
                <TableCell class="text-right tabular-nums">{{ t.outlier_rate_pct !== null ? `${t.outlier_rate_pct}%` : '—' }}</TableCell>
                <TableCell>{{ trendLabel(t.trend) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <p class="text-[10.5px] text-muted-foreground">选题簇按话题标签规则聚合；发得多 ≠ 有效，看中位与爆款率。无标签作品归「未标注选题」。</p>
        </section>
        <section v-if="report.reusable_angles.length" class="grid gap-1.5">
          <h4 class="text-[12.5px] font-semibold">可复用角度（规则生成）</h4>
          <ul class="grid gap-1.5">
            <li v-for="r in report.reusable_angles" :key="r.source_work_key" class="grid gap-1 rounded-lg border border-border/70 p-2.5 text-[11.5px] leading-relaxed">
              <p>{{ r.angle }}</p>
              <p class="text-[10.5px] text-muted-foreground">证据：{{ r.evidence }} · {{ r.copyright_note }}</p>
              <div class="flex flex-wrap gap-1.5">
                <Button size="sm" class="h-6 px-2 text-[10.5px]" :disabled="handoffBusy.has(`w-${r.source_work_key}`)" @click="handoffKey(r.source_work_key, 'writing')">
                  {{ r.handoff_thread_id ? '打开已建流水线' : '用这个角度新建流水线' }}
                </Button>
                <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" :disabled="handoffBusy.has(`r-${r.source_work_key}`)" @click="handoffKey(r.source_work_key, 'repurpose')">
                  {{ r.repurpose_thread_id ? '打开一稿多吃' : '一稿多吃' }}
                </Button>
                <a v-if="r.source_url" :href="r.source_url" target="_blank" class="inline-flex h-6 items-center rounded-md border border-border px-2 text-[10.5px] hover:border-accent">原作 ↗</a>
              </div>
            </li>
          </ul>
        </section>
      </template>

      <!-- 发布节奏 -->
      <template v-else-if="section === 'rhythm'">
        <p class="text-[11.5px] leading-relaxed text-muted-foreground">{{ report.rhythm.note }}</p>
        <section class="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div v-for="m in rhythmMetrics" :key="m.label" class="grid gap-0.5 rounded-lg border border-border/70 px-2.5 py-2">
            <span class="text-[10.5px] text-muted-foreground">{{ m.label }}</span>
            <strong class="text-[14px] tabular-nums">{{ m.value }}</strong>
          </div>
        </section>
        <p v-if="report.rhythm.stalled" class="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[11.5px] text-destructive">
          疑似停更：距上次发布 {{ report.rhythm.days_since_last }} 天，超过其平均间隔（{{ report.rhythm.avg_gap_days }} 天）的 2 倍。
        </p>
        <section class="grid gap-1.5">
          <h4 class="text-[12.5px] font-semibold">星期 × 时段热力（样本 {{ report.rhythm.sample_count }} 条）</h4>
          <div class="overflow-x-auto">
            <table class="w-full min-w-[520px] text-[11px]">
              <thead>
                <tr class="text-muted-foreground">
                  <th class="px-1.5 py-1 text-left font-medium">星期</th>
                  <th v-for="b in BUCKETS" :key="b" class="px-1.5 py-1 text-center font-medium">{{ b }}</th>
                  <th class="px-1.5 py-1 text-right font-medium">中位{{ account.metric_label }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="wd in 7" :key="wd" class="border-t border-border/50">
                  <td class="px-1.5 py-1">{{ WEEKDAYS[wd - 1] }}</td>
                  <td v-for="b in BUCKETS" :key="b" class="px-1.5 py-1 text-center">
                    <span
                      class="inline-grid min-w-7 place-items-center rounded px-1 py-0.5 tabular-nums"
                      :class="heatClass(heatCount(wd - 1, b))"
                      :title="`${WEEKDAYS[wd - 1]} ${b}：${heatCount(wd - 1, b)} 条`"
                    >{{ heatCount(wd - 1, b) || '·' }}</span>
                  </td>
                  <td class="px-1.5 py-1 text-right tabular-nums">{{ fmt(report.rhythm.weekday_median[wd - 1]?.median_performance) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="text-[10.5px] text-muted-foreground">颜色越深发得越多；时段中位只是相关，样本少时别当规律。</p>
        </section>
        <section class="grid gap-1.5">
          <h4 class="text-[12.5px] font-semibold">形态配比</h4>
          <div v-for="f in report.rhythm.form_mix" :key="f.form" class="flex items-center gap-2 text-[11.5px]">
            <span class="w-20 shrink-0">{{ formLabel(f.form) }}</span>
            <span class="h-2 rounded bg-primary/60" :style="{ width: `${Math.max(2, f.share_pct)}%` }" />
            <span class="tabular-nums text-muted-foreground">{{ f.count }} 条 · {{ f.share_pct }}%</span>
          </div>
        </section>
      </template>

      <!-- 数据状态 -->
      <template v-else>
        <section class="grid gap-2">
          <div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div class="grid gap-0.5 rounded-lg border border-border/70 px-2.5 py-2">
              <span class="text-[10.5px] text-muted-foreground">已采作品</span>
              <strong class="text-[15px] tabular-nums">{{ report.data_status.work_count }} 条</strong>
            </div>
            <div class="grid gap-0.5 rounded-lg border border-border/70 px-2.5 py-2">
              <span class="text-[10.5px] text-muted-foreground">数据完整度</span>
              <strong class="text-[15px] tabular-nums">{{ report.data_status.completeness_pct !== null ? `${report.data_status.completeness_pct}%` : '—' }}</strong>
              <span class="text-[10px] text-muted-foreground">{{ account.metric_label }}覆盖 {{ Math.round(report.data_status.metric_coverage * 100) }}% · 发布时间覆盖 {{ Math.round(report.data_status.published_coverage * 100) }}%</span>
            </div>
            <div class="grid gap-0.5 rounded-lg border border-border/70 px-2.5 py-2">
              <span class="text-[10.5px] text-muted-foreground">爆款基线</span>
              <strong class="text-[15px] tabular-nums">{{ report.data_status.baseline_sample }}/8</strong>
              <span class="text-[10px] text-muted-foreground">{{ report.data_status.baseline_note }}</span>
            </div>
          </div>
          <div class="grid gap-1 rounded-lg border border-border/70 p-3 text-[11.5px] leading-relaxed">
            <h4 class="text-[12.5px] font-semibold">缺失与未生成结论</h4>
            <ul v-if="report.data_status.missing.length || report.data_status.ungenerated.length" class="grid gap-0.5 text-muted-foreground">
              <li v-for="m in report.data_status.missing" :key="m">· {{ m }}</li>
              <li v-for="m in report.data_status.ungenerated" :key="m">· {{ m }}</li>
            </ul>
            <p v-else class="text-muted-foreground">关键字段齐全，结论都已生成。</p>
          </div>
          <div class="grid gap-1 rounded-lg border border-border/70 p-3 text-[11.5px] leading-relaxed">
            <h4 class="text-[12.5px] font-semibold">同步能力与成本</h4>
            <p class="text-muted-foreground">{{ report.data_status.sync_note }}</p>
            <p class="text-muted-foreground">{{ report.data_status.cost_note }}</p>
            <p class="text-muted-foreground">
              状态：{{ report.data_status.status === 'paused' ? '已暂停' : '监控中' }}
              <template v-if="report.data_status.last_synced_at"> · 上次同步 {{ report.data_status.last_synced_at.slice(0, 16).replace('T', ' ') }}</template>
              <template v-if="report.data_status.last_error"> · 上次失败：{{ report.data_status.last_error }}</template>
            </p>
            <p class="text-muted-foreground">判断「是他表现差还是我们没采到」就看这一段：完整度低先补采，别急着下结论。</p>
          </div>
        </section>
      </template>
    </div>
  </SideDrawer>

  <!-- 作品详情：与选题页同一套 MediaPreview 全屏层（z 高于抽屉，后开盖先开）；
       关闭只关详情，抽屉页签/分页/滚动原样保留 -->
  <MediaPreview
    v-model:open="previewOpen"
    v-model:index="previewIndex"
    :items="previewItems"
    :workspace-id="workspace?.id"
  />
</template>

<script setup lang="ts">
import { fmtStat } from '~/components/platform-content/types';
import type { MonitorAccount, MonitorWork } from '~/composables/useBenchmark';

const props = defineProps<{
  bm: ReturnType<typeof useBenchmark>;
  account: MonitorAccount | null;
  modelValue: boolean;
  initialSection?: string;
}>();
const emit = defineEmits<{
  'update:modelValue': [boolean];
  extract: [MonitorAccount, MonitorWork];
  derive: [MonitorWork];
}>();

const SECTIONS = [
  { key: 'overview', label: '概览' },
  { key: 'works', label: '作品' },
  { key: 'breakout', label: '爆款拆解' },
  { key: 'rhythm', label: '发布节奏' },
  { key: 'data', label: '数据状态' },
];
const WORK_SORTS = [
  { key: 'latest', label: '最新' },
  { key: 'performance', label: '表现最高' },
  { key: 'multiplier', label: '倍数最高' },
];
const BUCKETS = ['凌晨 0-6', '上午 6-12', '下午 12-18', '晚上 18-24'];
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/* 作品卡点击/键盘 Enter·Space → 详情预览（封面区与文字区都 emit open，卡内按钮已 stop） */
const { workspace, previewOpen, previewIndex, previewItems, openWorkPreview } = useMonitorWorkPreview();

const section = ref(props.initialSection || 'overview');
watch(() => props.initialSection, (v) => { if (v) section.value = v; });

const report = computed(() => (props.account ? props.bm.reportById[props.account.id] ?? null : null));
const loading = computed(() => (props.account ? !!props.bm.reportLoading[props.account.id] : false));
const reload = () => { if (props.account) void props.bm.loadReport(props.account.id, true); };
watch(() => [props.modelValue, props.account?.id], ([open, id]) => {
  if (open && id) void props.bm.loadReport(String(id));
}, { immediate: true });

const fmt = fmtStat;
const platformLabel = (p: string) => ({ douyin: '抖音', xiaohongshu: '小红书', wechat: '公众号' } as Record<string, string>)[p] ?? p;
const formLabel = (f: string) => ({ short_video: '视频', card_note: '图文笔记', rich_article: '长文', hotspot: '热点线索' } as Record<string, string>)[f] ?? f;
const levelLabel = (l: string | null) => ({ watch: ' 值得关注', notable: ' 明显跑出', hit: ' 爆款', strong: ' 强爆款' } as Record<string, string>)[l ?? ''] ?? '';
const trendLabel = (t: string) => ({ rising: '上升', falling: '下降', flat: '持平', unknown: '样本不足' } as Record<string, string>)[t] ?? t;

const metrics = computed(() => {
  const a = props.account;
  const r = report.value;
  if (!a || !r) return [];
  const agg = r.aggregate;
  return [
    { label: '粉丝数', value: a.follower_count ? fmt(a.follower_count) : '—', hint: a.follower_count ? '' : '粉丝未取到，不假零' },
    { label: `近 ${a.period_days} 天发布`, value: `${a.period_count} 条`, hint: `已采共 ${a.work_count} 条 · 近 30 天 ${a.recent_30d_count} 条` },
    { label: `中位${a.metric_label}（平台口径）`, value: fmt(a.median_performance), hint: `最高 ${fmt(a.best_performance)}` },
    { label: '爆款 / 最高倍数', value: a.baseline_ready ? `${a.outlier_count} 条 · ${a.max_multiplier ? `${a.max_multiplier}x` : '—'}` : `基线 ${a.baseline_sample}/8`, hint: a.baseline_note },
    { label: '最近发布', value: (a.last_published_at ?? a.last_effective_at ?? '').slice(0, 10) || '—', hint: a.last_published_at ? '' : '无发布时间，按采集时间' },
    { label: '数据完整度', value: a.completeness_pct !== null ? `${a.completeness_pct}%` : '—', hint: agg?.completeness_pct !== undefined ? '指标+发布时间覆盖均值' : '' },
  ];
});

const scatterPoints = computed(() => {
  const pts = (report.value?.scatter ?? []).filter((p) => p.metric_value !== null);
  if (!pts.length) return [];
  const times = pts.map((p) => new Date(p.at).getTime());
  const vals = pts.map((p) => Math.log10(Math.max(1, p.metric_value ?? 1)));
  const tMin = Math.min(...times); const tMax = Math.max(...times);
  const vMin = Math.min(...vals); const vMax = Math.max(...vals);
  return pts.map((p, i) => ({
    ...p,
    x: tMax === tMin ? 50 : 4 + ((times[i] - tMin) / (tMax - tMin)) * 92,
    y: vMax === vMin ? 50 : 6 + ((vals[i] - vMin) / (vMax - vMin)) * 84,
  }));
});
const snapshotHeight = (v: number | null) => {
  const vals = (report.value?.snapshot_trend?.points ?? []).map((p) => p.median_likes ?? 0);
  const max = Math.max(...vals, 1);
  return Math.max(6, Math.round(((v ?? 0) / max) * 100));
};

/* 作品段：真分页 */
const workSort = ref('latest');
const workForm = ref('');
const onlyOutliers = ref(false);
const page = ref(1);
const pageSize = 12;
const works = computed(() => (props.account ? props.bm.worksById[props.account.id] ?? [] : []));
const worksTotal = computed(() => (props.account ? props.bm.worksTotal[props.account.id] ?? 0 : 0));
const worksLoading = computed(() => (props.account ? !!props.bm.worksLoading[props.account.id] : false));
const emptyWorksNote = computed(() => {
  const a = props.account;
  if (!a) return '';
  if (onlyOutliers.value) return a.baseline_ready ? '暂无 ≥3x 爆款。' : `基线积累中（${a.baseline_sample}/8），倍数出来后这里才有爆款。`;
  return a.sync_supported === false
    ? `还没有匹配到已采作品。${a.sync_note ?? ''}等既有采集采到该作者作品后会自动匹配进来。`
    : '还没有匹配到已采作品，点上方「同步补采」拉一批。';
});
const loadWorksPage = () => {
  if (!props.account) return;
  void props.bm.loadWorks(props.account.id, {
    sort: workSort.value, form: workForm.value || undefined,
    only_outliers: onlyOutliers.value, limit: pageSize, offset: (page.value - 1) * pageSize,
  });
};
watch([section, () => props.account?.id], () => { if (section.value === 'works') { page.value = 1; loadWorksPage(); } });
watch([workSort, workForm, onlyOutliers], () => { page.value = 1; if (section.value === 'works') loadWorksPage(); });
watch(page, () => { if (section.value === 'works') loadWorksPage(); });

const rhythmMetrics = computed(() => {
  const r = report.value?.rhythm;
  if (!r) return [];
  return [
    { label: '平均间隔', value: r.avg_gap_days !== null ? `${r.avg_gap_days} 天` : '—' },
    { label: '中位间隔', value: r.median_gap_days !== null ? `${r.median_gap_days} 天` : '—' },
    { label: '最长停更', value: r.max_gap_days !== null ? `${r.max_gap_days} 天` : '—' },
    { label: '距上次发布', value: r.days_since_last !== null ? `${r.days_since_last} 天` : '—' },
  ];
});
const heatCount = (wd: number, bucket: string) =>
  report.value?.rhythm.heatmap.find((h) => h.weekday === wd && h.bucket === bucket)?.count ?? 0;
const heatClass = (n: number) =>
  n === 0 ? 'text-muted-foreground/40' : n === 1 ? 'bg-primary/15' : n <= 3 ? 'bg-primary/30' : 'bg-primary/55 text-primary-foreground';

const syncing = ref(false);
const sync = async () => {
  if (!props.account) return;
  syncing.value = true;
  try {
    await props.bm.syncAccount(props.account.id);
    reload();
    if (section.value === 'works') loadWorksPage();
  } catch (e: any) {
    notify(e?.message ?? '同步失败');
  } finally {
    syncing.value = false;
  }
};

const handoffBusy = reactive(new Set<string>());
const handoffKey = async (workKey: string, target: 'writing' | 'repurpose') => {
  if (!props.account) return;
  const key = `${target === 'writing' ? 'w' : 'r'}-${workKey}`;
  handoffBusy.add(key);
  try {
    const res = await props.bm.toPipeline(props.account.id, workKey, target);
    if (res?.href) await navigateTo(res.href);
  } catch (e: any) {
    notify(e?.message ?? '进流水线失败');
  } finally {
    handoffBusy.delete(key);
  }
};
const handoff = (w: MonitorWork, target: 'writing' | 'repurpose') => handoffKey(w.work_key, target);
</script>
