<template>
  <div class="page-stack">
    <PageHeader title="技能中心" description="平台内置技能由管理端提供；你可以在本工作台新增自己的技能，只对本工作台可见。">
      <template #actions>
        <Button variant="ghost" :disabled="loading" @click="reload">{{ loading ? '刷新中…' : '刷新' }}</Button>
        <Button variant="primary" @click="startCreate">新增我的技能</Button>
      </template>
    </PageHeader>

    <div v-if="error" class="rounded-[10px] border border-destructive/30 bg-destructive/8 px-3 py-2 text-[12px] text-destructive">{{ error }}</div>

    <Panel title="技能列表" :description="`平台内置 ${platform.length} 个 · 我的技能 ${mine.length} 个`">
      <div class="mb-3 flex flex-wrap gap-1.5">
        <Button v-for="opt in filters" :key="opt.key" size="sm" :variant="filter === opt.key ? 'primary' : 'ghost'" @click="filter = opt.key">
          {{ opt.label }}（{{ opt.count }}）
        </Button>
      </div>
      <SkeletonRows v-if="loading && !skills.length" :count="4" />
      <Empty v-else-if="!shown.length" mark="技" title="暂无技能" description="点右上角新增你的第一个技能。" />
      <div v-else class="grid gap-2">
        <article v-for="s in shown" :key="s.id" class="grid gap-2 rounded-[12px] border border-border p-3">
          <div class="flex items-start justify-between gap-3">
            <div class="grid min-w-0 flex-1 gap-0.5">
              <div class="flex flex-wrap items-center gap-1.5">
                <strong class="text-[13.5px] font-semibold">{{ s.displayName || s.name }}</strong>
                <Badge tone="outline">{{ s.ownerWorkspaceId ? '我的技能' : '平台内置' }}</Badge>
                <Badge :tone="s.enabled ? 'success' : 'muted'">{{ s.enabled ? '已启用' : '未启用' }}</Badge>
              </div>
              <p class="line-clamp-2 text-[12px] text-muted-foreground">{{ s.description }}</p>
              <p class="break-all font-mono text-[11px] text-muted-foreground">{{ s.id }} · 正文 {{ s.bodyLength ?? 0 }} 字 · 挂载 {{ (s.mountedSurfaces ?? []).map(surfaceLabel).join(' / ') || '无' }}</p>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <Button size="sm" variant="ghost" @click="openDetail(s)">{{ s.ownerWorkspaceId ? '详情/编辑' : '详情' }}</Button>
              <Button v-if="s.ownerWorkspaceId" size="sm" variant="ghost" @click="toggleEnabled(s)">{{ s.enabled ? '停用' : '启用' }}</Button>
              <Button v-if="s.ownerWorkspaceId" size="sm" variant="ghost" @click="removeSkill(s)">删除</Button>
            </div>
          </div>
        </article>
      </div>
    </Panel>

    <!-- 详情/编辑共用弹窗：走 Dialog 组件（Teleport 到 body + z-[120]），
         不再手写 fixed z-[90]——手写层低于 toast/命令面板/移动侧栏且受祖先层叠上下文影响 -->
    <Dialog
      v-model="detailOpen"
      class="sm:max-w-2xl"
      :title="detail?.id === 'new' ? '新增我的技能' : (detail?.displayName || detail?.name || '技能详情')"
      :description="detail ? `${detail.ownerWorkspaceId ? '我的技能 · 本工作台隔离' : '平台内置 · 管理端维护，只读'}${detail.id !== 'new' ? ` · ${detail.id}` : ''}` : undefined"
    >
        <div v-if="detail" class="grid gap-4">
          <Label label="名称">
            <Input v-model="form.name" maxlength="80" :disabled="!editable" placeholder="如：我的口播风格" />
          </Label>
          <Label label="描述">
            <textarea v-model="form.description" rows="3" maxlength="1000" :disabled="!editable" class="w-full rounded-md border bg-white/60 p-2 text-[13px] leading-relaxed" />
          </Label>
          <div class="grid gap-1.5">
            <span class="text-[12px] font-semibold text-muted-foreground">挂载环节</span>
            <div class="flex flex-wrap gap-1.5">
              <button v-for="sf in SKILL_SURFACES" :key="sf" type="button" :disabled="!editable"
                class="rounded-full border px-2.5 py-1 text-[12px]"
                :class="form.surfaces.includes(sf) ? 'border-primary bg-primary/10 font-semibold text-primary' : 'text-muted-foreground'"
                @click="toggleSurface(sf)">{{ surfaceLabel(sf) }}</button>
            </div>
          </div>
          <label class="flex items-center gap-2 text-[13px]">
            <input v-model="form.enabled" type="checkbox" :disabled="!editable"> 启用
          </label>
          <Label :label="`正文（SKILL.md）· ${form.body.length} 字`">
            <textarea v-model="form.body" rows="14" :disabled="!editable" class="w-full rounded-md border bg-white/60 p-3 font-mono text-[12px] leading-relaxed" placeholder="写清何时用、怎么做、禁止什么…" />
          </Label>
        </div>
      <template #footer>
        <Button variant="ghost" @click="detail = null">关闭</Button>
        <Button v-if="editable" variant="primary" :disabled="saving || !form.name.trim()" @click="save">{{ saving ? '保存中…' : '保存' }}</Button>
      </template>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { SKILL_SURFACES, surfaceLabel, useSkills, type SkillItem } from '~/composables/useSkills';

definePageMeta({ title: '技能中心' });
useHead({ title: `技能中心 · ${useAppConfig().brand.name}` });

const workspace = useWorkspace();
const skillsApi = useSkills();
const skills = ref<SkillItem[]>([]);
const loading = ref(true);
const error = ref('');
const filter = ref<'all' | 'platform' | 'mine'>('all');

const platform = computed(() => skills.value.filter((s) => !s.ownerWorkspaceId));
const mine = computed(() => skills.value.filter((s) => !!s.ownerWorkspaceId));
const filters = computed(() => [
  { key: 'all' as const, label: '全部', count: skills.value.length },
  { key: 'platform' as const, label: '平台内置', count: platform.value.length },
  { key: 'mine' as const, label: '我的技能', count: mine.value.length },
]);
const shown = computed(() => filter.value === 'platform' ? platform.value : filter.value === 'mine' ? mine.value : skills.value);

async function reload() {
  loading.value = true;
  error.value = '';
  try {
    const data = await skillsApi.list(undefined, workspace.value?.id ?? '');
    skills.value = data.skills ?? [];
  } catch (e: any) {
    error.value = e?.message ?? '加载技能失败';
  } finally {
    loading.value = false;
  }
}
onMounted(reload);
watch(() => workspace.value?.id, reload);

const detail = ref<any>(null);
/* Dialog 开关与 detail 同步：关弹窗（遮罩/Esc/X）即清 detail */
const detailOpen = computed({
  get: () => !!detail.value,
  set: (v: boolean) => { if (!v) detail.value = null; },
});
const saving = ref(false);
const form = reactive({ name: '', description: '', body: '', enabled: true, surfaces: ['writing'] as string[] });
const editable = computed(() => !!detail.value?.ownerWorkspaceId || detail.value?.id === 'new');

function startCreate() {
  detail.value = { id: 'new', ownerWorkspaceId: workspace.value?.id ?? '' };
  Object.assign(form, { name: '', description: '', body: '', enabled: true, surfaces: ['writing'] });
}
async function openDetail(s: SkillItem) {
  detail.value = { ...s };
  Object.assign(form, {
    name: s.displayName || s.name,
    description: s.description ?? '',
    body: s.body ?? '',
    enabled: !!s.enabled,
    surfaces: [...(s.mountedSurfaces ?? [])],
  });
  try {
    const data = await skillsApi.detail(s.id);
    if (data.skill) {
      detail.value = data.skill;
      form.body = data.skill.body ?? form.body;
      form.description = data.skill.description ?? form.description;
    }
  } catch { /* 平台技能正文非管理员不可见，保留摘要 */ }
}
function toggleSurface(sf: string) {
  form.surfaces = form.surfaces.includes(sf) ? form.surfaces.filter((x) => x !== sf) : [...form.surfaces, sf];
}
async function save() {
  saving.value = true;
  try {
    const ws = workspace.value?.id ?? '';
    if (detail.value.id === 'new') {
      await skillsApi.createMine({ workspace_id: ws, name: form.name.trim(), description: form.description, body: form.body, enabled: form.enabled, surfaces: form.surfaces });
      notify('我的技能已新增');
    } else {
      await skillsApi.updateMine(detail.value.id, { workspace_id: ws, name: form.name.trim(), displayName: form.name.trim(), description: form.description, body: form.body, enabled: form.enabled, surfaces: form.surfaces });
      notify('技能已保存');
    }
    detail.value = null;
    await reload();
  } catch (e: any) {
    notify(e?.message ?? '保存失败');
  } finally {
    saving.value = false;
  }
}
async function toggleEnabled(s: SkillItem) {
  try {
    await skillsApi.setMineEnabled(s.id, !s.enabled, workspace.value?.id ?? '');
    await reload();
  } catch (e: any) { notify(e?.message ?? '操作失败'); }
}
async function removeSkill(s: SkillItem) {
  try {
    await skillsApi.removeMine(s.id, workspace.value?.id ?? '');
    notify('我的技能已删除');
    await reload();
  } catch (e: any) { notify(e?.message ?? '删除失败'); }
}
</script>
