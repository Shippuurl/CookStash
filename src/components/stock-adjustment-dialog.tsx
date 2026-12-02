import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { BomInventoryItem, StockAdjustment, StockAdjustmentRecord } from '@/types/studio'

export interface StockAdjustmentActions {
  onAdjustStock: (id: string, adjustmentId: string, change: StockAdjustment) => Promise<BomInventoryItem>
  onLoadAdjustmentHistory: (id: string) => Promise<StockAdjustmentRecord[]>
}

interface Props extends StockAdjustmentActions {
  item: BomInventoryItem
  onClose: () => void
  onSaved: (message: string) => void
}

const reasons = ['遗失', '损坏', '盘点'] as const

export function StockAdjustmentDialog({ item, onClose, onSaved, onAdjustStock, onLoadAdjustmentHistory }: Props) {
  const [reason, setReason] = useState<StockAdjustment['reason']>('遗失')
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

  useEffect(() => {
    let active = true
    onLoadAdjustmentHistory(item.id)
      .then(data => { if (active) setHistory(data) })
      .catch(() => { if (active) setHistoryError('调整记录暂时无法加载') })
    return () => { active = false }
  }, [item.id, onLoadAdjustmentHistory])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || !valid || stale) return
    const change = { reason, expectedQuantity: base, quantity, note: note.trim() }
    const signature = JSON.stringify(change)
    if (lastRequest.current?.signature !== signature) {
      // getRandomValues also works when a studio is served over HTTP on the LAN.
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
      lastRequest.current = { signature, id }
    }
    setBusy(true)
    setError('')
    try {
      const updated = await onAdjustStock(item.id, lastRequest.current.id, change)
      onSaved(`${item.lcscCode} 已登记${reason}，本地库存现为 ${updated.quantity} 件。`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>调整我的库存</DialogTitle>
        <DialogDescription>{item.lcscCode} · {item.mpn} · {item.location}</DialogDescription>
      </DialogHeader>
      <form className="grid gap-4" onSubmit={submit}>
        <fieldset disabled={busy} className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">调整原因</legend>
          <div className="flex gap-4">
            {reasons.map(choice => <label key={choice} className="flex items-center gap-2 text-sm">
              <input type="radio" name="stock-reason" checked={reason === choice} onChange={() => {
                setReason(choice)
                setInput('')
                setError('')
              }} />{choice}
            </label>)}
          </div>
        </fieldset>
        <div className="grid gap-2">
          <Label htmlFor="adjust-qty">{counted ? '实际剩余件数' : `${reason}件数`}</Label>
          <Input id="adjust-qty" required type="number" min={counted ? 0 : 1} max={counted ? Number.MAX_SAFE_INTEGER : base}
            step="1" disabled={busy} value={input} onChange={e => { setInput(e.target.value); setError('') }} />
          <p className="text-sm text-muted-foreground" aria-live="polite">
            当前 {base} 件{valid && ` → 调整后 ${after} 件`}
            {!counted && input && quantity > base && '，减少件数超过库存'}
          </p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="adjust-note">备注（选填）</Label>
          <Input id="adjust-note" maxLength={240} value={note} disabled={busy} onChange={e => setNote(e.target.value)} />
        </div>
        {stale && <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          最新库存为 {item.quantity} 件
          <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => {
            setBase(item.quantity); setInput(''); setError('')
          }}>按最新库存重新核对</Button>
        </div>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {historyError && <p className="text-xs text-muted-foreground">{historyError}</p>}
        {history.length > 0 && <details className="text-sm">
          <summary className="cursor-pointer">最近调整记录（{history.length}）</summary>
          <ul className="mt-2 grid gap-2">{history.map((r, index) => <li key={index}>
            <span>{r.reason} · {r.beforeQty} → {r.afterQty} 件</span>
            <time className="ml-2 text-xs text-muted-foreground">{r.createdAt}</time>
            {r.note && <div className="break-words text-muted-foreground">{r.note}</div>}
          </li>)}</ul>
        </details>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" disabled={busy || !valid || stale}>{busy ? '保存中…' : '保存调整'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
