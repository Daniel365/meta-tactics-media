<script setup lang="ts">
import { ArrowLeft, ArrowRight, KeyRound, Loader2, UserRound } from 'lucide-vue-next'
import { AdminApiError } from '~/composables/useAdminApi'
import { frontUrl } from '~/utils/front-url'

definePageMeta({ layout: 'blank' })

const route = useRoute()
const auth = useAuth()
const toast = useToast()

const identifier = ref('')
const password = ref('')
const busy = ref(false)
const error = ref('')
/** 状态检查完之前不出登录表单：已登录跳目标、未初始化跳 setup，不闪表单（对齐官网 3200） */
const checked = ref(false)
const identifierEl = ref<{ $el?: HTMLInputElement } | null>(null)
const passwordEl = ref<{ focus?: () => void } | null>(null)

const canSubmit = computed(() => checked.value && !busy.value && !!identifier.value.trim() && !!password.value)

/** redirect 只允许站内路径，防开放重定向 */
function safeRedirect(): string {
  const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/'
  return redirect.startsWith('/') && !redirect.startsWith('//') && !redirect.startsWith('/\\') ? redirect : '/'
}

onMounted(async () => {
  try {
    // 中间件已查过一遍，这里 force 复查，覆盖会话刚过期/刚初始化的竞态
    if (await auth.fetchMe(true)) {
      await navigateTo(auth.mustChangePassword.value ? '/change-password' : safeRedirect())
      return
    }
    const setup = await auth.fetchSetupStatus()
    if (setup?.needs_setup) {
      await navigateTo('/setup')
      return
    }
  } catch {
    // 状态接口挂了也照常出登录表单，登录时后端会再报一次
  }
  checked.value = true
  await nextTick()
  identifierEl.value?.$el?.focus()
})

async function submit() {
  if (!canSubmit.value) return
  busy.value = true
  error.value = ''
  try {
    const admin = await auth.login(identifier.value.trim(), password.value)
    password.value = ''
    toast.success(`欢迎回来，${admin?.username ?? ''}`)
    await navigateTo(admin?.must_change_password ? '/change-password' : safeRedirect())
  } catch (e) {
    error.value = e instanceof AdminApiError ? e.message : '登录失败，请稍后重试'
    // 失败清密码、保留账号，回焦密码框直接重输
    password.value = ''
    await nextTick()
    passwordEl.value?.focus?.()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AuthShell
    title="进入后台"
    lead="管理员账号与前台用户账号是两套独立账号，可用管理员用户名或绑定的邮箱登录。"
  >
    <p v-if="!checked" class="auth-checking" role="status">
      <Loader2 class="size-4 animate-spin" />
      正在检查登录状态…
    </p>

    <form v-else class="auth-form" @submit.prevent="submit">
      <div class="auth-field">
        <Label for="identifier" class="auth-label">
          <UserRound class="size-3.5" />
          用户名或邮箱
        </Label>
        <Input
          id="identifier"
          ref="identifierEl"
          v-model="identifier"
          class="auth-input"
          placeholder="如 admin 或 admin@example.com"
          autocomplete="username"
          autocapitalize="off"
          spellcheck="false"
          :disabled="busy"
          @input="error = ''"
        />
      </div>
      <div class="auth-field">
        <Label for="password" class="auth-label">
          <KeyRound class="size-3.5" />
          密码
        </Label>
        <PasswordInput
          id="password"
          ref="passwordEl"
          v-model="password"
          class="auth-input"
          placeholder="请输入管理员密码"
          autocomplete="current-password"
          :disabled="busy"
          :aria-invalid="!!error"
          @input="error = ''"
        />
      </div>

      <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

      <Button type="submit" class="auth-submit" :disabled="!canSubmit">
        <Loader2 v-if="busy" class="animate-spin" />
        <template v-else>
          登录后台
          <ArrowRight />
        </template>
      </Button>
    </form>

    <template #links>
      <div class="auth-links">
        <NuxtLink to="/forgot-password">忘记密码？</NuxtLink>
        <NuxtLink to="/setup">首次部署？管理员初始化</NuxtLink>
        <a :href="frontUrl()">
          <ArrowLeft class="size-3.5" />
          返回创作前台
        </a>
      </div>
    </template>
  </AuthShell>
</template>
