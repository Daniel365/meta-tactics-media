<template>
  <div class="grid gap-3" data-plugin-config-form>
    <div v-if="basicFields.length" class="grid gap-3.5">
      <div v-for="f in basicFields" :key="f.key" class="grid gap-1.5">
        <label :for="`admin-psf-${f.key}`" class="flex items-center gap-1 text-xs font-medium text-foreground">
          <span>{{ f.label || f.key }}</span>
          <span v-if="f.required" class="text-destructive" aria-hidden="true">*</span>
        </label>
        <Switch
          v-if="f.type === 'boolean'"
          :id="`admin-psf-${f.key}`"
          :model-value="!!draft[f.key]"
          :disabled="disabled || saving"
          :aria-label="f.label || f.key"
          @update:model-value="(v: boolean) => setValue(f.key, v)"
        />
        <Select
          v-else-if="f.type === 'select'"
          :id="`admin-psf-${f.key}`"
          :model-value="asText(draft[f.key])"
          :options="optionsOf(f)"
          :placeholder="optionsOf(f).length ? '请选择' : '暂无可选候选（先安装/启用对应引擎）'"
          :disabled="disabled || saving || !optionsOf(f).length"
          @update:model-value="(v: string) => setValue(f.key, v)"
        />
        <div v-else-if="f.type === 'multi_select' && optionsOf(f).length" class="flex flex-wrap gap-1.5">
          <button v-for="o in optionsOf(f)" :key="o.value" type="button" :disabled="disabled || saving"
            class="rounded-full border px-2.5 py-1 text-[12px] disabled:opacity-60"
            :class="(Array.isArray(draft[f.key]) ? draft[f.key] : []).includes(o.value) ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground'"
            @click="toggleMulti(f.key, o.value)">{{ o.label }}</button>
        </div>
        <PasswordInput
          v-else-if="isSecret(f)"
          :id="`admin-psf-${f.key}`"
          size="sm"
          :model-value="asText(draft[f.key])"
          :placeholder="f.placeholder"
          :disabled="disabled || saving"
          autocomplete="off"
          @update:model-value="(v: string) => setValue(f.key, v)"
        />
        <Textarea
          v-else-if="f.type === 'text' && (f.rows ?? 0) > 1"
          :id="`admin-psf-${f.key}`"
          :model-value="asText(draft[f.key])"
          :placeholder="f.placeholder"
          :rows="f.rows"
          :disabled="disabled || saving"
          @update:model-value="(v: string) => setValue(f.key, v)"
        />
        <Input
          v-else-if="isKnownType(f)"
          :id="`admin-psf-${f.key}`"
          size="sm"
          :type="f.type === 'number' ? 'number' : 'text'"
          :model-value="inputValue(f)"
          :placeholder="placeholderOf(f)"
          :disabled="disabled || saving"
          :class="f.type === 'file_path' ? 'font-mono text-[12.5px]' : undefined"
          @update:model-value="(v: string | number) => onInput(f, v)"
        />
        <div
          v-else
          class="rounded-md border border-border bg-secondary/50 px-2.5 py-2 font-mono text-[12.5px] text-foreground/80"
        >
          {{ asText(draft[f.key]) || '—' }}
        </div>
        <p v-if="f.help" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ f.help }}</p>
        <p v-if="isSecret(f)" class="text-[11.5px] text-muted-foreground">敏感字段加密保存、只显示掩码；留空表示不修改。</p>
        <p v-else-if="f.default !== undefined && f.default !== ''" class="text-[11.5px] text-muted-foreground">默认值：{{ Array.isArray(f.default) ? f.default.join('、') : f.default }}</p>
        <p v-if="!isKnownType(f)" class="text-[11px] text-muted-foreground">该类型暂不支持编辑</p>
        <p v-if="errorOf(f)" class="text-[12px] text-destructive">{{ errorOf(f) }}</p>
      </div>
    </div>

    <details v-if="advancedFields.length" class="group rounded-lg border border-border bg-background/40">
      <summary class="cursor-pointer px-3 py-2 text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground">
        高级设置（{{ advancedFields.length }} 项，平时不用看）
      </summary>
      <div class="grid gap-3.5 border-t border-border px-3 py-3">
        <div v-for="f in advancedFields" :key="f.key" class="grid gap-1.5">
          <label :for="`admin-psf-adv-${f.key}`" class="flex items-center gap-1 text-xs font-medium text-foreground">
            <span>{{ f.label || f.key }}</span>
            <span v-if="f.required" class="text-destructive" aria-hidden="true">*</span>
          </label>
          <Switch
            v-if="f.type === 'boolean'"
            :id="`admin-psf-adv-${f.key}`"
            :model-value="!!draft[f.key]"
            :disabled="disabled || saving"
            :aria-label="f.label || f.key"
            @update:model-value="(v: boolean) => setValue(f.key, v)"
          />
          <Select
            v-else-if="f.type === 'select'"
            :id="`admin-psf-adv-${f.key}`"
            :model-value="asText(draft[f.key])"
            :options="optionsOf(f)"
            :placeholder="optionsOf(f).length ? '请选择' : '暂无可选候选'"
            :disabled="disabled || saving || !optionsOf(f).length"
            @update:model-value="(v: string) => setValue(f.key, v)"
          />
          <PasswordInput
            v-else-if="isSecret(f)"
            :id="`admin-psf-adv-${f.key}`"
            size="sm"
            :model-value="asText(draft[f.key])"
            :placeholder="f.placeholder"
            :disabled="disabled || saving"
            autocomplete="off"
            @update:model-value="(v: string) => setValue(f.key, v)"
          />
          <Input
            v-else-if="isKnownType(f)"
            :id="`admin-psf-adv-${f.key}`"
            size="sm"
            :type="f.type === 'number' ? 'number' : 'text'"
            :model-value="inputValue(f)"
            :placeholder="placeholderOf(f)"
            :disabled="disabled || saving"
            :class="f.type === 'file_path' ? 'font-mono text-[12.5px]' : undefined"
            @update:model-value="(v: string | number) => onInput(f, v)"
          />
          <div
            v-else
            class="rounded-md border border-border bg-secondary/50 px-2.5 py-2 font-mono text-[12.5px] text-foreground/80"
          >
            {{ asText(draft[f.key]) || '—' }}
          </div>
          <p v-if="f.help" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ f.help }}</p>
          <p v-if="errorOf(f)" class="text-[12px] text-destructive">{{ errorOf(f) }}</p>
        </div>
      </div>
    </details>

    <p v-if="!schema.length" class="text-[12.5px] text-muted-foreground">这个插件没有需要填的配置。</p>
    <div v-if="schema.length" class="flex flex-wrap items-center gap-2">
      <span v-if="dirty" class="inline-flex items-center gap-1 text-[12px] font-medium text-amber-700 dark:text-amber-400" data-unsaved>
        <span class="h-1.5 w-1.5 rounded-full bg-amber-500" />未保存，改动还没有生效
      </span>
      <span v-else class="text-[12px] text-muted-foreground">表单改完点保存生效（与授权开关的即时生效不同）</span>
      <span class="ml-auto flex gap-2">
        <Button v-if="dirty" size="sm" variant="outline" :disabled="saving" @click="discard">放弃改动</Button>
        <Button size="sm" :disabled="disabled || saving || hasError || !dirty" @click="emit('save', { ...draft })">
          {{ saving ? '保存中…' : '保存配置' }}
        </Button>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * plugin-core 规范层（管理端宿主适配）：config_schema 渲染（规范 §4.2/§4.4），
 * 与用户端 PluginConfigForm 同形态、同保存语义。
 *
 * - basic 组默认展开且 ≤5 项，超出的自动进高级折叠，不让第一屏堆满；
 * - 表单保存语义：modelValue 是已保存基线，内部 draft 编辑，
 *   未保存标记 + 保存按钮，与授权开关的即时生效严格区分；
 *   基线变化（保存成功/重新拉取）时同步 draft，编辑中不被同值刷新覆盖；
 * - 字段校验只做即时提示，服务端按 schema 再校验一遍（不信前端）；
 * - 敏感字段掩码回显，提交掩码/空值由服务端视为不修改。
 *
 * 字段渲染用管理端 Input/Select/Switch/PasswordInput 宿主组件；
 * 抽 meta-plugin-core Vue 包时与用户端 PluginSettingsForm 合并为一份。
 */
import type { AdminPluginConfigField } from './model';

const props = withDefaults(
  defineProps<{
    schema: AdminPluginConfigField[];
    /** 已保存基线值（不是编辑中草稿） */
    modelValue: Record<string, any>;
    disabled?: boolean;
    saving?: boolean;
  }>(),
  { disabled: false, saving: false },
);
const emit = defineEmits<{
  save: [Record<string, any>];
  dirty: [boolean];
}>();

const KNOWN_TYPES = [
  'text', 'secret', 'number', 'boolean', 'select', 'multi_select',
  'folder_scope', 'file_path', 'url',
];
const isKnownType = (f: AdminPluginConfigField) => KNOWN_TYPES.includes(String(f.type));
const isSecret = (f: AdminPluginConfigField) => f.type === 'secret' || f.sensitive === true;
const asText = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const optionsOf = (f: AdminPluginConfigField) =>
  (f.options ?? []).map((o) => ({ label: o.label, value: o.value }));
const placeholderOf = (f: AdminPluginConfigField) =>
  f.placeholder ??
  (f.type === 'file_path'
    ? '/绝对/路径'
    : f.type === 'url'
      ? 'http://127.0.0.1:8080'
      : f.type === 'folder_scope' || f.type === 'multi_select'
        ? '多个用逗号分隔'
        : undefined);
const draft = ref<Record<string, any>>({ ...props.modelValue });
const inputValue = (f: AdminPluginConfigField): string =>
  Array.isArray(draft.value[f.key]) ? draft.value[f.key].join(', ') : asText(draft.value[f.key]);
const touched = ref<Record<string, boolean>>({});
let baselineJson = JSON.stringify(props.modelValue);
watch(
  () => props.modelValue,
  (v) => {
    const next = JSON.stringify(v);
    if (next !== baselineJson) {
      baselineJson = next;
      draft.value = { ...v };
      touched.value = {};
    }
  },
  { deep: true },
);

const visible = (f: AdminPluginConfigField) => {
  const vw: any = f.visible_when;
  if (!vw) return true;
  if (typeof vw === 'string') return !!draft.value[vw];
  if (Array.isArray(vw.in)) return vw.in.includes(draft.value[vw.key]);
  if (vw.truthy !== undefined) return !!draft.value[vw.key] === !!vw.truthy;
  return draft.value[vw.key] === vw.equals;
};
const fields = computed(() => (props.schema ?? []).filter((f) => f && f.key && visible(f)));
const basicFields = computed(() => fields.value.filter((f) => f.group !== 'advanced').slice(0, 5));
const advancedFields = computed(() => {
  const basic = fields.value.filter((f) => f.group !== 'advanced');
  return [...basic.slice(5), ...fields.value.filter((f) => f.group === 'advanced')];
});

const dirty = computed(() => JSON.stringify(draft.value) !== baselineJson);
watch(dirty, (v) => emit('dirty', v), { immediate: true });

const setValue = (key: string, value: any) => {
  draft.value = { ...draft.value, [key]: value };
  touched.value = { ...touched.value, [key]: true };
};
const onInput = (f: AdminPluginConfigField, value: string | number) => {
  if (f.type === 'number') {
    const text = asText(value).trim();
    if (text === '') return setValue(f.key, '');
    const n = Number(text);
    return setValue(f.key, Number.isFinite(n) ? n : text);
  }
  if (f.type === 'folder_scope' || f.type === 'multi_select') {
    return setValue(
      f.key,
      String(value).split(',').map((x) => x.trim()).filter(Boolean),
    );
  }
  setValue(f.key, String(value));
};
const toggleMulti = (key: string, value: string) => {
  const cur: string[] = Array.isArray(draft.value[key]) ? draft.value[key] : [];
  setValue(key, cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value]);
};
const discard = () => {
  draft.value = { ...props.modelValue };
  touched.value = {};
};

const fieldError = (f: AdminPluginConfigField): string => {
  const v = draft.value[f.key];
  const empty = v === undefined || v === null || (Array.isArray(v) ? !v.length : asText(v).trim() === '');
  if (f.required && f.type !== 'boolean' && empty) return `${f.label || f.key} 为必填项`;
  if (empty) return '';
  if (f.type === 'number') {
    const n = typeof v === 'number' ? v : Number(asText(v));
    if (!Number.isFinite(n)) return '请填写数字';
    if (typeof f.min === 'number' && n < f.min) return `不能小于 ${f.min}`;
    if (typeof f.max === 'number' && n > f.max) return `不能大于 ${f.max}`;
  }
  if (f.type === 'url' && !/^https?:\/\/[^\s]+$/i.test(asText(v).trim()))
    return '请输入 http:// 或 https:// 开头的地址';
  if (f.type === 'file_path' && /\s/.test(asText(v).trim())) return '路径中不能包含空格';
  if (f.type === 'multi_select') {
    const opts = optionsOf(f).map((o) => o.value);
    if (opts.length && Array.isArray(v) && v.some((x) => !opts.includes(String(x)))) return '含无效选项，请重新勾选';
  }
  if (f.type === 'select') {
    const opts = optionsOf(f).map((o) => o.value);
    if (opts.length && !opts.includes(asText(v))) return '请选择有效选项';
  }
  return '';
};
const errorOf = (f: AdminPluginConfigField): string =>
  touched.value[f.key] ? fieldError(f) : '';
const hasError = computed(() => fields.value.some((f) => fieldError(f) !== ''));
</script>
