<template>
  <div class="grid gap-3" data-plugin-detail-layers>
    <!-- ① 状态一句话 -->
    <Card>
      <CardContent class="grid gap-2 p-4">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="text-[15px] font-semibold leading-snug text-foreground">{{ name }}</h3>
          <PluginStatusBadge :state="state" />
          <PluginPriceBadges :price-types="priceTypes" :pricing="pricing" />
        </div>
        <p v-if="statusMessage" class="text-[13px] leading-relaxed text-muted-foreground">{{ statusMessage }}</p>
        <p v-if="grantSourceLabel" class="text-[12px] text-muted-foreground">授权来源：{{ grantSourceLabel }}</p>
        <slot name="status-extra" />
        <!-- ② 主操作 -->
        <div v-if="$slots.actions" class="mt-1 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <slot name="actions" />
        </div>
      </CardContent>
    </Card>

    <!-- ③ 常用配置 -->
    <Card v-if="$slots.basic">
      <CardHeader class="p-4 pb-2">
        <CardTitle class="text-[14px]">常用配置</CardTitle>
        <p class="text-[12px] text-muted-foreground">配置只在这里改；授权拨动即时生效，表单改完点保存生效。</p>
      </CardHeader>
      <CardContent class="p-4 pt-2">
        <slot name="basic" />
      </CardContent>
    </Card>

    <!-- ④ 高级（折叠） -->
    <Card v-if="$slots.advanced">
      <details class="group">
        <summary class="cursor-pointer px-4 py-3.5 text-[14px] font-semibold text-foreground">
          高级
          <span class="ml-1 text-[12px] font-normal text-muted-foreground">{{ advancedHint || '平时不用看' }}</span>
        </summary>
        <div class="border-t border-border px-4 py-4">
          <slot name="advanced" />
        </div>
      </details>
    </Card>

    <!-- ⑤ 记录 -->
    <Card v-if="$slots.records">
      <CardHeader class="p-4 pb-2">
        <CardTitle class="text-[14px]">记录</CardTitle>
      </CardHeader>
      <CardContent class="p-4 pt-2">
        <slot name="records" />
      </CardContent>
    </Card>

    <slot name="footer" />
  </div>
</template>

<script setup lang="ts">
/**
 * plugin-core 规范层（管理端宿主适配）：详情五层骨架，与用户端同构。
 * ①状态一句话（含价格标识与授权来源）→②主操作→③常用配置→④高级折叠→⑤记录。
 * 宿主只往槽里拼装积木（授权/配置表单/引擎清单），不自创详情结构；
 * 管理端用 Card 替代用户端 Panel，是唯一的宿主差异。
 */
import type { PluginPriceType, PluginPricing, PluginState } from './model';

defineProps<{
  name: string;
  state: PluginState;
  statusMessage?: string;
  priceTypes: PluginPriceType[];
  pricing?: PluginPricing;
  grantSourceLabel?: string;
  advancedHint?: string;
}>();
</script>
