#!/bin/bash
# 忘记密码找回：API 构建(typecheck) + 隔离验证 + web/admin 构建。日志落盘供回读。
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
MEDIA="/Applications/MyWork/meta-tactics/meta-tactics-media"
LOG="$MEDIA/scripts/password-reset-build.log"
cd "$MEDIA" || exit 1
{
  echo "=== $(date '+%F %T') password-reset build/verify ==="
  echo "--- api build (tsc) ---"
  pnpm --filter @metadream/api build
  echo "API_BUILD_EXIT=$?"
  echo "--- verify-password-reset ---"
  node scripts/verify-password-reset.mjs
  echo "VERIFY_EXIT=$?"
  echo "--- web build ---"
  pnpm --filter @metadream/web build
  echo "WEB_BUILD_EXIT=$?"
  echo "--- admin build ---"
  pnpm --filter @metadream/admin build
  echo "ADMIN_BUILD_EXIT=$?"
  echo "--- git status ---"
  git status --short
  echo "=== DONE ==="
} > "$LOG" 2>&1
echo "done, log: $LOG"
