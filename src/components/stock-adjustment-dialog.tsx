import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { useI18n } from '@/lib/i18n'
import type { BomInventoryItem, StockAdjustment, StockAdjustmentRecord } from '@/types/studio'

export interface StockAdjustmentActions {
  onAdjustStock: (id: string, adjustmentId: string, change: StockAdjustment) => Promise<BomInventoryItem>
  onLoadAdjustmentHistory: (id: string) => Promise<StockAdjustmentRecord[]>
}

interface Props extends StockAdjustmentActions {
  item: BomInventoryItem
  positionLabel?: string
  onNavigate?: (dir: -1 | 1) => void
  onClose: () => void
  onSaved: (message: string) => void
}

const reasons = ['遗失', '损坏', '盘点'] as const

export function StockAdjustmentDialog({
  item,
  positionLabel,
  onNavigate,
  onClose,
  onSaved,
  onAdjustStock,
  onLoadAdjustmentHistory,
}: Props) {
  const { t } = useI18n()
  const [reason, setReason] = useState<StockAdjustment['reason']>('盘点')
  const [base, setBase] = useState(item.quantity)
  const [input, setInput] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [history, setHistory] = useState<StockAdjustmentRecord[]>([])
  const [historyError, setHistoryError] = useState('')
  const lastRequest = useRef<{ signature: string; id: string } | null>(null)
  const quantity = Number(input)
  const counted = reason === '盘点'
  const after = counted ? quantity : base - quantity
  const valid = /^\d+$/.test(input) && Number.isSafeInteger(quantity) && after >= 0 && after !== base
  const stale = base !== item.quantity

  const reasonLabel = (r: (typeof reasons)[number]) =>
    r === '遗失' ? t('Lost', '遗失') : r === '损坏' ? t('Damaged', '损坏') : t('Stocktake', '盘点')

  useEffect(() => {
    let active = true
    onLoadAdjustmentHistory(item.id)
      .then((data) => {
        if (active) setHistory(data)
      })
      .catch(() => {
        if (active) setHistoryError(t('Adjustment history unavailable.', '调整记录暂时无法加载'))
      })
    return () => {
      active = false
    }
  }, [item.id, onLoadAdjustmentHistory, t])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || !valid || stale) return
    const change = { reason, expectedQuantity: base, quantity, note: note.trim() }
    const signature = JSON.stringify(change)
    if (lastRequest.current?.signature !== signature) {
      // getRandomValues also works when a studio is served over HTTP on the LAN.
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
        byte.toString(16).padStart(2, '0')
      ).join('')
      lastRequest.current = { signature, id }
    }
    setBusy(true)
    setError('')
    try {
      const updated = await onAdjustStock(item.id, lastRequest.current.id, change)
      onSaved(
        t(
          `${item.lcscCode} updated (${reasonLabel(reason)}), local stock is now ${updated.quantity}.`,
          `${item.lcscCode} 已登记${reason}，本地库存现为 ${updated.quantity} 件。`
        )
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md"
      >
        <SheetHeader className="border-b px-5 py-4 pr-12">
          <div className="flex items-center justify-between gap-2">
            <SheetTitle>{t('Adjust Stock', '调整我的库存')}</SheetTitle>
            {onNavigate && (
              <div className="flex items-center gap-1">
                {positionLabel && (
                  <span className="mr-1 font-mono text-[11px] text-muted-foreground tabular-nums">
                    {positionLabel}
                  </span>
                )}
                <Button
                  type="button"
                  size="icon-xs"
                  variant="outline"
                  disabled={busy}
                  aria-label={t('Previous part', '上一颗料')}
                  title={t('Previous part', '上一颗料')}
                  onClick={() => onNavigate(-1)}
                >
                  <ChevronUp className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="outline"
                  disabled={busy}
                  aria-label={t('Next part', '下一颗料')}
                  title={t('Next part', '下一颗料')}
                  onClick={() => onNavigate(1)}
                >
                  <ChevronDown className="size-3.5" />
                </Button>
              </div>
            )}
          </div>
          <SheetDescription className="break-words">
            <strong className="font-mono text-foreground">{item.lcscCode}</strong> · {item.mpn} ·{' '}
            {item.location}
          </SheetDescription>
        </SheetHeader>

        <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
          <div className="grid flex-1 gap-4 overflow-y-auto px-5 py-4">
            <fieldset disabled={busy} className="grid gap-2">
              <legend className="mb-2 text-sm font-medium">{t('Reason', '调整原因')}</legend>
              <div className="flex flex-wrap gap-3">
                {reasons.map((choice) => (
                  <label
                    key={choice}
                    className={`flex min-h-9 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm transition-colors ${
                      reason === choice ? 'border-primary bg-primary/5 font-medium' : ''
                    }`}
                  >
                    <input
                      type="radio"
                      name="stock-reason"
                      checked={reason === choice}
                      onChange={() => {
                        setReason(choice)
                        setInput('')
                        setError('')
                      }}
                    />
                    {reasonLabel(choice)}
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="grid gap-2">
              <Label htmlFor="adjust-qty">
                {counted
                  ? t('Actual Counted Quantity', '实际剩余件数')
                  : t(`${reasonLabel(reason)} Quantity`, `${reason}件数`)}
              </Label>
              <Input
                id="adjust-qty"
                required
                autoFocus
                type="number"
                min={counted ? 0 : 1}
                max={counted ? Number.MAX_SAFE_INTEGER : base}
                step="1"
                disabled={busy}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value)
                  setError('')
                }}
              />
              <p className="text-sm text-muted-foreground tabular-nums" aria-live="polite">
                {t(`Current ${base}`, `当前 ${base} 件`)}
                {valid && (
                  <span className="font-semibold text-foreground">
                    {t(` → After ${after}`, ` → 调整后 ${after} 件`)}
                  </span>
                )}
                {!counted && input && quantity > base && (
                  <span className="text-destructive">
                    {t(' (exceeds stock)', '，减少件数超过库存')}
                  </span>
                )}
              </p>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="adjust-note">{t('Note (Optional)', '备注（选填）')}</Label>
              <Input
                id="adjust-note"
                maxLength={240}
                value={note}
                disabled={busy}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>

            {stale && (
              <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-50/70 p-2.5 text-sm dark:bg-amber-950/30">
                <span>{t(`Latest stock is ${item.quantity}`, `最新库存为 ${item.quantity} 件`)}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => {
                    setBase(item.quantity)
                    setInput('')
                    setError('')
                  }}
                >
                  {t('Sync Latest', '按最新库存重新核对')}
                </Button>
              </div>
            )}

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            {historyError && <p className="text-xs text-muted-foreground">{historyError}</p>}

            {history.length > 0 && (
              <details className="rounded-md border p-3 text-sm">
                <summary className="cursor-pointer font-medium">
                  {t(`Recent Adjustments (${history.length})`, `最近调整记录（${history.length}）`)}
                </summary>
                <ul className="mt-2 grid gap-2 text-xs">
                  {history.map((r, index) => (
                    <li key={index} className="border-t pt-2 first:border-t-0 first:pt-0">
                      <span className="font-medium">
                        {r.reason} · {r.beforeQty} → {r.afterQty}
                      </span>
                      <time className="ml-2 text-muted-foreground">{r.createdAt}</time>
                      {r.note && <div className="mt-0.5 break-words text-muted-foreground">{r.note}</div>}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          <SheetFooter className="flex-row justify-end gap-2 border-t px-5 py-3">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t('Cancel', '取消')}
            </Button>
            <Button type="submit" disabled={busy || !valid || stale}>
              {busy ? t('Saving…', '保存中…') : t('Save Adjustment', '保存调整')}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  )
}
