export interface Notification {
  id: string
  type: 'success' | 'error' | 'info' | 'warning'
  message: string
  duration?: number
  url?: string
  /** Keep in the inbox; transient in-app toasts are not unread notifications. */
  persistent?: boolean
  /** Shown on the Notifications page: it stays listed but no longer raises the badge. */
  seen?: boolean
}

export type ModalPayload = {
  entry?: Record<string, unknown>
  note?: Record<string, unknown>
  confirm?: { message: string; onConfirm?: () => void }
}
