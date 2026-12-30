<template>
  <Panel title="授权与调用记录" description="你授权过的插件做了什么、你做的插件被调用了多少，都在这里查。记录不含凭证与内容正文。">
    <div class="mb-3 flex flex-wrap gap-1.5" role="tablist" aria-label="审计双视图">
      <button type="button" :class="chip(tab === 'mine')" @click="switchTab('mine')">我授权的插件</button>
      <button type="button" :class="chip(tab === 'author')" @click="switchTab('author')">我做的插件（作者统计）</button>
    </div>
    <!-- 只在从未加载过时出骨架；有缓存先渲染旧记录，后台更新不闪 -->
    <SkeletonRows v-if="loading && !loadedTabs.has(tab)" :count="2" />
    <template v-else>
      <p v-if="message" class="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">{{ message }}</p>
      <div v-if="tab === 'author' && stats.length" class="mb-3 grid gap-2 sm:grid-cols-2" data-author-stats>
        <div v-for="st in stats" :key="st.plugin_id" class="rounded-lg border border-border px-3 py-2 text-[12.5px]">
          <b class="font-medium">{{ st.plugin_name || st.plugin_id }}</b>
          <p class="mt-0.5 text-muted-foreground">
            安装 {{ st.install_count ?? '—' }} · 调用 {{ st.call_count ?? '—' }}
            （成功 {{ st.success_count ?? '—' }} / 失败 {{ st.failure_count ?? '—' }}）
            · 活跃用户 {{ st.active_user_count ?? '—' }}
            <template v-if="st.points_earned !== undefined"> · 收益 {{ st.points_earned }} 积分</template>
          </p>
        </div>
      </div>
      <ul v-if="items.length" class="grid gap-1.5" data-audit-items>
        <li v-for="(it, i) in items" :key="it.id ?? i" class="flex flex-wrap gap-x-2 text-[12px] leading-relaxed text-muted-foreground">
          <span>{{ fmt(it.created_at) }}</span>
          <span class="font-medium text-foreground">{{ it.plugin_name || it.plugin_id }}</span>
          <span>{{ it.action_label || actionLabel(it.action) }}</span>
          <span v-if="it.result">{{ it.result }}</span>
          <span v-if="it.points_delta">{{ it.points_delta > 0 ? '+' : '' }}{{ it.points_delta }} 积分</span>
          <span v-if="it.detail" class="min-w-0 break-words">{{ it.detail }}</span>
        </li>
      </ul>
      <p v-else class="text-[12.5px] text-muted-foreground">
        {{ tab === 'mine' ? '暂无授权记录。安装、授权、调用插件后会在这里留下真实记录。' : '暂无作者统计。自制插件被安装/调用后会在这里汇总。' }}
      </p>
    </template>
  </Panel>
</template>

<script setup lang="ts">
/** 审计双视图（规范 §12.4 P1）：用户看自己授权记录，作者看自己插件调用统计。 */
import { cn } from '~/lib/utils';
import type { PluginAuditItem, PluginAuthorStats } from '~/types/plugin';

const center = usePluginCenter();
const tab = useState<'mine' | 'author'>('plugin-audit-tab', () => 'mine');
const loading = ref(false);
const message = ref('');
const items = ref<PluginAuditItem[]>([]);
const stats = ref<PluginAuthorStats[]>([]);
const loadedTabs = reactive(new Set<string>());
// 挂载先同步渲染缓存（返回列表不闪骨架/空态），再后台刷新
const seedFromCache = () => {
  const hit = center.cachedAudit(tab.value);
  if (hit) { items.value = hit.items; stats.value = hit.stats ?? []; message.value = hit.message; loadedTabs.add(tab.value); }
};
seedFromCache();

const chip = (active: boolean) => cn(
  'rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
  active ? 'border-primary/40 bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary',
);
const actionLabel = (a: string) => ({
  install: '安装', uninstall: '卸载', enable: '启用', disable: '停用',
  authorize: '授权变更', configure: '保存配置', call: '调用', purchase: '积分买断',
  trial: '开始试用', share: '生成分享', probe: '检测',
}[a] ?? '事件');
const fmt = (raw: string) => String(raw ?? '').slice(0, 16).replace('T', ' ');

async function load() {
  loading.value = true;
  try {
    if (tab.value === 'mine') {
      const r = await center.loadAuditMine();
      items.value = r.items; message.value = r.message;
    } else {
      const r = await center.loadAuditAuthor();
      items.value = r.items; stats.value = r.stats; message.value = r.message;
    }
    loadedTabs.add(tab.value);
  } finally { loading.value = false; }
}
function switchTab(t: 'mine' | 'author') {
  tab.value = t;
  seedFromCache();
  void load();
}
onMounted(load);
</script>
