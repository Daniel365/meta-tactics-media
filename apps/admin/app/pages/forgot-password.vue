<script setup lang="ts">
import { ArrowLeft, ArrowRight, CircleCheck, Loader2, Mail } from 'lucide-vue-next'
import { AdminApiError } from '~/composables/useAdminApi'
import { frontUrl } from '~/utils/front-url'

definePageMeta({ layout: 'blank' })

const api = useAdminApi()

const email = ref('')
const busy = ref(false)
const error = ref('')
const sent = ref(false)
const sentMessage = ref('')
const cooldown = ref(0)
/** null = 状态未知（接口不可达时不预先禁用，提交时以后端为准） */
const mailConfigured = ref<boolean | null>(null)
let cooldownTimer: ReturnType<typeof setInterval> | undefined

const canSubmit = computed(
  () => !busy.value && cooldown.value <= 0 && mailConfigured.value !== false
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim()),
)

function startCooldown(seconds: number) {
  cooldown.value = Math.max(0, Math.ceil(seconds))
  if (cooldownTimer) clearInterval(cooldownTimer)
  if (cooldown.value <= 0) return
  cooldownTimer = setInterval(() => {
    cooldown.value -= 1
    if (cooldown.value <= 0 && cooldownTimer) clearInterval(cooldownTimer)
  }, 1000)
}

onMounted(async () => {
  try {
    const status = await api.get('/auth/password/reset-status', { silent: true, noRedirectOn401: true })
    mailConfigured.value = status?.mail_configured !== false
  } catch {
    mailConfigured.value = null
  }
})

onBeforeUnmount(() => {
  if (cooldownTimer) clearInterval(cooldownTimer)
})

async function submit() {
  error.value = ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) {
    error.value = '请输入有效的邮箱地址'
    return
  }
  busy.value = true
  try {
    const res = await api.post(
      '/auth/password/forgot',
      { email: email.value.trim().toLowerCase() },
      { silent: true, noRedirectOn401: true },
    )
    sent.value = true
    sentMessage.value = res?.message ?? '如果该邮箱已绑定管理员账号，我们已发送重置链接，请查收邮箱（含垃圾箱）。'
    startCooldown(60)
  } catch (e) {
    const message = e instanceof AdminApiError ? e.message : '发送失败，请稍后重试'
    // 邮件未配置是系统状态：明示并禁用表单，不假装已发送
    if (message.includes('邮件服务尚未配置')) mailConfigured.value = false
    if (sent.value) sentMessage.value = message
    else error.value = message
    if (message.includes('过于频繁') || message.includes('今日上限')) startCooldown(60)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AuthShell
    title="找回管理员密码"
    lead="填写管理员账号绑定的邮箱，我们会发送重置链接。未绑定邮箱的管理员无法通过邮件找回，请联系超级管理员，或在本机运行管理员密码重置脚本。"
  >
    <p v-if="mailConfigured === false" class="auth-error" role="alert">
      邮件服务尚未配置，暂时无法通过邮箱找回管理员密码。请联系超级管理员，或在本机运行管理员密码重置脚本；配置入口在后台「配置中心 · 邮件 SMTP」。
    </p>

    <div v-else-if="sent" class="auth-state" role="status">
      <span class="auth-state__icon is-ok"><CircleCheck class="size-6" /></span>
      <p><strong>请查收邮箱</strong></p>
      <p>{{ sentMessage }}</p>
      <Button
        type="button"
        variant="outline"
        class="auth-btn w-full"
        :disabled="busy || cooldown > 0"
        @click="submit"
      >
        <Loader2 v-if="busy" class="animate-spin" />
        <template v-else>{{ cooldown > 0 ? `重新发送（${cooldown} 秒后）` : '重新发送' }}</template>
      </Button>
    </div>

    <form v-else class="auth-form" @submit.prevent="submit">
      <div class="auth-field">
        <Label for="email" class="auth-label">
          <Mail class="size-3.5" />
          绑定邮箱
        </Label>
        <Input
          id="email"
          v-model="email"
          type="email"
          class="auth-input"
          placeholder="如 admin@example.com"
          autocomplete="email"
          autocapitalize="off"
          spellcheck="false"
          :disabled="busy"
          @input="error = ''"
        />
        <small class="auth-hint">只有已绑定邮箱的管理员账号能收到重置链接，链接限时有效且只能使用一次。</small>
      </div>

      <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

      <Button type="submit" class="auth-submit" :disabled="!canSubmit">
        <Loader2 v-if="busy" class="animate-spin" />
        <template v-else>
          发送重置链接
          <ArrowRight />
        </template>
      </Button>
    </form>

    <template #links>
      <div class="auth-links">
        <NuxtLink to="/login">返回登录</NuxtLink>
        <a :href="frontUrl()">
          <ArrowLeft class="size-3.5" />
          返回创作前台
        </a>
      </div>
    </template>
  </AuthShell>
</template>
