<script setup lang="ts">
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleCheck,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  MonitorSmartphone,
  UserRound,
} from 'lucide-vue-next'
import { AdminApiError } from '~/composables/useAdminApi'
import { frontUrl } from '~/utils/front-url'

definePageMeta({ layout: 'blank' })

const auth = useAuth()
const toast = useToast()

/** checking 探测状态 / form 填写 / confirm 确认 / done 完成 / locked 已初始化 / unavailable 非本机或后端未起 */
const phase = ref<'checking' | 'form' | 'confirm' | 'done' | 'locked' | 'unavailable'>('checking')
const reason = ref<string>('')
const username = ref('admin')
const email = ref('')
const password = ref('')
const confirmPassword = ref('')
const acknowledged = ref(false)
const busy = ref(false)
const error = ref('')
let redirectTimer: ReturnType<typeof setTimeout> | undefined

const steps = ['设置账号邮箱', '确认初始化', '完成去登录']
const stepIndex = computed(() => (phase.value === 'form' ? 0 : phase.value === 'confirm' ? 1 : 2))
const showSteps = computed(() => phase.value === 'form' || phase.value === 'confirm' || phase.value === 'done')

const title = computed(() => {
  switch (phase.value) {
    case 'confirm': return '确认初始化'
    case 'done': return '初始化完成'
    case 'locked': return '管理员已初始化'
    case 'unavailable': return '初始化仅限本机'
    default: return '创建管理员账号'
  }
})
const lead = computed(() => {
  switch (phase.value) {
    case 'confirm': return '核对无误后确认创建。初始化完成后入口永久锁定，无法重复执行。'
    case 'done': return '超级管理员已创建，初始化已锁定。用刚设置的账号密码登录验证即可。'
    case 'locked': return '初始化引导已锁定，无法重复创建超级管理员。'
    case 'unavailable': return '初始化只对部署机器本机开放，远程来源不会展示引导。'
    default: return '尚未设置管理员凭据。创建首个超级管理员并绑定邮箱，之后可用用户名或邮箱登录；确认前旧的待初始化状态不会被改动。'
  }
})

/**
 * 实时校验（对齐官网 3200）：用户名 3-32 位以字母/数字开头、邮箱必填且格式正确、
 * 密码 10-128 位含字母和数字、确认一致。另保留本后台原有规则：密码不能与用户名/邮箱相同。
 * 注：用户名下限由原 2 位收紧到 3 位，预填的 admin 仍合法；后端契约未改。
 */
const usernameOk = computed(() => /^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$/.test(username.value.trim()))
const emailOk = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim().toLowerCase()))
const passwordOk = computed(() => {
  const pwd = password.value
  return (
    pwd.length >= 10 &&
    pwd.length <= 128 &&
    /[A-Za-z]/.test(pwd) &&
    /\d/.test(pwd) &&
    pwd.toLowerCase() !== username.value.trim().toLowerCase() &&
    pwd.toLowerCase() !== email.value.trim().toLowerCase()
  )
})
const confirmOk = computed(() => confirmPassword.value.length > 0 && confirmPassword.value === password.value)
const canNext = computed(() => usernameOk.value && emailOk.value && passwordOk.value && confirmOk.value && !busy.value)
const canSubmit = computed(() => acknowledged.value && !busy.value)

function scheduleRedirect(to: string, ms = 3000) {
  clearTimeout(redirectTimer)
  redirectTimer = setTimeout(() => navigateTo(to), ms)
}

onMounted(async () => {
  const status = await auth.fetchSetupStatus(true)
  if (!status) {
    // 403（非本机）或后端未启动：不展示引导，避免远程探测
    phase.value = 'unavailable'
    return
  }
  reason.value = status.reason
  if (status.needs_setup) {
    phase.value = 'form'
  } else {
    phase.value = 'locked'
    scheduleRedirect(auth.isLoggedIn.value ? '/' : '/login')
  }
})

onBeforeUnmount(() => clearTimeout(redirectTimer))

function validate(): string {
  const name = username.value.trim()
  const mail = email.value.trim().toLowerCase()
  if (!usernameOk.value) return '用户名需为 3-32 位字母、数字、下划线、点或连字符，且以字母或数字开头'
  if (!mail) return '管理员邮箱必填'
  if (!emailOk.value) return '邮箱格式不正确'
  if (password.value.length < 10 || password.value.length > 128) return '管理员密码需为 10-128 位'
  if (!/[A-Za-z]/.test(password.value) || !/\d/.test(password.value)) return '管理员密码需同时包含字母和数字'
  if (password.value.toLowerCase() === name.toLowerCase()) return '密码不能与用户名相同'
  if (password.value.toLowerCase() === mail) return '密码不能与邮箱相同'
  if (password.value !== confirmPassword.value) return '两次输入的密码不一致'
  return ''
}

function toConfirm() {
  if (!canNext.value) return
  error.value = validate()
  if (!error.value) phase.value = 'confirm'
}

async function submit() {
  if (!canSubmit.value) return
  error.value = validate()
  if (error.value) {
    phase.value = 'form'
    return
  }
  busy.value = true
  error.value = ''
  try {
    await auth.initializeAdmin(username.value.trim(), email.value.trim().toLowerCase(), password.value)
    password.value = ''
    confirmPassword.value = ''
    phase.value = 'done'
    toast.success('管理员初始化完成')
    scheduleRedirect('/login', 4000)
  } catch (e) {
    if (e instanceof AdminApiError && e.status === 409) {
      // 并发下已被初始化：转已锁定视图
      phase.value = 'locked'
      scheduleRedirect('/login')
      return
    }
    error.value = e instanceof AdminApiError ? e.message : '初始化失败，请稍后重试'
    if (e instanceof AdminApiError && e.status === 403) phase.value = 'unavailable'
  } finally {
    busy.value = false
  }
}

function reload() {
  window.location.reload()
}
</script>

<template>
  <AuthShell
    :width="460"
    :title="title"
    :lead="lead"
    brand-sub="METADREAM · ADMIN SETUP"
    badge="首次设置"
    footer="METADREAM ADMIN SETUP · LOCAL ONLY · LOCKED AFTER FIRST ADMIN"
  >
    <template v-if="showSteps" #steps>
      <ol class="auth-steps">
        <li
          v-for="(label, i) in steps"
          :key="label"
          :class="{ 'is-done': i < stepIndex, 'is-now': i === stepIndex }"
        >
          <span class="auth-step-no">
            <Check v-if="i < stepIndex" class="size-3" />
            <template v-else>{{ i + 1 }}</template>
          </span>
          {{ label }}
        </li>
      </ol>
    </template>

    <p v-if="phase === 'checking'" class="auth-checking" role="status">
      <Loader2 class="size-4 animate-spin" />
      正在检查初始化状态…
    </p>

    <div v-else-if="phase === 'unavailable'" class="auth-state">
      <span class="auth-state__icon"><MonitorSmartphone class="size-6" /></span>
      <p>
        请在本机浏览器打开后台完成初始化，<br>
        或确认 API（3101）已启动后刷新本页。
      </p>
      <div class="flex justify-center gap-2">
        <Button variant="outline" class="auth-btn px-5" @click="navigateTo('/login')">去登录</Button>
        <Button class="auth-btn px-5" @click="reload">刷新重试</Button>
      </div>
    </div>

    <div v-else-if="phase === 'locked'" class="auth-state">
      <span class="auth-state__icon"><Lock class="size-6" /></span>
      <p>
        如需新增管理员，请登录后在「系统用户」中创建；<br>
        忘记密码请在本机运行重置脚本恢复。
      </p>
      <p class="text-[12px]">即将自动跳转…</p>
      <Button class="auth-btn px-6" @click="navigateTo(auth.isLoggedIn.value ? '/' : '/login')">
        {{ auth.isLoggedIn.value ? '返回后台' : '去登录' }}
        <ArrowRight />
      </Button>
    </div>

    <div v-else-if="phase === 'done'" class="auth-state">
      <span class="auth-state__icon is-ok"><CircleCheck class="size-6" /></span>
      <p>
        超级管理员 <strong>{{ username.trim() }}</strong> 已创建。<br>
        请用用户名或邮箱 <strong>{{ email.trim().toLowerCase() }}</strong> 加刚设置的密码登录验证；<br>
        登录后可在「系统用户」中再创建运营 / 财务账号。
      </p>
      <p class="text-[12px]">即将自动跳转登录页…</p>
      <Button class="auth-btn px-6" @click="navigateTo('/login')">
        去登录
        <ArrowRight />
      </Button>
    </div>

    <form v-else-if="phase === 'form'" class="auth-form" @submit.prevent="toConfirm">
      <p v-if="reason === 'seed_default_password'" class="auth-notice">
        检测到旧版种子管理员仍为默认密码且未认领：在此设置新账号密码后，默认密码立即失效。
      </p>
      <div class="auth-field">
        <Label for="setup-username" class="auth-label">
          <UserRound class="size-3.5" />
          管理员用户名
        </Label>
        <Input
          id="setup-username"
          v-model="username"
          class="auth-input"
          placeholder="如 admin"
          autocomplete="username"
          autocapitalize="off"
          spellcheck="false"
          :disabled="busy"
          :aria-invalid="username.trim().length > 0 && !usernameOk"
          @input="error = ''"
        />
        <small class="auth-hint" :class="{ 'is-error': username.trim().length > 0 && !usernameOk }">
          3-32 位字母、数字或 _ . -，以字母或数字开头；与前台用户账号是两套独立账号。
        </small>
      </div>
      <div class="auth-field">
        <Label for="setup-email" class="auth-label">
          <Mail class="size-3.5" />
          管理员邮箱
        </Label>
        <Input
          id="setup-email"
          v-model="email"
          type="email"
          class="auth-input"
          placeholder="如 admin@example.com（必填）"
          autocomplete="email"
          autocapitalize="off"
          spellcheck="false"
          :disabled="busy"
          :aria-invalid="email.trim().length > 0 && !emailOk"
          @input="error = ''"
        />
        <small class="auth-hint" :class="{ 'is-error': email.trim().length > 0 && !emailOk, 'is-ok': emailOk }">
          <CircleCheck v-if="emailOk" class="size-3.5" />
          {{ emailOk ? '绑定后可用邮箱或用户名登录后台。' : '必填，填一个能收信的邮箱；绑定后可用邮箱或用户名登录。' }}
        </small>
      </div>
      <div class="auth-field">
        <Label for="setup-password" class="auth-label">
          <KeyRound class="size-3.5" />
          管理员密码
        </Label>
        <PasswordInput
          id="setup-password"
          v-model="password"
          class="auth-input"
          placeholder="至少 10 位，含字母和数字"
          autocomplete="new-password"
          :disabled="busy"
          :aria-invalid="password.length > 0 && !passwordOk"
          @input="error = ''"
        />
        <small class="auth-hint" :class="{ 'is-ok': passwordOk }">
          <CircleCheck v-if="passwordOk" class="size-3.5" />
          10-128 位，同时包含字母和数字，且不能与用户名 / 邮箱相同；只以哈希形式保存。
        </small>
      </div>
      <div class="auth-field">
        <Label for="setup-confirm" class="auth-label">
          <KeyRound class="size-3.5" />
          确认密码
        </Label>
        <PasswordInput
          id="setup-confirm"
          v-model="confirmPassword"
          class="auth-input"
          placeholder="再次输入密码"
          autocomplete="new-password"
          :disabled="busy"
          :aria-invalid="confirmPassword.length > 0 && !confirmOk"
          @input="error = ''"
        />
        <small
          v-if="confirmPassword.length > 0"
          class="auth-hint"
          :class="{ 'is-error': !confirmOk, 'is-ok': confirmOk }"
        >
          <CircleCheck v-if="confirmOk" class="size-3.5" />
          {{ confirmOk ? '两次输入一致。' : '两次输入的密码不一致。' }}
        </small>
      </div>

      <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

      <Button type="submit" class="auth-submit" :disabled="!canNext">
        下一步：确认
        <ArrowRight />
      </Button>
    </form>

    <form v-else class="auth-form" @submit.prevent="submit">
      <dl class="auth-summary">
        <div><dt>管理员用户名</dt><dd>{{ username.trim() }}</dd></div>
        <div><dt>管理员邮箱</dt><dd>{{ email.trim().toLowerCase() }}</dd></div>
        <div><dt>角色</dt><dd>超级管理员</dd></div>
        <div><dt>密码</dt><dd>已设置（{{ password.length }} 位）</dd></div>
      </dl>
      <ul class="list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-muted-foreground">
        <li>确认后立即创建并锁定初始化，旧种子默认密码（如有）同时失效。</li>
        <li>密码不会以明文保存；忘记密码只能在本机用脚本 / 数据库恢复。</li>
        <li>完成后跳登录页，用新密码登录；自设密码无需再强制改密。</li>
      </ul>
      <label class="flex items-start gap-2 text-[13px] leading-relaxed">
        <Checkbox v-model="acknowledged" class="mt-0.5" :disabled="busy" />
        <span>我已妥善保存管理员密码，理解初始化完成后无法重复执行。</span>
      </label>

      <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

      <div class="flex gap-2">
        <Button type="button" variant="outline" class="auth-btn px-5" :disabled="busy" @click="phase = 'form'">
          返回修改
        </Button>
        <Button type="submit" class="auth-btn flex-1" :disabled="!canSubmit">
          <Loader2 v-if="busy" class="animate-spin" />
          <template v-else>
            确认初始化
            <ArrowRight />
          </template>
        </Button>
      </div>
    </form>

    <template v-if="phase !== 'locked' && phase !== 'done'" #links>
      <div class="auth-links">
        <NuxtLink to="/login">已有管理员？去登录</NuxtLink>
        <a :href="frontUrl()">
          <ArrowLeft class="size-3.5" />
          返回创作前台
        </a>
      </div>
    </template>
  </AuthShell>
</template>
