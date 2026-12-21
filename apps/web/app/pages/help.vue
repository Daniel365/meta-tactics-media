<template>
  <div class="grid gap-5">
    <header class="rounded-[16px] border border-border bg-gradient-to-br from-paper to-selected/60 px-5 py-6 sm:px-7 sm:py-8">
      <span class="font-mono text-[10.5px] uppercase tracking-wider text-accent">HELP CENTER · 帮助与产品手册</span>
      <h1 class="mt-1.5 font-serif text-[26px] font-bold leading-tight sm:text-[32px]">五分钟跑通第一条稿</h1>
      <p class="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-muted">从选题到成稿、封面、一稿多吃与复盘，这里按流程解释每一步在做什么、为什么这样做。</p>
      <div class="mt-4 flex items-center gap-1.5 rounded-[12px] border border-border bg-paper px-3">
        <Search class="h-3.5 w-3.5 text-muted" />
        <input v-model="q" class="h-10 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted/70" placeholder="搜索问题、指标或功能名…" />
      </div>
      <div class="mt-3 flex flex-wrap gap-1.5">
        <button v-for="c in chips" :key="c" type="button" class="rounded-full border border-border bg-paper px-2.5 py-1 text-[11.5px] text-muted hover:border-accent hover:text-ink" @click="q = c">{{ c }}</button>
      </div>
    </header>

    <div v-if="showHelpSkeleton" class="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
      <SkeletonRows :count="6" />
    </div>
    <div v-else-if="!help || (!help.toc?.length && !help.faq?.length)" class="text-[12.5px] text-muted">手册暂时不可用，请稍后刷新重试。</div>
    <div v-else class="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
      <nav class="grid content-start gap-1 lg:sticky lg:top-20 lg:self-start">
        <a v-for="t in help.toc" :key="t.id" :href="`#${t.id}`" class="rounded-[10px] px-2.5 py-1.5 text-[12.5px] text-muted hover:bg-selected hover:text-ink">{{ t.title }}</a>
      </nav>

      <div class="grid gap-4">
        <Panel v-for="t in help.toc" :id="t.id" :key="t.id" :title="t.title">
          <template v-if="filteredArticles(t.id).length">
            <ol class="grid list-decimal gap-1.5 pl-5 text-[12.5px] leading-relaxed text-ink/85">
              <li v-for="(line, i) in filteredArticles(t.id)" :key="i">{{ line }}</li>
            </ol>
          </template>
          <p v-else class="text-[12.5px] text-muted">暂无匹配内容。</p>
        </Panel>

        <Panel v-if="help.faq?.length" title="常见问题">
          <div class="grid gap-2">
            <details v-for="f in filteredFaq" :key="f.q" class="rounded-[10px] border border-border px-3.5 py-2.5">
              <summary class="cursor-pointer text-[13px] font-semibold">{{ f.q }}</summary>
              <p class="mt-1.5 text-[12.5px] leading-relaxed text-muted">{{ f.a }}</p>
            </details>
            <p v-if="!filteredFaq.length" class="text-[12.5px] text-muted">没有匹配的问题。</p>
          </div>
        </Panel>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Search } from 'lucide-vue-next';

/**
 * 帮助与产品手册（前台只读）：内容由后台「帮助手册」维护（help_contents 表），
 * 接口 /workspaces/:id/help 有启用内容时返回后台内容（source=admin），
 * 无内容时后端回退内置静态手册（source=static），前台无编辑入口。
 */
const api = useApi();
const help = ref<any>(null);
const helpLoading = ref(false);
const showHelpSkeleton = useDeferredLoading(helpLoading);
const q = ref('');
const chips = ['积分怎么算', '改稿会改原稿吗', '一稿多吃', '返佣到账', '数据存哪里'];

const filteredFaq = computed(() => {
  const list = help.value?.faq ?? [];
  if (!q.value.trim()) return list;
  const k = q.value.trim();
  return list.filter((f: any) => (f.q + f.a).includes(k));
});

const filteredArticles = (id: string) => {
  const list = help.value?.articles?.[id] ?? [];
  if (!q.value.trim()) return list;
  return list.filter((l: string) => l.includes(q.value.trim()));
};

onMounted(async () => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  helpLoading.value = true;
  try { help.value = await api.get(`/workspaces/${id}/help`); } catch { help.value = { toc: [], faq: [], articles: {} }; }
  finally { helpLoading.value = false; }
});
</script>
