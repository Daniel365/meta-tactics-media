<script setup lang="ts">
import { CircleCheck, Lock, MonitorSmartphone, ShieldCheck } from 'lucide-vue-next'
import { AdminApiError } from '~/composables/useAdminApi'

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
  if (!/^[A-Za-z0-9_.-]{2,32}$/.test(name)) return '用户名需为 2-32 位字母、数字、下划线、点或连字符'
  if (!mail) return '管理员邮箱必填'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) return '邮箱格式不正确'
  if (password.value.length < 10) return '管理员密码至少 10 位，建议字母、数字与符号混排'
  if (password.value.toLowerCase() === name.toLowerCase()) return '密码不能与用户名相同'
  if (password.value.toLowerCase() === mail) return '密码不能与邮箱相同'
  if (password.value !== confirmPassword.value) return '两次输入的密码不一致'
  return ''
}

function toConfirm() {
  error.value = validate()
  if (!error.value) phase.value = 'confirm'
}

async function submit() {
  error.value = validate()
  if (error.value) {
    phase.value = 'form'
    return
  }
  if (!acknowledged.value) {
    error.value = '请先确认已妥善保存管理员密码'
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
</script>

<template>
  <div class="grid min-h-screen place-items-center px-5 py-10">
    <div class="w-full max-w-[420px]">
      <div class="mb-5 flex items-center gap-3">
        <span class="grid size-10 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground">
          <ShieldCheck class="size-5" :stroke-width="1.9" />
        </span>
        <div class="min-w-0">
          <h1 class="text-[17px] font-semibold leading-tight">元弈梦媒 · 后台管理</h1>
          <p class="text-[12px] leading-tight text-primary">管理员初始化 · 仅本机</p>
        </div>
        <Badge variant="maintenance" class="ml-auto shrink-0">首次设置</Badge>
      </div>

      <ol v-if="phase === 'form' || phase === 'confirm' || phase === 'done'" class="mb-4 flex items-center gap-2 text-[12px]">
        <li
          v-for="(label, i) in steps"
          :key="label"
          class="flex items-center gap-2"
          :class="i <= stepIndex ? 'font-medium text-foreground' : 'text-muted-foreground'"
        >
          <span
            class="grid size-5 place-items-center rounded-full text-[11px]"
            :class="i < stepIndex
              ? 'bg-primary text-primary-foreground'
              : i === stepIndex
                ? 'bg-primary/15 text-primary ring-1 ring-primary/40'
                : 'bg-accent text-muted-foreground'"
          >{{ i + 1 }}</span>
          {{ label }}
          <span v-if="i < steps.length - 1" class="mx-1 h-px w-6 bg-border" aria-hidden="true" />
        </li>
      </ol>

      <Card>
      <CardContent class="p-5">
        <p v-if="phase === 'checking'" class="py-6 text-center text-[13px] text-muted-foreground">正在检测初始化状态…</p>

        <div v-else-if="phase === 'unavailable'" class="grid gap-4 text-center">
          <MonitorSmartphone class="mx-auto size-8 text-muted-foreground" />
          <p class="text-[13px] leading-relaxed text-muted-foreground">
            初始化仅限在部署机器本机完成（或后端服务尚未启动）。<br>
            请在本机浏览器打开后台，或确认 API（3101）已启动后刷新本页。
          </p>
          <div class="flex justify-center gap-2">
            <Button variant="outline" @click="navigateTo('/login')">去登录</Button>
            <Button @click="navigateTo('/setup', { replace: true })">刷新重试</Button>
          </div>
        </div>

        <div v-else-if="phase === 'locked'" class="grid gap-4 text-center">
          <Lock class="mx-auto size-8 text-muted-foreground" />
          <p class="text-[13px] leading-relaxed text-muted-foreground">
            管理员已初始化，初始化引导已锁定，无法重复创建超级管理员。<br>
            如需新增管理员，请登录后在「系统用户」中创建；忘记密码请在本机运行初始化脚本查看恢复说明。
          </p>
          <p class="text-[12px] text-muted-foreground">即将自动跳转…</p>
          <div class="flex justify-center">
            <Button @click="navigateTo(auth.isLoggedIn.value ? '/' : '/login')">
              {{ auth.isLoggedIn.value ? '返回后台' : '去登录' }}
            </Button>
          </div>
        </div>

        <div v-else-if="phase === 'done'" class="grid gap-4 text-center">
          <CircleCheck class="mx-auto size-8 text-primary" />
          <p class="text-[13px] leading-relaxed text-muted-foreground">
            超级管理员 <strong class="text-foreground">{{ username.trim() }}</strong> 已创建，初始化已锁定。<br>
            请用用户名或邮箱 <strong class="text-foreground">{{ email.trim().toLowerCase() }}</strong> 加刚设置的密码登录验证；登录后可在「系统用户」中再创建运营/财务账号。
          </p>
          <p class="text-[12px] text-muted-foreground">即将自动跳转登录页…</p>
          <div class="flex justify-center">
            <Button @click="navigateTo('/login')">去登录</Button>
          </div>
        </div>

        <form v-else-if="phase === 'form'" class="grid gap-4" @submit.prevent="toConfirm">
          <p class="text-[13px] leading-relaxed text-muted-foreground">
            尚未设置管理员凭据。创建首个超级管理员并绑定邮箱，
            之后可用用户名或邮箱登录；确认前旧的待初始化状态不会被改动。
          </p>
          <p v-if="reason === 'seed_default_password'" class="rounded-md bg-accent px-3 py-2 text-[13px] leading-relaxed text-muted-foreground">
            检测到旧版种子管理员仍为默认密码且未认领：在此设置新账号密码后，默认密码立即失效。
          </p>
          <div class="grid gap-2">
            <Label for="setup-username" required>管理员用户名</Label>
            <Input id="setup-username" v-model="username" placeholder="如 admin" autocomplete="username" />
            <p class="text-[12px] text-muted-foreground">2-32 位字母、数字、下划线、点或连字符；与前台用户账号是两套独立账号。</p>
          </div>
          <div class="grid gap-2">
            <Label for="setup-email" required>管理员邮箱</Label>
            <Input id="setup-email" v-model="email" type="email" placeholder="如 admin@example.com" autocomplete="email" />
            <p class="text-[12px] text-muted-foreground">绑定后可用邮箱或用户名登录后台。</p>
          </div>
          <div class="grid gap-2">
            <Label for="setup-password" required>管理员密码</Label>
            <Input id="setup-password" v-model="password" type="password" placeholder="至少 10 位" autocomplete="new-password" />
          </div>
          <div class="grid gap-2">
            <Label for="setup-confirm" required>确认密码</Label>
            <Input id="setup-confirm" v-model="confirmPassword" type="password" placeholder="再次输入密码" autocomplete="new-password" />
          </div>
          <p v-if="error" class="rounded-md bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{{ error }}</p>
          <Button type="submit" class="w-full">下一步：确认</Button>
        </form>

        <form v-else class="grid gap-4" @submit.prevent="submit">
          <dl class="grid gap-2 rounded-md bg-accent px-3 py-3 text-[13px]">
            <div class="flex justify-between"><dt class="text-muted-foreground">管理员用户名</dt><dd class="font-medium">{{ username.trim() }}</dd></div>
            <div class="flex justify-between gap-4"><dt class="shrink-0 text-muted-foreground">管理员邮箱</dt><dd class="min-w-0 break-all text-right font-medium">{{ email.trim().toLowerCase() }}</dd></div>
            <div class="flex justify-between"><dt class="text-muted-foreground">角色</dt><dd class="font-medium">超级管理员</dd></div>
            <div class="flex justify-between"><dt class="text-muted-foreground">密码</dt><dd class="font-medium">已设置（{{ password.length }} 位）</dd></div>
          </dl>
          <ul class="list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-muted-foreground">
            <li>确认后立即创建并锁定初始化，旧种子默认密码（如有）同时失效。</li>
            <li>密码不会以明文保存；忘记密码只能在本机用脚本/数据库恢复。</li>
            <li>完成后跳登录页，用新密码登录；自设密码无需再强制改密。</li>
          </ul>
          <label class="flex items-start gap-2 text-[13px] leading-relaxed">
            <Checkbox v-model="acknowledged" class="mt-0.5" />
            <span>我已妥善保存管理员密码，理解初始化完成后无法重复执行。</span>
          </label>
          <p v-if="error" class="rounded-md bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{{ error }}</p>
          <div class="flex gap-2">
            <Button type="button" variant="outline" :disabled="busy" @click="phase = 'form'">返回修改</Button>
            <Button type="submit" class="flex-1" :disabled="busy">{{ busy ? '初始化中…' : '确认初始化' }}</Button>
          </div>
        </form>
      </CardContent>
      </Card>

      <p class="mt-4 text-center text-[12px] leading-relaxed text-muted-foreground">
        初始化只对本机开放；完成后任何来源都不能再次进入本页改凭据。
      </p>
    </div>
  </div>
</template>
