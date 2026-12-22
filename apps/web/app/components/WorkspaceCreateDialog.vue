<template>
  <Dialog
    v-model="open"
    :title="`新建工作台 · 第 ${step} / 4 步`"
    :description="stepDesc[step - 1]"
    class="sm:max-w-2xl"
  >
    <div class="grid gap-4">
      <!-- 步骤指示器 -->
      <div class="flex items-center gap-1.5">
        <span
          v-for="n in 4"
          :key="n"
          :class="
            cn(
              'h-1 flex-1 rounded-full transition-colors',
              n <= step ? 'bg-primary' : 'bg-border',
            )
          "
        />
      </div>

      <!-- Step 1：从哪套工具台开始 -->
      <div v-if="step === 1" class="grid gap-2.5">
        <span class="text-[12.5px] font-medium">选择起点</span>
        <div class="grid gap-2 sm:grid-cols-2">
          <button
            v-for="t in templates"
            :key="t.key"
            type="button"
            :class="
              cn(
                'grid gap-1.5 rounded-lg border p-3 text-left transition-colors',
                mode === 'template' && picked === t.key ? 'border-primary bg-primary/8' : 'border-border hover:bg-secondary/60',
              )
            "
            @click="mode = 'template'; picked = t.key"
          >
            <span class="flex items-center justify-between gap-2">
              <strong class="text-[12.5px] font-semibold">{{ t.label }}</strong>
              <span class="font-mono text-[10px] text-muted-foreground">{{ t.stages_count }} 步</span>
            </span>
            <small class="text-[11px] leading-snug text-muted-foreground">{{ t.summary }}</small>
            <span class="mt-0.5 flex gap-1 text-[10px] text-muted-foreground">
              <span class="text-foreground/80">预置：</span>
              <span>{{ stagePreset(t) }}</span>
            </span>
          </button>
        </div>

        <button
          type="button"
          :class="
            cn(
              'flex items-center justify-between gap-3 rounded-lg border p-3 text-left transition-colors',
              mode === 'copy' ? 'border-primary bg-primary/8' : 'border-border hover:bg-secondary/60',
            )
          "
          @click="mode = 'copy'"
        >
          <span class="grid gap-0.5">
            <strong class="text-[12.5px] font-semibold">从现有工作台复制 →</strong>
            <small class="text-[11px] text-muted-foreground">沿用已有规则，再开一条独立赛道</small>
          </span>
          <Select v-if="mode === 'copy'" v-model="copyFrom" class="w-44">
            <option v-for="w in workspaces" :key="w.id" :value="w.id">{{ w.name }}</option>
          </Select>
          <span v-else class="font-mono text-[10px] text-muted-foreground">{{ workspaces.length }} 个可选</span>
        </button>
      </div>

      <!-- Step 2：命名与赛道 -->
      <div v-if="step === 2" class="grid gap-3.5">
        <label class="grid gap-1.5">
          <span class="text-[12.5px] font-medium">名称</span>
          <Input v-model="name" placeholder="例如：职场干货号 / 家居好物号" @keyup.enter="step = 3" />
        </label>
        <label class="grid gap-1.5">
          <span class="text-[12.5px] font-medium">赛道定位</span>
          <Input v-model="track" placeholder="例如：个人成长 / 家居好物" />
        </label>
        <div class="grid gap-1.5">
          <span class="text-[12.5px] font-medium">配色</span>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="c in themes"
              :key="c.key"
              type="button"
              :class="
                cn(
                  'flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] transition-colors',
                  (mode === 'copy' ? 'opacity-50' : '') && theme === c.key ? 'border-primary bg-primary/8' : 'border-border hover:bg-secondary/60',
                )
              "
              :disabled="mode === 'copy'"
              @click="theme = c.key"
            >
              <span class="h-2.5 w-2.5 rounded-full" :style="{ background: c.color }" />
              {{ c.label }}
            </button>
          </div>
          <small v-if="mode === 'copy'" class="text-[11px] text-muted-foreground">复制模式沿用源工作台配色；建好后可单独改。</small>
        </div>
        <p class="rounded-lg border border-border bg-secondary/50 px-2.5 py-2 text-[11.5px] leading-relaxed text-muted-foreground">
          ⓘ 名称、赛道、配色只影响这个工作台，其他工作台不受影响。
        </p>
      </div>

      <!-- Step 3：复制项（仅复制模式） -->
      <div v-if="step === 3 && mode === 'copy'" class="grid gap-2.5">
        <span class="text-[12.5px] font-medium">复制哪些内容</span>
        <label
          v-for="opt in copyOptions"
          :key="opt.key"
          :class="
            cn(
              'flex items-start gap-2.5 rounded-lg border p-2.5 transition-colors',
              opt.disabled ? 'border-border/60 bg-secondary/30 opacity-60' : 'border-border hover:bg-secondary/40',
            )
          "
        >
          <input v-model="copySelection[opt.key]" type="checkbox" :disabled="opt.disabled" class="mt-0.5" />
          <span class="grid gap-0.5">
            <strong class="text-[12.5px] font-medium">{{ opt.label }}</strong>
            <small class="text-[11px] leading-snug text-muted-foreground">{{ opt.note }}</small>
          </span>
        </label>
        <p class="rounded-lg border border-border bg-secondary/50 px-2.5 py-2 text-[11.5px] leading-relaxed text-muted-foreground">
          ⓘ 勾选「素材与稿件」后两台各存一份，之后互不影响。规则、关键词、风格一定复制；模型密钥需在新台重新填写。
        </p>
      </div>

      <!-- Step 3（模板模式） / Step 4：确认 -->
      <div v-if="(step === 3 && mode === 'template') || step === 4" class="grid gap-2.5">
        <div class="rounded-lg border border-border bg-secondary/40 p-3">
          <div class="grid grid-cols-[88px_1fr] gap-y-1.5 text-[12px]">
            <span class="text-muted-foreground">将创建</span>
            <strong class="font-semibold">{{ name.trim() || '未命名工作台' }}</strong>
            <span class="text-muted-foreground">赛道 / 配色</span>
            <span>{{ track.trim() || '通用' }} · {{ themeLabel }}</span>
            <span class="text-muted-foreground">起点</span>
            <span>{{ mode === 'template' ? templateLabel : `复制自 ${copySourceName}` }}</span>
            <span class="text-muted-foreground">预置</span>
            <span>{{ mode === 'template' ? `模板规则 + ${pickedSummary}` : copySummary }}</span>
          </div>
        </div>
        <p class="rounded-lg border border-primary/20 bg-primary/6 px-2.5 py-2 text-[11.5px] leading-relaxed text-foreground/80">
          独立于「{{ currentName }}」：素材、稿件、任务、规则互不可见。切换工作台即可换一整套工具台。
        </p>
      </div>
    </div>

    <template #footer>
      <Button variant="ghost" :disabled="step === 1 || busy" @click="step--">上一步</Button>
      <Button
        v-if="step < 4"
        variant="primary"
        :disabled="!canNext"
        @click="step++"
      >下一步</Button>
      <Button v-else variant="primary" :disabled="!name.trim() || busy" @click="submit">
        {{ busy ? '创建中…' : '创建工作台' }}
      </Button>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';

const open = defineModel<boolean>({ default: false });
const emit = defineEmits<{ created: [any] }>();

const api = useApi();
const workspace = useWorkspace();
const workspaces = ref<any[]>([]);
const templates = useWorkspaceTemplates();
const step = ref(1);
const mode = ref<'template' | 'copy'>('template');
const picked = ref('ai_media');
const copyFrom = ref('');
const name = ref('');
const track = ref('');
const theme = ref('plum');
const busy = ref(false);
const copySelection = ref<Record<string, boolean>>({ rules: true, materials: true, styles: true, members: true });

const stepDesc = [
  '先选起点：从模板开一套新的，或复制现有工作台再改。',
  '给它一个名字和定位，之后可以在「工作台设置」里改。',
  '选择要从源工作台带过来的内容。',
  '确认无误后创建，这一刻起就是完全独立的一套工具台。',
];
const themes = [
  { key: 'plum', label: '书卷紫', color: '#843d60' },
  { key: 'blue', label: '沉稳蓝', color: '#1f5f9e' },
  { key: 'green', label: '清爽绿', color: '#287457' },
  { key: 'amber', label: '暖琥珀', color: '#b3653a' },
];
const copyOptions = [
  { key: 'rules', label: '采集关键词与阶段规则', note: '复制后两台各存一份，可分别修改', disabled: true },
  { key: 'styles', label: 'IP 风格库', note: '复制后两台各存一份', disabled: true },
  { key: 'materials', label: '素材库与稿件', note: '复制后两台各存一份，数据量较大', disabled: false },
  { key: 'members', label: '成员', note: '复制成员名单（密钥类配置需重新填写）', disabled: false },
];
const currentName = computed(() => workspace.value?.name ?? '当前工作台');
const pickedTemplate = computed(() => templates.value.find((t) => t.key === picked.value));
const templateLabel = computed(() => pickedTemplate.value?.label ?? '空白工作台');
const pickedSummary = computed(() => pickedTemplate.value?.summary ?? '六步全开');
const copySourceName = computed(() => workspaces.value.find((w) => w.id === copyFrom.value)?.name ?? '未选择');
const themeLabel = computed(() => themes.find((t) => t.key === theme.value)?.label ?? theme.value);
const copySummary = computed(() => {
  const parts = ['规则 / 关键词 / 风格'];
  if (copySelection.value.materials) parts.push('素材与稿件');
  if (copySelection.value.members) parts.push('成员');
  return parts.join(' + ');
});
const canNext = computed(() => {
  if (step.value === 1) return mode.value === 'template' ? !!picked.value : !!copyFrom.value;
  if (step.value === 2) return !!name.value.trim();
  return true;
});
const stagePreset = (t: any) =>
  Object.entries(t.stages ?? {})
    .filter(([, on]) => on)
    .map(([k]) => ({ sources: '选题', writing: '成稿', production: '成片', cover: '封面', repurpose: '多吃', review: '复盘' }[k] ?? k))
    .join(' / ') || '只建骨架';

const load = async () => {
  try { await loadWorkspaceTemplates(); } catch { /* 模板列表保留已缓存内容 */ }
  try { workspaces.value = (await api.get('/workspaces')).filter((w: any) => w.id !== workspace.value?.id); } catch { workspaces.value = []; }
  if (!copyFrom.value && workspaces.value.length) copyFrom.value = workspaces.value[0].id;
};

watch(open, (v) => {
  if (v) {
    load();
    step.value = 1;
    mode.value = 'template';
    picked.value = 'ai_media';
    name.value = '';
    track.value = '';
    theme.value = 'plum';
    busy.value = false;
  }
});

const submit = async () => {
  if (!name.value.trim() || busy.value) return;
  busy.value = true;
  try {
    let ws: any;
    if (mode.value === 'copy') {
      ws = await api.post('/workspaces/' + copyFrom.value + '/duplicate', {
        name: name.value.trim(),
        with_data: !!copySelection.value.materials,
        track: track.value.trim(),
      });
    } else {
      ws = await api.post('/workspaces', {
        name: name.value.trim(),
        template: picked.value,
        theme: theme.value,
        track: track.value.trim(),
      });
    }
    emit('created', ws);
    open.value = false;
  } catch (e: any) {
    notify(e?.message ?? '创建失败');
  } finally {
    busy.value = false;
  }
};
</script>
