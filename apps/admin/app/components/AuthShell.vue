<script setup lang="ts">
import { ShieldCheck } from 'lucide-vue-next'

/**
 * 后台鉴权页共用壳（login / setup / change-password），形态对齐官网 3200/admin：
 * 全屏居中单卡 + 径向渐变 + 64px 网格 mask + 右上光晕，品牌头 → H1 → 说明 →
 * 步骤条（可选）→ 表单 → 底部双链接，mono 页脚。
 * 配色只用本后台暖米玻璃令牌（main.css），不引入官网深色令牌。
 * 卡宽：login / change-password 420，setup 460（字段更多）。
 * 下方非 scoped 的 .auth-* 是三页共用的字段/按钮/提示样式，页面直接套类名。
 */
withDefaults(
  defineProps<{
    title: string
    lead?: string
    width?: 420 | 460
    /** 品牌头第二行 mono 小字 */
    brandSub?: string
    /** 品牌头右侧徽标文案（可选） */
    badge?: string
    footer?: string
  }>(),
  {
    width: 420,
    brandSub: 'METADREAM · ADMIN',
    footer: 'METADREAM ADMIN · USERNAME OR EMAIL LOGIN · SETUP LOCKED AFTER FIRST ADMIN',
  },
)
</script>

<template>
  <div class="auth-shell">
    <div class="auth-shell__grid" aria-hidden="true" />
    <div class="auth-shell__glow" aria-hidden="true" />

    <div class="auth-shell__card" :style="{ '--auth-w': `${width}px` }">
      <div class="auth-shell__head">
        <span class="auth-shell__mark"><ShieldCheck class="size-5" :stroke-width="1.9" /></span>
        <span class="auth-shell__meta">
          <strong>元弈梦媒 · 后台管理</strong>
          <small>{{ brandSub }}</small>
        </span>
        <Badge v-if="badge" variant="maintenance" class="ml-auto shrink-0">{{ badge }}</Badge>
      </div>

      <h1 class="auth-shell__title">{{ title }}</h1>
      <p v-if="lead" class="auth-shell__lead">{{ lead }}</p>

      <slot name="steps" />
      <slot />
      <slot name="links" />
    </div>

    <p class="auth-shell__foot">{{ footer }}</p>
  </div>
</template>

<style scoped>
.auth-shell {
  position: relative;
  min-height: 100svh;
  display: grid;
  place-items: center;
  padding: 40px 20px 80px;
  overflow: hidden;
  /* 暖米径向渐变：承接 body 氛围底再压一层，让网格/光晕有透光来源 */
  background: radial-gradient(120% 90% at 50% -10%, oklch(0.975 0.014 82 / 0.65) 0%, transparent 55%);
}
.auth-shell__grid {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0.55;
  background-image:
    linear-gradient(to right, var(--border-subtle) 1px, transparent 1px),
    linear-gradient(to bottom, var(--border-subtle) 1px, transparent 1px);
  background-size: 64px 64px;
  mask-image: radial-gradient(70% 60% at 50% 40%, #000 20%, transparent 100%);
  -webkit-mask-image: radial-gradient(70% 60% at 50% 40%, #000 20%, transparent 100%);
}
.auth-shell__glow {
  position: absolute;
  width: 640px;
  height: 640px;
  top: -260px;
  right: -180px;
  border-radius: 50%;
  pointer-events: none;
  background: radial-gradient(circle, var(--brand-soft), transparent 66%);
}
.auth-shell__card {
  position: relative;
  z-index: 1;
  width: min(var(--auth-w, 420px), 100%);
  padding: 32px 32px 26px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--surface-raised) 82%, transparent);
  backdrop-filter: blur(18px) saturate(1.25);
  -webkit-backdrop-filter: blur(18px) saturate(1.25);
  box-shadow: var(--shadow-md), inset 0 1px 0 oklch(1 0 0 / 0.55);
}
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .auth-shell__card { background: oklch(0.99 0.006 85); }
}
.auth-shell__head {
  display: flex;
  align-items: center;
  gap: 12px;
}
.auth-shell__mark {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border-radius: 11px;
  background: var(--brand);
  color: var(--brand-foreground);
  box-shadow: 0 14px 34px -14px var(--brand);
}
.auth-shell__meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.auth-shell__meta strong {
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--text-primary);
  white-space: nowrap;
}
.auth-shell__meta small {
  font-family: var(--font-mono-stack);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  color: var(--text-tertiary);
  white-space: nowrap;
}
.auth-shell__title {
  margin: 28px 0 0;
  font-size: 28px;
  line-height: 1.25;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}
.auth-shell__lead {
  margin: 8px 0 24px;
  font-size: 14px;
  line-height: 1.7;
  color: var(--text-secondary);
}
.auth-shell__foot {
  position: absolute;
  bottom: 26px;
  left: 16px;
  right: 16px;
  text-align: center;
  font-family: var(--font-mono-stack);
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--text-tertiary);
}
@media (max-width: 480px) {
  .auth-shell { padding: 24px 14px 72px; }
  .auth-shell__card { padding: 24px 20px 22px; }
  .auth-shell__title { font-size: 24px; }
}
</style>

<!-- 三页共用的字段样式（非 scoped，页面直接套类名；只用暖米令牌） -->
<style>
.auth-form { display: flex; flex-direction: column; gap: 14px; }
.auth-field { display: flex; flex-direction: column; gap: 8px; }
.auth-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-mono-stack);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-secondary);
}
.auth-input {
  height: 44px;
  border-radius: 10px;
  padding-inline: 12px;
  font-size: 14px;
  background: var(--field);
}
.auth-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-tertiary);
}
.auth-hint.is-error { color: var(--status-danger-strong); }
.auth-hint.is-ok { color: var(--status-success-strong); }
.auth-error {
  margin: -4px 0 0;
  padding: 9px 12px;
  border-radius: 8px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--status-danger-strong);
  background: var(--status-danger-soft);
  border: 1px solid color-mix(in oklab, var(--status-danger) 28%, transparent);
}
.auth-notice {
  margin: -4px 0 0;
  padding: 9px 12px;
  border-radius: 8px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-secondary);
  background: var(--surface-sunken);
  border: 1px solid var(--border-subtle);
}
.auth-submit {
  height: 44px;
  width: 100%;
  margin-top: 4px;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.auth-btn {
  height: 44px;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 600;
}
.auth-checking {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 18px;
  font-size: 12.5px;
  color: var(--text-tertiary);
}
.auth-links {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 18px;
  flex-wrap: wrap;
}
.auth-links a,
.auth-links button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--text-secondary);
  background: none;
  border: 0;
  padding: 0;
  cursor: pointer;
  transition: color 0.16s ease;
}
.auth-links a:hover,
.auth-links button:hover { color: var(--brand-strong); }
.auth-steps {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin: 0 0 20px;
  padding: 0;
  list-style: none;
  font-size: 12.5px;
  color: var(--text-tertiary);
}
.auth-steps li { display: flex; align-items: center; gap: 7px; }
.auth-steps li.is-now { font-weight: 600; color: var(--text-primary); }
.auth-steps li.is-done { color: var(--text-secondary); }
.auth-step-no {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  font-family: var(--font-mono-stack);
  font-size: 11px;
  background: var(--surface-sunken);
  color: var(--text-tertiary);
}
li.is-now .auth-step-no {
  background: var(--brand-soft);
  color: var(--brand-strong);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--brand) 40%, transparent);
}
li.is-done .auth-step-no { background: var(--brand); color: var(--brand-foreground); }
.auth-state { display: grid; gap: 14px; text-align: center; justify-items: center; }
.auth-state__icon {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: var(--surface-sunken);
  color: var(--text-secondary);
}
.auth-state__icon.is-ok { background: var(--status-success-soft); color: var(--status-success-strong); }
.auth-state p { font-size: 13px; line-height: 1.75; color: var(--text-secondary); }
.auth-state p strong { color: var(--text-primary); }
.auth-summary {
  display: grid;
  gap: 8px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--surface-sunken);
  border: 1px solid var(--border-subtle);
  font-size: 13px;
}
.auth-summary > div { display: flex; justify-content: space-between; gap: 16px; }
.auth-summary dt { flex-shrink: 0; color: var(--text-tertiary); }
.auth-summary dd { min-width: 0; text-align: right; font-weight: 500; color: var(--text-primary); overflow-wrap: anywhere; }
</style>
