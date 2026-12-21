<template>
  <!-- variant=button：PageHeader 入口按钮 + 抽屉 -->
  <template v-if="variant === 'button'">
    <Button size="sm" variant="outline" data-skill-quick-open @click="drawerOpen = true">
      <Sparkles class="h-3.5 w-3.5" />
      {{ label || '技能' }}
      <span class="font-mono text-[10.5px] opacity-70">{{ selectedIds.length }}/{{ skills.length }}</span>
    </Button>

    <SideDrawer
      v-model="drawerOpen"
      :size="size"
      :title="drawerTitle"
      description="勾选的技能会随请求以 skills[] 传给后端。"
    >
      <div data-skill-quick-picker class="grid gap-2">
        <div v-if="!loading && skills.length" class="flex items-center justify-between text-[11.5px] text-muted-foreground">
          <span data-skill-quick-count>已选 {{ selectedIds.length }} / 共 {{ skills.length }}</span>
          <span class="flex items-center gap-2.5">
            <button type="button" class="text-accent hover:underline" @click="selectAll">全选</button>
            <button type="button" class="text-accent hover:underline" @click="clearAll">清空</button>
          </span>
        </div>

        <div v-if="loading" class="space-y-2">
          <div v-for="i in 3" :key="i" class="h-11 animate-pulse rounded-md border border-border bg-secondary/40" />
        </div>

        <div v-else-if="!skills.length" class="rounded-md border border-dashed border-border px-3 py-8 text-center">
          <p class="text-[12.5px] text-muted-foreground">{{ surfaceLabel }} 环节还没有挂载任何已启用技能。</p>
          <NuxtLink to="/skills" class="mt-2 inline-block text-[12.5px] text-accent hover:underline">去技能市场挑选 →</NuxtLink>
        </div>

        <!-- ChipGroup 不支持 per-chip 属性透传：每个 skill 单独一个 ChipGroup，外层 wrapper 挂 data-skill-id / data-skill-enabled -->
        <div v-else class="flex flex-wrap gap-1.5" data-skill-list>
          <div
            v-for="s in skills"
            :key="s.id"
            :data-skill-id="s.id"
            :data-skill-enabled="s.enabled ? '1' : '0'"
          >
            <ChipGroup
              multiple
              :model-value="selectedIds"
              :options="[{ key: s.id, label: s.name, hint: s.description }]"
              :aria-label="`技能 ${s.name}`"
              @update:model-value="onChipsChange"
            />
          </div>
        </div>
      </div>

      <template #footer>
        <button type="button" class="mr-auto text-[12px] text-accent hover:underline" @click="onManage">管理全部技能 →</button>
        <Button size="sm" variant="ghost" @click="importOpen = true"><Upload class="mr-1 h-3.5 w-3.5" />导入技能</Button>
        <Button size="sm" variant="secondary" @click="drawerOpen = false">完成</Button>
      </template>
    </SideDrawer>
    <SkillImportDialog v-model="importOpen" :surface="props.surface" @imported="onImported" @enable-mount="onEnableAndMount" />
  </template>

  <!-- variant=inline：直接铺在页面里（如 writing「更多改稿选项」内部） -->
  <div v-else class="grid gap-1.5" data-skill-inline>
    <div class="flex flex-wrap items-center gap-2 text-[12px] text-muted">
      {{ label || '技能' }}
      <span class="font-mono text-[10.5px] opacity-70">{{ selectedIds.length }}/{{ skills.length }}</span>
      <button type="button" class="ml-auto text-[11.5px] text-accent hover:underline" @click="onManage">管理 →</button>
    </div>

    <div v-if="loading" class="space-y-2">
      <div v-for="i in 2" :key="i" class="h-6 animate-pulse rounded-md border border-border bg-secondary/40" />
    </div>

    <div v-else-if="!skills.length" class="text-[11.5px] text-muted">
      {{ surfaceLabel }} 环节还没有可用技能，去<NuxtLink to="/skills" class="text-accent hover:underline">技能管理</NuxtLink>启用或安装。
    </div>

    <div v-else class="flex flex-wrap gap-1.5" data-skill-list>
      <div
        v-for="s in skills"
        :key="s.id"
        :data-skill-id="s.id"
        :data-skill-enabled="s.enabled ? '1' : '0'"
      >
        <ChipGroup
          multiple
          :model-value="selectedIds"
          :options="[{ key: s.id, label: s.name, hint: s.description }]"
          :aria-label="`技能 ${s.name}`"
          @update:model-value="onChipsChange"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Sparkles, Upload } from 'lucide-vue-next';
import { SURFACE_LABEL, type SkillItem, type SkillSurface, type ImportCommitResult } from '~/composables/useSkills';

const props = withDefaults(
  defineProps<{
    surface: SkillSurface;
    size?: 'sm' | 'md';
    variant?: 'button' | 'inline';
    label?: string;
    /** 回填勾选项；缺省且当前无选中时默认全选该环节技能（跟 writing 现状一致） */
    initialSelected?: string[];
    /** 页面自己管默认值（如 writing 按规则配默认技能）时置 true：组件只校验失效 id，不默认全选 */
    noDefault?: boolean;
  }>(),
  { size: 'md', variant: 'button', label: '', noDefault: false },
);

const emit = defineEmits<{ manage: [] }>();
/** v-model:skills —— 勾选的技能 id 数组，随请求以 skills[] 传给后端 */
const skillsModel = defineModel<string[]>('skills', { default: () => [] });

const selectedIds = computed<string[]>({
  get: () => skillsModel.value ?? [],
  set: (v: string[]) => {
    skillsModel.value = v;
  },
});

const api = useSkills();
const drawerOpen = ref(false);
const importOpen = ref(false);
const loading = ref(false);
const skills = ref<SkillItem[]>([]);
const initialized = ref(false);

const surfaceLabel = computed(() => SURFACE_LABEL[props.surface] ?? props.surface);
const drawerTitle = computed(() => `${surfaceLabel.value} 环节技能`);

async function load() {
  loading.value = true;
  try {
    const res = await api.list(props.surface);
    skills.value = (res.skills ?? []).filter((s) => s.enabled);
    if (!initialized.value) {
      const preferred = props.initialSelected;
      if (preferred !== undefined) {
        // 回填：只保留仍在该环节且已启用的技能
        selectedIds.value = skills.value.filter((s) => preferred.includes(s.id)).map((s) => s.id);
      } else if (props.noDefault) {
        // 页面自己管默认值：只剔除失效 id，不覆盖页面已设的默认技能
        selectedIds.value = selectedIds.value.filter((id) => skills.value.some((s) => s.id === id));
      } else if (!selectedIds.value.length) {
        // 无回填且当前未选：默认全选
        selectedIds.value = skills.value.map((s) => s.id);
      } else {
        // 已有勾选：剔除失效 id
        selectedIds.value = selectedIds.value.filter((id) => skills.value.some((s) => s.id === id));
      }
      initialized.value = true;
    } else {
      selectedIds.value = selectedIds.value.filter((id) => skills.value.some((s) => s.id === id));
    }
  } catch (e: any) {
    skills.value = [];
    notify(`加载环节技能失败：${e?.message ?? '未知错误'}`);
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function selectAll() {
  selectedIds.value = skills.value.map((s) => s.id);
}
function clearAll() {
  selectedIds.value = [];
}
function onChipsChange(v: string | string[]) {
  selectedIds.value = Array.isArray(v) ? v : v ? [v] : [];
}
function onManage() {
  drawerOpen.value = false;
  emit('manage');
}

/** 导入完成后刷新当前环节候选（新技能默认停用，不会立刻出现） */
function onImported(_results: ImportCommitResult[]) {
  load();
}

/** 结果页「启用并挂载到当前环节」：显式启用 + 挂载，然后打开管理器定位 */
async function onEnableAndMount(id: string) {
  try {
    await api.setEnabled(id, true);
    await api.setMount(id, props.surface, true);
    importOpen.value = false;
    notify(`已启用并挂载到${SURFACE_LABEL[props.surface]}环节`);
    emit('manage');
  } catch (e: any) {
    notify(`启用失败：${e?.message ?? '未知错误'}`);
  }
}
</script>
