<template>
  <main class="login-page">
    <a class="skip-link" href="#login-form">跳到登录表单</a>
    <div class="shell">
      <section class="showcase">
        <div class="brand">
          <div class="logo" aria-hidden="true">元</div>
          <b>元弈梦媒 MetaDream</b>
        </div>
        <p class="kicker">Creator Workspace</p>
        <h2>把想法，<br>写成明天的内容。</h2>
        <p class="lead">一个属于内容创作者的安静工作台。从热点洞察到多平台发布，用更少的干扰完成更完整的创作。</p>
        <div class="steps">
          <div class="step"><span class="num">01</span><div><b>选题灵感不漏掉</b><small>聚合真热点，给到可执行的切入角度</small></div></div>
          <div class="step"><span class="num">02</span><div><b>成稿与封面一条线</b><small>写作、视觉、一稿多吃，同处一处</small></div></div>
          <div class="step"><span class="num">03</span><div><b>复盘回到下一次选题</b><small>把每次发布沉淀为可复用的素材</small></div></div>
        </div>
        <div class="workflow"><strong>创作链路</strong>　选题 → 成稿 → 成片 → 封面 → 一稿多吃 → 复盘</div>
      </section>

      <section class="form-side">
        <h1>欢迎来到元弈梦媒</h1>
        <p class="sub">登录或注册，一次完成。没有账号？填邮箱即可自动创建。</p>
        <p v-if="refCode" class="invite-tip">已通过好友邀请进入：注册后将自动绑定邀请人，新用户可能获赠积分。</p>
        <p v-if="success" class="invite-tip" role="status">{{ success }}</p>

        <div class="tabs" role="tablist" aria-label="登录方式">
          <button type="button" role="tab" :aria-selected="tab === 'email'" :class="{ active: tab === 'email' }" @click="tab = 'email'">邮箱登录</button>
          <button type="button" role="tab" :aria-selected="tab === 'wechat'" :class="{ active: tab === 'wechat' }" @click="tab = 'wechat'">微信登录</button>
        </div>

        <form v-if="tab === 'email'" id="login-form" class="login-form" novalidate @submit.prevent="onEmailLogin">
          <div class="field">
            <label for="email">邮箱地址</label>
            <Input id="email" v-model="email" type="email" size="lg" placeholder="name@studio.example" autocomplete="email" required />
          </div>
          <div class="field">
            <label for="pwd">密码</label>
            <PasswordInput id="pwd" v-model="password" size="lg" placeholder="输入密码（至少 6 位）" autocomplete="current-password" required minlength="6" />
          </div>
          <p class="mode-tip">登录即注册：邮箱未注册过会自动为你创建账号与工作台。<NuxtLink class="forgot" to="/forgot-password">忘记密码？</NuxtLink></p>
          <p v-if="err" class="err" role="alert">{{ err }}</p>
          <button class="primary-btn" type="submit" :disabled="busy">{{ busy ? '请稍候…' : '登录 / 注册' }}</button>
        </form>

        <div v-else id="login-form" class="login-form wechat-pane">
          <div class="qr-card">
            <div class="qr-code" aria-hidden="true">
              <svg viewBox="0 0 100 100" width="100" height="100">
                <rect width="100" height="100" fill="#fff"/>
                <path fill="#1d1d20" d="M8 8h34v34H8zm6 6v22h22V14zm44-6h34v34H52zm6 6v22h22V14zM8 58h34v34H8zm6 6v22h22V64z"/>
                <path fill="#1d1d20" d="M52 58h8v8h-8zm12 0h8v8h-8zm12 0h8v8h-8zm-24 12h8v8h-8zm12 0h8v8h-8zm12 0h8v8h-8zm-24 12h8v8h-8zm12 0h8v8h-8zm12 0h8v8h-8z"/>
              </svg>
            </div>
            <div>
              <strong>微信扫码登录</strong>
              <p>扫码或点击下方按钮，即可自动创建账号并进入工作台。</p>
              <p v-if="ticketStatus" class="mode-tip">扫码状态：{{ ticketStatusText }}</p>
            </div>
          </div>
          <p v-if="err" class="err" role="alert">{{ err }}</p>
          <button class="primary-btn" type="button" :disabled="busy" @click="onWechatLogin">
            {{ busy ? '正在进入…' : '微信一键登录 / 注册（演示）' }}
          </button>
        </div>

        <p class="foot">继续即表示同意 服务条款 与 隐私政策。</p>
        <NuxtLink class="back" to="/today">← 返回工作台（演示模式）</NuxtLink>
      </section>
    </div>
  </main>
</template>

<script setup lang="ts">
import { watchTicket } from '~/stores/realtime';

definePageMeta({ layout: false });

const api = useApi();
const route = useRoute();
const tab = ref<'email' | 'wechat'>('email');
const email = ref('');
const password = ref('');
const busy = ref(false);
const err = ref('');
const success = ref('');
// 推广链接带来的邀请码（?ref=推广码），登录/注册时带给后端自动绑定邀请人
const refCode = (Array.isArray(route.query.ref) ? route.query.ref[0] : route.query.ref)?.toString().trim() ?? '';

const finish = async (res?: any) => {
  const inviteBonus = Number(res?.invite_bonus ?? 0);
  if (inviteBonus > 0) {
    success.value = `邀请奖励已到账：获赠 ${inviteBonus} 积分`;
    notify(success.value);
    // 留一点时间让用户看清到账提示再跳转
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  // 登录后重新拉会话，写入 me/workspace，再回跳来源页
  await loadSession();
  const redirect = String(route.query.redirect ?? '/agent?tab=today');
  await navigateTo(redirect, { replace: true });
};

const onEmailLogin = async () => {
  err.value = '';
  success.value = '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { err.value = '请输入有效的邮箱地址'; return; }
  if (password.value.length < 6) { err.value = '密码至少 6 位'; return; }
  busy.value = true;
  try {
    const res = await api.post('/auth/email/login', {
      email: email.value.trim().toLowerCase(),
      password: password.value,
      ...(refCode ? { ref: refCode } : {}),
    });
    await finish(res);
  } catch (e: any) {
    err.value = e?.data?.message ?? e?.message ?? '登录失败，请重试';
  } finally {
    busy.value = false;
  }
};

// 扫码票据：建票据后经 /ticket 匿名通道监听状态（替代轮询），确认后单次兑换会话
const ticketId = ref('');
const ticketStatus = ref('');
const ticketStatusText = computed(() =>
  ({ pending: '等待扫码确认…', confirmed: '已确认，正在进入…', expired: '二维码已过期，请刷新页面', used: '已登录' })[ticketStatus.value] ?? ticketStatus.value,
);
let stopWatchTicket: (() => void) | null = null;
watch(tab, async (t) => {
  stopWatchTicket?.(); stopWatchTicket = null;
  if (t !== 'wechat') return;
  try {
    const res = await api.post<any>('/auth/ticket', { kind: 'wechat_login' });
    ticketId.value = String(res?.ticket ?? '');
    ticketStatus.value = 'pending';
    if (ticketId.value) {
      stopWatchTicket = watchTicket(ticketId.value, async (status) => {
        ticketStatus.value = status;
        if (status === 'confirmed' && !busy.value) {
          try {
            await api.post(`/auth/ticket/${ticketId.value}/exchange`, {});
            await finish();
          } catch { /* 演示按钮路径已登录时兑换失败不阻断 */ }
        }
      });
    }
  } catch { /* 票据通道不可用时演示按钮仍可登录 */ }
});
onBeforeUnmount(() => stopWatchTicket?.());

const onWechatLogin = async () => {
  err.value = '';
  success.value = '';
  busy.value = true;
  try {
    // 演示环境用本地生成的 code 模拟微信授权；真实接入时换成微信开放平台回调 code
    let code = localStorage.getItem('metadream-wx-code') ?? '';
    if (!code) {
      code = `wx.demo.${Date.now()}.${Math.random().toString(36).slice(2)}`;
      localStorage.setItem('metadream-wx-code', code);
    }
    const res = await api.post('/auth/wechat/login', { code, ...(refCode ? { ref: refCode } : {}) });
    // 演示扫码确认：把当前票据标记 confirmed，桌面端监听到后兑换（同账号）
    if (ticketId.value) {
      try { await api.post(`/auth/ticket/${ticketId.value}/confirm`, {}); } catch { /* 不阻断登录 */ }
    }
    await finish(res);
  } catch (e: any) {
    err.value = e?.data?.message ?? e?.message ?? '微信登录失败，请重试';
  } finally {
    busy.value = false;
  }
};
</script>

<style scoped>
:global(html), :global(body) { background: #faf9f6; }
.login-page{--paper:#faf9f6;--ink:#1d1d20;--muted:#6b6b73;--line:#e6e4de;--primary:#2f6df6;--font-serif:"Songti SC","Noto Serif SC",Georgia,serif;
  min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--paper);color:var(--ink);
  background-image:radial-gradient(900px circle at 12% 14%,rgba(47,109,246,.07),transparent 60%);font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
.skip-link{position:fixed;left:12px;top:-60px;z-index:10;background:var(--ink);color:#fff;padding:10px 14px;border-radius:8px;font-size:13px;font-weight:700;text-decoration:none;transition:top .2s}
.skip-link:focus{top:12px}
.shell{position:relative;width:min(100%,960px);display:grid;grid-template-columns:1.1fr .9fr;background:#fff;border:1px solid var(--line);border-radius:20px;box-shadow:0 22px 70px rgba(28,26,20,.08);overflow:hidden;animation:rise .7s cubic-bezier(.2,.8,.2,1) both}
@keyframes rise{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
.showcase{padding:46px 44px;background:linear-gradient(160deg,#fff 0%,#fcfbf8 100%);border-right:1px solid var(--line);display:flex;flex-direction:column;min-height:520px}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:auto}
.logo{width:32px;height:32px;border-radius:9px;background:#1d1d20;color:#fff;display:grid;place-items:center;font-family:var(--font-serif);font-size:15px;font-weight:700}
.brand b{font-family:var(--font-serif);font-size:15px}
.kicker{font:600 10px/1 Inter,sans-serif;letter-spacing:.16em;text-transform:uppercase;color:var(--primary);margin:36px 0 12px}
.showcase h2{font-family:var(--font-serif);font-size:39px;line-height:1.22;letter-spacing:-.035em;margin-bottom:16px}
.lead{color:var(--muted);font-size:13.5px;line-height:1.8;max-width:400px}
.steps{display:grid;gap:13px;margin-top:26px}
.step{display:flex;gap:12px;align-items:flex-start}
.num{width:25px;height:25px;flex:none;border-radius:7px;background:#f0eee8;border:1px solid var(--line);display:grid;place-items:center;font:600 11px Inter,sans-serif;color:#6a675e}
.step div{padding-top:3px}.step b{display:block;font-size:12.5px;margin-bottom:2px}.step small{font-size:11.5px;color:#8a8992;line-height:1.55}
.workflow{margin-top:auto;padding-top:28px;color:#8d8b84;font-size:11.5px;line-height:1.8}
.workflow strong{color:#56545c;font-weight:600}
.form-side{padding:46px 40px;display:flex;flex-direction:column;justify-content:center}
.form-side h1{font-family:var(--font-serif);font-size:25px;letter-spacing:-.02em;margin-bottom:7px}
.sub{color:var(--muted);font-size:12.5px;margin-bottom:24px;line-height:1.6}
.tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;background:#f4f3ef;border:1px solid var(--line);border-radius:10px;margin-bottom:22px}
.tabs button{height:38px;border:0;border-radius:7px;background:transparent;color:var(--muted);font-size:13px;font-weight:600;cursor:pointer;transition:.2s}
.tabs button.active{background:#fff;color:var(--ink);box-shadow:0 1px 4px rgba(28,26,20,.08)}
.login-form{display:grid;gap:14px}
.field{display:grid;gap:8px}
.field label{font-size:12px;font-weight:600;color:#55545c}
.field :deep(input){height:44px;border-radius:9px;border:1px solid #dedbd3;background:#fff;padding:0 13px;color:var(--ink);font-size:13px;outline:none;transition:.2s}
.field :deep(input)::placeholder{color:#a3a19a}
.field :deep(input):focus{border-color:var(--primary);box-shadow:0 0 0 3px rgba(47,109,246,.12)}
.mode-tip{font-size:11.5px;color:var(--muted);line-height:1.6;margin-top:-4px}
.forgot{float:right;color:var(--primary);text-decoration:none;font-weight:600}
.forgot:hover{text-decoration:underline}
.err{font-size:12px;color:#c0392b;background:#fdf0ee;border:1px solid #f5d5d0;padding:8px 10px;border-radius:8px}
.invite-tip{font-size:12px;color:#1e7a46;background:#eef7f1;border:1px solid #cfe8d8;padding:8px 10px;border-radius:8px;line-height:1.6;margin:-12px 0 16px}
.primary-btn{min-height:48px;border:0;border-radius:9px;cursor:pointer;color:#fff;font-weight:650;font-size:13.5px;background:var(--ink);box-shadow:0 8px 22px rgba(29,29,32,.16);transition:.2s}
.primary-btn:hover:not(:disabled){background:#34343a;transform:translateY(-2px)}
.primary-btn:disabled{opacity:.6;cursor:wait}
.wechat-pane{gap:16px}
.qr-card{display:flex;gap:16px;align-items:center;border:1px solid var(--line);border-radius:12px;padding:16px;background:#fcfbf8}
.qr-code{width:100px;height:100px;flex:none;border:1px solid var(--line);border-radius:8px;background:#fff;display:grid;place-items:center}
.qr-card strong{font-size:13.5px}
.qr-card p{font-size:11.5px;color:var(--muted);line-height:1.6;margin-top:4px}
.foot{text-align:center;color:#918f88;font-size:11px;line-height:1.7;margin-top:20px}
.back{text-align:center;color:var(--muted);font-size:11.5px;text-decoration:none;margin-top:8px}
.back:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--primary);outline-offset:3px}
@media(max-width:820px){.shell{grid-template-columns:1fr;width:min(100%,420px)}.showcase{display:none}.form-side{padding:34px}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
</style>
