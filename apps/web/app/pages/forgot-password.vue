<template>
  <main class="login-page">
    <div class="shell">
      <section class="showcase">
        <div class="brand">
          <div class="logo" aria-hidden="true">元</div>
          <b>元弈梦媒 MetaDream</b>
        </div>
        <p class="kicker">Account Recovery</p>
        <h2>忘了密码，<br>用邮箱找回来。</h2>
        <p class="lead">填写注册邮箱，我们会发送一条重置链接。链接限时有效且只能使用一次，重置后所有设备需要重新登录。</p>
        <div class="workflow"><strong>找回流程</strong>　填写邮箱 → 查收邮件 → 打开链接设新密码 → 重新登录</div>
      </section>

      <section class="form-side">
        <h1>忘记密码</h1>
        <p class="sub">输入你的账号邮箱，重置链接会发到这个邮箱。</p>

        <p v-if="mailConfigured === false" class="notice" role="alert">
          邮件服务尚未配置，暂时无法通过邮箱找回密码，请联系管理员处理。
        </p>

        <div v-if="sent" class="sent" role="status">
          <strong>请查收邮箱</strong>
          <p>{{ sentMessage }}</p>
          <p class="sent-tip">没收到？先看垃圾箱；仍没有的话，等冷却结束后再重新发送。</p>
          <button class="ghost-btn" type="button" :disabled="busy || cooldown > 0" @click="onSubmit">
            {{ cooldown > 0 ? `重新发送（${cooldown} 秒后）` : busy ? '发送中…' : '重新发送' }}
          </button>
        </div>

        <form v-else class="login-form" novalidate @submit.prevent="onSubmit">
          <div class="field">
            <label for="email">邮箱地址</label>
            <Input id="email" v-model="email" type="email" size="lg" placeholder="name@studio.example" autocomplete="email" required />
          </div>
          <p v-if="err" class="err" role="alert">{{ err }}</p>
          <button class="primary-btn" type="submit" :disabled="busy || mailConfigured === false">
            {{ busy ? '发送中…' : mailConfigured === false ? '邮件未配置，暂不可用' : '发送重置链接' }}
          </button>
        </form>

        <NuxtLink class="back" to="/login">← 返回登录</NuxtLink>
      </section>
    </div>
  </main>
</template>

<script setup lang="ts">
definePageMeta({ layout: false });

const api = useApi();
const email = ref('');
const busy = ref(false);
const err = ref('');
const sent = ref(false);
const sentMessage = ref('');
const cooldown = ref(0);
const mailConfigured = ref<boolean | null>(null);
let cooldownTimer: ReturnType<typeof setInterval> | undefined;

const startCooldown = (seconds: number) => {
  cooldown.value = Math.max(0, Math.ceil(seconds));
  if (cooldownTimer) clearInterval(cooldownTimer);
  if (cooldown.value <= 0) return;
  cooldownTimer = setInterval(() => {
    cooldown.value -= 1;
    if (cooldown.value <= 0 && cooldownTimer) clearInterval(cooldownTimer);
  }, 1000);
};

onMounted(async () => {
  try {
    const status = await api.get('/auth/password/reset-status');
    mailConfigured.value = status?.mail_configured !== false;
  } catch {
    // 状态接口不可达时不预先禁用，提交时以后端响应为准
    mailConfigured.value = null;
  }
});

onBeforeUnmount(() => {
  if (cooldownTimer) clearInterval(cooldownTimer);
});

const onSubmit = async () => {
  err.value = '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { err.value = '请输入有效的邮箱地址'; return; }
  busy.value = true;
  try {
    const res = await api.post('/auth/password/forgot', { email: email.value.trim().toLowerCase() });
    sent.value = true;
    sentMessage.value = res?.message ?? '如果该邮箱已注册，我们已发送重置链接，请查收邮箱（含垃圾箱）。';
    startCooldown(60);
  } catch (e: any) {
    const code = e?.data?.code;
    if (code === 'MAIL_NOT_CONFIGURED') mailConfigured.value = false;
    if (code === 'RATE_LIMITED') startCooldown(Number(e?.data?.retry_after_seconds ?? 60));
    err.value = e?.data?.message ?? e?.message ?? '发送失败，请稍后重试';
    // 已进入「请查收」状态后重发被限流，提示留在原地展示
    if (sent.value) sentMessage.value = err.value;
  } finally {
    busy.value = false;
  }
};
</script>

<style scoped>
:global(html), :global(body) { background: #faf9f6; }
.login-page{--paper:#faf9f6;--ink:#1d1d20;--muted:#6b6b73;--line:#e6e4de;--primary:#2f6df6;--font-serif:"Songti SC","Noto Serif SC",Georgia,serif;
  min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--paper);color:var(--ink);font-size:14px;
  background-image:radial-gradient(900px circle at 12% 14%,rgba(47,109,246,.07),transparent 60%);font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
.shell{position:relative;width:min(100%,960px);display:grid;grid-template-columns:1.1fr .9fr;background:#fff;border:1px solid var(--line);border-radius:20px;box-shadow:0 22px 70px rgba(28,26,20,.08);overflow:hidden;animation:rise .7s cubic-bezier(.2,.8,.2,1) both}
@keyframes rise{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
.showcase{padding:46px 44px;background:linear-gradient(160deg,#fff 0%,#fcfbf8 100%);border-right:1px solid var(--line);display:flex;flex-direction:column;min-height:520px}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:auto}
.logo{width:32px;height:32px;border-radius:9px;background:#1d1d20;color:#fff;display:grid;place-items:center;font-family:var(--font-serif);font-size:15px;font-weight:700}
.brand b{font-family:var(--font-serif);font-size:15px}
.kicker{font:600 10px/1 Inter,sans-serif;letter-spacing:.16em;text-transform:uppercase;color:var(--primary);margin:36px 0 12px}
.showcase h2{font-family:var(--font-serif);font-size:39px;line-height:1.22;letter-spacing:-.035em;margin-bottom:16px}
.lead{color:var(--muted);font-size:14px;line-height:1.8;max-width:400px}
.workflow{margin-top:auto;padding-top:28px;color:#8d8b84;font-size:12.5px;line-height:1.8}
.workflow strong{color:#56545c;font-weight:600}
.form-side{padding:46px 40px;display:flex;flex-direction:column;justify-content:center}
.form-side h1{font-family:var(--font-serif);font-size:25px;letter-spacing:-.02em;margin-bottom:7px}
.sub{color:var(--muted);font-size:14px;margin-bottom:24px;line-height:1.6}
.login-form{display:grid;gap:14px}
.field{display:grid;gap:8px}
.field label{font-size:13px;font-weight:600;color:#55545c}
.field :deep(input){height:44px;border-radius:9px;border:1px solid #dedbd3;background:#fff;padding:0 13px;color:var(--ink);font-size:14px;outline:none;transition:.2s}
.field :deep(input)::placeholder{color:#a3a19a}
.field :deep(input):focus{border-color:var(--primary);box-shadow:0 0 0 3px rgba(47,109,246,.12)}
.err{font-size:13px;color:#c0392b;background:#fdf0ee;border:1px solid #f5d5d0;padding:8px 10px;border-radius:8px;line-height:1.6}
.notice{font-size:13px;color:#8a5a12;background:#fdf6e7;border:1px solid #f0dfba;padding:10px 12px;border-radius:8px;line-height:1.7;margin-bottom:18px}
.sent{display:grid;gap:12px;font-size:14px;line-height:1.75;color:#3d3d44;background:#eef7f1;border:1px solid #cfe8d8;padding:16px;border-radius:12px}
.sent strong{font-size:15px;color:#1e7a46}
.sent-tip{color:var(--muted);font-size:13px}
.primary-btn{min-height:48px;border:0;border-radius:9px;cursor:pointer;color:#fff;font-weight:650;font-size:14px;background:var(--ink);box-shadow:0 8px 22px rgba(29,29,32,.16);transition:.2s}
.primary-btn:hover:not(:disabled){background:#34343a;transform:translateY(-2px)}
.primary-btn:disabled{opacity:.6;cursor:not-allowed}
.ghost-btn{min-height:42px;border:1px solid var(--line);border-radius:9px;cursor:pointer;background:#fff;color:var(--ink);font-size:14px;font-weight:600;transition:.2s}
.ghost-btn:hover:not(:disabled){border-color:#c9c6bc}
.ghost-btn:disabled{opacity:.6;cursor:not-allowed}
.back{text-align:center;color:var(--muted);font-size:13px;text-decoration:none;margin-top:18px}
.back:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--primary);outline-offset:3px}
@media(max-width:820px){.shell{grid-template-columns:1fr;width:min(100%,420px)}.showcase{display:none}.form-side{padding:34px}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
</style>
