<template>
  <main class="login-page">
    <div class="shell">
      <section class="showcase">
        <div class="brand">
          <div class="logo" aria-hidden="true">元</div>
          <b>元弈梦媒 MetaDream</b>
        </div>
        <p class="kicker">Account Recovery</p>
        <h2>设置一个<br>新密码。</h2>
        <p class="lead">重置成功后，这个账号在所有设备上的登录都会失效，请用新密码重新登录。</p>
        <div class="workflow"><strong>安全提示</strong>　重置链接只能使用一次，不要把链接转发给任何人。</div>
      </section>

      <section class="form-side">
        <h1>重置密码</h1>
        <p class="sub">为你的账号设置新密码（至少 6 位）。</p>

        <div v-if="!token && !done" class="notice" role="alert">
          这个重置链接不完整或已失效，请重新申请找回。
          <NuxtLink to="/forgot-password">去申请重置链接</NuxtLink>
        </div>

        <div v-else-if="done" class="sent" role="status">
          <strong>密码已重置</strong>
          <p>请使用新密码重新登录。</p>
          <NuxtLink class="primary-link" to="/login">去登录</NuxtLink>
        </div>

        <form v-else class="login-form" novalidate @submit.prevent="onSubmit">
          <div class="field">
            <label for="new-pwd">新密码</label>
            <PasswordInput id="new-pwd" v-model="newPassword" size="lg" placeholder="输入新密码（至少 6 位）" autocomplete="new-password" required minlength="6" />
          </div>
          <div class="field">
            <label for="confirm-pwd">确认新密码</label>
            <PasswordInput id="confirm-pwd" v-model="confirmPassword" size="lg" placeholder="再次输入新密码" autocomplete="new-password" required minlength="6" />
          </div>
          <p v-if="err" class="err" role="alert">
            {{ err }}
            <NuxtLink v-if="invalidToken" to="/forgot-password">重新申请找回</NuxtLink>
          </p>
          <button class="primary-btn" type="submit" :disabled="busy">{{ busy ? '重置中…' : '确认重置' }}</button>
        </form>

        <NuxtLink class="back" to="/login">← 返回登录</NuxtLink>
      </section>
    </div>
  </main>
</template>

<script setup lang="ts">
definePageMeta({ layout: false });

const api = useApi();
const route = useRoute();
const token = ref(String(Array.isArray(route.query.token) ? route.query.token[0] ?? '' : route.query.token ?? ''));
const newPassword = ref('');
const confirmPassword = ref('');
const busy = ref(false);
const err = ref('');
const invalidToken = ref(false);
const done = ref(false);

onMounted(() => {
  // 令牌读入内存后立刻从地址栏抹掉，避免留在浏览器历史/截图里
  if (token.value && import.meta.client) {
    window.history.replaceState(null, '', window.location.pathname);
  }
});

const onSubmit = async () => {
  err.value = '';
  invalidToken.value = false;
  if (newPassword.value.length < 6) { err.value = '密码至少 6 位'; return; }
  if (newPassword.value !== confirmPassword.value) { err.value = '两次输入的密码不一致'; return; }
  busy.value = true;
  try {
    await api.post('/auth/password/reset', {
      token: token.value,
      new_password: newPassword.value,
      confirm_password: confirmPassword.value,
    });
    newPassword.value = '';
    confirmPassword.value = '';
    token.value = '';
    done.value = true;
  } catch (e: any) {
    invalidToken.value = e?.data?.code === 'RESET_TOKEN_INVALID';
    err.value = e?.data?.message ?? e?.message ?? '重置失败，请稍后重试';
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
.err a{color:#c0392b;font-weight:600}
.notice{font-size:14px;color:#8a5a12;background:#fdf6e7;border:1px solid #f0dfba;padding:12px;border-radius:8px;line-height:1.7}
.notice a{color:#8a5a12;font-weight:600}
.sent{display:grid;gap:12px;font-size:14px;line-height:1.75;color:#3d3d44;background:#eef7f1;border:1px solid #cfe8d8;padding:16px;border-radius:12px}
.sent strong{font-size:15px;color:#1e7a46}
.primary-btn{min-height:48px;border:0;border-radius:9px;cursor:pointer;color:#fff;font-weight:650;font-size:14px;background:var(--ink);box-shadow:0 8px 22px rgba(29,29,32,.16);transition:.2s}
.primary-btn:hover:not(:disabled){background:#34343a;transform:translateY(-2px)}
.primary-btn:disabled{opacity:.6;cursor:wait}
.primary-link{display:grid;place-items:center;min-height:48px;border-radius:9px;color:#fff;font-weight:650;font-size:14px;background:var(--ink);text-decoration:none}
.back{text-align:center;color:var(--muted);font-size:13px;text-decoration:none;margin-top:18px}
.back:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--primary);outline-offset:3px}
@media(max-width:820px){.shell{grid-template-columns:1fr;width:min(100%,420px)}.showcase{display:none}.form-side{padding:34px}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
</style>
