<script setup lang="ts">
import { frontUrl } from '~/utils/front-url'

/**
 * 旧路径迁移说明（2026-12-23 定版）：插件中心属于用户端生态，管理端不管插件。
 * 系统只提供生态与接入规范，插件由用户自行安装到本机/浏览器后回连，
 * 管理端不配置、不上下架、不管控插件；本页不再有任何插件管控功能。
 * 指纹浏览器平台配置不在此页：去「系统运维」的 publish 配置组维护。
 */
const userPluginCenter = computed(() => `${frontUrl()}/plugins`)
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="插件中心已迁回用户端" desc="管理端不管插件：不配置、不上下架、不管控" />
    <Card>
      <CardHeader><CardTitle>请到用户端插件中心</CardTitle></CardHeader>
      <CardContent class="grid gap-3 text-[13px] leading-relaxed text-muted-foreground">
        <p>
          插件是用户端生态：系统只提供生态目录、安装入口与接入规范，不代装。
          本地 Agent 桥、浏览器一键发布是 George / 元弈提供的插件，任何人可自行下载安装到本机/浏览器后回连，
          功能由插件自己赋予，连接状态在用户端真实检测。
        </p>
        <p>
          <a
            :href="userPluginCenter"
            target="_blank"
            rel="noreferrer"
            class="font-medium text-foreground underline underline-offset-2"
          >打开用户端插件中心（3100 /plugins）</a>
        </p>
        <p>指纹浏览器平台配置（AdsPower / 比特浏览器 / MoreLogin 地址与凭据）请到「系统运维」维护，与插件无关。</p>
        <p><NuxtLink to="/system-ops" class="font-medium text-foreground underline underline-offset-2">去系统运维</NuxtLink></p>
      </CardContent>
    </Card>
  </div>
</template>
