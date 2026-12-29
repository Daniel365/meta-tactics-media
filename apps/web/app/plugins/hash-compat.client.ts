/** 兼容线上 hash 深链：#/writing → /writing。普通锚点（#sector-heating）不处理，交给页面滚动。 */
export default defineNuxtPlugin(() => {
  const router = useRouter();
  const raw = window.location.hash;
  if (!raw.startsWith('#/')) return;
  const hash = raw.replace(/^#\//, '');
  if (hash && !window.location.pathname.replace(/^\//, '').startsWith(hash.split('?')[0])) {
    router.replace(`/${hash}`);
  }
});
