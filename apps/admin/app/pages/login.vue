<script setup lang="ts">
import { ShieldCheck } from 'lucide-vue-next'
import { AdminApiError } from '~/composables/useAdminApi'

definePageMeta({ layout: 'blank' })

const route = useRoute()
const auth = useAuth()
const toast = useToast()

const identifier = ref('')
const password = ref('')
const busy = ref(false)
const error = ref('')

async function submit() {
  if (!identifier.value.trim() || !password.value) {
    error.value = '请输入管理员用户名/邮箱和密码'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const admin = await auth.login(identifier.value.trim(), password.value)
    toast.success(`欢迎回来，${admin?.username ?? ''}`)
    if (admin?.must_change_password) {
      await navigateTo('/change-password')
    } else {
      const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/'
      await navigateTo(redirect.startsWith('/') && !redirect.startsWith('//') ? redirect : '/')
    }
  } catch (e) {
    error.value = e instanceof AdminApiError ? e.message : '登录失败，请稍后重试'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center p-4">
    <Card class="w-full max-w-sm">
      <CardHeader class="space-y-2 text-center">
        <div class="mx-auto flex size-11 items-center justify-center rounded-full bg-accent">
          <ShieldCheck class="size-5 text-primary" />
        </div>
        <CardTitle class="text-lg">元弈梦媒 · 后台管理</CardTitle>
        <p class="text-[13px] leading-relaxed text-muted-foreground">
          管理员账号与前台用户账号是<strong class="text-foreground">两套独立账号</strong>，<br>
          可用管理员用户名或绑定的邮箱登录。
        </p>
      </CardHeader>
      <CardContent>
        <form class="grid gap-4" @submit.prevent="submit">
          <div class="grid gap-2">
            <Label for="identifier" required>用户名或邮箱</Label>
            <Input id="identifier" v-model="identifier" placeholder="如 admin 或 admin@example.com" autocomplete="username" />
          </div>
          <div class="grid gap-2">
            <Label for="password" required>密码</Label>
            <Input id="password" v-model="password" type="password" placeholder="请输入管理员密码" autocomplete="current-password" />
          </div>
          <p v-if="error" class="rounded-md bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{{ error }}</p>
          <Button type="submit" class="w-full" :disabled="busy">{{ busy ? '登录中…' : '登录后台' }}</Button>
          <p class="text-center text-[12px] leading-relaxed text-muted-foreground">
            首次部署尚未初始化时，本机打开将自动进入管理员初始化引导。
          </p>
        </form>
      </CardContent>
    </Card>
  </div>
</template>
