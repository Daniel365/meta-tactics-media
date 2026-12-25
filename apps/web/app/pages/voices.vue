<template>
  <div class="page-stack">
    <PageHeader
      title="音色管理"
      description="平台音色由平台供给、只读可用；我的专属只属于当前工作台，新增后即可在成片口播里选用。"
    >
      <template #actions>
        <Button variant="ghost" :disabled="loading" @click="reload">
          {{ loading ? '刷新中…' : '刷新' }}
        </Button>
        <Button variant="primary" @click="startCreate">新增我的音色</Button>
      </template>
    </PageHeader>

    <div v-if="error" class="rounded-[10px] border border-destructive/30 bg-destructive/8 px-3 py-2 text-[12px] text-destructive">
      {{ error }}
    </div>

    <Panel title="音色列表" :description="`平台 ${platformCount} 个 · 我的专属 ${mineCount} 个`">
      <!-- 默认音色：Panel 内紧凑条，解析链 工作台默认 → 平台默认 → 内置兜底 -->
      <div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-border bg-secondary/40 px-3 py-2">
        <span class="text-[12.5px] font-medium text-muted-foreground">默认音色</span>
        <span class="flex flex-wrap items-center gap-1.5">
          <strong class="text-[13px] font-semibold">{{ defaultVoice.label }}</strong>
          <Badge tone="outline">{{ DEFAULT_SOURCE_LABEL[defaultVoice.source] }}</Badge>
          <code class="font-mono text-[11px] text-muted-foreground">{{ defaultVoice.key }}</code>
        </span>
        <span class="flex min-w-0 flex-1 items-center gap-1.5 sm:justify-end">
          <div class="w-[220px] max-w-full"><Select v-model="defaultPick">
            <option value="">跟随平台默认</option>
            <option v-for="v in enabledVoices" :key="v.key" :value="v.key">{{ v.label }}{{ v.workspace_id ? '（我的专属）' : '（平台）' }}</option>
          </Select></div>
          <Button size="sm" variant="primary" :disabled="defaultSaving || defaultPick === (defaultVoice.source === 'workspace' ? defaultVoice.key : '')" @click="applyDefault">
            {{ defaultSaving ? '保存中…' : '设为默认' }}
          </Button>
        </span>
        <span class="w-full text-[11px] text-muted-foreground">成片没指定音色时用默认音色；被停用的音色不会被选中。试听按音色 key 本机实时合成，不扣积分。</span>
      </div>

      <!-- 筛选行：归属 + 性别 + 搜索，叠加生效；性别计数为当前归属下的数量 -->
      <div class="mb-3 flex flex-wrap items-center gap-1.5">
        <Button
          v-for="opt in ownershipFilters"
          :key="opt.key"
          size="sm"
          :variant="ownership === opt.key ? 'primary' : 'ghost'"
          :aria-pressed="ownership === opt.key"
          @click="ownership = opt.key"
        >
          {{ opt.label }}（{{ opt.count }}）
        </Button>
        <span class="mx-1 hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
        <Button
          v-for="opt in genderFilters"
          :key="opt.key"
          size="sm"
          :variant="genderFilter === opt.key ? 'primary' : 'ghost'"
          :aria-pressed="genderFilter === opt.key"
          @click="genderFilter = opt.key"
        >
          {{ opt.label }}（{{ opt.count }}）
        </Button>
        <div class="min-w-[180px] flex-1 sm:max-w-[280px]">
          <SearchBox v-model="search" clearable placeholder="搜索音色名称或 key…" aria-label="搜索音色" />
        </div>
      </div>

      <SkeletonRows v-if="loading && !voices.length" :count="4" />
      <Empty
        v-else-if="ownership === 'mine' && !mineCount"
        mark="声"
        title="还没有我的专属音色"
        description="新增一个本机 say 可用的音色名，就能在成片口播里用自己的音色；只对当前工作台可见。"
      >
        <Button size="sm" variant="primary" @click="startCreate">新增我的音色</Button>
      </Empty>
      <Empty
        v-else-if="!shownVoices.length"
        mark="声"
        title="没有符合条件的音色"
        description="换个关键词，或清除筛选查看全部；未标注性别的音色只在性别「全部」中出现。"
      >
        <Button size="sm" variant="outline" @click="clearFilters">清除筛选</Button>
      </Empty>
      <div v-else class="grid gap-2">
        <article
          v-for="v in shownVoices"
          :key="v.id"
          class="grid gap-2 rounded-[12px] border border-border p-3"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="grid min-w-0 flex-1 gap-0.5">
              <div class="flex flex-wrap items-center gap-1.5">
                <strong class="text-[13.5px] font-semibold">{{ v.label }}</strong>
                <Badge tone="outline">{{ v.workspace_id ? '我的专属' : '平台' }}</Badge>
                <Badge v-if="normalizeVoiceGender(v.gender)" tone="muted">{{ GENDER_LABEL[normalizeVoiceGender(v.gender)] }}</Badge>
                <Badge v-else tone="muted">未标注</Badge>
                <Badge :tone="v.enabled ? 'success' : 'muted'">{{ v.enabled ? '已启用' : '已停用' }}</Badge>
                <Badge v-if="v.key === defaultVoice.key" tone="success">默认</Badge>
              </div>
              <p class="line-clamp-2 text-[12px] text-muted-foreground">{{ v.description || '暂无说明' }}</p>
              <p class="truncate font-mono text-[11px] text-muted-foreground">{{ v.key }} · {{ v.locale || 'zh_CN' }} · {{ v.engine || 'say' }}</p>
            </div>
            <div class="flex shrink-0 flex-wrap items-center justify-end gap-1">
              <Button size="sm" variant="ghost" :disabled="previewLoadingId === v.id" @click="togglePreview(v)">
                {{ previewLoadingId === v.id ? '合成中…' : previewId === v.id ? '■ 停止' : '▶ 试听' }}
              </Button>
              <Button
                v-if="v.enabled && v.key !== defaultVoice.key"
                size="sm"
                variant="ghost"
                :disabled="busy === v.id"
                @click="setAsDefault(v)"
              >设为默认</Button>
              <template v-if="v.workspace_id">
                <Button size="sm" variant="ghost" :disabled="busy === v.id" @click="startEdit(v)">编辑</Button>
                <Button size="sm" variant="ghost" :disabled="busy === v.id" @click="toggleEnabled(v)">
                  {{ v.enabled ? '停用' : '启用' }}
                </Button>
                <Button size="sm" variant="destructive" :disabled="busy === v.id" @click="removeVoice(v)">删除</Button>
              </template>
            </div>
          </div>
        </article>
      </div>
    </Panel>

    <!-- 新增 / 编辑我的专属：右侧抽屉 -->
    <SideDrawer
      v-model="formOpen"
      size="md"
      :loading="saving"
      :title="editing ? '编辑我的专属音色' : '新增我的专属音色'"
      :description="editing ? `正在修改：${editing.label}（只对当前工作台可见）` : '音色名必须和 say -v 输出逐字符一致；只对当前工作台可见。'"
    >
      <div class="grid gap-4">
        <Label label="音色名（key，传给 say -v）">
          <Input v-model="form.key" placeholder="Tingting 或 Eddy (中文（中国大陆）)" />
          <p class="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
            填 <code class="font-mono">say -v '?'</code> 里的完整音色名。带语言限定的要写全，如
            <code class="font-mono">Eddy (中文（中国大陆）)</code> —— 只写 <code class="font-mono">Eddy</code> 会落到德语，
            只合成出 0.016 秒空音频。
          </p>
        </Label>

        <div class="grid gap-4 sm:grid-cols-2">
          <Label label="展示名（label）">
            <Input v-model="form.label" placeholder="婷婷（女声）" />
          </Label>
          <Label label="性别">
            <Select v-model="form.gender">
              <option value="">未标注</option>
              <option value="female">女声</option>
              <option value="male">男声</option>
            </Select>
          </Label>
          <Label label="语言（locale）">
            <Input v-model="form.locale" placeholder="zh_CN" />
          </Label>
          <Label label="排序（小的在前）">
            <Input v-model="form.sort_order" type="number" placeholder="100" />
          </Label>
        </div>

        <Label label="说明">
          <Input v-model="form.description" placeholder="音色偏沉稳 / 适合讲述…" />
        </Label>
      </div>

      <template #footer>
        <Button variant="ghost" @click="closeForm">取消</Button>
        <Button variant="primary" :disabled="saving || !form.key.trim() || !form.label.trim()" @click="submit">
          {{ saving ? '保存中…' : editing ? '保存修改' : '新增' }}
        </Button>
      </template>
    </SideDrawer>
  </div>
</template>

<script setup lang="ts">
import {
  GENDER_LABEL,
  normalizeVoiceGender,
  useTtsVoices,
  type TtsVoice,
  type VoiceGenderFilter,
} from '~/composables/useTtsVoices';

useHead({ title: `音色管理 · ${useAppConfig().brand.name}` });

const workspace = useWorkspace();
const tts = useTtsVoices();
const { voices, defaultVoice, loading, error } = tts;

const reload = () => tts.load(workspace.value?.id ?? '');
onMounted(reload);

const enabledVoices = computed(() => voices.value.filter((v) => v.enabled));

/**
 * 归属口径（严格）：我的专属 = 本工作台私有行（workspace_id 非空）；
 * 平台 = 全局行（workspace_id 为空，含内置与网关同步供给）。
 */
const mineCount = computed(() => voices.value.filter((v) => !!v.workspace_id).length);
const platformCount = computed(() => voices.value.length - mineCount.value);

const ownership = ref<'all' | 'platform' | 'mine'>('all');
const genderFilter = ref<VoiceGenderFilter>('all');
const search = ref('');

const ownershipVoices = computed(() =>
  ownership.value === 'mine'
    ? voices.value.filter((v) => !!v.workspace_id)
    : ownership.value === 'platform'
      ? voices.value.filter((v) => !v.workspace_id)
      : voices.value,
);
const ownershipFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: voices.value.length },
  { key: 'platform' as const, label: '平台', count: platformCount.value },
  { key: 'mine' as const, label: '我的专属', count: mineCount.value },
]);
/** 性别计数按当前归属口径，未标注只在「全部」出现 */
const genderFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: ownershipVoices.value.length },
  { key: 'male' as const, label: '男声', count: ownershipVoices.value.filter((v) => normalizeVoiceGender(v.gender) === 'male').length },
  { key: 'female' as const, label: '女声', count: ownershipVoices.value.filter((v) => normalizeVoiceGender(v.gender) === 'female').length },
]);
const shownVoices = computed(() => {
  const q = search.value.trim().toLowerCase();
  return ownershipVoices.value.filter((v) => {
    if (genderFilter.value !== 'all' && normalizeVoiceGender(v.gender) !== genderFilter.value) return false;
    if (q && !`${v.label} ${v.key} ${v.description} ${v.workspace_id ? '我的专属' : '平台'}`.toLowerCase().includes(q)) return false;
    return true;
  });
});
const clearFilters = () => {
  ownership.value = 'all';
  genderFilter.value = 'all';
  search.value = '';
};

/* ---------------- 默认音色 ---------------- */
const DEFAULT_SOURCE_LABEL = { workspace: '工作台默认', global: '平台默认', builtin: '内置兜底' } as const;
const defaultPick = ref('');
const defaultSaving = ref(false);
const busy = ref('');
watch(defaultVoice, (d) => {
  defaultPick.value = d.source === 'workspace' ? d.key : '';
}, { immediate: true });

const applyDefault = async () => {
  defaultSaving.value = true;
  try {
    await tts.setDefault(workspace.value?.id ?? '', defaultPick.value);
    notify(defaultPick.value ? '默认音色已更新' : '已改为跟随平台默认');
  } catch (e: any) {
    notify(e?.message ?? '保存失败');
  } finally {
    defaultSaving.value = false;
  }
};
const setAsDefault = async (v: TtsVoice) => {
  busy.value = v.id;
  try {
    await tts.setDefault(workspace.value?.id ?? '', v.key);
    notify(`已设「${v.label}」为默认音色`);
  } catch (e: any) {
    notify(e?.message ?? '保存失败');
  } finally {
    busy.value = '';
  }
};

/* ---------------- 试听：后端按 key 本机 say 合成 wav，不降级、不扣积分 ---------------- */
const previewId = ref('');
const previewLoadingId = ref('');
let previewAudio: HTMLAudioElement | null = null;
let previewUrl = '';
const stopPreview = () => {
  if (previewAudio) { previewAudio.pause(); previewAudio = null; }
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = ''; }
  previewId.value = '';
};
const togglePreview = async (v: TtsVoice) => {
  if (previewId.value === v.id) { stopPreview(); return; }
  stopPreview();
  previewLoadingId.value = v.id;
  try {
    const res = await fetch(`/api/tts-voices/${encodeURIComponent(v.id)}/preview`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace_id: workspace.value?.id ?? '' }),
    });
    if (!res.ok) {
      const data: any = await res.json().catch(() => null);
      throw new Error(data?.message || `试听失败（${res.status}）`);
    }
    const blob = await res.blob();
    previewUrl = URL.createObjectURL(blob);
    previewAudio = new Audio(previewUrl);
    previewId.value = v.id;
    previewAudio.onended = stopPreview;
    previewAudio.onerror = () => {
      notify('试听失败：音频播放失败，请重试');
      stopPreview();
    };
    await previewAudio.play();
  } catch (e: any) {
    notify(e?.message ?? '试听失败，请稍后重试');
    stopPreview();
  } finally {
    previewLoadingId.value = '';
  }
};
onBeforeUnmount(stopPreview);

/* ---------------- 新增 / 编辑 ---------------- */
const blank = () => ({
  key: '',
  label: '',
  gender: '',
  locale: 'zh_CN',
  sort_order: '100',
  description: '',
});
const form = reactive(blank());
const editing = ref<TtsVoice | null>(null);
const formOpen = ref(false);
const saving = ref(false);

const startCreate = () => {
  Object.assign(form, blank());
  editing.value = null;
  formOpen.value = true;
};
const startEdit = (v: TtsVoice) => {
  Object.assign(form, {
    key: v.key,
    label: v.label,
    gender: normalizeVoiceGender(v.gender),
    locale: v.locale,
    sort_order: String(v.sort_order),
    description: v.description,
  });
  editing.value = v;
  formOpen.value = true;
};
const closeForm = () => { formOpen.value = false; };

const submit = async () => {
  const key = form.key.trim();
  if (!key) { notify('音色名不能为空'); return; }
  saving.value = true;
  try {
    const body = {
      key,
      label: form.label.trim(),
      gender: form.gender,
      locale: form.locale.trim() || 'zh_CN',
      sort_order: Number(form.sort_order) || 100,
      description: form.description.trim(),
    };
    if (editing.value) {
      await tts.update(editing.value.id, body);
      notify('我的专属音色已更新');
    } else {
      await tts.create({ ...body, workspace_id: workspace.value?.id ?? '' });
      notify('我的专属音色已新增');
    }
    formOpen.value = false;
    ownership.value = 'mine';
    genderFilter.value = 'all';
    search.value = '';
  } catch (e: any) {
    notify(e?.message ?? '保存失败');
  } finally {
    saving.value = false;
  }
};

/* ---------------- 启停 / 删除 ---------------- */
const toggleEnabled = async (v: TtsVoice) => {
  busy.value = v.id;
  try {
    await tts.update(v.id, { enabled: !v.enabled });
    notify(v.enabled ? '已停用' : '已启用');
  } catch (e: any) {
    notify(e?.message ?? '操作失败');
  } finally {
    busy.value = '';
  }
};

const removeVoice = async (v: TtsVoice) => {
  busy.value = v.id;
  try {
    await tts.remove(v.id);
    if (editing.value?.id === v.id) { formOpen.value = false; editing.value = null; }
    if (previewId.value === v.id) stopPreview();
    notify('已删除');
  } catch (e: any) {
    notify(e?.message ?? '删除失败');
  } finally {
    busy.value = '';
  }
};
</script>
