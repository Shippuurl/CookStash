import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Download, FileSpreadsheet, LineChart, RefreshCw, Search, Upload, X } from 'lucide-react'
import { StockAdjustmentDialog, type StockAdjustmentActions } from '@/components/stock-adjustment-dialog'
import { copyText } from '@/lib/copy-text'
import { PriceHistoryDialog } from '@/components/price-history-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useI18n } from '@/lib/i18n'
import type { BomInventoryItem, GatewayStatus, PriceHistoryPoint, StudioMember } from '@/types/studio'

interface BomInventoryViewProps extends StockAdjustmentActions {
  gateway: GatewayStatus | null
  quoteRevision: string
  members: StudioMember[]
  currentMember: StudioMember
  items: BomInventoryItem[]
  onAddBomItem: (item: BomInventoryItem) => void
  onUploadCsvFile: (file: File, batchRef: string) => Promise<{
    inserted: number
    updated: number
    totalQtyAdded: number
    duplicate: boolean
    batchRef: string
    orderNo?: string
  }>
  onSearchCatalog: (query: string) => void
  onSyncJlc: () => void
  isSyncing: boolean
  onFetchPriceHistory: (lcscCode: string) => Promise<PriceHistoryPoint[]>
}

export function BomInventoryView({
  gateway,
  quoteRevision,
  members,
  currentMember,
  items,
  onAddBomItem,
  onUploadCsvFile,
  onAdjustStock,
  onLoadAdjustmentHistory,
  onSearchCatalog,
  onSyncJlc,
  isSyncing,
  onFetchPriceHistory,
}: BomInventoryViewProps) {
  const { t } = useI18n()
  const [ownerFilter, setOwnerFilter] = useState<string>('all')
  const [query, setQuery] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const editingItem = items.find(item => item.id === editingId && item.ownerId === currentMember.id)
  const [uploadOpen, setUploadOpen] = useState(false)

  const [formLcsc, setFormLcsc] = useState('')
  const [formMpn, setFormMpn] = useState('')
  const [formName, setFormName] = useState('')
  const [formFootprint, setFormFootprint] = useState('')
  const [formQty, setFormQty] = useState('1')
  const [pickedFile, setPickedFile] = useState<File | null>(null)
  const [batchRef, setBatchRef] = useState('')
  const [uploadBusy, setUploadBusy] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const [uploadNotice, setUploadNotice] = useState('')
  const [uploadError, setUploadError] = useState('')
  const [historyItem, setHistoryItem] = useState<BomInventoryItem | null>(null)
  const [copyResult, setCopyResult] = useState<{ id: string; code: string; ok: boolean } | null>(null)
  const copyRequest = useRef(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!copyResult) return
    const timer = window.setTimeout(() => setCopyResult(null), 2200)
    return () => window.clearTimeout(timer)
  }, [copyResult])

  async function copyPartCode(item: BomInventoryItem) {
    const request = ++copyRequest.current
    const ok = await copyText(item.lcscCode)
    if (request === copyRequest.current) setCopyResult({ id: item.id, code: item.lcscCode, ok })
  }

  const filteredItems = items.filter((item) => {
    const matchOwner =
      ownerFilter === 'all'
        ? true
        : ownerFilter === 'mine'
          ? item.ownerId === currentMember.id
          : item.ownerId === ownerFilter
    const q = query.trim().toLowerCase()
    const matchQuery =
      !q ||
      item.lcscCode.toLowerCase().includes(q) ||
      item.mpn.toLowerCase().includes(q) ||
      item.name.toLowerCase().includes(q) ||
      item.footprintName.toLowerCase().includes(q)
    return matchOwner && matchQuery
  })

  function handleDownloadTemplate() {
    const header = [
      '嘉立创编号',
      '厂家型号',
      '品牌',
      '封装',
      '商品名称',
      '补料数量',
      '单价(CNY)',
      '存放位置',
    ]
    const samples = [
      ['C114408', 'STM32H743ZIT6', 'ST', 'LQFP-144(20x20)', '32位微控制器', '2', '28.5', 'A5 主板补料'],
      ['C133065', 'SM06B-GHS-TB(LF)(SN)', 'JST', 'SMD,P=1.25mm', 'GH1.25 6P卧贴', '10', '0.45', '接插件补料'],
    ]
    const csv =
      '\uFEFF' +
      [header, ...samples]
        .map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(','))
        .join('\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = '补料入库模板.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  async function handleUploadSubmit(e: React.FormEvent) {
    e.preventDefault()
    setUploadError('')
    if (pickedFile) {
      if (uploadBusy) return
      setUploadBusy(true)
      try {
        const res = await onUploadCsvFile(pickedFile, batchRef.trim())
        setUploadNotice(
          res.duplicate ? `批次 ${res.batchRef} 已入库，本次新增 0 件。` : `批次 ${res.batchRef} · ${res.orderNo ? `立创订单 ${res.orderNo} ` : ''}补料入库完成：累加更新 ${res.updated} 项现有库存，新增 ${res.inserted} 项，共入库 ${res.totalQtyAdded} 个器件。`
        )
        setUploadOpen(false)
        setPickedFile(null)
        setBatchRef('')
      } catch (err) {
        let msg = err instanceof Error ? err.message : String(err)
        try {
          const parsed = JSON.parse(msg) as { detail?: string }
          if (parsed.detail) msg = parsed.detail
        } catch {
          // plain text
        }
        setUploadError(msg)
      } finally {
        setUploadBusy(false)
      }
      return
    }
    const qtyNum = Math.max(0, Number.parseInt(formQty, 10) || 0)
    const now = new Date().toISOString().slice(0, 16).replace('T', ' ')
    onAddBomItem({
      id: `bom-${Date.now()}`,
      ownerId: currentMember.id,
      ownerName: currentMember.name,
      lcscCode: formLcsc.trim().toUpperCase() || 'C00000',
      mpn: formMpn.trim() || '未知型号',
      name: formName.trim() || '新上传器件',
      category: '手动录入',
      footprintName: formFootprint.trim() || '-',
      quantity: qtyNum,
      safeMin: 5,
      location: `${currentMember.name} 料盒`,
      updatedAt: now,
      jlc: {
        lcscCode: formLcsc.trim().toUpperCase() || 'C00000',
        jlcStock: 0,
        unitPrice: 0,
        currency: 'USD',
        priceTiers: [],
        moq: 1,
        minIncrement: 1,
        updatedAt: '待后端同步',
        syncStatus: 'pending',
      },
    })
    setUploadOpen(false)
    setFormLcsc('')
    setFormMpn('')
    setFormName('')
    setFormFootprint('')
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t('Inventory', 'BOM 与个人库存')}</h1>
          <p className="text-sm text-muted-foreground">
            {gateway?.orderNos.length
              ? t(`Synced from LCSC orders: ${gateway.orderNos.join(', ')}`, `库存来源：立创商城订单 ${gateway.orderNos.join('、')}`)
              : t('Manage your personal part stash and live LCSC quotes.', '查看个人库存和立创商城行情。')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {gateway && !gateway.orderNos.length && <Button variant="outline" size="sm" onClick={handleDownloadTemplate}>
            <Download />
            {t('CSV Template', '导出补料模板')}
          </Button>}
          <Button variant="outline" size="sm" onClick={onSyncJlc} disabled={isSyncing}>
            <RefreshCw className={isSyncing ? 'animate-spin' : ''} />
            {isSyncing ? t('Syncing…', '同步中…') : t('Sync LCSC Quotes', '更新 JLC 库存/价格')}
          </Button>

          {gateway && !gateway.orderNos.length && <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
            <DialogTrigger render={<Button size="sm" />}>
              <Upload />
              {t('Restock / Import', '补料入库')}
            </DialogTrigger>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>{t(`Restock (${currentMember.name})`, `补料入库（${currentMember.name}）`)}</DialogTitle>
                <DialogDescription>
                  {t(
                    'Upload an LCSC order export (.xls/.xlsx) or CSV template to add quantities.',
                    '支持立创商城订单详情（.xls / .xlsx）或补料模板（.csv），同料号自动累加库存。'
                  )}
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={handleUploadSubmit} className="space-y-4">
                {pickedFile && <div className="grid gap-2">
                  <Label htmlFor="stock-batch">{t('Batch Ref (optional)', '到货批次号（选填）')}</Label>
                  <Input id="stock-batch" value={batchRef} onChange={e => setBatchRef(e.target.value)} placeholder={t('Delivery / invoice ref', '送货单号或批次号')} />
                </div>}
                <div className="space-y-2">
                  <Label>{t('LCSC Order or CSV File (.xls / .xlsx / .csv)', '选择立创订单或补料模板（.xls / .xlsx / .csv）')}</Label>
                  <input
                    ref={fileInputRef}
                    id="bom-file"
                    type="file"
                    accept=".csv,.xls,.xlsx"
                    className="hidden"
                    onChange={(e) => {
                      setPickedFile(e.target.files?.[0] ?? null)
                      setUploadError('')
                    }}
                  />
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        fileInputRef.current?.click()
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault()
                      setIsDragging(true)
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault()
                      setIsDragging(false)
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      setIsDragging(false)
                      const dropped = e.dataTransfer.files?.[0]
                      if (dropped) {
                        setPickedFile(dropped)
                        setUploadError('')
                      }
                    }}
                    className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors ${
                      isDragging
                        ? 'border-primary bg-primary/5'
                        : 'border-muted-foreground/30 hover:border-primary/60 hover:bg-muted/40'
                    }`}
                  >
                    {pickedFile ? (
                      <div className="flex w-full items-center justify-between gap-2 rounded-md border bg-background px-3 py-2 text-left text-xs">
                        <div className="flex min-w-0 items-center gap-2">
                          <FileSpreadsheet className="size-4 shrink-0 text-emerald-600" />
                          <div className="min-w-0">
                            <div className="truncate font-medium">{pickedFile.name}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {(pickedFile.size / 1024).toFixed(1)} KB · {t('Click to replace', '点击可更换文件')}
                            </div>
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={(e) => {
                            e.stopPropagation()
                            setPickedFile(null)
                            if (fileInputRef.current) fileInputRef.current.value = ''
                          }}
                        >
                          <X className="size-3.5" />
                        </Button>
                      </div>
                    ) : (
                      <>
                        <Upload className="size-6 text-muted-foreground" />
                        <div className="text-xs font-medium">
                          {t('Drop file here or click to browse', '将文件拖入此处，或点击选择文件')}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          .xls / .xlsx / .csv
                        </div>
                      </>
                    )}
                  </div>
                  {uploadError && (
                    <p className="text-xs text-destructive">{uploadError}</p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="lcsc-code">{t('LCSC #', '立创编号（JLC）')}</Label>
                    <Input
                      id="lcsc-code"
                      value={formLcsc}
                      onChange={(e) => setFormLcsc(e.target.value)}
                      placeholder="C114408"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="mpn-code">{t('MPN', '原厂型号（MPN）')}</Label>
                    <Input
                      id="mpn-code"
                      value={formMpn}
                      onChange={(e) => setFormMpn(e.target.value)}
                      placeholder="STM32H743ZIT6"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2 space-y-1.5">
                    <Label htmlFor="part-name">{t('Description', '器件名称/说明')}</Label>
                    <Input
                      id="part-name"
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="part-fp">{t('Package', '封装')}</Label>
                    <Input
                      id="part-fp"
                      value={formFootprint}
                      onChange={(e) => setFormFootprint(e.target.value)}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="part-qty">{t('Quantity', '个人入库数量')}</Label>
                  <Input
                    id="part-qty"
                    type="number"
                    min={0}
                    value={formQty}
                    onChange={(e) => setFormQty(e.target.value)}
                  />
                </div>

                <DialogFooter>
                  <Button type="submit" disabled={uploadBusy}>
                    {uploadBusy ? t('Importing…', '正在入库…') : t('Add to Stash', `加入 ${currentMember.name} 的库存`)}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" role="status">
        <Badge variant={gateway?.windowId ? 'secondary' : 'outline'} title={gateway?.windowId ?? undefined}>
          {gateway?.windowId
            ? t(`Gateway connected · ${gateway.port}`, `网关已连接 · ${gateway.port}`)
            : gateway?.port
              ? t('Gateway online · waiting for EDA', '网关在线 · 等待 EDA 窗口')
              : gateway
                ? t('Local gateway standby', '等待本机网关')
                : t('Gateway unavailable', '网关状态暂不可用')}
        </Badge>
        {gateway?.syncing ? (
          <span>{t('Fetching LCSC quotes…', '正在获取商城报价…')}</span>
        ) : (
          gateway?.lastSync && (
            <span>
              {t('Last sync', '最近同步')} {gateway.lastSync.syncedAt.slice(0, 19).replace('T', ' ')} ·{' '}
              {gateway.lastSync.liveUpdated}/{gateway.lastSync.checked} {t('updated', '个料号已更新')}
            </span>
          )
        )}
      </div>

      {uploadNotice && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/40 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
          <span>{uploadNotice}</span>
          <Button variant="ghost" size="xs" onClick={() => setUploadNotice('')}>
            {t('Dismiss', '关闭')}
          </Button>
        </div>
      )}

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="text-base">{t('Parts & Market Quotes', '物料与市场行情')}</CardTitle>
              <CardDescription>
                {t(
                  `${filteredItems.length} parts · click LCSC # to copy, click row for price history`,
                  `共 ${filteredItems.length} 条记录 · 点击料号复制，点击其他单元格查看行情`
                )}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-60">
                <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('Search LCSC / MPN / package…', '搜 C编号 / MPN / 封装…')}
                  className="pl-8"
                />
              </div>
              <Select
                value={ownerFilter}
                onValueChange={(v) => setOwnerFilter(v ?? 'all')}
              >
                <SelectTrigger className="w-40">
                  <SelectValue placeholder={t('Owner', '筛选归属账号')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('All Stashes', '全部账号库存')}</SelectItem>
                  <SelectItem value="mine">{t(`Mine (${currentMember.name})`, `仅我的 (${currentMember.name})`)}</SelectItem>
                  {members.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name} ({m.department})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          <span role="status" className="sr-only">
            {copyResult && (copyResult.ok ? `Copied ${copyResult.code}` : 'Copy failed')}
          </span>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('LCSC #', '料号 (JLC)')}</TableHead>
                <TableHead>{t('Part / MPN', '器件 / MPN')}</TableHead>
                <TableHead>{t('Package', '封装')}</TableHead>
                <TableHead>{t('Owner', '归属账号')}</TableHead>
                <TableHead className="text-right">{t('Local Stock', '本地库存')}</TableHead>
                <TableHead className="text-right">{t('LCSC Stock', 'JLC 库存')}</TableHead>
                <TableHead className="text-right">{t('Unit Price / MOQ', '参考单价 / 起售')}</TableHead>
                <TableHead>{t('Quote', '行情状态')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredItems.map((item) => {
                const isLow = item.quantity < item.safeMin
                const isOos = item.jlc.jlcStock === 0 && item.jlc.syncStatus !== 'pending'
                return (
                  <TableRow
                    key={item.id}
                    className="cursor-pointer hover:bg-muted/40"
                    onClick={() => setHistoryItem(item)}
                  >
                    <TableCell className="group/copy cursor-copy p-0" onClick={event => {
                      event.stopPropagation()
                      void copyPartCode(item)
                    }}>
                      <button type="button" className="flex w-full cursor-copy items-center gap-1.5 rounded-sm px-2 py-2 text-left font-mono text-xs font-medium focus-visible:outline-2"
                        aria-label={`Copy ${item.lcscCode}`} title={t('Copy LCSC #', '复制料号')}>
                        {item.lcscCode}
                        {copyResult?.id === item.id
                          ? <span className="inline-flex items-center gap-1 font-sans text-muted-foreground">{copyResult.ok && <Check size={13} />}{copyResult.ok ? t('Copied', '已复制') : t('Failed', '复制失败')}</span>
                          : <Copy aria-hidden="true" size={13} className="text-muted-foreground opacity-0 group-hover/copy:opacity-100 group-focus-within/copy:opacity-100" />}
                      </button>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        {item.imageUrl && <img src={item.imageUrl} loading="lazy" alt="" width={44} height={44}
                          className="size-11 shrink-0 rounded-md border bg-white object-contain"
                          onError={e => { e.currentTarget.hidden = true }} />}
                        <div><div className="font-medium">{item.mpn}</div>
                          <div className="text-xs text-muted-foreground">{item.name}</div></div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{item.footprintName}</Badge>
                    </TableCell>
                    <TableCell>
                      <div className="text-sm">{item.ownerName}</div>
                      <div className="text-xs text-muted-foreground">{item.location}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <span className={isLow ? 'font-semibold text-amber-600' : ''}>
                        {item.quantity}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {' '}
                        / {t('min', '安全')} {item.safeMin}
                      </span>
                      {item.ownerId === currentMember.id && <Button
                        type="button" size="xs" variant="outline" className="ml-2" onClick={event => {
                          event.stopPropagation()
                          setEditingId(item.id)
                        }}
                      >{t('Adjust', '调整库存')}</Button>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {item.jlc.syncStatus === 'pending' ? (
                        <span className="text-xs text-muted-foreground">{t('Pending', '待同步')}</span>
                      ) : isOos ? (
                        <span className="font-medium text-destructive">{t('0 (OOS)', '0（缺货）')}</span>
                      ) : (
                        item.jlc.jlcStock.toLocaleString()
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {item.jlc.syncStatus === 'pending' ? (
                        <span className="text-xs text-muted-foreground">-</span>
                      ) : (
                        <div>
                          <div>
                            {item.jlc.currency === 'USD' ? '$' : '¥'}
                            {item.jlc.unitPrice >= 0.1
                              ? item.jlc.unitPrice.toFixed(3)
                              : item.jlc.unitPrice.toFixed(4)}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {t(`MOQ ${item.jlc.moq} (+${item.jlc.minIncrement})`, `${item.jlc.moq} 个起售（+${item.jlc.minIncrement}）`)}
                          </div>
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      {item.jlc.syncStatus === 'synced' && (
                        <Badge variant="secondary">{t('Synced', '已同步')}</Badge>
                      )}
                      {item.jlc.syncStatus === 'stale' && (
                        <Badge variant="destructive">{t('OOS', 'JLC 缺货')}</Badge>
                      )}
                      {item.jlc.syncStatus === 'pending' && (
                        <Badge variant="outline">{t('Pending', '待抓取')}</Badge>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="ml-1.5 text-muted-foreground hover:text-foreground"
                        title={t('Price history', '查看物料行情')}
                        onClick={(e) => {
                          e.stopPropagation()
                          setHistoryItem(item)
                        }}
                      >
                        <LineChart className="size-3.5" />
                        {t('Chart', '行情')}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
              {filteredItems.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} className="h-24 text-center text-muted-foreground">
                    {t('No matching parts in your stash.', '当前个人库存中没有匹配记录')}
                    {query.trim().length >= 2 && <Button size="sm" variant="link" onClick={() => onSearchCatalog(query.trim())}>
                      {t('Search LCSC Catalog', '到元件目录查商城现货')}
                    </Button>}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {editingItem && <StockAdjustmentDialog key={editingItem.id} item={editingItem}
        onAdjustStock={onAdjustStock} onLoadAdjustmentHistory={onLoadAdjustmentHistory}
        onClose={() => setEditingId(null)} onSaved={message => {
          setEditingId(null)
          setUploadNotice(message)
        }} />}
      {historyItem && <PriceHistoryDialog key={historyItem.id} lcscCode={historyItem.lcscCode}
        revision={quoteRevision} partTitle={historyItem.mpn} loadPoints={onFetchPriceHistory}
        onClose={() => setHistoryItem(null)} />}
    </div>
  )
}
