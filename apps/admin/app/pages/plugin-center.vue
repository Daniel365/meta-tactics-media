<script setup lang="ts">
import { frontUrl } from '~/utils/front-url'

/**
 * 插件中心入口（2026-12-24 定版）：后台不复制、不管控用户插件。
 * 管理员点开后到 3100 以普通用户账号使用（装桥/接引擎/开关模型与普通用户一样）；
 * 本页只放只读聚合巡检，不看单个用户配置/Key、不替用户开关。
 * 「管理插件」是另一条线（管理员自装巡检/研判），在 /plugins。
 */
const api = useAdminApi()
const aggregate = ref<any>({})
const error = ref('')
const userPluginCenter = computed(() => `${frontUrl()}/plugins`)
const userModels = computed(() => `${frontUrl()}/models`)

async function load() {
  try {
    const data = await api.get('/plugin-center', { silent: true })
    aggregate.value = data?.aggregate ?? {}
  } catch (e: any) {
    error.value = e?.message ?? '聚合读取失败'
  }
}
onMounted(load)
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="插件中心 ↗" desc="跳用户端以普通用户身份使用；后台只读聚合，不管控用户插件" />
    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard label="桥接组（聚合）" :value="aggregate.bridge_groups ?? 0" :hint="`${aggregate.bridge_models ?? 0} 个模型 · ${aggregate.bridge_users ?? 0} 位用户`" />
      <StatCard label="BYOK 供应商（聚合）" :value="aggregate.byok_instances ?? 0" :hint="`${aggregate.byok_models ?? 0} 个模型 · ${aggregate.byok_users ?? 0} 位用户`" />
      <StatCard label="平台模型" :value="aggregate.platform_models ?? 0" hint="模型中心维护" />
      <StatCard label="待认领存量" :value="aggregate.legacy_groups ?? 0" :hint="`${aggregate.legacy_models ?? 0} 个模型（legacy owner）`" />
    </div>
    <p v-if="error" class="text-[13px] text-destructive">{{ error }}</p>
    <Card>
      <CardHeader><CardTitle>以普通用户身份使用</CardTitle></CardHeader>
      <CardContent class="grid gap-3 text-[13px] leading-relaxed text-muted-foreground">
        <p>
          用户插件中心在用户端：本地 Agent 桥、浏览器一键发布由用户自行安装回连，桥接模型挂本人账号。
          管理员要用自己的桥，请打开用户端并用自己的<strong class="text-foreground">用户账号</strong>登录，
          与普通用户完全一样；后台账号不会成为模型 owner。
        </p>
        <p class="flex flex-wrap gap-2">
          <a :href="userPluginCenter" target="_blank" rel="noreferrer" class="font-medium text-foreground underline underline-offset-2">打开用户端插件中心（3100 /plugins）</a>
          <a :href="userModels" target="_blank" rel="noreferrer" class="font-medium text-foreground underline underline-offset-2">打开我的模型（3100 /models）</a>
        </p>
        <p>管理员绑定用户账号：尚未绑定（未绑定不假装可用；绑定方式待定版，见设计稿 §4.1）。</p>
        <p>与「管理插件」的区别：管理插件是管理员自装的后台扩展（巡检/研判/积分异常），只对本后台生效，见左侧「管理插件」。</p>
      </CardContent>
    </Card>
  </div>
</template>
