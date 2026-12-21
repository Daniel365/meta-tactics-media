export interface ConfirmOptions {
  title: string
  desc?: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
  /** 为 true 时弹窗内必填原因，resolve 返回原因字符串；取消返回 null */
  requireReason?: boolean
  reasonLabel?: string
  reasonPlaceholder?: string
}

interface ConfirmState extends ConfirmOptions {
  open: boolean
  reason: string
  resolve: ((v: string | boolean | null) => void) | null
}

/**
 * 写操作二次确认：await confirm({...}) → true/false；
 * requireReason 时返回原因字符串（调账/退款/打款/改配置必填），取消返回 null。
 * 弹窗由 app.vue 的 ConfirmDialog 统一渲染。
 */
export function useConfirm() {
  const state = useState<ConfirmState>('admin-confirm', () => ({
    open: false,
    title: '',
    reason: '',
    resolve: null,
  }))

  function confirm(options: ConfirmOptions): Promise<string | boolean | null> {
    return new Promise((resolve) => {
      state.value = { ...options, open: true, reason: '', resolve }
    })
  }

  function settle(value: string | boolean | null) {
    const resolve = state.value.resolve
    state.value = { open: false, title: '', reason: '', resolve: null }
    resolve?.(value)
  }

  return { state, confirm, settle }
}
