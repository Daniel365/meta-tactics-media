<template>
  <div class="grid gap-4">
    <Panel title="收件箱" :description="agent.pending_count ? `${agent.pending_count} 件待处理，确认类处理完才消失` : '没有待处理的事'">
      <div v-if="agent.pendingInbox.length" class="grid gap-2">
        <AgentInboxItem
          v-for="item in agent.pendingInbox" :key="item.id" :item="item"
          @open-task="(id) => emit('open-task', id)"
        />
      </div>
      <p v-else class="text-[13px] leading-relaxed text-muted-foreground">
        待确认、待回答、失败待重试、候选记忆和建议都会到这里就地处理。通知与公告也合并在这一处，计数只数待处理。
      </p>
    </Panel>

    <Panel v-if="agent.announcements.length" title="公告" description="系统公告（只读，不计入待处理）">
      <ul class="grid gap-3">
        <li v-for="a in agent.announcements" :key="a.id" class="grid gap-1 border-b border-border pb-3 last:border-0 last:pb-0">
          <strong class="text-[13px]">{{ a.title }}</strong>
          <small class="text-[12px] leading-relaxed text-muted-foreground">{{ a.body }}</small>
          <small class="font-mono text-[11px] text-muted-foreground">{{ String(a.created_at ?? '').slice(0, 10) }}</small>
        </li>
      </ul>
    </Panel>

    <Panel v-if="agent.completed_notices.length" title="刚刚完成" description="切页时完成也会在这里回填，不抢你正在编辑的内容">
      <ul class="grid gap-1.5">
        <li v-for="n in agent.completed_notices" :key="`${n.run_id}-${n.at}`" class="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span :class="n.status === 'completed' ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'">
            {{ n.status === 'completed' ? '✓' : '!' }}
          </span>
          <span class="min-w-0 flex-1 truncate">{{ n.label }}</span>
          <Button size="sm" variant="ghost" @click="emit('open-task', n.run_id)">查看</Button>
        </li>
      </ul>
    </Panel>
  </div>
</template>

<script setup lang="ts">
import { useAgentStore } from '~/stores/agent';

const emit = defineEmits<{ 'open-task': [string] }>();
const agent = useAgentStore();
onMounted(() => {
  void Promise.allSettled([agent.refreshInbox(), agent.refreshAnnouncements()]);
});
</script>
