<template>
  <div class="grid gap-3">
    <section class="grid gap-2 rounded-xl border border-border bg-card p-3.5">
      <header class="flex flex-wrap items-start justify-between gap-2">
        <div class="grid gap-0.5">
          <h2 class="text-[15px] font-semibold leading-snug sm:text-[16px]">已监控对标账号 · 作品采集与对标报告（{{ accounts.length }} 个）</h2>
          <p class="text-[11.5px] leading-relaxed text-muted-foreground">
            来自系统推荐、「发现对标博主」、选题卡加入或自己添加。{{ bm.syncSettings.value?.note ?? '默认上限 20 个账号、每账号每天同步 1 次。' }}作品时间是采集观测时间，不是发布时间。
          </p>
        </div>
        <Button size="sm" variant="ghost" @click="emit('back')">← 返回发现对标博主</Button>
      </header>

      <button
        type="button"
        class="inline-flex w-fit items-center gap-1 rounded-md border border-border px-2 py-1 text-[11.5px] transition-colors hover:border-primary hover:text-primary"
        @click="addOpen = !addOpen"
      >{{ addOpen ? '收起' : '＋ 自己添加账号' }}</button>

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
          <Button size="sm" type="submit" :disabled="adding || !form.url.trim()">{{ adding ? '保存中…' : '保存账号' }}</Button>
        </div>
        <p class="text-[10.5px] leading-relaxed text-muted-foreground">
          粘贴主页链接会自动识别平台；作品/笔记短链识别不到账号会明说。小红书每天自动同步 1 次新作；抖音暂不支持自动采集；公众号只手动添加、不自动监控。
        </p>
      </form>
    </section>

    <BenchmarkIdentitySection :bm="bm" />

    <!-- 骨架：账号壳请求期间 -->
    <AccountCardSkeleton v-if="showAccountsSkeleton.value" :count="4" />

    <div v-else-if="accountsError.value && !accounts.length" class="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-[11.5px] text-destructive">
      监控账号加载失败：{{ accountsError.value }} ·
      <button type="button" class="underline" @click="bm.loadAccounts()">重试</button>
    </div>

    <Empty
      v-else-if="!accounts.length"
      mark="标"
      title="还没有监控账号"
      description="去 01 发现对标博主挑几位点「加入对标」，或在选题卡作者旁点「＋对标」，也可以在上方手动添加。"
    />

    <div v-else class="grid gap-2.5">
      <section
        v-for="a in accounts"
        :key="a.id"
        class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5"
        :data-monitor="a.id"
      >
        <header class="flex flex-wrap items-start justify-between gap-2">
          <div class="flex min-w-0 items-start gap-2.5">
            <span class="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-selected text-[13px] font-semibold text-muted-foreground">
              <img v-if="a.avatar_url" :src="a.avatar_url" :alt="a.name" class="h-full w-full object-cover" loading="lazy" referrerpolicy="no-referrer" />
              <template v-else>{{ a.name.slice(0, 1) }}</template>
            </span>
            <div class="grid min-w-0 gap-0.5">
              <a v-if="a.url" :href="a.url" target="_blank" class="truncate text-[13px] font-semibold hover:underline">{{ a.name }}</a>
              <strong v-else class="truncate text-[13px] font-semibold">{{ a.name }}</strong>
              <p class="text-[10.5px] text-muted-foreground">
                {{ platformLabel(a.platform) }} · 最近采集到作品 {{ syncLabel(a.last_fetched_at ?? null) }}<template v-if="a.follower_count"> · {{ fmt(a.follower_count) }} 粉</template><template v-else> · 粉丝未取到</template><template v-if="a.sync_note"> · {{ a.sync_note }}</template><template v-if="a.last_synced_at"> · 上次同步 {{ syncLabel(a.last_synced_at) }}</template><template v-if="a.next_sync_at"> · 下次自动同步 {{ syncLabel(a.next_sync_at) }}</template><template v-if="a.syncing"> · 同步中…</template><template v-if="a.last_error"> · 上次同步失败：{{ a.last_error }}</template>
              </p>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="rounded-full bg-secondary px-2 py-0.5 text-[10.5px] text-muted-foreground">{{ a.source_label }}</span>
            <span v-if="a.identity_id" class="rounded-full bg-selected px-2 py-0.5 text-[10.5px] text-muted-foreground" :title="`已确认同人：${(a.identity_platforms ?? []).map(platformLabel).join(' / ')}`">同人已合并 · {{ (a.identity_platforms ?? []).map(platformLabel).join('/') }}</span>
            <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" :disabled="syncing.has(a.id) || a.sync_supported === false" :title="a.sync_note ?? ''" @click="sync(a)">
              {{ a.sync_supported === false ? '暂不支持同步' : syncing.has(a.id) ? '同步中…' : '同步新作' }}
            </Button>
            <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px] text-muted-foreground" @click="bm.removeAccount(a.id)">移除</Button>
          </div>
        </header>

        <!-- 作品展示数量与排序：切换时才调 /works，不在首屏下发作品 -->
        <div class="flex flex-wrap items-center gap-1">
          <span class="text-[10.5px] text-muted-foreground">作品展示数量与排序</span>
          <button
            v-for="m in WORK_MODES"
            :key="m.key"
            type="button"
            :class="cn(
              'rounded-full px-2 py-0.5 text-[10.5px] transition-colors',
              worksMode[a.id] === m.key ? 'bg-foreground text-background' : 'border border-border text-muted-foreground hover:text-foreground',
            )"
            @click="bm.loadWorks(a.id, m.key)"
          >{{ m.label }}</button>
        </div>

        <!-- 作品区：未展开只给一句概要 + 展开按钮 -->
        <div v-if="worksLoading[a.id]" class="grid gap-1.5" data-works-skeleton>
          <div v-for="n in 3" :key="n" class="grid gap-1 rounded-lg border border-border/70 p-2.5">
            <div class="h-2 w-24 animate-pulse rounded bg-secondary" />
            <div class="h-3 w-full animate-pulse rounded bg-secondary" />
            <div class="h-3 w-3/5 animate-pulse rounded bg-secondary" />
          </div>
        </div>

        <template v-else-if="worksById[a.id]">
          <ul class="grid gap-1.5">
            <li v-for="w in worksById[a.id]" :key="w.id" class="grid gap-1 rounded-lg border border-border/70 p-2.5 transition-colors hover:border-ring/50">
              <div class="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                <span>{{ platformLabel(a.platform) }} · 采集于 {{ w.fetched_label }}</span>
                <span class="font-mono tabular-nums">赞 {{ fmt(w.likes) }}</span>
              </div>
              <a :href="w.url || '#'" target="_blank" class="line-clamp-2 text-[12px] font-medium leading-snug hover:underline">{{ w.title }}</a>
              <div v-if="w.hashtags.length" class="flex flex-wrap gap-1">
                <span v-for="h in w.hashtags.slice(0, 4)" :key="h" class="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">#{{ h }}</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <Button size="sm" variant="dark" class="h-6 px-2 text-[10.5px]" @click="emit('extract', a, w)">提取文稿并拆解</Button>
                <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" @click="emit('derive', w)">爆款衍生</Button>
                <a :href="w.url || '#'" target="_blank" class="inline-flex items-center rounded-md border border-border px-2 py-1 text-[10.5px] hover:border-accent">原作品 ↗</a>
              </div>
            </li>
          </ul>
          <p v-if="!worksById[a.id]?.length" class="rounded-md border border-dashed border-border px-2.5 py-2 text-[10.5px] text-muted-foreground">
            该账号还没有匹配到已采集作品。{{ a.sync_supported === false ? '该平台暂不支持自动同步，等既有采集采到该作者作品后会自动匹配进来。' : '点「同步新作」拉一批。' }}
          </p>
        </template>

        <button
          v-else
          type="button"
          class="inline-flex w-fit items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:border-primary hover:text-primary"
          @click="bm.toggleWorks(a.id)"
        >
          {{ a.synced_count ? `查看作品（已匹配 ${a.synced_count} 条已采集）` : '查看作品（暂无已采集匹配）' }} →
        </button>

        <button
          type="button"
          class="inline-flex w-fit items-center gap-1 rounded-md bg-foreground px-2.5 py-1 text-[11px] font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
          :disabled="!!reportLoading[a.id]"
          @click="bm.loadReport(a.id)"
        >{{ reportLoading[a.id] ? '加载中…' : reportById[a.id] ? '收起对标报告与本轮增量' : '查看对标报告与本轮增量' }}</button>

        <BenchmarkReportPanel v-if="reportById[a.id] || reportLoading[a.id]" :report="reportById[a.id] ?? null" :loading="!!reportLoading[a.id]" :bm="bm" />

        <p class="text-[10.5px] text-muted-foreground">
          已匹配 {{ a.synced_count }} 条已采集作品 · 可直接提取口播或查看对标报告
        </p>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
import { fmtStat } from '~/components/platform-content/types';
import { WORK_MODES } from '~/composables/useBenchmark';
import type { MonitorAccount, MonitorWork } from '~/composables/useBenchmark';

const props = defineProps<{ bm: ReturnType<typeof useBenchmark>; focusId?: string }>();
const emit = defineEmits<{ back: []; extract: [MonitorAccount, MonitorWork]; derive: [MonitorWork] }>();

const { accounts, accountsError, showAccountsSkeleton, worksById, worksLoading, worksMode, reportById, reportLoading } = props.bm;

const addOpen = ref(false);
const adding = ref(false);
const form = reactive({ platform: '', url: '', name: '' });
const syncing = reactive(new Set<string>());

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

const sync = async (a: MonitorAccount) => {
  syncing.add(a.id);
  try {
    await props.bm.syncAccount(a.id);
  } catch (e: any) {
    notify(e?.message ?? '同步失败');
  } finally {
    syncing.delete(a.id);
  }
};

const fmt = fmtStat;
const platformLabel = (p: string) => ({ douyin: '抖音', xiaohongshu: '小红书', wechat: '公众号' } as Record<string, string>)[p] ?? p;
const syncLabel = (raw: string | null) => {
  if (!raw) return '暂无'; 
  const t = new Date(raw);
  if (Number.isNaN(t.getTime())) return String(raw);
  const diff = Date.now() - t.getTime();
  if (diff < 6e4) return '刚刚';
  if (diff < 36e5) return `${Math.floor(diff / 6e4)} 分钟前`;
  if (diff < 864e5) return `${Math.floor(diff / 36e5)} 小时前`;
  return `${String(t.getMonth() + 1).padStart(2, '0')}/${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};

/** 从 01 的博主卡点进来时，自动展开该账号的作品 */
watch(() => props.focusId, (id) => {
  if (id && !worksById[id]) void props.bm.loadWorks(id, 'latest3');
}, { immediate: true });
</script>
