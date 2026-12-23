#!/bin/zsh
# 元弈梦媒管理员密码本机重置（双击入口）：忘记已初始化管理员密码时用。
# 新密码只在本窗口隐藏输入，不要发到聊天里。
cd "$(dirname "$0")/.." || exit 1
echo "元弈梦媒 · 管理员密码重置（仅本机）"
echo "说明：3102 /setup 已初始化后锁定，不能靠重新初始化改密码；本脚本备份后重置。"
echo
node scripts/reset-admin-password.mjs
status=$?
echo
if [ $status -eq 0 ]; then
  echo "重置完成。打开 http://127.0.0.1:3102/login 登录验证。"
else
  echo "未完成（退出码 $status），看上方错误；未确认成功前不要反复改库。"
fi
echo "按任意键关闭窗口…"
read -k 1 -s
