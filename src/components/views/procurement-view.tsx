import { useMemo, useState } from 'react'
import { Check, Download, Search, ShoppingCart, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useI18n } from '@/lib/i18n'
import type { PurchaseReceipt, PurchaseRequestItem } from '@/types/studio'

interface ProcurementViewProps {
  items: PurchaseRequestItem[]
  onUpdateItem: (
    id: string,
    patch: { orderQty?: number; status?: string; note?: string }
  ) => Promise<void>
  onReceive: (id: string, receipt: PurchaseReceipt) => Promise<void>
  onDeleteItem: (id: string) => Promise<void>
}

export function ProcurementView({
  items,
  onReceive,
  onUpdateItem,
  onDeleteItem,
}: ProcurementViewProps) {
  const { t } = useI18n()
  const [statusFilter, setStatusFilter] = useState<string>('全部')
  const [search, setSearch] = useState('')
  const [editingQty, setEditingQty] = useState<Record<string, string>>({})

  const [receiving, setReceiving] = useState<PurchaseRequestItem | null>(null)
  const [receipt, setReceipt] = useState<PurchaseReceipt>({ batchRef: '', location: '', quantity: 1 })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function openReceipt(item: PurchaseRequestItem) {
    setError('')
    setReceipt({
      batchRef: '',
      quantity: item.orderQty - item.receivedQty,
      location: t('Receiving Shelf', '采购收货区'),
    })
    setReceiving(item)
  }

  async function submitReceipt(e: React.FormEvent) {
    e.preventDefault()
    if (!receiving || busy) return
    setBusy(true)
    setError('')
    try {
      await onReceive(receiving.id, receipt)
      setReceiving(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return items.filter((item) => {
      if (statusFilter !== '全部' && item.status !== statusFilter) return false
      if (!q) return true
      return (
        item.lcscCode.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.boardName.toLowerCase().includes(q)
      )
    })
  }, [items, statusFilter, search])

  const pendingCount = items.filter((i) => i.status === '待确认').length
  const confirmedCount = items.filter((i) => i.status === '已确认采购').length
  const totalOrderUnits = items
    .filter((i) => i.status !== '已到货')
    .reduce((sum, i) => sum + i.orderQty - i.receivedQty, 0)

  function handleExportCsv() {
    const rows = filtered.map((item) => [
      item.lcscCode,
      item.name,
      item.footprint,
      item.boardName,
      String(item.plannedQty),
      String(item.currentStock),
      String(item.shortageQty),
      String(item.orderQty),
      item.status,
    ])
    const header = ['LCSC', 'MPN', 'Package', 'Board', 'Sets', 'Stock', 'Shortage', 'OrderQty', 'Status']
    const csv =
      '\uFEFF' +
      [header, ...rows]
        .map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(','))
        .join('\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `procurement-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const statusLabel = (s: PurchaseRequestItem['status']) =>
    s === '待确认'
      ? t('Pending', '待确认')
      : s === '已确认采购'
        ? t('Ordered', '已确认采购')
        : t('Received', '已到货')

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t('Procurement', '待确认采购')}</h1>
          <p className="text-sm text-muted-foreground">
            {t(
              'Shortages exported from board planning — adjust order quantities, confirm orders, and receive stock.',
              '由各板卡按计划套数导出的缺料清单，可修改拟采购数量、确认采购并收货入库。'
            )}
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          disabled={filtered.length === 0}
          onClick={handleExportCsv}
        >
          <Download />
          {t('Export CSV', '导出当前列表 CSV')}
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              {t('Pending Review', '待确认料号')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{pendingCount}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              {t('Confirmed Orders', '已确认采购')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{confirmedCount}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              {t('Units To Receive', '待收器件数')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{totalOrderUnits}</div>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs value={statusFilter} onValueChange={setStatusFilter}>
          <TabsList>
            <TabsTrigger value="全部">{t(`All (${items.length})`, `全部 (${items.length})`)}</TabsTrigger>
            <TabsTrigger value="待确认">{t(`Pending (${pendingCount})`, `待确认 (${pendingCount})`)}</TabsTrigger>
            <TabsTrigger value="已确认采购">{t(`Ordered (${confirmedCount})`, `已确认采购 (${confirmedCount})`)}</TabsTrigger>
            <TabsTrigger value="已到货">{t('Received', '已到货')}</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="relative w-full sm:w-72">
          <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
          <Input
            placeholder={t('Search LCSC, MPN, or board…', '搜索料号、器件、来源板卡…')}
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-sm text-muted-foreground">
              <ShoppingCart className="size-8 opacity-40" />
              <div>{t('No procurement items', '暂无待确认采购记录')}</div>
              <div className="text-xs">
                {t(
                  'Open any board in Boards and export shortages to populate this list.',
                  '在「历史板子」点击板卡核算后导出缺料即可汇总到这里。'
                )}
              </div>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('LCSC #', '立创编号')}</TableHead>
                  <TableHead>{t('Part / Package', '器件 / 封装')}</TableHead>
                  <TableHead>{t('Source Board', '来源板卡')}</TableHead>
                  <TableHead className="text-right">{t('Stock', '当前库存')}</TableHead>
                  <TableHead className="text-right">{t('Short', '缺口数量')}</TableHead>
                  <TableHead className="text-right">{t('Order Qty', '拟采购数量')}</TableHead>
                  <TableHead>{t('Status', '状态')}</TableHead>
                  <TableHead className="text-right">{t('Actions', '操作')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((item) => {
                  const qtyDraft = editingQty[item.id] ?? String(item.orderQty)
                  return (
                    <TableRow key={item.id}>
                      <TableCell className="font-mono text-xs">{item.lcscCode}</TableCell>
                      <TableCell>
                        <div className="text-sm font-medium">{item.name}</div>
                        <div className="text-xs text-muted-foreground">{item.footprint}</div>
                      </TableCell>
                      <TableCell>
                        <div className="text-xs font-medium">{item.boardName}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {t(`${item.plannedQty} sets`, `按 ${item.plannedQty} 套核算`)} · {item.updatedAt}
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {item.currentStock}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs font-semibold text-destructive tabular-nums">
                        {item.shortageQty}
                      </TableCell>
                      <TableCell className="text-right">
                        <Input
                          type="number"
                          disabled={item.receivedQty > 0 || item.status === '已到货'}
                          min={0}
                          className="ml-auto h-7 w-24 text-right font-mono text-xs tabular-nums"
                          value={qtyDraft}
                          onChange={(e) =>
                            setEditingQty((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                          onBlur={() => {
                            const nextVal = Math.max(
                              0,
                              Number.parseInt(qtyDraft, 10) || 0
                            )
                            if (nextVal !== item.orderQty) {
                              void onUpdateItem(item.id, { orderQty: nextVal })
                            }
                          }}
                        />
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            item.status === '已到货'
                              ? 'secondary'
                              : item.status === '已确认采购'
                                ? 'default'
                                : 'outline'
                          }
                        >
                          {statusLabel(item.status)}
                        </Badge>
                        <div className="text-xs text-muted-foreground">
                          {t(`Recv ${item.receivedQty}/${item.orderQty}`, `已收 ${item.receivedQty} / ${item.orderQty}`)}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          {item.status === '待确认' && (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() =>
                                void onUpdateItem(item.id, { status: '已确认采购' })
                              }
                            >
                              <Check />
                              {t('Confirm', '确认采购')}
                            </Button>
                          )}
                          {item.status === '已确认采购' && (
                            <Button
                              variant="secondary"
                              size="xs"
                              onClick={() => openReceipt(item)}
                            >
                              {t('Receive', '收货入库')}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={item.receivedQty > 0}
                            onClick={() => void onDeleteItem(item.id)}
                          >
                            <Trash2 className="size-3.5 text-muted-foreground" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Dialog open={Boolean(receiving)} onOpenChange={open => { if (!open && !busy) setReceiving(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t(`Receive Stock · ${receiving?.lcscCode}`, `收货入库 · ${receiving?.lcscCode}`)}</DialogTitle>
            <DialogDescription>
              {t('Enter batch reference, quantity received, and shelf location.', '填写到货批次号、本次实收数量与入库库位。')}
            </DialogDescription>
          </DialogHeader>
          <form className="grid gap-3" onSubmit={submitReceipt}>
            <Label htmlFor="receipt-batch">{t('Batch Ref', '到货批次号')}</Label>
            <Input id="receipt-batch" required value={receipt.batchRef} onChange={e => setReceipt({ ...receipt, batchRef: e.target.value })} />
            <Label htmlFor="receipt-qty">{t('Quantity Received', '本次实收数量')}</Label>
            <Input id="receipt-qty" type="number" min="1" max={receiving ? receiving.orderQty - receiving.receivedQty : undefined}
              required value={receipt.quantity || ''} onChange={e => setReceipt({ ...receipt, quantity: Number(e.target.value) })} />
            <Label htmlFor="receipt-location">{t('Location', '入库库位')}</Label>
            <Input id="receipt-location" required value={receipt.location} onChange={e => setReceipt({ ...receipt, location: e.target.value })} />
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
            <Button disabled={busy} type="submit">
              {busy ? t('Saving…', '入库中…') : t('Confirm Receipt', '确认收货')}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
