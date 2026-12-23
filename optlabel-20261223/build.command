#!/bin/zsh
cd /Applications/MyWork/meta-tactics/meta-tactics-media/apps/admin || exit 1
LOG=/Applications/MyWork/meta-tactics/meta-tactics-media/optlabel-20261223/build.log
{
  echo "=== optlabel build $(date) ==="
  git -C /Applications/MyWork/meta-tactics/meta-tactics-media status --short -- apps/admin/app/utils/options.ts apps/admin/app/pages/skill-center.vue apps/admin/app/pages/voice-center.vue apps/admin/app/pages/digital-human-center.vue
  pnpm build
  echo "BUILD_EXIT=$?"
  for p in 3100 3101 3102; do code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:$p/); echo "PORT $p HTTP $code"; done
  echo "=== done $(date) ==="
} > "$LOG" 2>&1
cat "$LOG"
