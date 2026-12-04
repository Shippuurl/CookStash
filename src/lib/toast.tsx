import { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import { Button } from '@/components/ui/button'

export type ToastVariant = 'success' | 'error' | 'info'

export interface ToastItem {
  id: string
  variant: ToastVariant
  message: string
  actionLabel?: string
  onAction?: () => void
}

type Listener = (items: ToastItem[]) => void

let _items: ToastItem[] = []
const _listeners = new Set<Listener>()
const _timers = new Map<string, number>()

function emit() {
  const snap = [..._items]
  _listeners.forEach((fn) => fn(snap))
}

export function dismissToast(id: string) {
  const t = _timers.get(id)
  if (t) {
    window.clearTimeout(t)
    _timers.delete(id)
  }
  _items = _items.filter((x) => x.id !== id)
  emit()
}

function pushToast(
  variant: ToastVariant,
  message: string,
  opts?: { durationMs?: number; actionLabel?: string; onAction?: () => void }
) {
  const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const next: ToastItem = {
    id,
    variant,
    message,
    actionLabel: opts?.actionLabel,
    onAction: opts?.onAction,
  }
  _items = [..._items.slice(-3), next]
  emit()

  // Errors stay until dismissed unless explicit duration is passed; success/info auto-dismiss
  const duration =
    opts?.durationMs ?? (variant === 'error' ? 7500 : opts?.onAction ? 5500 : 3800)
  if (duration > 0) {
    const timer = window.setTimeout(() => dismissToast(id), duration)
    _timers.set(id, timer)
  }
  return id
}

export const toast = {
  success: (message: string, opts?: { durationMs?: number; actionLabel?: string; onAction?: () => void }) =>
    pushToast('success', message, opts),
  error: (message: string, opts?: { durationMs?: number; actionLabel?: string; onAction?: () => void }) =>
    pushToast('error', message, opts),
  info: (message: string, opts?: { durationMs?: number; actionLabel?: string; onAction?: () => void }) =>
    pushToast('info', message, opts),
}

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>(_items)

  useEffect(() => {
    _listeners.add(setItems)
    return () => {
      _listeners.delete(setItems)
    }
  }, [])

  if (items.length === 0) return null

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 bottom-4 z-[100] flex max-w-sm flex-col gap-2"
    >
      {items.map((item) => {
        const Icon =
          item.variant === 'success'
            ? CheckCircle2
            : item.variant === 'error'
              ? AlertCircle
              : Info
        const tone =
          item.variant === 'error'
            ? 'border-destructive/40 bg-background text-destructive'
            : item.variant === 'success'
              ? 'border-emerald-500/40 bg-background text-foreground'
              : 'border-border bg-background text-foreground'
        return (
          <div
            key={item.id}
            role={item.variant === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs shadow-lg backdrop-blur-sm ${tone}`}
          >
            <Icon
              className={`mt-0.5 size-4 shrink-0 ${
                item.variant === 'success'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : item.variant === 'error'
                    ? 'text-destructive'
                    : 'text-muted-foreground'
              }`}
            />
            <div className="min-w-0 flex-1 leading-relaxed">{item.message}</div>
            {item.actionLabel && item.onAction && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="shrink-0"
                onClick={() => {
                  item.onAction?.()
                  dismissToast(item.id)
                }}
              >
                {item.actionLabel}
              </Button>
            )}
            <button
              type="button"
              aria-label="Close notification"
              onClick={() => dismissToast(item.id)}
              className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
