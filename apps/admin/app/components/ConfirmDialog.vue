<script setup lang="ts">
/** useConfirm 的全局弹窗：写操作二次确认，requireReason 时原因必填 */
const { state, settle } = useConfirm()

const canSubmit = computed(() => !state.value.requireReason || state.value.reason.trim().length > 0)

function onOpenChange(v: boolean) {
  if (!v && state.value.open) settle(null)
}
function submit() {
  if (!canSubmit.value) return
  settle(state.value.requireReason ? state.value.reason.trim() : true)
}
</script>

<template>
  <Dialog
    :open="state.open"
    :title="state.title"
    :desc="state.desc"
    class="max-w-md"
    elevated
    @update:open="onOpenChange"
  >
    <div v-if="state.requireReason" class="grid gap-2">
      <Label required>{{ state.reasonLabel || '操作原因' }}</Label>
      <Textarea v-model="state.reason" :placeholder="state.reasonPlaceholder || '请填写原因，将记入审计日志'" :rows="3" />
    </div>
    <template #footer>
      <Button variant="outline" @click="settle(null)">{{ state.cancelText || '取消' }}</Button>
      <Button :variant="state.danger ? 'destructive' : 'default'" :disabled="!canSubmit" @click="submit">
        {{ state.confirmText || '确认' }}
      </Button>
    </template>
  </Dialog>
</template>
