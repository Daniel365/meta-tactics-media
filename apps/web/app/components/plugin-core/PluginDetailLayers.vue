<template>
  <div class="grid gap-4" data-plugin-detail-layers>
    <!-- ① 状态一句话 -->
    <Panel class="bg-card/80 backdrop-blur">
      <div class="grid gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-[16px] font-semibold leading-snug">{{ name }}</h2>
          <PluginStatusBadge :state="state" />
          <PluginPriceBadges :price-types="priceTypes" :pricing="pricing" />
        </div>
        <p v-if="statusMessage" class="text-[13px] leading-relaxed text-muted-foreground">{{ statusMessage }}</p>
        <p v-if="grantSourceLabel" class="text-[12px] text-muted-foreground">授权来源：{{ grantSourceLabel }}</p>
        <slot name="status-extra" />
      </div>
      <!-- ② 主操作 -->
      <div v-if="$slots.actions" class="mt-3.5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-3.5">
        <slot name="actions" />
      </div>
    </Panel>

    <!-- ③ 常用配置 -->
    <Panel v-if="$slots.basic" title="常用配置" class="bg-card/80 backdrop-blur">
      <slot name="basic" />
    </Panel>

    <!-- ④ 高级（折叠） -->
    <Panel v-if="$slots.advanced" class="bg-card/80 backdrop-blur" :padded="false">
      <details class="group">
        <summary class="cursor-pointer px-4 py-3.5 text-[14px] font-semibold sm:px-5">
          高级
          <span class="ml-1 text-[12px] font-normal text-muted-foreground">{{ advancedHint || '平时不用看' }}</span>
        </summary>
        <div class="border-t border-border/60 px-4 py-4 sm:px-5">
          <slot name="advanced" />
        </div>
      </details>
    </Panel>

    <!-- ⑤ 记录 -->
    <Panel v-if="$slots.records" title="记录" class="bg-card/80 backdrop-blur">
      <slot name="records" />
    </Panel>

    <slot name="footer" />
  </div>
</template>

<script setup lang="ts">
/**
 * plugin-core 规范层：详情五层骨架（规范 §5.1）。
 * ①状态一句话（含价格标识与授权来源）→②主操作→③常用配置→④高级折叠→⑤记录。
 * 宿主只往槽里拼装积木，不自创详情结构。
 */
import type { PluginPriceType, PluginPricing, PluginState } from '~/types/plugin';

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
