<script setup lang="ts">
import { ArrowLeft, ArrowRight, CircleCheck, KeyRound, Loader2 } from 'lucide-vue-next'
import { AdminApiError } from '~/composables/useAdminApi'
import { frontUrl } from '~/utils/front-url'

definePageMeta({ layout: 'blank' })

const route = useRoute()
const api = useAdminApi()
const toast = useToast()

const token = ref(String(Array.isArray(route.query.token) ? route.query.token[0] ?? '' : route.query.token ?? ''))
const newPassword = ref('')
const confirmPassword = ref('')
const busy = ref(false)
const error = ref('')
const invalidToken = ref(false)
const done = ref(false)

/** 与管理员初始化同口径：新密码至少 10 位、两次一致（不能与用户名/邮箱相同由后端校验） */
const newOk = computed(() => newPassword.value.length >= 10)
const confirmOk = computed(() => confirmPassword.value.length > 0 && confirmPassword.value === newPassword.value)
const canSubmit = computed(() => !!token.value && newOk.value && confirmOk.value && !busy.value)

onMounted(() => {
  // 令牌读入内存后立刻从地址栏抹掉，避免留在浏览器历史/截图里
  if (token.value && import.meta.client) {
    window.history.replaceState(null, '', window.location.pathname)
  }
})

async function submit() {
  if (!canSubmit.value) return
  error.value = ''
  invalidToken.value = false
  busy.value = true
  try {
    await api.post(
      '/auth/password/reset',
      { token: token.value, new_password: newPassword.value, confirm_password: confirmPassword.value },
      { silent: true, noRedirectOn401: true },
    )
    newPassword.value = ''
    confirmPassword.value = ''
    token.value = ''
    done.value = true
    toast.success('管理员密码已重置，请重新登录')
  } catch (e) {
    error.value = e instanceof AdminApiError ? e.message : '重置失败，请稍后重试'
    invalidToken.value = error.value.includes('链接无效或已过期')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AuthShell
    title="重置管理员密码"
    lead="设置新的管理员密码。重置成功后，该账号在所有设备上的登录会话都会失效，请用新密码重新登录。"
  >
    <div v-if="done" class="auth-state" role="status">
      <span class="auth-state__icon is-ok"><CircleCheck class="size-6" /></span>
      <p><strong>密码已重置</strong></p>
      <p>请使用新密码登录后台。</p>
      <Button class="auth-btn w-full" @click="navigateTo('/login')">
        去登录
        <ArrowRight />
      </Button>
    </div>

    <div v-else-if="!token" class="auth-state" role="alert">
      <p><strong>重置链接不完整或已失效</strong></p>
      <p>请重新申请找回，或联系超级管理员处理。</p>
      <Button variant="outline" class="auth-btn w-full" @click="navigateTo('/forgot-password')">
        重新申请找回
      </Button>
    </div>

    <form v-else class="auth-form" @submit.prevent="submit">
      <div class="auth-field">
        <Label for="new-password" class="auth-label">
          <KeyRound class="size-3.5" />
          新密码
        </Label>
        <PasswordInput
          id="new-password"
          v-model="newPassword"
          class="auth-input"
          placeholder="至少 10 位"
          autocomplete="new-password"
          :disabled="busy"
          :aria-invalid="newPassword.length > 0 && !newOk"
          @input="error = ''"
        />
        <small class="auth-hint" :class="{ 'is-ok': newOk }">
          <CircleCheck v-if="newOk" class="size-3.5" />
          至少 10 位，且不能与用户名或绑定邮箱相同。
        </small>
      </div>
      <div class="auth-field">
        <Label for="confirm-password" class="auth-label">
          <KeyRound class="size-3.5" />
          确认新密码
        </Label>
        <PasswordInput
          id="confirm-password"
          v-model="confirmPassword"
          class="auth-input"
          placeholder="再次输入新密码"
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
          {{ confirmOk ? '两次输入一致。' : '两次输入的新密码不一致。' }}
        </small>
      </div>

      <p v-if="error" class="auth-error" role="alert">
        {{ error }}
        <NuxtLink v-if="invalidToken" to="/forgot-password">重新申请找回</NuxtLink>
      </p>

      <Button type="submit" class="auth-submit" :disabled="!canSubmit">
        <Loader2 v-if="busy" class="animate-spin" />
        <template v-else>
          确认重置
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
