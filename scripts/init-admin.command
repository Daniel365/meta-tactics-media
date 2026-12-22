#!/bin/zsh
# 元弈梦媒管理员初始化（双击入口）：优先走本机 API，未初始化时才可执行。
# 已初始化会直接提示锁定，不会重置任何现有管理员密码。
cd "$(dirname "$0")/.." || exit 1
echo "元弈梦媒 · 管理员初始化（仅本机、仅未初始化时可用）"
echo "提示：也可以在本机浏览器打开后台 3102，登录页会自动引导到 /setup。"
echo
node scripts/init-admin.mjs
echo
echo "按任意键关闭窗口…"
read -k 1 -s
