<template>
  <Teleport to="body">
    <Transition enter-active-class="transition duration-150" enter-from-class="opacity-0" leave-active-class="transition duration-100" leave-to-class="opacity-0">
      <div v-if="modelValue" class="fixed inset-0 z-[120] flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-6" @click.self="emit('update:modelValue', false)">
        <Transition enter-active-class="transition duration-150" enter-from-class="translate-y-3 opacity-0 sm:scale-95 sm:translate-y-0">
          <div
            :class="cn('max-h-[88vh] w-full overflow-auto rounded-t-xl border border-border bg-popover p-5 text-popover-foreground shadow-2xl sm:max-w-lg sm:rounded-xl', $attrs.class as string)"
            role="dialog"
            aria-modal="true"
          >
            <header class="mb-3 flex items-start justify-between gap-4">
              <div class="grid gap-1">
                <h2 class="text-[15.5px] font-semibold leading-snug">{{ title }}</h2>
                <p v-if="description" class="text-[12.5px] leading-relaxed text-muted-foreground">{{ description }}</p>
              </div>
              <button type="button" class="rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground" aria-label="关闭" @click="emit('update:modelValue', false)">
                <X class="h-4 w-4" />
              </button>
            </header>
            <slot />
            <footer v-if="$slots.footer" class="mt-4 flex justify-end gap-2 border-t border-border pt-3.5">
              <slot name="footer" />
            </footer>
          </div>
        </Transition>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { X } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { isTopOverlay, pushOverlay, removeOverlay } from '~/composables/useOverlayStack';

defineOptions({ inheritAttrs: false });
const props = defineProps<{ modelValue: boolean; title?: string; description?: string }>();
defineSlots<{ default?: () => any; footer?: () => any }>();
const emit = defineEmits<{ 'update:modelValue': [boolean] }>();

/** Esc 关闭：只有 overlay 栈顶的 Dialog 响应；命令面板(z-[119])开着时由它自己处理 */
const overlayId = `dialog:${useId()}`;
watch(
  () => props.modelValue,
  (open) => (open ? pushOverlay(overlayId) : removeOverlay(overlayId)),
  { immediate: true },
);
const onKey = (e: KeyboardEvent) => {
  if (!props.modelValue || e.key !== 'Escape') return;
  if (document.querySelector('[role="dialog"][aria-label="命令面板"]')) return;
  if (!isTopOverlay(overlayId)) return;
  emit('update:modelValue', false);
};
onMounted(() => document.addEventListener('keydown', onKey));
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey);
  removeOverlay(overlayId);
});

</script>
