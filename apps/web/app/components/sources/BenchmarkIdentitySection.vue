<template>
  <section
    v-if="loading || hasAny"
    class="grid gap-2 rounded-xl border border-border bg-card p-3.5"
    aria-label="跨平台同人合并"
  >
    <header class="grid gap-0.5">
      <h3 class="text-[13.5px] font-semibold">跨平台同人（人工确认才合并）</h3>
      <p class="text-[11px] leading-relaxed text-muted-foreground">
        {{ data?.note ?? '同名只作疑似提示，人工确认才合并；合并只做身份标记，各平台同步、作品与粉丝仍分开看。' }}
      </p>
    </header>

    <div v-if="loading && !data" class="h-14 animate-pulse rounded-lg bg-secondary/60" aria-busy="true" />

    <template v-else-if="data">
      <!-- 疑似待确认 -->
      <ul v-if="data.suspected.length" class="grid gap-1.5">
        <li v-for="g in data.suspected" :key="g.name_key" class="grid gap-1.5 rounded-lg border border-primary/30 bg-primary/[0.03] p-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <strong class="text-[12.5px]">{{ g.display_name }}</strong>
            <span class="rounded-full bg-secondary px-2 py-0.5 text-[10.5px] text-muted-foreground">
              疑似同人 · {{ g.platforms.map(platformLabel).join(' / ') }}
            </span>
          </div>
          <p class="text-[11px] leading-relaxed text-muted-foreground">{{ memberText(g) }}</p>
          <div class="flex flex-wrap gap-1.5">
            <Button size="sm" class="h-7 px-2.5 text-[11px]" :disabled="busy.has(g.name_key)" @click="run(g, () => bm.confirmIdentity(g))">
              {{ busy.has(g.name_key) ? '合并中…' : '确认是同人，合并标记' }}
            </Button>
            <Button size="sm" variant="ghost" class="h-7 px-2.5 text-[11px] text-muted-foreground" :disabled="busy.has(g.name_key)" @click="run(g, () => bm.rejectIdentity(g))">
              不是同人
            </Button>
          </div>
        </li>
      </ul>

      <!-- 已确认合并 -->
      <ul v-if="data.confirmed.length" class="grid gap-1.5">
        <li v-for="g in data.confirmed" :key="g.name_key" class="grid gap-1.5 rounded-lg border border-border/70 p-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <strong class="text-[12.5px]">{{ g.display_name }}</strong>
            <span class="rounded-full bg-selected px-2 py-0.5 text-[10.5px] text-muted-foreground">
              已确认同人 · {{ g.platforms.map(platformLabel).join(' / ') }}
            </span>
          </div>
          <p class="text-[11px] leading-relaxed text-muted-foreground">{{ memberText(g) }}。粉丝分平台看，不混算。</p>
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="m in g.members"
              :key="memberKey(m)"
              size="sm" variant="ghost" class="h-7 px-2.5 text-[11px] text-muted-foreground"
              :disabled="busy.has(g.name_key)"
              @click="run(g, () => bm.splitIdentity(g, m))"
            >拆出{{ platformLabel(m.platform) }}账号</Button>
            <Button size="sm" variant="ghost" class="h-7 px-2.5 text-[11px] text-muted-foreground" :disabled="busy.has(g.name_key)" @click="run(g, () => bm.splitIdentity(g))">
              {{ busy.has(g.name_key) ? '处理中…' : '解散合并' }}
            </Button>
          </div>
        </li>
      </ul>

      <!-- 已拒绝/已拆分：不再提示，可恢复 -->
      <details v-if="data.dismissed.length" class="text-[11px] text-muted-foreground">
        <summary class="cursor-pointer">已标记不是同人 / 已拆分（{{ data.dismissed.length }} 组，不再提示）</summary>
        <ul class="mt-1.5 grid gap-1">
          <li v-for="g in data.dismissed" :key="g.name_key" class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5">
            <span>{{ g.display_name }} · {{ g.platforms.map(platformLabel).join(' / ') }}</span>
            <Button size="sm" variant="ghost" class="h-6 px-2 text-[10.5px]" :disabled="busy.has(g.name_key)" @click="run(g, () => bm.resetIdentity(g))">
              {{ busy.has(g.name_key) ? '恢复中…' : '恢复提示' }}
            </Button>
          </li>
        </ul>
      </details>
    </template>
  </section>
</template>

<script setup lang="ts">
import { fmtStat } from '~/components/platform-content/types';
import type { IdentityGroup, IdentityMember } from '~/composables/useBenchmark';

const props = defineProps<{ bm: ReturnType<typeof useBenchmark> }>();
const busy = reactive(new Set<string>());
const data = computed(() => props.bm.identities.value);
const loading = computed(() => props.bm.identitiesLoading.value);
const hasAny = computed(() => !!data.value && (data.value.suspected.length + data.value.confirmed.length + data.value.dismissed.length) > 0);
const platformLabel = (p: string) => ({ douyin: '抖音', xiaohongshu: '小红书', wechat: '公众号' } as Record<string, string>)[p] ?? p;
const memberKey = (m: IdentityMember) => `${m.kind}:${m.account_id ?? m.candidate_id ?? ''}`;
const memberText = (g: IdentityGroup) => g.members.map((m) =>
  `${platformLabel(m.platform)}${m.kind === 'candidate' ? '候选' : '监控'}${m.follower_count ? ` ${fmtStat(m.follower_count)} 粉` : ' 粉丝未取到'}`,
).join(' · ');

const run = async (g: IdentityGroup, fn: () => Promise<any>) => {
  busy.add(g.name_key);
  try { await fn(); }
  catch (e: any) { notify(e?.message ?? '同人操作失败'); }
  finally { busy.delete(g.name_key); }
};

onMounted(() => { void props.bm.loadIdentities(); });
</script>
