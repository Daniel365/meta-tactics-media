<script setup lang="ts">
import { ArrowLeft, ArrowRight, CircleCheck, KeyRound, Loader2 } from 'lucide-vue-next'
import { frontUrl } from '~/utils/front-url'

definePageMeta({ layout: 'blank' })

const auth = useAuth()
const toast = useToast()

const oldPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const busy = ref(false)
const error = ref('')

const forced = computed(() => auth.mustChangePassword.value)
const username = computed(() => auth.admin.value?.username ?? '')

/** 沿用原改密规则（后端契约未改）：新密码至少 8 位、不能与当前相同、两次一致 */
const newOk = computed(
  () => newPassword.value.length >= 8 && !!oldPassword.value && newPassword.value !== oldPassword.value,
)
const confirmOk = computed(() => confirmPassword.value.length > 0 && confirmPassword.value === newPassword.value)
const canSubmit = computed(() => !!oldPassword.value && newOk.value && confirmOk.value && !busy.value)

async function submit() {
  if (!canSubmit.value) return
  error.value = ''
  if (!oldPassword.value) { error.value = '请输入当前密码'; return }
  if (newPassword.value.length < 8) { error.value = '新密码至少 8 位'; return }
  if (newPassword.value === oldPassword.value) { error.value = '新密码不能与当前密码相同'; return }
  if (newPassword.value !== confirmPassword.value) { error.value = '两次输入的新密码不一致'; return }
  busy.value = true
  try {
    await auth.changePassword(oldPassword.value, newPassword.value)
    oldPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    toast.success('密码已修改')
    await navigateTo('/')
  } catch (e: any) {
    error.value = e?.message ?? '修改失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AuthShell
    :title="forced ? '首次登录，请修改初始密码' : '修改管理员密码'"
    :lead="forced
      ? '种子管理员初始密码必须修改后才能使用后台其他功能。'
      : '修改后当前会话保持登录，其他会话可能需要重新登录。'"
    :badge="username ? `当前账号 ${username}` : undefined"
  >
    <form class="auth-form" @submit.prevent="submit">
      <div class="auth-field">
        <Label for="old-password" class="auth-label">
          <KeyRound class="size-3.5" />
          {{ forced ? '初始密码' : '当前密码' }}
        </Label>
        <PasswordInput
          id="old-password"
          v-model="oldPassword"
          class="auth-input"
          placeholder="请输入当前密码"
          autocomplete="current-password"
          :disabled="busy"
          @input="error = ''"
        />
      </div>
      <div class="auth-field">
        <Label for="new-password" class="auth-label">
          <KeyRound class="size-3.5" />
          新密码
        </Label>
        <PasswordInput
          id="new-password"
          v-model="newPassword"
          class="auth-input"
          placeholder="至少 8 位"
          autocomplete="new-password"
          :disabled="busy"
          :aria-invalid="newPassword.length > 0 && !newOk"
          @input="error = ''"
        />
        <small class="auth-hint" :class="{ 'is-ok': newOk }">
          <CircleCheck v-if="newOk" class="size-3.5" />
          至少 8 位，且不能与当前密码相同。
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

      <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

      <Button type="submit" class="auth-submit" :disabled="!canSubmit">
        <Loader2 v-if="busy" class="animate-spin" />
        <template v-else>
          确认修改
          <ArrowRight />
        </template>
      </Button>
    </form>

    <template #links>
      <div class="auth-links">
        <NuxtLink v-if="!forced" to="/">返回概览</NuxtLink>
        <button v-else type="button" @click="auth.logout()">退出登录</button>
        <a :href="frontUrl()">
          <ArrowLeft class="size-3.5" />
          返回创作前台
        </a>
      </div>
    </template>
  </AuthShell>
</template>
