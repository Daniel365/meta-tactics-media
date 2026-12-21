<template>
  <Panel :padded="!compact" :class="cn('skill-card flex h-full flex-col', compact && 'rounded-lg border border-border bg-background p-3 shadow-none')">
    <template #header>
      <div class="flex min-w-0 items-center gap-2">
        <span class="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-secondary text-accent">
          <Sparkles class="h-4 w-4" />
        </span>
        <div class="min-w-0">
          <button type="button" class="block max-w-full truncate text-left text-[14px] font-semibold hover:text-accent" :aria-label="`查看技能 ${skill.name} 详情`" @click.stop="emit('open', skill)">
            {{ skill.name }}
          </button>
        </div>
      </div>
    </template>

    <template #actions>
      <div class="flex items-center gap-1.5" @click.stop>
        <Badge :tone="sourceTone">{{ sourceLabel }}</Badge>
        <button
          type="button"
          role="switch"
          :aria-checked="skill.enabled"
          :aria-label="`${skill.enabled ? '停用' : '启用'}技能 ${skill.name}`"
          :class="cn('relative h-5 w-9 shrink-0 rounded-full transition-colors', skill.enabled ? 'bg-primary' : 'bg-border')"
          @click="emit('toggle-enabled', skill)"
        >
          <span :class="cn('absolute top-0.5 h-4 w-4 rounded-full bg-background transition-all', skill.enabled ? 'left-[18px]' : 'left-0.5')" />
        </button>
      </div>
    </template>

    <p class="line-clamp-2 text-[12.5px] leading-relaxed text-muted-foreground">{{ skill.description || '（无描述）' }}</p>

    <!-- 正文状态 -->
    <div class="mt-1.5 flex items-center gap-1 text-[11px]">
      <template v-if="skill.bodyLength">
        <FileText class="h-3 w-3 shrink-0 text-success" />
        <span class="text-muted-foreground">正文 {{ skill.bodyLength }} 字，勾选即注入</span>
      </template>
      <template v-else>
        <FileWarning class="h-3 w-3 shrink-0 text-warning" />
        <span class="text-warning">只有摘要，无正文可注入</span>
      </template>
    </div>

    <!-- 环节 chips（挂载关系，global 显示全局） -->
    <div class="mt-2 flex flex-wrap items-center gap-1">
      <template v-if="skill.mountedSurfaces?.length">
        <Badge v-for="s in skill.mountedSurfaces" :key="s" tone="outline" class="font-normal">
          {{ SURFACE_LABEL[s as SkillSurface] ?? s }}
        </Badge>
      </template>
      <span v-else class="text-[11px] text-muted-foreground">未挂载到任何环节</span>
    </div>

    <!-- GitHub / 本地来源：hover 显示 owner/repo 或文件名 -->
    <div class="mt-1.5 flex items-center gap-1 text-[10.5px] text-muted-foreground">
      <template v-if="skill.source === 'github' && skill.owner && skill.repo">
        <Github class="h-3 w-3 shrink-0" />
        <span class="truncate font-mono" :title="`${skill.owner}/${skill.repo}${skill.subdir ? '/' + skill.subdir : ''}`">{{ skill.owner }}/{{ skill.repo }}</span>
      </template>
      <template v-else-if="skill.source === 'local' && skill.fileName">
        <FolderOpen class="h-3 w-3 shrink-0" />
        <span class="truncate font-mono" :title="skill.fileName">{{ skill.fileName }}</span>
      </template>
    </div>

    <div :class="cn('mt-auto flex items-center justify-between gap-2 border-t border-border pt-2.5', compact && 'pt-2')">
      <span class="flex items-center gap-1 text-[11px]" :class="skill.enabled ? 'text-success' : 'text-muted-foreground'">
        <span class="inline-block h-1.5 w-1.5 rounded-full" :class="skill.enabled ? 'bg-success' : 'bg-muted-foreground'" />
        {{ skill.enabled ? '已启用' : '已停用' }}
      </span>
      <button type="button" class="text-[12px] text-accent hover:underline" @click.stop="emit('open', skill)">详情 →</button>
    </div>
  </Panel>
</template>

<script setup lang="ts">
import { FileText, FileWarning, FolderOpen, Github, Sparkles } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { SURFACE_LABEL, type SkillItem, type SkillSurface } from '~/composables/useSkills';

const props = withDefaults(defineProps<{ skill: SkillItem; compact?: boolean }>(), { compact: false });
const emit = defineEmits<{
  open: [SkillItem];
  'toggle-enabled': [SkillItem];
}>();

const sourceLabel = computed(() => ({ builtin: '内置', github: 'GitHub', local: '本地导入' })[props.skill.source] ?? props.skill.source);
const sourceTone = computed<'muted' | 'accent' | 'outline'>(() =>
  props.skill.source === 'builtin' ? 'muted' : props.skill.source === 'github' ? 'accent' : 'outline',
);
</script>
