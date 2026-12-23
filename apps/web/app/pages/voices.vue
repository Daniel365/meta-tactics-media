<template>
  <div class="page-stack">
    <PageHeader
      eyebrow="TTS"
      title="音色管理"
      description="成片口播音色。目前只走本机 macOS say 引擎，一条记录 = 一个 say -v 可用的音色名。"
    >
      <template #actions>
        <Button variant="ghost" :disabled="loading" @click="reload">
          {{ loading ? '刷新中…' : '刷新' }}
        </Button>
        <Button variant="primary" @click="startCreate">新增音色</Button>
      </template>
    </PageHeader>

    <div v-if="error" class="rounded-[10px] border border-destructive/30 bg-destructive/8 px-3 py-2 text-[12px] text-destructive">
      {{ error }}
    </div>

    <!-- 默认音色：解析链 工作台默认 → 全局 → 内置兜底 -->
    <Panel title="默认音色" description="成片页与智能体没显式指定音色时用它。工作台默认留空则回落到全局。">
      <div class="grid gap-3 sm:grid-cols-2">
        <Label label="当前生效">
          <div class="flex flex-wrap items-center gap-1.5">
            <strong class="text-[13px] font-semibold">{{ defaultVoice.label }}</strong>
            <Badge tone="outline">{{ VOICE_DEFAULT_SOURCE_LABEL[defaultVoice.source] }}</Badge>
            <code class="font-mono text-[11px] text-muted-foreground">{{ defaultVoice.key }}</code>
          </div>
        </Label>
        <Label label="设为本工作台默认">
          <div class="flex items-center gap-1.5">
            <Select v-model="defaultPick">
              <option value="">跟随全局</option>
              <option v-for="v in enabledVoices" :key="v.key" :value="v.key">{{ v.label }}</option>
            </Select>
            <Button variant="primary" :disabled="defaultSaving || defaultPick === defaultVoice.key" @click="applyDefault">
              {{ defaultSaving ? '保存中…' : '保存' }}
            </Button>
          </div>
        </Label>
      </div>
      <p class="mt-2 text-[11px] leading-relaxed text-muted-foreground">
        解析链：本工作台默认 → 全局默认（Tingting）→ 内置兜底。被停用的音色不会被选中。
      </p>
    </Panel>

    <!-- 新增 / 编辑：一律走右侧抽屉（见 docs/UI_FORM_CONVENTION.md） -->
    <SideDrawer
      v-model="formOpen"
      size="md"
      :loading="saving"
      :title="editing ? '编辑音色' : '新增音色'"
      :description="editing ? `正在修改：${editing.label}` : '音色名必须和 say -v 输出逐字符一致。'"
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

    <!-- 列表 -->
    <Panel
      title="音色列表"
      :description="`共 ${voices.length} 个（全局 ${globalCount} · 本工作台 ${localCount}）${genderFilter !== 'all' ? ` · 当前筛选 ${filteredVoices.length} 个` : ''}`"
    >
      <!-- 性别筛选：全部 / 男声 / 女声，未标注只在「全部」出现（与管理端音色中心一致） -->
      <div class="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="音色性别筛选">
        <Button
          v-for="opt in VOICE_GENDER_FILTER_OPTIONS"
          :key="opt.key"
          size="sm"
          :variant="genderFilter === opt.key ? 'primary' : 'ghost'"
          :aria-pressed="genderFilter === opt.key"
          @click="genderFilter = opt.key"
        >
          {{ opt.label }}（{{ genderCounts[opt.key] }}）
        </Button>
        <small class="text-[11px] text-muted-foreground">未标注性别的音色只在「全部」中显示</small>
      </div>
      <SkeletonRows v-if="loading && !voices.length" :count="4" />
      <Empty v-else-if="!voices.length" mark="声" title="还没有音色" description="点右上角「新增音色」，或刷新让内置音色重新灌入。" />
      <Empty
        v-else-if="!filteredVoices.length"
        mark="声"
        :title="genderFilter === 'male' ? '暂无男声音色' : '暂无女声音色'"
        :description="`当前没有标注为${genderFilter === 'male' ? '男声' : '女声'}的音色；未标注性别的音色不会算进来，可在「全部」中查看，或新增音色时选择性别。`"
      >
        <Button size="sm" variant="outline" @click="genderFilter = 'all'">查看全部音色</Button>
      </Empty>
      <div v-else class="grid gap-2">
        <article
          v-for="v in filteredVoices"
          :key="v.id"
          class="grid gap-2 rounded-[12px] border border-border p-3"
        >
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="grid min-w-0 gap-0.5">
              <div class="flex flex-wrap items-center gap-1.5">
                <strong class="text-[13.5px] font-semibold">{{ v.label }}</strong>
                <Badge v-if="normalizeVoiceGender(v.gender)" tone="muted">{{ GENDER_LABEL[normalizeVoiceGender(v.gender)] }}</Badge>
                <Badge v-else tone="muted">未标注</Badge>
                <Badge v-if="v.workspace_id" tone="outline">本工作台</Badge>
                <Badge v-else tone="outline">全局</Badge>
                <Badge v-if="v.key === defaultVoice.key" tone="success">默认</Badge>
                <Badge v-if="v.source === 'builtin-seed'" tone="muted">内置</Badge>
              </div>
              <code class="truncate font-mono text-[11.5px] text-muted-foreground">{{ v.key }}</code>
              <small v-if="v.description" class="text-[11px] text-muted-foreground">{{ v.description }}</small>
            </div>
            <div v-if="v.workspace_id" class="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                :variant="v.enabled ? 'ghost' : 'outline'"
                :disabled="busy === v.id"
                @click="toggleEnabled(v)"
              >
                {{ v.enabled ? '已启用' : '已停用' }}
              </Button>
              <Button size="sm" variant="ghost" :disabled="busy === v.id" @click="startEdit(v)">编辑</Button>
              <Button size="sm" variant="destructive" :disabled="busy === v.id" @click="removeVoice(v)">删除</Button>
            </div>
            <Badge v-else tone="muted">平台音色 · 只读</Badge>
          </div>
          <small v-if="v.enabled && v.key === defaultVoice.key" class="text-[11px] text-muted-foreground">
            新建成片任务会默认用这个音色。
          </small>
        </article>
      </div>
    </Panel>
  </div>
</template>

<script setup lang="ts">
import {
  GENDER_LABEL,
  VOICE_DEFAULT_SOURCE_LABEL,
  VOICE_GENDER_FILTER_OPTIONS,
  matchesVoiceGenderFilter,
  normalizeVoiceGender,
  useTtsVoices,
  type TtsVoice,
  type VoiceGenderFilter,
} from '~/composables/useTtsVoices';

useHead({ title: `音色管理 · ${useAppConfig().brand.name}` });

const workspace = useWorkspace();
// notify 来自 composables/useSession（Nuxt 自动导入），不用再包一层
const tts = useTtsVoices();
const { voices, defaultVoice, loading, error } = tts;

const reload = () => tts.load(workspace.value?.id ?? '');
onMounted(reload);

const enabledVoices = computed(() => voices.value.filter((v) => v.enabled));
const globalCount = computed(() => voices.value.filter((v) => !v.workspace_id).length);
const localCount = computed(() => voices.value.filter((v) => !!v.workspace_id).length);

/* ---------------- 性别筛选 ---------------- */
const genderFilter = ref<VoiceGenderFilter>('all');
const genderCounts = computed<Record<VoiceGenderFilter, number>>(() => ({
  all: voices.value.length,
  male: voices.value.filter((v) => normalizeVoiceGender(v.gender) === 'male').length,
  female: voices.value.filter((v) => normalizeVoiceGender(v.gender) === 'female').length,
}));
const filteredVoices = computed(() =>
  voices.value.filter((v) => matchesVoiceGenderFilter(v.gender, genderFilter.value)),
);

/* ---------------- 默认音色 ---------------- */
const defaultPick = ref('');
const defaultSaving = ref(false);
watch(defaultVoice, (d) => {
  // 只有解析来源是本工作台时下拉才显示具体 key；否则显示「跟随全局」
  defaultPick.value = d.source === 'workspace' ? d.key : '';
}, { immediate: true });

const applyDefault = async () => {
  defaultSaving.value = true;
  try {
    await tts.setDefault(workspace.value?.id ?? '', defaultPick.value);
    notify(defaultPick.value ? '默认音色已更新' : '已改为跟随全局默认');
  } catch (e: any) {
    notify(e?.message ?? '保存失败');
  } finally {
    defaultSaving.value = false;
  }
};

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
const busy = ref('');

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
/** 只关抽屉，不清表单——保存失败重开时还能接着改 */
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
      notify('音色已更新');
    } else {
      await tts.create({ ...body, workspace_id: workspace.value?.id ?? '' });
      notify('音色已新增');
    }
    // 成功才关抽屉；失败保持打开，别把用户输入丢掉
    formOpen.value = false;
  } catch (e: any) {
    // 后端 409 是 key 冲突 / 被任务引用，原样透出才有信息量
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
    // 删掉的是抽屉里正在编辑的那条 → 关抽屉，别让它继续指向已删除的记录
    if (editing.value?.id === v.id) { formOpen.value = false; editing.value = null; }
    notify('已删除');
  } catch (e: any) {
    notify(e?.message ?? '删除失败');
  } finally {
    busy.value = '';
  }
};
</script>
