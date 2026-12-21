<template>
  <Dialog v-model="open" title="导入技能" description="选择本地 SKILL.md / .md 文件，先预览再决定是否导入。装完默认停用。" class="sm:max-w-3xl">
      <!-- ① 选文件 -->
      <div v-if="step === 'pick'">
        <div
          :class="
            cn(
              'flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-8 text-center transition-colors',
              dragging ? 'border-accent bg-accent/5' : 'border-border',
            )
          "
          @dragover.prevent="dragging = true"
          @dragleave.prevent="dragging = false"
          @drop.prevent="onDrop"
        >
          <UploadCloud class="h-7 w-7 text-muted-foreground" />
          <p class="text-[13px] font-medium">拖入 SKILL.md / .md 文件，或</p>
          <Button size="sm" variant="primary" @click="pickFiles">选择文件</Button>
          <p class="text-[11.5px] text-muted-foreground">可多选，最多 20 个 · 单个 ≤ 512 KB · UTF-8 编码</p>
          <input ref="fileInput" type="file" accept=".md,.markdown" multiple class="hidden" @change="onFiles" />
        </div>

        <div v-if="picked.length" class="mt-3 rounded-md border border-border bg-secondary/30 p-2.5">
          <p class="mb-1.5 text-[12px] text-muted-foreground">已选 {{ picked.length }} 个文件</p>
          <div class="flex flex-wrap gap-1.5">
            <span v-for="(f, i) in picked" :key="i" class="inline-flex items-center gap-1 rounded bg-background px-2 py-1 font-mono text-[11px]">
              {{ f.name }}
              <button type="button" class="text-muted-foreground hover:text-destructive" :aria-label="`移除 ${f.name}`" @click="picked.splice(i, 1)">×</button>
            </span>
          </div>
        </div>
        <p v-if="precheckError" class="mt-2 text-[12px] text-destructive">{{ precheckError }}</p>
      </div>

      <!-- ② 解析中 -->
      <div v-else-if="step === 'parsing'" class="grid place-items-center gap-3 py-12">
        <Loader2 class="h-7 w-7 animate-spin text-accent" />
        <p class="text-[13px] text-muted-foreground">正在解析 {{ picked.length }} 个文件…</p>
      </div>

      <!-- ③ 预览 -->
      <div v-else-if="step === 'preview'">
        <div class="mb-2.5 flex items-center justify-between gap-2 rounded-md border border-border bg-secondary/30 px-3 py-2">
          <span class="text-[12px] text-muted-foreground">解析出 {{ candidates.length }} 项 · 确认后才会写入</span>
          <label class="flex items-center gap-1.5 text-[12px]">
            <input v-model="enableAll" type="checkbox" class="h-3.5 w-3.5 accent-primary" />
            导入后立即启用
          </label>
        </div>

        <div class="max-h-[48vh] space-y-2 overflow-y-auto pr-1">
          <div
            v-for="c in candidates"
            :key="c.candidateId"
            :class="cn('rounded-md border px-3 py-2.5', c.status === 'invalid' ? 'border-destructive/40 bg-destructive/5' : 'border-border')"
          >
            <div class="flex items-start gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <strong class="truncate text-[13px]">{{ c.parsed?.name ?? c.fileName }}</strong>
                  <Badge v-if="c.status === 'invalid'" tone="danger">无法导入</Badge>
                  <Badge v-else-if="c.status === 'conflict'" tone="outline">重名</Badge>
                  <Badge v-else tone="success">可导入</Badge>
                </div>
                <p class="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                  {{ c.fileName }} · {{ c.sizeBytes }} B · sha256:{{ c.sha256.slice(0, 8) || '—' }}
                </p>
                <p v-if="c.reason" class="mt-1 text-[12px] text-destructive">{{ c.reason }}</p>
                <p v-else class="mt-1 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">
                  {{ c.parsed?.description || '（未填写描述）' }}
                </p>
              </div>
            </div>

            <template v-if="c.status !== 'invalid'">
              <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                <label class="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                  名称来源
                  <span class="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">{{ NAME_FROM[c.parsed?.nameFrom ?? 'filename'] }}</span>
                </label>
                <label v-if="c.conflictWith" class="flex items-center gap-1.5 text-[11.5px]">
                  <span class="text-muted-foreground">已存在「{{ c.conflictWith.name }}」</span>
                  <select v-model="choices[c.candidateId].action" class="h-7 rounded border border-border bg-background px-1.5 text-[11.5px]">
                    <option v-if="c.conflictWith.sameContent" value="skip">跳过（内容相同）</option>
                    <option v-if="c.conflictWith.source === 'local'" value="overwrite">覆盖</option>
                    <option value="copy">存为副本</option>
                  </select>
                </label>
              </div>
              <div class="mt-2 flex flex-wrap items-center gap-1.5">
                <span class="text-[11.5px] text-muted-foreground">建议挂载</span>
                <button
                  v-for="s in STAGE_SURFACES"
                  :key="s"
                  type="button"
                  :class="
                    cn(
                      'rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                      choices[c.candidateId].mounts.includes(s)
                        ? 'border-accent bg-accent/10 text-foreground'
                        : 'border-border text-muted-foreground hover:border-accent/40',
                    )
                  "
                  @click="toggleMount(c, s)"
                >
                  {{ SURFACE_LABEL[s] }}
                </button>
              </div>
            </template>
          </div>
        </div>
      </div>

      <!-- ④ 结果 -->
      <div v-else-if="step === 'result'">
        <div class="mb-3 rounded-md border border-border bg-secondary/30 px-3 py-2 text-[12.5px]" aria-live="polite">
          已导入 {{ summary.created }} · 覆盖 {{ summary.overwritten }} · 副本 {{ summary.copied }} · 跳过 {{ summary.skipped }} · 失败 {{ summary.failed }}
        </div>
        <div class="max-h-[46vh] space-y-1.5 overflow-y-auto pr-1">
          <div v-for="r in results" :key="r.candidateId" class="flex items-center gap-2 rounded-md border border-border px-3 py-2">
            <Badge :tone="outcomeTone(r.outcome)">{{ OUTCOME[r.outcome] }}</Badge>
            <span class="min-w-0 flex-1 truncate text-[12.5px]">{{ r.fileName }}</span>
            <span v-if="r.reason" class="text-[11.5px] text-muted-foreground">{{ r.reason }}</span>
          </div>
        </div>
      </div>

      <!-- 错误条 -->
      <div v-if="error" class="mt-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12px] text-destructive">{{ error }}</div>

    <template #footer>
      <template v-if="step === 'pick'">
        <Button size="sm" variant="secondary" @click="open = false">取消</Button>
        <Button size="sm" variant="primary" :disabled="!picked.length || !!precheckError" @click="doPreview">下一步：预览</Button>
      </template>
      <template v-else-if="step === 'parsing'">
        <Button size="sm" variant="secondary" @click="reset">取消</Button>
      </template>
      <template v-else-if="step === 'preview'">
        <Button size="sm" variant="secondary" @click="reset">返回</Button>
        <Button size="sm" variant="primary" :disabled="!submittableCount" @click="doCommit">确认导入 {{ submittableCount }} 项</Button>
      </template>
      <template v-else-if="step === 'result'">
        <Button v-if="surface && firstSuccessId" size="sm" variant="primary" @click="enableAndMount">启用并挂载到{{ SURFACE_LABEL[surface] }}</Button>
        <Button v-if="firstSuccessId" size="sm" variant="secondary" @click="viewFirst">查看详情</Button>
        <Button size="sm" variant="secondary" @click="reset">继续导入</Button>
        <Button size="sm" variant="primary" @click="open = false">完成</Button>
      </template>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { Loader2, UploadCloud } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import {
  STAGE_SURFACES,
  SURFACE_LABEL,
  importFilePrecheck,
  type ImportCandidate,
  type ImportCommitResult,
  type ImportPreviewResponse,
  type SkillSurface,
} from '~/composables/useSkills';

const props = withDefaults(
  defineProps<{ surface?: SkillSurface; defaultMounts?: SkillSurface[] }>(),
  { surface: undefined, defaultMounts: undefined },
);
const emit = defineEmits<{ imported: [ImportCommitResult[]]; 'enable-mount': [string] }>();

const open = defineModel<boolean>({ default: false });
const api = useSkills();

const NAME_FROM = { frontmatter: 'frontmatter', heading: '标题', filename: '文件名' } as const;
const OUTCOME = { created: '新建', overwritten: '覆盖', copied: '副本', skipped: '跳过', failed: '失败' } as const;

type Step = 'pick' | 'parsing' | 'preview' | 'result';
const step = ref<Step>('pick');
const picked = ref<File[]>([]);
const fileInput = ref<HTMLInputElement | null>(null);
const dragging = ref(false);
const precheckError = ref('');
const error = ref('');

const token = ref('');
const candidates = ref<ImportCandidate[]>([]);
const choices = reactive<Record<string, { action: ImportCandidate['defaultAction']; mounts: SkillSurface[] }>>({});
const enableAll = ref(false);

const results = ref<ImportCommitResult[]>([]);
const firstSuccessId = computed(() => results.value.find((r) => r.id)?.id ?? '');

const summary = computed(() => {
  const s = { created: 0, overwritten: 0, copied: 0, skipped: 0, failed: 0 };
  for (const r of results.value) s[r.outcome]++;
  return s;
});

/** 排除 invalid / skip 后能提交的数量 */
const submittableCount = computed(() =>
  candidates.value.filter((c) => c.status !== 'invalid' && choices[c.candidateId]?.action !== 'skip').length,
);

const outcomeTone = (o: ImportCommitResult['outcome']) =>
  o === 'failed' ? 'danger' : o === 'skipped' ? 'muted' : o === 'created' || o === 'copied' ? 'success' : 'accent';

function pickFiles() {
  fileInput.value?.click();
}

function onFiles(e: Event) {
  const input = e.target as HTMLInputElement;
  picked.value = Array.from(input.files ?? []);
  precheckError.value = '';
  input.value = '';
}

function onDrop(e: DragEvent) {
  dragging.value = false;
  picked.value = Array.from(e.dataTransfer?.files ?? []);
  precheckError.value = '';
}

function reset() {
  step.value = 'pick';
  picked.value = [];
  precheckError.value = '';
  error.value = '';
  token.value = '';
  candidates.value = [];
  Object.keys(choices).forEach((k) => delete choices[k]);
  enableAll.value = false;
  results.value = [];
}

async function doPreview() {
  const err = importFilePrecheck(picked.value);
  if (err) {
    precheckError.value = err;
    return;
  }
  precheckError.value = '';
  error.value = '';
  step.value = 'parsing';
  try {
    const res: ImportPreviewResponse = await api.importPreview(picked.value);
    token.value = res.token;
    candidates.value = res.candidates;
    for (const c of res.candidates) {
      choices[c.candidateId] = {
        action: c.defaultAction,
        mounts: c.status === 'invalid' ? [] : [...(props.defaultMounts ?? c.suggestedSurfaces)],
      };
    }
    step.value = 'preview';
  } catch (e: any) {
    error.value = e?.message ?? '预览失败';
    step.value = 'pick';
  }
}

function toggleMount(c: ImportCandidate, s: SkillSurface) {
  const ch = choices[c.candidateId];
  if (!ch) return;
  ch.mounts = ch.mounts.includes(s) ? ch.mounts.filter((x) => x !== s) : [...ch.mounts, s];
}

async function doCommit() {
  error.value = '';
  const items = candidates.value
    .filter((c) => c.status !== 'invalid' && choices[c.candidateId]?.action !== 'skip')
    .map((c) => ({
      candidateId: c.candidateId,
      action: choices[c.candidateId].action,
      enable: enableAll.value,
      mounts: choices[c.candidateId].mounts,
    }));
  if (!items.length) return;
  try {
    const res = await api.importCommit({ token: token.value, items });
    results.value = res.results;
    step.value = 'result';
    emit('imported', res.results);
  } catch (e: any) {
    if (e?.code === 'IMPORT_TOKEN_EXPIRED' || e?.status === 410) {
      error.value = '预览已过期，请重新选择文件';
      reset();
    } else if (e?.code === 'IMPORT_TOKEN_USED' || e?.status === 409) {
      error.value = '该预览批次已提交，请重新选择文件';
      reset();
    } else {
      error.value = e?.message ?? '导入失败';
    }
  }
}

function enableAndMount() {
  if (firstSuccessId.value) emit('enable-mount', firstSuccessId.value);
}

function viewFirst() {
  if (firstSuccessId.value) navigateTo(`/skills/${firstSuccessId.value}`);
}

watch(open, (v) => {
  if (!v) reset();
});
</script>
