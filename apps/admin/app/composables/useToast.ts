import { toast as sonnerToast } from 'vue-sonner'

export interface ToastItem {
  id: number | string
  kind: 'success' | 'error' | 'info' | 'warning'
  title: string
  desc?: string
}

/**
 * 全局 toast：内部走 vue-sonner（app.vue 的 <Sonner /> 渲染），
 * 保留 success/error/info(title, desc?) 与 toasts/dismiss 兼容 API。
 */
export function useToast() {
  const toasts = useState<ToastItem[]>('admin-toasts', () => [])

  function remove(id: number | string) {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }
  function push(kind: ToastItem['kind'], title: string, desc?: string) {
    const id = sonnerToast[kind](title, {
      description: desc,
      duration: kind === 'error' ? 6000 : 3500,
      onDismiss: (t) => remove(t.id),
      onAutoClose: (t) => remove(t.id),
    })
    toasts.value = [...toasts.value.slice(-4), { id, kind, title, desc }]
    return id
  }
  function dismiss(id: number | string) {
    sonnerToast.dismiss(id)
    remove(id)
  }
  return {
    toasts,
    dismiss,
    success: (title: string, desc?: string) => push('success', title, desc),
    error: (title: string, desc?: string) => push('error', title, desc),
    info: (title: string, desc?: string) => push('info', title, desc),
    warning: (title: string, desc?: string) => push('warning', title, desc),
  }
}
