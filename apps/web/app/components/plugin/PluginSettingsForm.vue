<script setup lang="ts">
/**
 * PluginSettingsForm —— 插件配置的唯一渲染实现。
 *
 * 单一配置来源：schema 来自 manifest（后端 /plugins 返回），值来自 plugins.config（sqlite）。
 * plugin-core/PluginConfigForm 只渲染本组件做字段级渲染，
 * 不再各处手写 v-for 表单。
 *
 * 受控约定：不改 props.modelValue，内部维护 draft 副本，
 * 每次改动后 emit('update:modelValue', next)——父组件保存 draft，本组件只负责展示与校验。
 */
import { computed, reactive, ref, watch } from 'vue'
import {
  type PluginSetting,
  isKnownSettingType,
  isPasswordSetting,
  normalizeSettingOptions,
  settingDefaultValue,
} from '~/types/plugin'

const props = withDefaults(
  defineProps<{
    schema: PluginSetting[]
    modelValue: Record<string, any>
    disabled?: boolean
    layout?: 'stack' | 'grid'
  }>(),
  { disabled: false, layout: 'stack' },
)

const emit = defineEmits<{
  (e: 'update:modelValue', next: Record<string, any>): void
  /** 任一字段校验状态变化时上报，父组件用来禁用「保存」 */
  (e: 'validity', hasError: boolean): void
}>()

const draft = reactive<Record<string, any>>({})
/** 只有用户碰过的字段才显示错误，避免初始就一片红 */
const touched = reactive<Record<string, boolean>>({})
const submitted = ref(false)

const allFields = computed<PluginSetting[]>(() =>
  (props.schema ?? []).filter((s): s is PluginSetting => !!s && typeof s.key === 'string' && s.key.length > 0),
)
/** visible_when 联动（P1 全量）：字符串=真值；equals=相等；in=包含；truthy=真值判断 */
const isVisible = (s: PluginSetting): boolean => {
  const vw: any = s.visible_when
  if (!vw) return true
  if (typeof vw === 'string') return !!draft[vw]
  const cur = draft[vw.key]
  if (Array.isArray(vw.in)) return vw.in.includes(cur)
  if (vw.truthy !== undefined) return !!cur === !!vw.truthy
  return cur === vw.equals
}
const fields = computed<PluginSetting[]>(() => allFields.value.filter(isVisible))

const asText = (v: unknown): string => (v === null || v === undefined ? '' : String(v))

/** schema 或外部值变化时重建 draft；不覆盖用户还在编辑的相同值 */
const syncFromProps = () => {
  const next: Record<string, any> = {}
  for (const s of allFields.value) {
    const raw = props.modelValue?.[s.key]
    next[s.key] = raw === undefined || raw === null ? settingDefaultValue(s) : raw
  }
  // 删除已不在 schema 里的键，避免脏值被回写
  for (const k of Object.keys(draft)) {
    if (!(k in next)) delete draft[k]
  }
  for (const [k, v] of Object.entries(next)) {
    if (draft[k] !== v) draft[k] = v
  }
}

watch(() => [props.schema, props.modelValue], syncFromProps, { immediate: true, deep: true })

const commit = () => {
  emit('update:modelValue', { ...draft })
}

const markTouched = (key: string) => {
  touched[key] = true
}

const setValue = (key: string, value: any) => {
  draft[key] = value
  markTouched(key)
  commit()
}

const onText = (key: string, value: string | number) => setValue(key, value)
const asArray = (key: string): string[] => (Array.isArray(draft[key]) ? draft[key].map(String) : draft[key] ? [String(draft[key])] : [])
const toggleMulti = (key: string, value: string) => {
  const cur = asArray(key)
  setValue(key, cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value])
}
const removeChip = (key: string, value: string) => setValue(key, asArray(key).filter((x) => x !== value))
const defaultHint = (s: PluginSetting): string => {
  if (s.default === undefined || s.default === '' || isPasswordSetting(s)) return ''
  const d = Array.isArray(s.default) ? s.default.join('、') : String(s.default)
  return d ? `默认值：${d}` : ''
}
const onBool = (key: string, value: boolean) => setValue(key, value)

const onNumber = (key: string, value: string | number) => {
  const text = asText(value).trim()
  if (text === '') {
    setValue(key, '')
    return
  }
  const n = Number(text)
  setValue(key, Number.isFinite(n) ? n : text)
}

const urlPattern = /^https?:\/\/[^\s/$.?#].[^\s]*$/i

/** 返回错误文案；空串表示通过 */
const fieldError = (s: PluginSetting): string => {
  const v = draft[s.key]
  const empty = v === undefined || v === null || (Array.isArray(v) ? !v.length : asText(v).trim() === '')

  if (s.required && s.type !== 'boolean' && empty) return `${s.label || s.key} 为必填项`

  if (empty) return ''

  if (s.type === 'number') {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return '请填写数字'
      if (typeof s.min === 'number' && v < s.min) return `不能小于 ${s.min}`
      if (typeof s.max === 'number' && v > s.max) return `不能大于 ${s.max}`
      return ''
    }
    if (!Number.isFinite(Number(asText(v)))) return '请填写数字'
    return ''
  }

  if (s.type === 'url' && !urlPattern.test(asText(v).trim())) return '请输入 http:// 或 https:// 开头的地址'

  if ((s.type === 'path' || s.type === 'file_path') && /\s/.test(asText(v).trim())) return '路径中不能包含空格'

  if (s.type === 'select') {
    const opts = normalizeSettingOptions(s.options).map((o) => o.value)
    if (opts.length && !opts.includes(asText(v))) return '请选择有效选项'
  }
  if (s.type === 'multi_select') {
    const opts = normalizeSettingOptions(s.options).map((o) => o.value)
    const arr = Array.isArray(v) ? v : []
    if (opts.length && arr.some((x) => !opts.includes(String(x)))) return '含无效选项，请重新勾选'
  }
  if (s.type === 'folder_scope' && Array.isArray(v) && v.some((x) => /\s/.test(String(x).trim()))) return '文件夹路径中不能包含空格'

  return ''
}

const errorOf = (s: PluginSetting): string => {
  if (!submitted.value && !touched[s.key]) return ''
  return fieldError(s)
}

const hasError = computed(() => fields.value.some((s) => fieldError(s) !== ''))
watch(hasError, (v) => emit('validity', v), { immediate: true })

/** 父组件可在保存失败后调用，把所有错误一次性显出来 */
const revealAllErrors = () => {
  submitted.value = true
}

defineExpose({ revealAllErrors, hasError })
</script>

<template>
  <div
    v-if="fields.length"
    class="grid gap-3.5"
    :class="layout === 'grid' ? 'sm:grid-cols-2' : 'grid-cols-1'"
  >
    <div
      v-for="s in fields"
      :data-config-field="s.key"
      :data-config-type="s.type"
      :key="s.key"
      class="grid gap-1.5"
      :class="layout === 'grid' && (s.type === 'text' || s.type === 'boolean') ? 'sm:col-span-2' : ''"
    >
      <!-- label 行：label 左 + 必填红星 -->
      <label :for="`psf-${s.key}`" class="flex items-center gap-1 text-xs font-medium text-foreground">
        <span>{{ s.label || s.key }}</span>
        <span v-if="s.required" class="text-destructive" aria-hidden="true">*</span>
        <span v-if="!isKnownSettingType(String(s.type))" class="text-[11px] font-normal text-muted-foreground">
          （{{ s.type }}）
        </span>
      </label>

      <!-- boolean：行内开关，省掉额外间距 -->
      <button
        v-if="s.type === 'boolean'"
        :id="`psf-${s.key}`"
        type="button"
        role="switch"
        :aria-checked="!!draft[s.key]"
        :disabled="disabled"
        class="inline-flex h-6 w-11 items-center rounded-full border border-border transition-colors disabled:cursor-not-allowed disabled:opacity-60"
        :class="draft[s.key] ? 'bg-primary' : 'bg-secondary'"
        @click="onBool(s.key, !draft[s.key])"
      >
        <span
          class="h-4.5 w-4.5 rounded-full bg-background shadow-sm transition-transform"
          :class="draft[s.key] ? 'translate-x-[1.4rem]' : 'translate-x-0.5'"
        />
      </button>

      <!-- text：多行 -->
      <Textarea
        v-else-if="s.type === 'text'"
        :id="`psf-${s.key}`"
        :model-value="asText(draft[s.key])"
        :placeholder="s.placeholder"
        :rows="s.rows ?? 3"
        :disabled="disabled"
        @update:model-value="(v: string) => onText(s.key, v)"
      />

      <!-- number -->
      <Input
        v-else-if="s.type === 'number'"
        :id="`psf-${s.key}`"
        type="number"
        size="sm"
        :model-value="asText(draft[s.key])"
        :placeholder="s.placeholder"
        :min="s.min"
        :max="s.max"
        :disabled="disabled"
        @update:model-value="(v: string | number) => onNumber(s.key, v)"
      />

      <!-- password：PasswordInput 预设（掩码 + 小眼睛，永不挂麦克风/AI） -->
      <PasswordInput
        v-else-if="isPasswordSetting(s)"
        :id="`psf-${s.key}`"
        size="sm"
        :model-value="asText(draft[s.key])"
        :placeholder="s.placeholder ?? '已保存的密钥不回显，留空表示不修改'"
        :disabled="disabled"
        autocomplete="off"
        @update:model-value="(v: string) => onText(s.key, v)"
      />

      <!-- path：等宽字体 + 本机绝对路径提示 -->
      <Input
        v-else-if="s.type === 'path' || s.type === 'file_path'"
        :id="`psf-${s.key}`"
        size="sm"
        class="font-mono text-[12.5px]"
        :model-value="asText(draft[s.key])"
        :placeholder="s.placeholder ?? '/绝对/路径'"
        :disabled="disabled"
        spellcheck="false"
        @update:model-value="(v: string | number) => onText(s.key, v)"
      />

      <!-- url -->
      <Input
        v-else-if="s.type === 'url'"
        :id="`psf-${s.key}`"
        size="sm"
        inputmode="url"
        :model-value="asText(draft[s.key])"
        :placeholder="s.placeholder ?? 'http://127.0.0.1:8080'"
        :disabled="disabled"
        @update:model-value="(v: string | number) => onText(s.key, v)"
      />

      <!-- select：options 既支持字符串数组也支持 {label,value} -->
      <Select
        v-else-if="s.type === 'select'"
        :id="`psf-${s.key}`"
        :model-value="asText(draft[s.key])"
        :disabled="disabled"
        @update:model-value="(v: string | number) => onText(s.key, v)"
      >
        <option v-for="o in normalizeSettingOptions(s.options)" :key="o.value" :value="o.value">
          {{ o.label }}
        </option>
      </Select>

      <!-- multi_select 有候选：勾选 chips；无候选/ folder_scope：已选 chips + 逗号输入 -->
      <div v-else-if="s.type === 'multi_select' && normalizeSettingOptions(s.options).length" class="flex flex-wrap gap-1.5" :id="`psf-${s.key}`">
        <button v-for="o in normalizeSettingOptions(s.options)" :key="o.value" type="button" :disabled="disabled"
          class="rounded-full border px-2.5 py-1 text-[12px] transition-colors disabled:opacity-60"
          :class="asArray(s.key).includes(o.value) ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary'"
          @click="toggleMulti(s.key, o.value)">{{ o.label }}</button>
      </div>
      <div v-else-if="s.type === 'folder_scope' || s.type === 'multi_select'" class="grid gap-1.5">
        <div v-if="asArray(s.key).length" class="flex flex-wrap gap-1.5">
          <span v-for="v in asArray(s.key)" :key="v" class="inline-flex items-center gap-1 rounded-md border border-border bg-secondary/60 px-2 py-0.5 font-mono text-[11.5px]">
            {{ v }}<button type="button" class="text-muted-foreground hover:text-destructive" :disabled="disabled" :aria-label="`移除 ${v}`" @click="removeChip(s.key, v)">×</button>
          </span>
        </div>
        <Input :id="`psf-${s.key}`" size="sm" :class="s.type === 'folder_scope' ? 'font-mono text-[12.5px]' : ''"
          :model-value="Array.isArray(draft[s.key]) ? draft[s.key].join(', ') : asText(draft[s.key])"
          :placeholder="s.placeholder ?? (s.type === 'folder_scope' ? '勾选范围内的文件夹，多个用逗号分隔' : '多个用逗号分隔')"
          :disabled="disabled"
          @update:model-value="(v: string | number) => setValue(s.key, String(v).split(',').map((x) => x.trim()).filter(Boolean))" />
      </div>

      <!-- string 与未知类型 -->
      <Input
        v-else-if="s.type === 'string'"
        :id="`psf-${s.key}`"
        size="sm"
        :model-value="asText(draft[s.key])"
        :placeholder="s.placeholder"
        :disabled="disabled"
        @update:model-value="(v: string | number) => onText(s.key, v)"
      />

      <!-- 未知 type：降级成只读展示，不炸表单、不回写 -->
      <div
        v-else
        class="rounded-md border border-border bg-secondary/50 px-2.5 py-2 font-mono text-[12.5px] text-foreground/80"
      >
        {{ asText(draft[s.key]) || '—' }}
      </div>

      <!-- help + 错误行 -->
      <p v-if="s.help" class="text-[11.5px] text-muted-foreground">{{ s.help }}</p>
      <p v-if="isPasswordSetting(s)" class="text-[11.5px] text-muted-foreground">敏感字段加密保存、只显示掩码；留空保存表示不修改已存密钥。</p>
      <p v-else-if="defaultHint(s)" class="text-[11.5px] text-muted-foreground">{{ defaultHint(s) }}</p>
      <p v-if="s.type === 'path' || s.type === 'file_path'" class="text-[11.5px] text-muted-foreground">本机绝对路径</p>
      <p v-if="errorOf(s)" class="text-[12px] text-destructive">{{ errorOf(s) }}</p>
      <p v-if="!isKnownSettingType(String(s.type))" class="text-[11px] text-muted-foreground">
        该类型暂不支持编辑
      </p>
    </div>
  </div>

  <p v-else class="text-[12px] text-muted-foreground">该插件未声明可配置项。</p>
</template>
