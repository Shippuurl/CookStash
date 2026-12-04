import { useCallback, useMemo, useState } from 'react'
import { Check, Download, Search, ShoppingCart, Sparkles, Trash2 } from 'lucide-react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EnhancedDataTable, type EnhancedColumnDef } from '@/components/ui/enhanced-data-table'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useI18n } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import type { BoardDesignItem, BomInventoryItem, PurchaseReceipt, PurchaseRequestItem } from '@/types/studio'

interface ProcurementViewProps {
  items: PurchaseRequestItem[]
  boards?: BoardDesignItem[]
  bomItems?: BomInventoryItem[]
  onUpdateItem: (
    id: string,
    patch: { orderQty?: number; status?: string; note?: string }
  ) => Promise<void>
  onReceive: (id: string, receipt: PurchaseReceipt) => Promise<void>
  onDeleteItem: (id: string) => Promise<void>
  onBatchDeleteItems?: (ids: string[]) => Promise<{
    deletedIds: string[]
    deletedCount: number
    skippedReceivedCount: number
  }>
}

export function ProcurementView({
  items,
  boards = [],
  bomItems = [],
  onReceive,
  onUpdateItem,
  onDeleteItem,
  onBatchDeleteItems,
}: ProcurementViewProps) {
  const { t } = useI18n()
  const [statusFilter, setStatusFilter] = useState<string>('全部')
  const [search, setSearch] = useState('')
  const [editingQty, setEditingQty] = useState<Record<string, string>>({})
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [pendingDelete, setPendingDelete] = useState<PurchaseRequestItem | null>(null)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [batchBusy, setBatchBusy] = useState(false)

  const [receiving, setReceiving] = useState<PurchaseRequestItem | null>(null)
  const [receipt, setReceipt] = useState<PurchaseReceipt>({ batchRef: '', location: '', quantity: 1 })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const openReceipt = useCallback(
    (item: PurchaseRequestItem) => {
      setError('')
      setReceipt({
        batchRef: '',
        quantity: item.orderQty - item.receivedQty,
        location: t('Receiving Shelf', '采购收货区'),
      })
      setReceiving(item)
    },
    [t]
  )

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

  const deletableMap = useMemo(
    () => new Map(items.filter((i) => i.receivedQty === 0).map((i) => [i.id, i])),
    [items]
  )
  const selectedSet = useMemo(
    () => new Set(selectedIds.filter((id) => deletableMap.has(id))),
    [selectedIds, deletableMap]
  )
  const validSelectedIds = useMemo(() => Array.from(selectedSet), [selectedSet])
  const deletableFilteredIds = useMemo(
    () => filtered.filter((i) => i.receivedQty === 0).map((i) => i.id),
    [filtered]
  )
  const allFilteredSelected =
    deletableFilteredIds.length > 0 && deletableFilteredIds.every((id) => selectedSet.has(id))
  const someFilteredSelected =
    deletableFilteredIds.some((id) => selectedSet.has(id)) && !allFilteredSelected

  const toggleSelectRow = useCallback(
    (id: string) => {
      if (!deletableMap.has(id)) return
      setSelectedIds((prev) =>
        prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
      )
    },
    [deletableMap]
  )

  const toggleSelectAllFiltered = useCallback(() => {
    if (deletableFilteredIds.length === 0) return
    const filteredSet = new Set(deletableFilteredIds)
    setSelectedIds((prev) => {
      const cleaned = prev.filter((id) => deletableMap.has(id))
      if (allFilteredSelected) {
        return cleaned.filter((id) => !filteredSet.has(id))
      }
      const next = new Set(cleaned)
      for (const id of deletableFilteredIds) next.add(id)
      return Array.from(next)
    })
  }, [allFilteredSelected, deletableFilteredIds, deletableMap])

  async function confirmBatchDelete() {
    if (validSelectedIds.length === 0 || batchBusy) return
    setBatchBusy(true)
    try {
      let deletedCount = 0
      let skipped = 0
      if (onBatchDeleteItems) {
        const res = await onBatchDeleteItems(validSelectedIds)
        deletedCount = res.deletedCount
        skipped = res.skippedReceivedCount
        const removed = new Set(res.deletedIds)
        setSelectedIds((prev) => prev.filter((id) => !removed.has(id)))
      } else {
        for (const id of validSelectedIds) {
          await onDeleteItem(id)
        }
        deletedCount = validSelectedIds.length
        setSelectedIds([])
      }
      setBatchDeleteOpen(false)
      toast.info(
        skipped > 0
          ? t(
              `Removed ${deletedCount} procurement items (${skipped} received skipped).`,
              `已批量移除 ${deletedCount} 条采购记录（跳过 ${skipped} 条已收货记录）。`
            )
          : t(`Removed ${deletedCount} procurement items.`, `已批量移除 ${deletedCount} 条采购记录。`)
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBatchBusy(false)
    }
  }

  const pendingCount = items.filter((i) => i.status === '待确认').length
  const confirmedCount = items.filter((i) => i.status === '已确认采购').length
  const totalOrderUnits = items
    .filter((i) => i.status !== '已到货')
    .reduce((sum, i) => sum + i.orderQty - i.receivedQty, 0)

  // Endsley L3: project which boards unlock extra buildable kits once open procurement arrives
  const projectedUnlocks = useMemo(() => {
    if (boards.length === 0 || items.length === 0) return []
    const incomingByCode = new Map<string, number>()
    for (const item of items) {
      if (item.status === '已到货') continue
      const rem = Math.max(0, item.orderQty - item.receivedQty)
      if (rem <= 0) continue
      const code = item.lcscCode.toUpperCase()
      incomingByCode.set(code, (incomingByCode.get(code) ?? 0) + rem)
    }
    if (incomingByCode.size === 0) return []

    const stockMap = new Map<string, number>()
    for (const part of bomItems) {
      const code = part.lcscCode.toUpperCase()
      stockMap.set(code, (stockMap.get(code) ?? 0) + part.quantity)
    }

    const unlocks: { id: string; name: string; before: number; after: number }[] = []
    for (const board of boards) {
      const lines = board.materialLines && board.materialLines.length > 0 ? board.materialLines : board.bomPreview
      if (!lines || lines.length === 0) continue
      let before = Infinity
      let after = Infinity
      for (const line of lines) {
        if (line.qtyPerBoard <= 0) continue
        const code = line.lcscCode.toUpperCase()
        const cur = stockMap.get(code) ?? 0
        const inc = incomingByCode.get(code) ?? 0
        before = Math.min(before, Math.floor(cur / line.qtyPerBoard))
        after = Math.min(after, Math.floor((cur + inc) / line.qtyPerBoard))
      }
      const b = Number.isFinite(before) ? before : 0
      const a = Number.isFinite(after) ? after : 0
      if (a > b) {
        unlocks.push({ id: board.id, name: board.name, before: b, after: a })
      }
    }
    return unlocks.sort((a, b) => (b.after - b.before) - (a.after - a.before))
  }, [boards, bomItems, items])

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

  const statusLabel = useCallback(
    (s: PurchaseRequestItem['status']) =>
      s === '待确认'
        ? t('Pending', '待确认')
        : s === '已确认采购'
          ? t('Ordered', '已确认采购')
          : t('Received', '已到货'),
    [t]
  )

  const procurementColumns = useMemo<EnhancedColumnDef<PurchaseRequestItem>[]>(
    () => [
      {
        id: 'select',
        size: 44,
        minSize: 44,
        maxSize: 44,
        enableResizing: false,
        enableHiding: false,
        meta: {
          label: t('Select', '选择'),
          align: 'center',
        },
        header: () => (
          <input
            ref={(el) => {
              if (el) el.indeterminate = someFilteredSelected
            }}
            type="checkbox"
            className="size-4 cursor-pointer rounded accent-primary disabled:cursor-not-allowed disabled:opacity-40"
            disabled={deletableFilteredIds.length === 0}
            checked={allFilteredSelected}
            onChange={toggleSelectAllFiltered}
            aria-label={t('Select all deletable rows', '全选当前可删除记录')}
          />
        ),
        cell: ({ row }) => {
          const item = row.original
          const canDelete = item.receivedQty === 0
          const isSelected = canDelete && selectedSet.has(item.id)
          return (
            <input
              type="checkbox"
              className="size-4 cursor-pointer rounded accent-primary disabled:cursor-not-allowed disabled:opacity-40"
              disabled={!canDelete}
              checked={isSelected}
              onChange={() => toggleSelectRow(item.id)}
              aria-label={t(`Select procurement ${item.lcscCode}`, `选择采购记录 ${item.lcscCode}`)}
              title={
                !canDelete
                  ? t('Received items cannot be deleted', '已收货记录需保留入库流水，不可删除')
                  : undefined
              }
            />
          )
        },
      },
      {
        id: 'lcscCode',
        size: 106,
        minSize: 88,
        maxSize: 180,
        enableHiding: false,
        meta: {
          label: t('LCSC #', '立创编号'),
          cellClassName: 'font-mono text-xs',
        },
        header: () => <span className="truncate">{t('LCSC #', '立创编号')}</span>,
        cell: ({ row }) => <span className="block truncate">{row.original.lcscCode}</span>,
      },
      {
        id: 'partPackage',
        size: 220,
        minSize: 140,
        maxSize: 420,
        enableHiding: false,
        meta: {
          label: t('Part / Package', '器件 / 封装'),
        },
        header: () => <span className="truncate">{t('Part / Package', '器件 / 封装')}</span>,
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="min-w-0">
              <div className="truncate text-sm font-medium" title={item.name}>
                {item.name}
              </div>
              <div className="truncate text-xs text-muted-foreground" title={item.footprint}>
                {item.footprint}
              </div>
            </div>
          )
        },
      },
      {
        id: 'board',
        size: 185,
        minSize: 120,
        maxSize: 340,
        meta: {
          label: t('Source Board', '来源板卡'),
        },
        header: () => <span className="truncate">{t('Source Board', '来源板卡')}</span>,
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="min-w-0">
              <div className="truncate text-xs font-medium" title={item.boardName}>
                {item.boardName}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {t(`${item.plannedQty} sets`, `按 ${item.plannedQty} 套核算`)} · {item.updatedAt}
              </div>
            </div>
          )
        },
      },
      {
        id: 'currentStock',
        size: 96,
        minSize: 78,
        maxSize: 160,
        meta: {
          label: t('Stock', '当前库存'),
          align: 'right',
          cellClassName: 'font-mono text-xs tabular-nums',
        },
        header: () => <span className="truncate">{t('Stock', '当前库存')}</span>,
        cell: ({ row }) => <span>{row.original.currentStock}</span>,
      },
      {
        id: 'shortageQty',
        size: 96,
        minSize: 78,
        maxSize: 160,
        meta: {
          label: t('Short', '缺口数量'),
          align: 'right',
          cellClassName: 'font-mono text-xs font-semibold text-destructive tabular-nums',
        },
        header: () => <span className="truncate">{t('Short', '缺口数量')}</span>,
        cell: ({ row }) => <span>{row.original.shortageQty}</span>,
      },
      {
        id: 'orderQty',
        size: 120,
        minSize: 96,
        maxSize: 180,
        meta: {
          label: t('Order Qty', '拟采购数量'),
          align: 'right',
        },
        header: () => <span className="truncate">{t('Order Qty', '拟采购数量')}</span>,
        cell: ({ row }) => {
          const item = row.original
          const qtyDraft = editingQty[item.id] ?? String(item.orderQty)
          return (
            <Input
              type="number"
              disabled={item.receivedQty > 0 || item.status === '已到货'}
              min={0}
              className="ml-auto h-7 w-full max-w-24 text-right font-mono text-xs tabular-nums"
              value={qtyDraft}
              onChange={(e) =>
                setEditingQty((prev) => ({
                  ...prev,
                  [item.id]: e.target.value,
                }))
              }
              onBlur={() => {
                const nextVal = Math.max(0, Number.parseInt(qtyDraft, 10) || 0)
                if (nextVal !== item.orderQty) {
                  void onUpdateItem(item.id, { orderQty: nextVal })
                }
              }}
            />
          )
        },
      },
      {
        id: 'status',
        size: 122,
        minSize: 96,
        maxSize: 200,
        meta: {
          label: t('Status', '状态'),
        },
        header: () => <span className="truncate">{t('Status', '状态')}</span>,
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="min-w-0">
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
              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                {t(`Recv ${item.receivedQty}/${item.orderQty}`, `已收 ${item.receivedQty} / ${item.orderQty}`)}
              </div>
            </div>
          )
        },
      },
      {
        id: 'actions',
        size: 146,
        minSize: 118,
        maxSize: 240,
        meta: {
          label: t('Actions', '操作'),
          align: 'right',
        },
        header: () => <span className="truncate">{t('Actions', '操作')}</span>,
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="flex items-center justify-end gap-1">
              {item.status === '待确认' && (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => void onUpdateItem(item.id, { status: '已确认采购' })}
                >
                  <Check />
                  {t('Confirm', '确认采购')}
                </Button>
              )}
              {item.status === '已确认采购' && (
                <Button variant="secondary" size="xs" onClick={() => openReceipt(item)}>
                  {t('Receive', '收货入库')}
                </Button>
              )}
              <Button
                variant="ghost"
                size="xs"
                disabled={item.receivedQty > 0}
                aria-label={t(`Delete procurement ${item.lcscCode}`, `删除采购记录 ${item.lcscCode}`)}
                onClick={() => setPendingDelete(item)}
              >
                <Trash2 className="size-3.5 text-muted-foreground" />
              </Button>
            </div>
          )
        },
      },
    ],
    [
      allFilteredSelected,
      deletableFilteredIds.length,
      editingQty,
      onUpdateItem,
      openReceipt,
      selectedSet,
      someFilteredSelected,
      statusLabel,
      t,
      toggleSelectAllFiltered,
      toggleSelectRow,
    ]
  )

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

      {projectedUnlocks.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-50/60 px-3.5 py-2.5 text-xs text-emerald-950 dark:bg-emerald-950/25 dark:text-emerald-200">
          <Sparkles className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span className="font-medium">
            {t('Projected unlocks once received:', '全部到货后预计解锁出板：')}
          </span>
          {projectedUnlocks.slice(0, 4).map((u) => (
            <Badge key={u.id} variant="secondary" className="font-mono text-[11px]">
              {u.name} ({u.before} → {u.after} {t('sets', '套')}, +{u.after - u.before})
            </Badge>
          ))}
        </div>
      )}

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
        <CardContent className="pt-4">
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
            <EnhancedDataTable
              tableId="procurement"
              data={filtered}
              columns={procurementColumns}
              getRowId={(item) => item.id}
              getRowClassName={(item) =>
                item.receivedQty === 0 && selectedSet.has(item.id) ? 'bg-muted/50' : undefined
              }
              toolbarLeft={
                validSelectedIds.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">
                      {t(`${validSelectedIds.length} selected`, `已选 ${validSelectedIds.length} 项`)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={batchBusy}
                      onClick={() => setSelectedIds([])}
                    >
                      {t('Clear selection', '清空选择')}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="xs"
                      disabled={batchBusy}
                      onClick={() => setBatchDeleteOpen(true)}
                    >
                      <Trash2 className="size-3.5" />
                      {t(`Delete Selected (${validSelectedIds.length})`, `批量删除 (${validSelectedIds.length})`)}
                    </Button>
                  </div>
                ) : (
                  <span className="text-[11px] text-muted-foreground">
                    {t(
                      'Drag column dividers to resize · double-click to reset',
                      '拖拽表头分隔线可调列宽 · 双击分隔线恢复默认'
                    )}
                  </span>
                )
              }
            />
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
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
        title={t('Remove procurement line?', '确认删除采购记录？')}
        description={
          pendingDelete
            ? t(
                `Remove ${pendingDelete.lcscCode} (${pendingDelete.name}, qty ${pendingDelete.orderQty}) from the procurement queue?`,
                `将从待确认采购清单中移除 ${pendingDelete.lcscCode}（${pendingDelete.name}，拟采 ${pendingDelete.orderQty} 件）。`
              )
            : ''
        }
        confirmLabel={t('Delete', '确认删除')}
        destructive
        onConfirm={async () => {
          if (!pendingDelete) return
          const target = pendingDelete
          setPendingDelete(null)
          await onDeleteItem(target.id)
          setSelectedIds((prev) => prev.filter((id) => id !== target.id))
          toast.info(t(`Removed ${target.lcscCode}`, `已移除采购项 ${target.lcscCode}`))
        }}
      />
      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={(open) => {
          if (!open && !batchBusy) setBatchDeleteOpen(false)
        }}
        title={t(`Delete ${validSelectedIds.length} procurement items?`, `确认批量删除 ${validSelectedIds.length} 条采购记录？`)}
        description={t(
          `Remove ${validSelectedIds.length} selected unreceived lines from the procurement queue? Already-received records will never be affected.`,
          `将从待确认采购清单中永久移除已选中的 ${validSelectedIds.length} 条未收货记录（如含已收货记录会自动保留）。`
        )}
        confirmLabel={batchBusy ? t('Deleting…', '删除中…') : t('Batch Delete', '确认批量删除')}
        destructive
        onConfirm={confirmBatchDelete}
      />
    </div>
  )
}
