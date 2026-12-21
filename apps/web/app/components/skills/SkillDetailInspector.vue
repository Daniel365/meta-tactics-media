<template>
  <div class="flex h-full min-h-0 flex-col">
    <!-- 顶部：返回（嵌入式）+ 标题 -->
    <div class="flex items-start gap-2 border-b border-border pb-3">
      <Button v-if="embedded" size="sm" variant="ghost" class="-ml-1.5" @click="emit('back')">
        <ArrowLeft class="h-3.5 w-3.5" />返回
      </Button>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-1.5">
          <h3 class="truncate text-[14px] font-semibold">{{ skill.name }}</h3>
          <Badge :tone="skill.enabled ? 'success' : 'muted'">
            <span class="mr-1 inline-block h-1.5 w-1.5 rounded-full" :class="skill.enabled ? 'bg-success' : 'bg-muted-foreground'" />
            {{ skill.enabled ? '已启用' : '已停用' }}
          </Badge>
          <Badge :tone="sourceTone">{{ sourceLabel }}</Badge>
        </div>
        <p class="mt-1 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">{{ skill.description || '（无描述）' }}</p>
      </div>
    </div>

    <div class="min-h-0 flex-1 space-y-4 overflow-y-auto py-3">
      <!-- 启停 -->
      <section>
        <div class="mb-1.5 flex items-center justify-between">
          <span class="text-[12px] font-medium">启用状态</span>
          <button
            type="button"
            role="switch"
            :aria-checked="skill.enabled"
            :aria-label="skill.enabled ? `停用技能 ${skill.name}` : `启用技能 ${skill.name}`"
            :class="cn('relative h-5 w-9 rounded-full transition-colors', skill.enabled ? 'bg-primary' : 'bg-border')"
            @click="emit('toggle-enabled', skill)"
          >
            <span :class="cn('absolute top-0.5 h-4 w-4 rounded-full bg-background transition-all', skill.enabled ? 'left-[18px]' : 'left-0.5')" />
          </button>
        </div>
        <p class="text-[11.5px] leading-relaxed text-muted-foreground">停用的技能保留在列表里，但不会出现在创作页的可用技能里。</p>
      </section>

      <!-- 挂载环节 -->
      <section>
        <div class="mb-1.5 flex items-center justify-between">
          <span class="text-[12px] font-medium">挂载环节</span>
          <span class="text-[11px] text-muted-foreground">{{ skill.mountedSurfaces?.length ?? 0 }} 个</span>
        </div>
        <div class="grid grid-cols-2 gap-1.5">
          <button
            v-for="s in SKILL_SURFACES"
            :key="s"
            type="button"
            :aria-label="`${skill.mountedSurfaces?.includes(s) ? '取消挂载' : '挂载'} ${SURFACE_LABEL[s]}`"
            :class="
              cn(
                'flex items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-[12px] transition-colors',
                skill.mountedSurfaces?.includes(s) ? 'border-accent bg-accent/10 text-foreground' : 'border-border text-muted-foreground hover:border-accent/40',
              )
            "
            @click="emit('toggle-mount', skill, s)"
          >
            <span>{{ SURFACE_LABEL[s] }}</span>
            <Check v-if="skill.mountedSurfaces?.includes(s)" class="h-3.5 w-3.5 text-accent" />
          </button>
        </div>
      </section>

      <!-- 正文预览 -->
      <section>
        <div class="mb-1.5 flex items-center justify-between">
          <span class="text-[12px] font-medium">技能正文</span>
          <span class="font-mono text-[10.5px] text-muted-foreground">{{ skill.bodyLength ?? (skill.body?.length ?? 0) }} 字</span>
        </div>
        <pre v-if="skill.body" :class="cn('whitespace-pre-wrap break-words rounded-md border border-border bg-secondary/30 p-2.5 font-mono text-[11.5px] leading-relaxed', !bodyExpanded && 'max-h-48 overflow-hidden')">{{ skill.body }}</pre>
        <p v-else class="rounded-md border border-dashed border-border px-2.5 py-3 text-center text-[11.5px] text-muted-foreground">只有摘要，没有可注入的正文。</p>
        <button v-if="skill.body && (skill.body?.length ?? 0) > 600" type="button" class="mt-1 text-[11.5px] text-accent hover:underline" @click="bodyExpanded = !bodyExpanded">
          {{ bodyExpanded ? '收起' : '展开全文' }}
        </button>
      </section>

      <!-- 注入效果预览 -->
      <section>
        <div class="mb-1.5 flex items-center justify-between">
          <span class="text-[12px] font-medium">注入效果预览</span>
          <span v-if="previewSurface" class="text-[10.5px] text-muted-foreground">{{ SURFACE_LABEL[previewSurface] }}环节</span>
        </div>
        <p v-if="!previewSurface" class="rounded-md border border-dashed border-border px-2.5 py-3 text-center text-[11.5px] text-muted-foreground">挂载到创作环节后可预览注入效果。</p>
        <template v-else>
          <div v-if="previewLoading" class="grid place-items-center py-4"><Loader2 class="h-4 w-4 animate-spin text-muted-foreground" /></div>
          <pre v-else-if="previewText" :class="cn('whitespace-pre-wrap break-words rounded-md border border-border bg-secondary/30 p-2.5 font-mono text-[11px] leading-relaxed', !previewExpanded && 'max-h-40 overflow-hidden')">{{ previewText }}</pre>
          <p v-else class="rounded-md border border-dashed border-border px-2.5 py-3 text-center text-[11.5px] text-muted-foreground">该技能当前停用或未命中，没有可预览的注入内容。</p>
          <button v-if="previewText.length > 400" type="button" class="mt-1 text-[11.5px] text-accent hover:underline" @click="previewExpanded = !previewExpanded">
            {{ previewExpanded ? '收起' : '展开' }}
          </button>
        </template>
      </section>
    </div>

    <!-- 底部：来源信息 + 卸载 -->
    <div class="flex items-center justify-between gap-2 border-t border-border pt-3">
      <div class="min-w-0 text-[10.5px] text-muted-foreground">
        <span v-if="skill.source === 'github' && skill.owner" class="truncate font-mono">{{ skill.owner }}/{{ skill.repo }}</span>
        <span v-else-if="skill.source === 'local' && skill.fileName" class="truncate font-mono">{{ skill.fileName }}</span>
        <span v-else class="truncate">{{ sourceLabel }}</span>
      </div>
      <Button size="sm" variant="destructive" @click="confirmRemove">卸载</Button>
    </div>

    <Dialog v-model="removeOpen" title="卸载技能" :description="`确定卸载「${skill.name}」吗？这会移除技能及其所有挂载关系。`">
      <template #footer>
        <Button size="sm" variant="secondary" @click="removeOpen = false">取消</Button>
        <Button size="sm" variant="destructive" @click="doRemove">确认卸载</Button>
      </template>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { ArrowLeft, Check, Loader2 } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { SKILL_SURFACES, SURFACE_LABEL, STAGE_SURFACES, type SkillItem, type SkillSurface } from '~/composables/useSkills';

const props = withDefaults(defineProps<{ skill: SkillItem; embedded?: boolean }>(), { embedded: false });
const emit = defineEmits<{
  back: [];
  'toggle-enabled': [SkillItem];
  'toggle-mount': [SkillItem, SkillSurface];
  remove: [SkillItem];
}>();

const api = useSkills();
const bodyExpanded = ref(false);
const previewExpanded = ref(false);
const previewText = ref('');
const previewLoading = ref(false);
const removeOpen = ref(false);

const sourceLabel = computed(() => ({ builtin: '系统内置', github: '来自 GitHub', local: '本地导入' })[props.skill.source] ?? props.skill.source);
const sourceTone = computed<'muted' | 'accent' | 'outline'>(() =>
  props.skill.source === 'builtin' ? 'muted' : props.skill.source === 'github' ? 'accent' : 'outline',
);

/** 默认取第一个已挂载的创作环节，global 不当默认 */
const previewSurface = computed(() => {
  const mounted = props.skill.mountedSurfaces ?? [];
  return STAGE_SURFACES.find((s) => mounted.includes(s));
});

async function loadPreview() {
  if (!previewSurface.value) {
    previewText.value = '';
    return;
  }
  const surface = previewSurface.value;
  const id = props.skill.id;
  previewLoading.value = true;
  try {
    const res = await api.injectPreview(surface, [id]);
    previewText.value = res.text ?? '';
  } catch {
    previewText.value = '';
  } finally {
    previewLoading.value = false;
  }
}

watch([() => props.skill.id, previewSurface, () => props.skill.enabled, () => props.skill.mountedSurfaces.join(',')], () => loadPreview(), { immediate: true });

function confirmRemove() {
  removeOpen.value = true;
}
function doRemove() {
  removeOpen.value = false;
  emit('remove', props.skill);
}
</script>
