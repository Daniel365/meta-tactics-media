<script setup lang="ts">
import { KeyRound } from 'lucide-vue-next'

const auth = useAuth()
const toast = useToast()

const oldPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const busy = ref(false)
const error = ref('')

const forced = computed(() => auth.mustChangePassword.value)

async function submit() {
  error.value = ''
  if (!oldPassword.value) { error.value = '请输入当前密码'; return }
  if (newPassword.value.length < 8) { error.value = '新密码至少 8 位'; return }
  if (newPassword.value === oldPassword.value) { error.value = '新密码不能与当前密码相同'; return }
  if (newPassword.value !== confirmPassword.value) { error.value = '两次输入的新密码不一致'; return }
  busy.value = true
  try {
    await auth.changePassword(oldPassword.value, newPassword.value)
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
  <div class="mx-auto max-w-md">
    <PageHeader
      :title="forced ? '首次登录，请修改初始密码' : '修改管理员密码'"
      :desc="forced ? '种子管理员初始密码必须修改后才能使用后台其他功能。' : '修改后当前会话保持登录，其他会话可能需要重新登录。'"
    />
    <Card class="mt-5">
      <CardHeader>
        <CardTitle class="flex items-center gap-2"><KeyRound class="size-4" />{{ auth.admin.value?.username ?? '' }}</CardTitle>
      </CardHeader>
      <CardContent>
        <form class="grid gap-4" @submit.prevent="submit">
          <div class="grid gap-2">
            <Label required>{{ forced ? '初始密码' : '当前密码' }}</Label>
            <Input v-model="oldPassword" type="password" autocomplete="current-password" placeholder="请输入当前密码" />
          </div>
          <div class="grid gap-2">
            <Label required>新密码</Label>
            <Input v-model="newPassword" type="password" autocomplete="new-password" placeholder="至少 8 位" />
          </div>
          <div class="grid gap-2">
            <Label required>确认新密码</Label>
            <Input v-model="confirmPassword" type="password" autocomplete="new-password" placeholder="再次输入新密码" />
          </div>
          <p v-if="error" class="rounded-md bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{{ error }}</p>
          <div class="flex gap-2">
            <Button type="submit" :disabled="busy">{{ busy ? '提交中…' : '确认修改' }}</Button>
            <Button v-if="!forced" variant="outline" @click="navigateTo('/')">返回概览</Button>
          </div>
        </form>
      </CardContent>
    </Card>
  </div>
</template>
