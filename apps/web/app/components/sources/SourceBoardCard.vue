<template>
  <!--
    选题雷达卡 = 基础作品卡 + 雷达专属插槽。

    版面按「一屏能扫完」来定，动作只留必要入口：
      封面上     平台 · 低粉爆款；右下角时长
      封面右上   批选勾选 + 收藏星星（悬停显形）
      动作行     只有 ⋯，点它直接展开右侧抽屉
      数字行     赞 · 藏 · 评 · 转 · 播 · 粉，赞粉比跟在最后

    这里**只 emit，不请求**（PRD §4.1）：上一版卡片里自带接口调用、模式切换、
    重新拆解，分析结果就地展开。两个后果——展开把网格撑高、把下面的卡挤走；
    结果只在卡片存活期间存在，关掉页面就没了，下次点还要重新扣一次积分。
    现在所有带副作用的操作都交给 /sources 页持有的 SourceActionDrawer，
    卡片只负责「看」和「挑」。
  -->
  <BaseMediaItem
    :item="media"
    :platform-label="platformLabel"
    :kind-label="media.kindLabel"
    :selectable="true"
    :selected="checked"
    :favorite="Boolean(item.saved)"
    clickable
    :data-source-id="item.id"
    data-source-card
    @update:selected="emit('batch', item)"
    @favorite="emit('save', item)"
    @open="emit('open')"
  >
    <template #badges>
      <span class="rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">{{ platformLabel }}</span>
      <span v-if="lowFans" class="rounded bg-orange-500/95 px-1.5 py-0.5 text-[10px] font-semibold text-white">低粉爆款</span>
    </template>

    <!-- 封面右下：时长（没取到就不显示，不補 0） -->
    <template #coverMeta>
      <span
        v-if="durLabel"
        class="rounded bg-black/55 px-1.5 py-0.5 font-mono text-[10px] leading-none text-white backdrop-blur-sm"
        data-card-duration
      >{{ durLabel }}</span>
    </template>

    <template #actions>
      <!--
        动作行只剩「⋯」，点它直接展开右侧抽屉（提取全文 / 选题拆解 / 文案分析 / 数据）。

        原来这里是「提取全文 · 收藏 · ⋯」三项，⋯ 再弹一个五项菜单：
          · 收藏 —— 封面右上角本来就有星星（BaseMediaItem 的 favorite），重复了；
          · 加入批选 —— 封面右上角本来就有勾选框，重复了；
          · 查看原作 —— 挪到抽屉头部，跟着素材信息一起出现更合适；
          · 提取全文 —— 它本来就是抽屉里的一个 tab，卡片上再放一个等于两处入口。
        去掉之后卡片高度不变，扫十条不用滚屏，而且不会出现「点提取全文却要等 9 分钟
        才有结果」那种没有反馈的状态——进抽屉就能看到进度。
      -->
      <button
        type="button"
        class="ml-auto grid h-6 w-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        aria-label="更多操作"
        data-card-more
        @click="emit('action', { kind: 'angles', item })"
      >
        <MoreHorizontal class="h-4 w-4" />
      </button>
    </template>

    <template #footer>
      <!--
        数据行：一主一辅，缺的指标折成一个提示。

        上一版把六个指标平铺成「赞 / 藏 / 评 / 转 / 播 / 粉」六个单元格。
        真实数据里 80 条只有 likes 和 fans 有值，其余四项（收藏 / 评论 / 分享 / 播放）
        采集链一个都没回传 —— 于是卡片下半截有 4 个「—」，占了整卡最显眼的一行，
        说的全是「没有」。用户扫十条，看到的是十行破折号。

        现在的分工：
          · 点赞 —— 唯一每条都有的硬指标，当主角，字号最大；
          · 粉丝 / 赞粉比 —— 判断「低粉爆款」要用，紧跟在旁边；
          · 其余缺失项 —— 不再逐格占位，折成一个「N 项待补」小标，点开抽屉看明细。
        缺就是不缺：没有任何一个单元格用「—」冒充 0，也没有靠留白暗示「数据很好」。
      -->
      <div class="grid gap-1.5">
        <div class="flex items-baseline gap-2" data-card-metrics>
          <span class="flex items-baseline gap-1" title="点赞">
            <span class="text-[15px] font-semibold leading-none tabular-nums text-foreground">{{ fmtNum(metrics.likes) }}</span>
            <span class="text-[10px] leading-none text-muted-foreground">赞</span>
          </span>
          <span v-if="fansValue !== null" class="flex items-baseline gap-1" title="作者粉丝数" data-card-fans>
            <span class="text-[11px] leading-none tabular-nums text-foreground/75">{{ fmtNum(fansValue) }}</span>
            <span class="text-[10px] leading-none text-muted-foreground">粉</span>
          </span>
          <span v-if="ratio !== null" class="ml-auto flex items-baseline gap-1 text-amber-600" title="赞粉比：点赞 ÷ 粉丝">
            <span class="text-[11px] font-medium leading-none tabular-nums">{{ ratio.toFixed(2) }}</span>
            <span class="text-[10px] leading-none">赞粉比</span>
          </span>
        </div>

        <!--
          缺指标提示：只列出缺的是哪几项，不假装有数。
          之前这个状态是长在 ⋯ 角上的一个黄点，用户不知道它是什么意思，
          现在写成一行文字，缺几项就说几项。
        -->
        <button
          v-if="missingNote"
          type="button"
          class="flex w-full items-center gap-1 rounded-[6px] bg-secondary/60 px-1.5 py-1 text-left text-[10px] leading-tight text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          :title="missingNote"
          data-card-missing
          @click.stop="emit('action', { kind: 'data', item })"
        >
          <Info class="h-3 w-3 shrink-0 text-amber-600" />
          <span class="truncate">{{ missingShort }}</span>
        </button>
      </div>
    </template>
  </BaseMediaItem>
</template>

<script setup lang="ts">
import { Info, MoreHorizontal } from 'lucide-vue-next';
import BaseMediaItem from '~/components/media/BaseMediaItem.vue';
import { fmtNum, fromSource } from '~/components/media/shared';

/** 抽屉里的 tab；'batch' 已移除——批选改用封面右上角的勾选框，不再走菜单 */
export type SourceActionKind = 'angles' | 'copy' | 'fulltext' | 'data';

const props = defineProps<{
  item: any;
  checked?: boolean;
  platformLabel: string;
  /* extracting 已移除：提取全文不再有卡片上的入口，卡片无需知道提取状态 */
}>();

const emit = defineEmits<{
  open: [];
  extract: [item: any];
  save: [item: any];
  /** 封面上的批选勾选框（BaseMediaItem 的 update:selected） */
  batch: [item: any];
  /** 菜单动作：由页面决定打开抽屉的哪个 tab / 切换批选 */
  action: [payload: { kind: SourceActionKind; item: any }];
}>();

const media = computed(() => fromSource(props.item));

/* menu / extractError 已随内联菜单一起移除：菜单改由抽屉承载，失败原因也存在抽屉里 */

/**
 * 指标直接读后端 metrics（缺的就是 null）。没有 metrics 字段的旧数据
 * 退回顶层 likes/collects/comments，同样可能是 null —— fmtNum 会显示「—」。
 */
const metrics = computed(() => {
  const m = props.item?.metrics;
  if (m) return m;
  return {
    likes: props.item?.likes ?? null,
    collects: props.item?.collects ?? null,
    comments: props.item?.comments ?? null,
    shares: props.item?.shares ?? null,
    plays: props.item?.plays ?? null,
    fans: props.item?.fans ?? null,
  };
});
const analysis = computed(() => props.item?.data_analysis ?? null);
const ratio = computed(() => analysis.value?.ratio ?? null);

/**
 * 粉丝数：0 不等于「作者没有粉丝」，而是「采集链没取到」。
 *
 * 库里 fans 缺省写 0（80 条里 75 条是 0），后端自己的 data_analysis.limits
 * 会写明「粉丝数未取得，无法计算赞粉比」。卡面上如果照直显示「粉 0」，
 * 每一条都会看着像零粉起号——在「低粉爆款」这个看板上是误导。
 * 所以只有明确取到 >0 的粉丝数才显示，取不到就整块不显示。
 */
const fansValue = computed(() => {
  const f = Number(metrics.value?.fans ?? 0);
  return Number.isFinite(f) && f > 0 ? f : null;
});

/** 时长（秒 → m:ss）；没取到就不显示角标，不补 0 */
const durLabel = computed(() => {
  const d = Number(props.item?.duration);
  if (!Number.isFinite(d) || d <= 0) return '';
  const s = Math.round(d);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
});

const METRIC_LABEL: Record<string, string> = {
  likes: '点赞', collects: '收藏', comments: '评论', shares: '分享', fans: '粉丝', plays: '播放',
};
const metricLabel = (k: string) => METRIC_LABEL[k] ?? k;
/** 卡面「待补」用的单字标签：卡宽约 147px，全称放不下 */
const SHORT_LABEL: Record<string, string> = {
  fans: '粉', collects: '藏', comments: '评', shares: '转', plays: '播',
};

/**
 * 到底缺了哪几项。以卡面上真正渲染的字段为准，而不是后端的 missing_fields：
 * 后端那份漏了 fans（粉丝数为 0 时它不列进去），可卡面上粉丝确实没法显示。
 * 只有点赞是采集链稳定带回的，其余五项都可能缺。
 */
const missingKeys = computed(() => {
  const m = metrics.value ?? {};
  const out: string[] = [];
  if (fansValue.value === null) out.push('fans');
  for (const k of ['collects', 'comments', 'shares', 'plays'] as const) {
    const v = Number((m as any)[k] ?? 0);
    if (!Number.isFinite(v) || v <= 0) out.push(k);
  }
  return out;
});

/** 悬停用的完整说明 */
const missingNote = computed(() => {
  const f = missingKeys.value;
  if (!f.length) return '';
  return `${f.length} 项指标平台未回传：${f.map(metricLabel).join('、')}`;
});

/**
 * 卡片上那行短提示。卡宽只有 ~147px，写不下全称，
 * 所以只报单字，全称放在 title 与抽屉里。
 */
const missingShort = computed(() => {
  const f = missingKeys.value;
  if (!f.length) return '';
  return `${f.map((k) => SHORT_LABEL[k] ?? k).join('/')} 待补`;
});

const lowFans = computed(() => Boolean(props.item?.low_fans || props.item?.selection_eligibility?.low_fans));
/* hasFulltext / extractBusy / extractLabel 已随「提取全文」按钮一起移除：
   提取是抽屉里的一个 tab，卡片上不再有它的入口，也就不需要这些状态 */
</script>
