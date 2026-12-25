<template>
  <div class="page-stack">
    <PageHeader
      title="数字人"
      description="平台数字人由网关供给、只读可用；我的专属只属于当前工作台，上传形象图并确认授权后即可在「成片」里选用。"
    >
      <template #actions>
        <Button variant="ghost" :disabled="loading" @click="reload">
          {{ loading ? '刷新中…' : '刷新' }}
        </Button>
        <Button variant="primary" @click="startCreate">新增我的数字人</Button>
      </template>
    </PageHeader>

    <div v-if="error" class="rounded-[10px] border border-destructive/30 bg-destructive/8 px-3 py-2 text-[12px] text-destructive">
      {{ error }}
    </div>

    <Panel title="数字人列表" :description="`平台 ${platformCount} 个 · 我的专属 ${mineCount} 个`">
      <!-- 默认形象：Panel 内紧凑条，解析链 工作台默认 → 平台默认 → 无 -->
      <div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-border bg-secondary/40 px-3 py-2">
        <span class="text-[12.5px] font-medium text-muted-foreground">默认形象</span>
        <span class="flex items-center gap-1.5">
          <strong class="text-[13px] font-semibold">{{ defaultAvatar.name || '未设置' }}</strong>
          <Badge tone="outline">{{ DEFAULT_SOURCE_LABEL[defaultAvatar.source] }}</Badge>
        </span>
        <span class="flex min-w-0 flex-1 items-center gap-1.5 sm:justify-end">
          <div class="w-[220px] max-w-full"><Select v-model="defaultPick">
            <option value="">跟随平台默认</option>
            <option v-for="v in usableAvatars" :key="v.id" :value="v.id">{{ v.name }}{{ v.workspace_id ? '（我的专属）' : '（平台）' }}</option>
          </Select></div>
          <Button size="sm" variant="primary" :disabled="defaultSaving || defaultPick === (defaultAvatar.source === 'workspace' ? defaultAvatar.id : '')" @click="applyDefault">
            {{ defaultSaving ? '保存中…' : '设为默认' }}
          </Button>
        </span>
        <span class="w-full text-[11px] text-muted-foreground">成片没指定形象时用默认形象；被停用或未授权的形象不会被选中。</span>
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
          <SearchBox v-model="search" clearable placeholder="搜索名称或说明…" aria-label="搜索数字人" />
        </div>
      </div>

      <SkeletonCards v-if="loading && !allRows.length" :count="4" cols-class="grid-cols-2 md:grid-cols-3" />
      <Empty
        v-else-if="ownership === 'mine' && !mineCount"
        mark="人"
        title="还没有我的专属数字人"
        description="上传一张本人或已授权的形象图、绑定音色并确认授权，就能在成片里用自己的形象出片。"
      >
        <Button size="sm" variant="primary" @click="startCreate">新增我的数字人</Button>
      </Empty>
      <Empty
        v-else-if="!shownRows.length"
        mark="人"
        title="没有符合条件的数字人"
        description="换个关键词，或清除筛选查看全部；未标注性别的形象只在性别「全部」中出现。"
      >
        <Button size="sm" variant="outline" @click="clearFilters">清除筛选</Button>
      </Empty>
      <div v-else class="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-4" data-avatar-list>
        <article
          v-for="row in shownRows"
          :key="row.key"
          class="grid content-start gap-2 overflow-hidden rounded-[12px] border border-border"
          :class="row.kind === 'platform' && !row.p.available && 'opacity-75'"
        >
          <div class="relative aspect-[3/4] bg-secondary">
            <img
              v-if="rowImg(row)"
              :src="rowImg(row)"
              :alt="rowName(row)"
              loading="lazy"
              class="h-full w-full object-cover"
              @error="onRowImgError(row)"
            />
            <span v-else class="grid h-full w-full place-items-center bg-gradient-to-br from-secondary to-background">
              <span class="grid place-items-center gap-1.5 text-center">
                <span class="grid h-12 w-12 place-items-center rounded-full bg-background/70 text-[18px] font-semibold text-muted-foreground">{{ rowName(row).slice(0, 1) }}</span>
                <span class="text-[11px] text-muted-foreground">无形象图</span>
              </span>
            </span>
            <span class="absolute left-1.5 top-1.5 flex flex-wrap gap-1">
              <span class="rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">{{ rowMine(row) ? '我的专属' : '平台' }}</span>
              <span v-if="row.kind === 'platform' && row.p.basic" class="rounded bg-primary/85 px-1.5 py-0.5 text-[10px] font-medium text-white">基础库</span>
              <span v-if="row.kind === 'avatar' && row.a.id === defaultAvatar.id" class="rounded bg-primary/85 px-1.5 py-0.5 text-[10px] font-medium text-white">默认</span>
            </span>
            <span
              v-if="row.kind === 'platform'"
              class="absolute right-1.5 top-1.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-white"
              :class="row.p.available ? 'bg-emerald-500/90' : 'bg-amber-600/90'"
            >{{ row.p.available ? '可用' : '维护中' }}</span>
            <span
              v-else
              class="absolute right-1.5 top-1.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-white"
              :class="row.a.consent ? 'bg-emerald-500/90' : 'bg-amber-600/90'"
            >{{ row.a.consent ? '已授权' : '未授权' }}</span>
          </div>

          <div class="grid gap-1.5 p-2.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <strong class="truncate text-[13.5px] font-semibold">{{ rowName(row) }}</strong>
              <Badge tone="outline">{{ rowMine(row) ? '我的专属' : '平台' }}</Badge>
              <Badge v-if="rowGender(row)" tone="muted">{{ rowGender(row) === 'female' ? '女' : '男' }}</Badge>
              <Badge v-if="row.kind === 'avatar' && !row.a.enabled" tone="danger">已停用</Badge>
            </div>
            <p class="line-clamp-2 min-h-[16px] text-[12px] text-muted-foreground">{{ rowDesc(row) || '暂无说明' }}</p>
            <p class="truncate font-mono text-[11px] text-muted-foreground">{{ rowMeta(row) }}</p>
            <small v-if="row.kind === 'platform' && !row.p.available" class="text-[11px] leading-snug text-amber-600">维护中，暂不可出片（驱动待接入）</small>
            <small v-else-if="row.kind === 'avatar' && !row.a.driver_available" class="text-[11px] leading-snug text-amber-600">维护中，暂不可出片（驱动由平台维护）</small>

            <div class="flex flex-wrap items-center gap-1 pt-0.5">
              <Button size="sm" variant="ghost" @click="openTrial(row)">试看</Button>
              <Button
                v-if="row.kind === 'avatar' && row.a.enabled && row.a.consent && row.a.id !== defaultAvatar.id"
                size="sm"
                variant="ghost"
                :disabled="busy === row.a.id"
                @click="setAsDefault(row.a)"
              >设为默认</Button>
              <template v-if="row.kind === 'avatar' && row.a.workspace_id">
                <Button size="sm" variant="ghost" :disabled="busy === row.a.id" @click="startEdit(row.a)">编辑</Button>
                <Button size="sm" variant="ghost" :disabled="busy === row.a.id" @click="toggleEnabled(row.a)">
                  {{ row.a.enabled ? '停用' : '启用' }}
                </Button>
                <Button size="sm" variant="destructive" :disabled="busy === row.a.id" @click="removeAvatar(row.a)">删除</Button>
              </template>
            </div>
          </div>
        </article>
      </div>
    </Panel>

    <!-- 试看：样片视频优先；没有则形象图 + 浏览器样例语音，明示非真口型 -->
    <Dialog
      v-model="trialOpen"
      class="sm:max-w-lg"
      :title="trial ? `${trial.name} · 试看` : '试看'"
      :description="trial ? `${trial.mine ? '我的专属' : '平台'} · ${trial.video ? '样片试看' : '形象合成 / 非真口型'}` : undefined"
    >
      <div v-if="trial" class="flex flex-col gap-3 sm:flex-row">
        <div class="relative aspect-[3/4] w-36 shrink-0 overflow-hidden rounded-[10px] bg-secondary">
          <video v-if="trial.video" :src="trial.video" class="h-full w-full object-cover" controls autoplay playsinline />
          <img v-else-if="trial.img" :src="trial.img" :alt="trial.name" class="h-full w-full object-cover" />
          <span v-else class="grid h-full w-full place-items-center text-[20px] font-semibold text-muted-foreground">{{ trial.name.slice(0, 1) }}</span>
        </div>
        <div class="grid min-w-0 flex-1 content-start gap-2">
          <p class="rounded-[8px] bg-black/70 px-2.5 py-1.5 text-[12.5px] text-white">{{ trialText }}</p>
          <p class="text-[11px] leading-relaxed text-muted-foreground">
            <template v-if="trial.video">样片为平台供给的试看视频，成片以所选音色与口播稿为准。</template>
            <template v-else>暂无样片视频：左侧为形象图，语音为浏览器样例音色，仅供试看节奏；成片配音以所选音色为准，非真口型驱动。</template>
          </p>
          <div class="flex flex-wrap gap-1.5">
            <Button v-if="!trial.video" size="sm" variant="outline" @click="toggleTrialVoice">
              {{ trialSpeaking ? '停止' : '▶ 播放试看' }}
            </Button>
          </div>
        </div>
      </div>
      <template #footer>
        <Button variant="ghost" @click="closeTrial">关闭</Button>
      </template>
    </Dialog>

    <!-- 新增 / 编辑我的专属：右侧抽屉（表单含上传图与授权，保留抽屉形态） -->
    <SideDrawer
      v-model="formOpen"
      size="md"
      :loading="saving"
      :title="editing ? '编辑我的专属数字人' : '新增我的专属数字人'"
      :description="editing ? `正在修改：${editing.name}（只对当前工作台可见）` : '一张正脸形象图 + 绑定音色 + 授权确认，就能出片；只对当前工作台可见。'"
    >
      <div class="grid gap-4">
        <Label label="形象图">
          <div class="grid gap-2">
            <div class="flex flex-wrap items-start gap-3">
              <div class="grid h-24 w-24 shrink-0 place-items-center overflow-hidden rounded-[10px] border border-border bg-secondary">
                <img v-if="formPreview" :src="formPreview" alt="形象预览" class="h-full w-full object-cover" />
                <span v-else class="text-[11px] text-muted-foreground">未选择</span>
              </div>
              <div class="grid min-w-0 gap-1.5">
                <input
                  ref="fileInput"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  class="block w-full max-w-[260px] text-[12px] file:mr-2 file:rounded-md file:border-0 file:bg-secondary file:px-2.5 file:py-1.5 file:text-[12px] file:text-foreground"
                  @change="onPickFile"
                />
                <p class="text-[11px] leading-relaxed text-muted-foreground">
                  单人正脸、清晰无遮挡效果最好。PNG/JPG/WebP，≤5MB。
                  <template v-if="formImageSize">已选 {{ formImageSize }}</template>
                </p>
              </div>
            </div>
          </div>
        </Label>

        <div class="grid gap-4 sm:grid-cols-2">
          <Label label="名字">
            <Input v-model="form.name" placeholder="如：小雨（女主播）" />
          </Label>
          <Label label="性别">
            <Select v-model="form.gender">
              <option value="">未标注</option>
              <option value="female">女</option>
              <option value="male">男</option>
            </Select>
          </Label>
        </div>

        <Label label="绑定音色">
          <Select v-model="form.voice_key">
            <option value="">不绑定（跟随成片页 / 工作台默认）</option>
            <option v-for="v in voiceOptions" :key="v.key" :value="v.key">{{ v.label }}</option>
          </Select>
          <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
            成片时没手选音色就用这个。音色在「资源 › 音色管理」里维护。
          </p>
        </Label>

        <Label label="说明">
          <Input v-model="form.description" placeholder="适合的题材 / 风格" />
        </Label>

        <!-- 授权：硬门槛，后端 consent=0 直接 400 -->
        <div class="rounded-[10px] border border-border p-3">
          <label class="flex cursor-pointer items-start gap-2">
            <input v-model="form.consent" type="checkbox" class="mt-0.5 h-4 w-4 shrink-0" />
            <span class="grid gap-1">
              <strong class="text-[12.5px]">我确认拥有该形象的合法使用权</strong>
              <span class="text-[11px] leading-relaxed text-muted-foreground">
                仅上传本人或已获授权的形象，不使用公众人物、他人肖像或未经授权的素材。
                未勾选授权的数字人不能出片。
              </span>
            </span>
          </label>
          <div v-if="form.consent" class="mt-2">
            <Input v-model="form.consent_note" placeholder="授权备注（可选）：如「本人自拍素材」" />
          </div>
        </div>
      </div>

      <template #footer>
        <Button variant="ghost" @click="closeForm">取消</Button>
        <Button variant="primary" :disabled="saving || !canSubmit" @click="submit">
          {{ saving ? '保存中…' : editing ? '保存修改' : '新增' }}
        </Button>
      </template>
    </SideDrawer>
  </div>
</template>

<script setup lang="ts">
import {
  normalizeGender,
  readImageAsDataUrl,
  useDigitalHumans,
  type DigitalHuman,
  type GenderFilter,
  type PlatformDigitalHuman,
} from '~/composables/useDigitalHumans';

useHead({ title: `数字人 · ${useAppConfig().brand.name}` });

const workspace = useWorkspace();
const dh = useDigitalHumans();
const tts = useTtsVoices();
const { avatars, platformAvatars, defaultAvatar, loading, error } = dh;

/** 形象图是后端相对路径（/digital-humans/...），要补上 /api 前缀才能被 nitro 代理 */
const apiUrl = (p: string) => (p.startsWith('/api') || p.startsWith('http') ? p : `/api${p}`);

/** 图片加载失败（预览图 404 / 形象图文件丢失）时回落到占位，不留破图图标 */
const brokenImgs = reactive(new Set<string>());

/**
 * 归属口径（严格）：我的专属 = 本工作台私有行（workspace_id 非空）；
 * 平台 = 网关供给（platform_items）+ 全局行（workspace_id 为空）。
 */
type Row =
  | { kind: 'platform'; key: string; p: PlatformDigitalHuman }
  | { kind: 'avatar'; key: string; a: DigitalHuman };

const rowMine = (row: Row) => row.kind === 'avatar' && !!row.a.workspace_id;
const rowName = (row: Row) => (row.kind === 'platform' ? row.p.name : row.a.name);
const rowDesc = (row: Row) => (row.kind === 'platform' ? row.p.description : row.a.description);
const rowGender = (row: Row) => normalizeGender(row.kind === 'platform' ? row.p.gender : row.a.gender);
const rowMeta = (row: Row) => {
  const gender = rowGender(row) === 'female' ? '女' : rowGender(row) === 'male' ? '男' : '未标注';
  if (row.kind === 'platform') return `${gender} · 平台供给 · ${row.p.available ? '可用' : '维护中'}`;
  const a = row.a;
  return `${gender} · ${a.voice_key ? voiceLabel(a.voice_key) : '不绑定音色'} · ${a.consent ? '已授权' : '未授权'} · ${a.enabled ? '已启用' : '已停用'}`;
};
const rowImg = (row: Row): string => {
  if (row.kind === 'avatar') {
    return row.a.image_url && !brokenImgs.has(`mine:${row.a.id}`) ? apiUrl(row.a.image_url) : '';
  }
  const p = row.p;
  if (p.image_url && !brokenImgs.has(`platform:${p.id}:local`)) return apiUrl(p.image_url);
  if (p.preview_url && !brokenImgs.has(`platform:${p.id}:preview`)) return p.preview_url;
  return '';
};
const onRowImgError = (row: Row) => {
  if (row.kind === 'avatar') { brokenImgs.add(`mine:${row.a.id}`); return; }
  if (row.p.image_url && !brokenImgs.has(`platform:${row.p.id}:local`)) brokenImgs.add(`platform:${row.p.id}:local`);
  else brokenImgs.add(`platform:${row.p.id}:preview`);
};

/** 全部行：我的专属在前，其后平台（网关供给 + 全局行） */
const allRows = computed<Row[]>(() => [
  ...avatars.value.filter((a) => !!a.workspace_id).map((a) => ({ kind: 'avatar' as const, key: `a:${a.id}`, a })),
  ...platformAvatars.value.map((p) => ({ kind: 'platform' as const, key: `p:${p.id}`, p })),
  ...avatars.value.filter((a) => !a.workspace_id).map((a) => ({ kind: 'avatar' as const, key: `a:${a.id}`, a })),
]);
const mineCount = computed(() => avatars.value.filter((a) => !!a.workspace_id).length);
const platformCount = computed(() => allRows.value.length - mineCount.value);

const ownership = ref<'all' | 'platform' | 'mine'>('all');
const genderFilter = ref<GenderFilter>('all');
const search = ref('');

const ownershipRows = computed(() =>
  ownership.value === 'mine'
    ? allRows.value.filter(rowMine)
    : ownership.value === 'platform'
      ? allRows.value.filter((r) => !rowMine(r))
      : allRows.value,
);
const ownershipFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: allRows.value.length },
  { key: 'platform' as const, label: '平台', count: platformCount.value },
  { key: 'mine' as const, label: '我的专属', count: mineCount.value },
]);
/** 性别计数按当前归属口径，未标注只在「全部」出现 */
const genderFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: ownershipRows.value.length },
  { key: 'male' as const, label: '男', count: ownershipRows.value.filter((r) => rowGender(r) === 'male').length },
  { key: 'female' as const, label: '女', count: ownershipRows.value.filter((r) => rowGender(r) === 'female').length },
]);
const shownRows = computed(() => {
  const q = search.value.trim().toLowerCase();
  return ownershipRows.value.filter((row) => {
    if (genderFilter.value !== 'all' && rowGender(row) !== genderFilter.value) return false;
    if (q && !`${rowName(row)} ${rowDesc(row)} ${rowMine(row) ? '我的专属' : '平台'}`.toLowerCase().includes(q)) return false;
    return true;
  });
});
const clearFilters = () => {
  ownership.value = 'all';
  genderFilter.value = 'all';
  search.value = '';
};

const usableAvatars = computed(() => avatars.value.filter((a) => a.enabled && a.consent));

/** 音色下拉：走音色中心，和成片页同源 */
const voiceOptions = computed(() => tts.selectable.value.map((v) => ({ key: v.key, label: v.label })));
const voiceLabel = tts.voiceLabel;

const reload = () => dh.load(workspace.value?.id ?? '');
onMounted(async () => {
  await Promise.all([dh.load(workspace.value?.id ?? ''), tts.load(workspace.value?.id ?? '')]);
});

/* ---------------- 默认形象 ---------------- */
const DEFAULT_SOURCE_LABEL = { workspace: '工作台默认', global: '平台默认', none: '未设置' } as const;
const defaultPick = ref('');
const defaultSaving = ref(false);
const busy = ref('');
watch(defaultAvatar, (d) => {
  defaultPick.value = d.source === 'workspace' ? d.id : '';
}, { immediate: true });

const applyDefault = async () => {
  defaultSaving.value = true;
  try {
    await dh.setDefault(workspace.value?.id ?? '', defaultPick.value);
    notify(defaultPick.value ? '默认形象已更新' : '已改为跟随平台默认');
  } catch (e: any) {
    notify(e?.message ?? '保存失败');
  } finally {
    defaultSaving.value = false;
  }
};
const setAsDefault = async (a: DigitalHuman) => {
  busy.value = a.id;
  try {
    await dh.setDefault(workspace.value?.id ?? '', a.id);
    notify(`已设「${a.name}」为默认形象`);
  } catch (e: any) {
    notify(e?.message ?? '保存失败');
  } finally {
    busy.value = '';
  }
};

/* ---------------- 试看 ---------------- */
const trial = ref<{ name: string; img: string; video: string; mine: boolean; gender: string } | null>(null);
const trialOpen = computed({
  get: () => !!trial.value,
  set: (v: boolean) => { if (!v) closeTrial(); },
});
const trialSpeaking = ref(false);
const trialText = computed(() => (trial.value ? `你好，我是${trial.value.name}，欢迎使用元弈梦媒。` : ''));
const stopTrialVoice = () => {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  trialSpeaking.value = false;
};
const toggleTrialVoice = () => {
  if (!trial.value) return;
  if (trialSpeaking.value) { stopTrialVoice(); return; }
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(trialText.value);
  utter.lang = 'zh-CN';
  utter.pitch = trial.value.gender === 'male' ? 0.85 : 1.1;
  const voices = window.speechSynthesis.getVoices();
  utter.voice = voices.find((v) => v.lang?.toLowerCase().startsWith('zh')) ?? null;
  utter.onend = () => { trialSpeaking.value = false; };
  utter.onerror = () => { trialSpeaking.value = false; };
  trialSpeaking.value = true;
  window.speechSynthesis.speak(utter);
};
const openTrial = (row: Row) => {
  stopTrialVoice();
  const rawVideo = row.kind === 'platform'
    ? row.p.sample_video_url || row.p.sample_url || row.p.video_url || ''
    : row.a.sample_video_url || '';
  trial.value = {
    name: rowName(row),
    img: rowImg(row),
    video: rawVideo ? apiUrl(rawVideo) : '',
    mine: rowMine(row),
    gender: rowGender(row),
  };
};
const closeTrial = () => {
  stopTrialVoice();
  trial.value = null;
};
onBeforeUnmount(stopTrialVoice);

/* ---------------- 新增 / 编辑 ---------------- */
const blank = () => ({
  name: '',
  gender: '',
  description: '',
  voice_key: '',
  consent: false,
  consent_note: '',
});
const form = reactive(blank());
const formImage = ref('');
const formImageW = ref(0);
const formImageH = ref(0);
const formPreview = ref('');
const editing = ref<DigitalHuman | null>(null);
const formOpen = ref(false);
const saving = ref(false);

const canSubmit = computed(() => {
  if (!form.name.trim()) return false;
  if (!editing.value && !formImage.value) return false;
  if (!form.consent) return false;
  return true;
});

const resetImage = () => {
  formImage.value = '';
  formImageW.value = 0;
  formImageH.value = 0;
  const el = fileInput.value;
  if (el) el.value = '';
};

const startCreate = () => {
  Object.assign(form, blank());
  editing.value = null;
  resetImage();
  formPreview.value = '';
  formOpen.value = true;
};

const startEdit = (a: DigitalHuman) => {
  Object.assign(form, {
    name: a.name,
    gender: a.gender,
    description: a.description,
    voice_key: a.voice_key,
    consent: a.consent,
    consent_note: a.consent_note,
  });
  editing.value = a;
  resetImage();
  formPreview.value = a.image_url ? apiUrl(a.image_url) : '';
  formOpen.value = true;
};

const closeForm = () => { formOpen.value = false; };

const fileInput = ref<HTMLInputElement | null>(null);
const formImageSize = ref('');

const onPickFile = async (ev: Event) => {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const { dataUrl, width, height } = await readImageAsDataUrl(file);
    formImage.value = dataUrl;
    formImageW.value = width;
    formImageH.value = height;
    formPreview.value = dataUrl;
    formImageSize.value = `${width}×${height} · ${(file.size / 1024).toFixed(0)}KB`;
  } catch (e: any) {
    resetImage();
    notify(e?.message ?? '图片读取失败');
  }
};

const submit = async () => {
  const name = form.name.trim();
  if (!name) { notify('名字不能为空'); return; }
  saving.value = true;
  try {
    const body: Record<string, any> = {
      name,
      gender: form.gender,
      description: form.description.trim(),
      voice_key: form.voice_key,
      consent: form.consent,
      consent_note: form.consent_note.trim(),
    };
    if (formImage.value) {
      body.image_base64 = formImage.value;
      body.image_w = formImageW.value;
      body.image_h = formImageH.value;
    }
    if (editing.value) {
      await dh.update(editing.value.id, body);
      notify('我的专属数字人已更新');
    } else {
      await dh.create({ ...body, workspace_id: workspace.value?.id ?? '' });
      notify('我的专属数字人已新增');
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
const toggleEnabled = async (a: DigitalHuman) => {
  busy.value = a.id;
  try {
    await dh.update(a.id, { enabled: !a.enabled });
    notify(a.enabled ? '已停用' : '已启用');
  } catch (e: any) {
    notify(e?.message ?? '操作失败');
  } finally {
    busy.value = '';
  }
};

const removeAvatar = async (a: DigitalHuman) => {
  busy.value = a.id;
  try {
    await dh.remove(a.id);
    if (editing.value?.id === a.id) { formOpen.value = false; editing.value = null; }
    notify('已删除');
  } catch (e: any) {
    notify(e?.message ?? '删除失败');
  } finally {
    busy.value = '';
  }
};
</script>
