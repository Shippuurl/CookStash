import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  LineChart,
  RefreshCw,
  Search,
  Upload,
  Users,
  X,
} from 'lucide-react'
import { StockAdjustmentDialog, type StockAdjustmentActions } from '@/components/stock-adjustment-dialog'
import { copyText } from '@/lib/copy-text'
import { apiJson, resolveApiUrl } from '@/lib/api'
import { PriceHistoryDialog } from '@/components/price-history-dialog'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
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
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useI18n } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import type {
  BomInventoryItem,
  FriendshipEntry,
  GatewayStatus,
  PriceHistoryPoint,
  StudioMember,
} from '@/types/studio'

type SortKey = 'updated' | 'lcsc' | 'name' | 'footprint' | 'quantity' | 'jlcStock' | 'unitPrice'
type SortDir = 'asc' | 'desc'

interface BomInventoryViewProps extends StockAdjustmentActions {
  token: string
  gateway: GatewayStatus | null
  quoteRevision: string
  members: StudioMember[]
  acceptedFriends?: FriendshipEntry[]
  currentMember: StudioMember
  items: BomInventoryItem[]
  loading?: boolean
  initialStatusFilter?: 'all' | 'alert'
  initialOwnerFilter?: string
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
  token,
  gateway,
  quoteRevision,
  members,
  acceptedFriends = [],
  currentMember,
  items,
  loading = false,
  initialStatusFilter = 'all',
  initialOwnerFilter = 'mine',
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
  const [ownerFilter, setOwnerFilter] = useState<string>(initialOwnerFilter || 'mine')
  const [statusFilter, setStatusFilter] = useState<'all' | 'alert' | 'pending'>(initialStatusFilter)
  const [columnPreset, setColumnPreset] = useState<'engineering' | 'quotes'>('engineering')
  const [sortKey, setSortKey] = useState<SortKey>('updated')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [query, setQuery] = useState('')
  const [remoteItems, setRemoteItems] = useState<BomInventoryItem[] | null>(null)
  const [remoteLoading, setRemoteLoading] = useState(false)
  const [remoteError, setRemoteError] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [uploadOpen, setUploadOpen] = useState(false)

  useEffect(() => {
    setStatusFilter(initialStatusFilter)
  }, [initialStatusFilter])

  useEffect(() => {
    if (initialOwnerFilter) setOwnerFilter(initialOwnerFilter)
  }, [initialOwnerFilter])

  const isViewingOwnOnly = ownerFilter === 'mine' || ownerFilter === currentMember.id

  useEffect(() => {
    if (isViewingOwnOnly) {
      setRemoteItems(null)
      setRemoteError('')
      setRemoteLoading(false)
      return
    }
    let active = true
    setRemoteLoading(true)
    setRemoteError('')
    apiJson<BomInventoryItem[]>(
      `/studio/api/bom?owner_id=${encodeURIComponent(ownerFilter)}`,
      undefined,
      token
    )
      .then((data) => {
        if (active) setRemoteItems(data)
      })
      .catch((err) => {
        if (active) {
          setRemoteItems([])
          setRemoteError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (active) setRemoteLoading(false)
      })
    return () => {
      active = false
    }
  }, [ownerFilter, isViewingOwnOnly, token])

  const activeItems = isViewingOwnOnly ? items : (remoteItems ?? [])
  const editingItem = activeItems.find((item) => item.id === editingId && item.ownerId === currentMember.id)
  const isTableLoading = loading || remoteLoading

  function toggleSort(field: SortKey) {
    if (sortKey === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(field)
      setSortDir(field === 'quantity' || field === 'lcsc' || field === 'name' || field === 'footprint' ? 'asc' : 'desc')
    }
  }

  function renderSortIcon(field: SortKey) {
    if (sortKey !== field) return <ArrowUpDown className="size-3 opacity-45" />
    return sortDir === 'asc' ? <ArrowUp className="size-3 text-primary" /> : <ArrowDown className="size-3 text-primary" />
  }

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
    if (ok) toast.success(t(`Copied ${item.lcscCode}`, `已复制料号 ${item.lcscCode}`), { durationMs: 2200 })
  }

  const alertCount = activeItems.filter(
    (item) => item.quantity < item.safeMin || (item.jlc.jlcStock === 0 && item.jlc.syncStatus !== 'pending')
  ).length
  const pendingCount = activeItems.filter((item) => item.jlc.syncStatus === 'pending').length

  const accessibleAccounts = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; username?: string; department: string; initials: string; avatarUrl: string; stashCount?: number; isFriend: boolean }
    >()
    for (const f of acceptedFriends) {
      map.set(f.memberId, {
        id: f.memberId,
        name: f.profile.name,
        username: f.profile.username,
        department: f.profile.department,
        initials: f.profile.initials,
        avatarUrl: f.profile.avatarUrl,
        stashCount: f.profile.stats.stashPartCount,
        isFriend: true,
      })
    }
    if (currentMember.isAdmin) {
      for (const m of members) {
        if (m.id === currentMember.id || map.has(m.id)) continue
        map.set(m.id, {
          id: m.id,
          name: m.name,
          username: m.username,
          department: m.department,
          initials: m.initials,
          avatarUrl: m.avatarUrl || '',
          isFriend: false,
        })
      }
    }
    return Array.from(map.values())
  }, [acceptedFriends, currentMember.id, currentMember.isAdmin, members])

  const viewingFriend =
    !isViewingOwnOnly && ownerFilter !== 'all'
      ? accessibleAccounts.find((a) => a.id === ownerFilter) ??
        members.find((m) => m.id === ownerFilter) ??
        null
      : null

  const ownerFilterLabel =
    ownerFilter === 'all'
      ? t('All Accessible Stashes', '全部可看库存')
      : isViewingOwnOnly
        ? t(`My Stash (${currentMember.name})`, `我的库存 (${currentMember.name})`)
        : viewingFriend
          ? `${viewingFriend.name}${viewingFriend.department ? ` (${viewingFriend.department})` : ''}`
          : t('Friend Stash', '好友库存')

  const sortSelectValue = `${sortKey}:${sortDir}`
  const sortSelectLabel: Record<string, string> = {
    'updated:desc': t('Recently Updated', '最近更新 (新→旧)'),
    'quantity:asc': t('Stock: Low → High', '本地库存 (低→高)'),
    'quantity:desc': t('Stock: High → Low', '本地库存 (高→低)'),
    'lcsc:asc': t('LCSC #: A → Z', '料号 C 编号 (升序)'),
    'lcsc:desc': t('LCSC #: Z → A', '料号 C 编号 (降序)'),
    'name:asc': t('Part / MPN: A → Z', '器件型号 (A→Z)'),
    'footprint:asc': t('Package: A → Z', '封装规格 (A→Z)'),
    'unitPrice:asc': t('Price: Low → High', '单价 (低→高)'),
    'unitPrice:desc': t('Price: High → Low', '单价 (高→低)'),
    'jlcStock:desc': t('LCSC Stock: High → Low', 'JLC 库存 (高→低)'),
    'jlcStock:asc': t('LCSC Stock: Low → High', 'JLC 库存 (低→高)'),
  }

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = activeItems.filter((item) => {
      const isAlert =
        item.quantity < item.safeMin || (item.jlc.jlcStock === 0 && item.jlc.syncStatus !== 'pending')
      const matchStatus =
        statusFilter === 'all'
          ? true
          : statusFilter === 'alert'
            ? isAlert
            : item.jlc.syncStatus === 'pending'
      const matchQuery =
        !q ||
        item.lcscCode.toLowerCase().includes(q) ||
        item.mpn.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.footprintName.toLowerCase().includes(q) ||
        item.ownerName.toLowerCase().includes(q)
      return matchStatus && matchQuery
    })

    const dir = sortDir === 'asc' ? 1 : -1
    const lcscNum = (code: string) => {
      const m = /^C(\d+)$/i.exec(code.trim())
      return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER
    }
    return [...list].sort((a, b) => {
      let cmp = 0
      switch (sortKey) {
        case 'lcsc': {
          const na = lcscNum(a.lcscCode)
          const nb = lcscNum(b.lcscCode)
          cmp = na !== nb ? na - nb : a.lcscCode.localeCompare(b.lcscCode)
          break
        }
        case 'name':
          cmp = (a.mpn || a.name).localeCompare(b.mpn || b.name, 'zh-CN')
          break
        case 'footprint':
          cmp = a.footprintName.localeCompare(b.footprintName, 'zh-CN')
          break
        case 'quantity':
          cmp = a.quantity - b.quantity
          break
        case 'jlcStock':
          cmp = (a.jlc.jlcStock ?? 0) - (b.jlc.jlcStock ?? 0)
          break
        case 'unitPrice':
          cmp = (a.jlc.unitPrice ?? 0) - (b.jlc.unitPrice ?? 0)
          break
        case 'updated':
        default:
          cmp = (a.updatedAt || '').localeCompare(b.updatedAt || '')
          break
      }
      if (cmp === 0) cmp = a.lcscCode.localeCompare(b.lcscCode)
      return cmp * dir
    })
  }, [activeItems, statusFilter, query, sortKey, sortDir])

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
                          aria-label={t('Remove selected file', '清除已选文件')}
                          title={t('Remove selected file', '清除已选文件')}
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

      {viewingFriend && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-500/35 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-950 dark:bg-blue-950/30 dark:text-blue-100">
          <div className="flex items-center gap-2">
            <Users className="size-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <span>
              {t(
                `Viewing ${viewingFriend.name}'s stash (read-only · ${activeItems.length} parts)`,
                `正在查看好友「${viewingFriend.name}」的库存（只读 · 共 ${activeItems.length} 种物料）`
              )}
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => setOwnerFilter('mine')}
          >
            {t('Back to My Stash', '返回我的库存')}
          </Button>
        </div>
      )}

      {remoteError && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {remoteError}
        </div>
      )}

      <Card>
        <CardHeader className="space-y-3 pb-3">
          {/* Obvious clickable Account / Friend Stash Switcher Chips */}
          {accessibleAccounts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pb-1">
              <span className="mr-1 text-[11px] font-medium text-muted-foreground">
                {t('Stash:', '切换料库：')}
              </span>
              <button
                type="button"
                onClick={() => setOwnerFilter('mine')}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  isViewingOwnOnly
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'bg-background text-foreground hover:bg-muted'
                }`}
              >
                <Avatar className="size-4 rounded-full">
                  {currentMember.avatarUrl && (
                    <AvatarImage src={resolveApiUrl(currentMember.avatarUrl)} alt={currentMember.name} />
                  )}
                  <AvatarFallback className="text-[9px]">{currentMember.initials}</AvatarFallback>
                </Avatar>
                <span>{t('Mine', '我的库存')}</span>
                <span className="font-mono text-[10px] opacity-80">({items.length})</span>
              </button>
              {accessibleAccounts.map((acc) => {
                const selected = ownerFilter === acc.id
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => setOwnerFilter(acc.id)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                      selected
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'bg-background text-foreground hover:bg-muted'
                    }`}
                  >
                    <Avatar className="size-4 rounded-full">
                      {acc.avatarUrl && (
                        <AvatarImage src={resolveApiUrl(acc.avatarUrl)} alt={acc.name} />
                      )}
                      <AvatarFallback className="text-[9px]">{acc.initials}</AvatarFallback>
                    </Avatar>
                    <span>{acc.name}</span>
                    {acc.stashCount !== undefined && (
                      <span className="font-mono text-[10px] opacity-80">({acc.stashCount})</span>
                    )}
                  </button>
                )
              })}
              <button
                type="button"
                onClick={() => setOwnerFilter('all')}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  ownerFilter === 'all'
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                <Users className="size-3" />
                {t('All Accessible', '全部可看')}
              </button>
            </div>
          )}

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="text-base">{t('Parts & Market Quotes', '物料与市场行情')}</CardTitle>
              <CardDescription>
                {t(
                  `${filteredItems.length} parts · click LCSC # to copy, click row for price history`,
                  `共 ${filteredItems.length} 条记录 · 点击料号复制，点击行查看行情`
                )}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-52">
                <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('Search LCSC / MPN / package…', '搜 C编号 / MPN / 封装…')}
                  className="pl-8"
                />
              </div>
              <Select
                value={sortSelectValue}
                onValueChange={(v) => {
                  if (!v) return
                  const [k, d] = v.split(':') as [SortKey, SortDir]
                  setSortKey(k)
                  setSortDir(d)
                }}
              >
                <SelectTrigger className="w-40" aria-label={t('Sort inventory', '排序方式')}>
                  <ArrowUpDown className="mr-1 size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">
                    {sortSelectLabel[sortSelectValue] ?? t('Sort', '排序')}
                  </span>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="updated:desc">{t('Recently Updated', '最近更新 (新→旧)')}</SelectItem>
                  <SelectItem value="quantity:asc">{t('Stock: Low → High', '本地库存 (低→高)')}</SelectItem>
                  <SelectItem value="quantity:desc">{t('Stock: High → Low', '本地库存 (高→低)')}</SelectItem>
                  <SelectItem value="lcsc:asc">{t('LCSC #: A → Z', '料号 C 编号 (升序)')}</SelectItem>
                  <SelectItem value="lcsc:desc">{t('LCSC #: Z → A', '料号 C 编号 (降序)')}</SelectItem>
                  <SelectItem value="name:asc">{t('Part / MPN: A → Z', '器件型号 (A→Z)')}</SelectItem>
                  <SelectItem value="footprint:asc">{t('Package: A → Z', '封装规格 (A→Z)')}</SelectItem>
                  <SelectItem value="unitPrice:asc">{t('Price: Low → High', '单价 (低→高)')}</SelectItem>
                  <SelectItem value="unitPrice:desc">{t('Price: High → Low', '单价 (高→低)')}</SelectItem>
                  <SelectItem value="jlcStock:desc">{t('LCSC Stock: High → Low', 'JLC 库存 (高→低)')}</SelectItem>
                  <SelectItem value="jlcStock:asc">{t('LCSC Stock: Low → High', 'JLC 库存 (低→高)')}</SelectItem>
                </SelectContent>
              </Select>
              <Select
                value={ownerFilter}
                onValueChange={(v) => setOwnerFilter(v ?? 'mine')}
              >
                <SelectTrigger className="w-40" aria-label={t('Filter owner', '筛选归属账号')}>
                  <span className="truncate">{ownerFilterLabel}</span>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="mine">{t(`My Stash (${currentMember.name})`, `我的库存 (${currentMember.name})`)}</SelectItem>
                  <SelectItem value="all">{t('All Accessible Stashes', '全部可看库存')}</SelectItem>
                  {accessibleAccounts.map((acc) => (
                    <SelectItem key={acc.id} value={acc.id}>
                      {acc.name}{acc.isFriend ? t(' · Friend', ' · 好友') : ''}{acc.department ? ` (${acc.department})` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Sweller / PartsBox: Quick status pills + Engineering vs Quotes column presets */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant={statusFilter === 'all' ? 'default' : 'outline'}
                onClick={() => setStatusFilter('all')}
              >
                {t('All', '全部')} ({activeItems.length})
              </Button>
              <Button
                type="button"
                size="xs"
                variant={statusFilter === 'alert' ? 'default' : 'outline'}
                className={
                  statusFilter === 'alert'
                    ? 'bg-amber-600 text-white hover:bg-amber-600'
                    : alertCount > 0
                      ? 'border-amber-500/40 text-amber-700 dark:text-amber-300'
                      : ''
                }
                onClick={() => setStatusFilter('alert')}
              >
                <AlertTriangle className="size-3" />
                {t('Low / OOS', '仅看缺货预警')} ({alertCount})
              </Button>
              {pendingCount > 0 && (
                <Button
                  type="button"
                  size="xs"
                  variant={statusFilter === 'pending' ? 'default' : 'outline'}
                  onClick={() => setStatusFilter('pending')}
                >
                  {t('Pending Quote', '待同步')} ({pendingCount})
                </Button>
              )}
            </div>

            <div className="hidden items-center gap-1 rounded-md border bg-muted/30 p-0.5 md:flex">
              <Button
                type="button"
                size="xs"
                variant={columnPreset === 'engineering' ? 'secondary' : 'ghost'}
                onClick={() => setColumnPreset('engineering')}
              >
                {t('Engineering', '工程视图')}
              </Button>
              <Button
                type="button"
                size="xs"
                variant={columnPreset === 'quotes' ? 'secondary' : 'ghost'}
                onClick={() => setColumnPreset('quotes')}
              >
                {t('Quotes', '采购行情')}
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          <span role="status" className="sr-only">
            {copyResult && (copyResult.ok ? `Copied ${copyResult.code}` : 'Copy failed')}
          </span>

          {isTableLoading && activeItems.length === 0 ? (
            <div className="space-y-2.5 py-2">
              {Array.from({ length: 6 }).map((_, idx) => (
                <Skeleton key={idx} className="h-12 w-full rounded-lg" />
              ))}
            </div>
          ) : (
            <>
              {/* Mobile card layout (< 768px): zero horizontal scroll, immediate stock & 44px touch actions */}
              <div className="space-y-2.5 md:hidden">
                {filteredItems.map((item) => {
                  const isLow = item.quantity < item.safeMin
                  const isOos = item.quantity === 0
                  const ratio = Math.min(100, Math.round((item.quantity / Math.max(1, item.safeMin * 2)) * 100))
                  return (
                    <div
                      key={item.id}
                      className={`rounded-xl border p-3 text-xs ${
                        isOos
                          ? 'border-destructive/40 bg-destructive/5'
                          : isLow
                            ? 'border-amber-500/40 bg-amber-50/30 dark:bg-amber-950/15'
                            : 'bg-card'
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        {item.imageUrl && (
                          <img
                            src={item.imageUrl}
                            loading="lazy"
                            decoding="async"
                            alt=""
                            width={48}
                            height={48}
                            className="size-12 shrink-0 rounded-md border bg-white object-contain"
                            onError={(e) => {
                              e.currentTarget.hidden = true
                            }}
                          />
                        )}
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => void copyPartCode(item)}
                              aria-label={t(`Copy ${item.lcscCode}`, `复制料号 ${item.lcscCode}`)}
                              className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-foreground"
                            >
                              {item.lcscCode}
                              <Copy className="size-3 text-muted-foreground" />
                            </button>
                            <Badge variant="outline" className="max-w-[120px] truncate text-[10px]">
                              {item.footprintName}
                            </Badge>
                          </div>
                          <div className="truncate font-medium">{item.mpn}</div>
                          <div className="line-clamp-1 text-[11px] text-muted-foreground">{item.name}</div>
                        </div>
                      </div>

                      <div className="mt-2.5 space-y-1.5 border-t pt-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] text-muted-foreground">{item.location}</span>
                          <span className="tabular-nums">
                            <span
                              className={`text-sm font-bold ${
                                isOos
                                  ? 'text-destructive'
                                  : isLow
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : ''
                              }`}
                            >
                              {item.quantity}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {' '}
                              / {t('safe', '安全')} {item.safeMin}
                            </span>
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                          <div
                            className={`h-full rounded-full ${
                              isOos ? 'bg-destructive' : isLow ? 'bg-amber-500' : 'bg-foreground/60'
                            }`}
                            style={{ width: `${ratio}%` }}
                          />
                        </div>
                        <div className="flex items-center gap-2 pt-1">
                          {item.ownerId === currentMember.id && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-9 flex-1"
                              onClick={() => setEditingId(item.id)}
                            >
                              {t('Adjust Stock', '调整库存')}
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-9 flex-1"
                            onClick={() => setHistoryItem(item)}
                          >
                            <LineChart className="size-3.5" />
                            {t('Price Chart', '查看行情')}
                          </Button>
                        </div>
                      </div>
                    </div>
                  )
                })}
                {filteredItems.length === 0 && (
                  <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                    {t('No matching parts in your stash.', '当前个人库存中没有匹配记录')}
                    {query.trim().length >= 2 && (
                      <div className="mt-2">
                        <Button size="sm" variant="link" onClick={() => onSearchCatalog(query.trim())}>
                          {t('Search LCSC Catalog', '到元件目录查商城现货')}
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Desktop compact table (>= 768px): fits viewport with zero horizontal blowout */}
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-24">
                        <button
                          type="button"
                          onClick={() => toggleSort('lcsc')}
                          className="inline-flex items-center gap-1 font-medium hover:text-foreground"
                        >
                          {t('LCSC #', '料号 (JLC)')}
                          {renderSortIcon('lcsc')}
                        </button>
                      </TableHead>
                      <TableHead className="min-w-[160px] max-w-[260px]">
                        <button
                          type="button"
                          onClick={() => toggleSort('name')}
                          className="inline-flex items-center gap-1 font-medium hover:text-foreground"
                        >
                          {t('Part / MPN', '器件 / MPN')}
                          {renderSortIcon('name')}
                        </button>
                      </TableHead>
                      {columnPreset === 'engineering' ? (
                        <>
                          <TableHead className="w-24">
                            <button
                              type="button"
                              onClick={() => toggleSort('footprint')}
                              className="inline-flex items-center gap-1 font-medium hover:text-foreground"
                            >
                              {t('Package', '封装')}
                              {renderSortIcon('footprint')}
                            </button>
                          </TableHead>
                          <TableHead className="w-28">{t('Bin / Owner', '仓位 / 归属')}</TableHead>
                          <TableHead className="w-28 text-right">
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    onClick={() => toggleSort('quantity')}
                                    className="ml-auto inline-flex items-center gap-1 font-medium underline decoration-dotted underline-offset-4 hover:text-foreground"
                                  />
                                }
                              >
                                {t('Local Stock', '本地库存')}
                                {renderSortIcon('quantity')}
                              </TooltipTrigger>
                              <TooltipContent>
                                {t('Current quantity vs. safe minimum threshold (click to sort)', '当前可用库存 / 安全库存预警线（点击排序）')}
                              </TooltipContent>
                            </Tooltip>
                          </TableHead>
                          <TableHead className="w-32 text-right">{t('Actions', '操作')}</TableHead>
                        </>
                      ) : (
                        <>
                          <TableHead className="w-28 text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort('quantity')}
                              className="ml-auto inline-flex items-center gap-1 font-medium hover:text-foreground"
                            >
                              {t('Local Stock', '本地库存')}
                              {renderSortIcon('quantity')}
                            </button>
                          </TableHead>
                          <TableHead className="w-28 text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort('jlcStock')}
                              className="ml-auto inline-flex items-center gap-1 font-medium hover:text-foreground"
                            >
                              {t('LCSC Stock', 'JLC 库存')}
                              {renderSortIcon('jlcStock')}
                            </button>
                          </TableHead>
                          <TableHead className="w-36 text-right">
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    onClick={() => toggleSort('unitPrice')}
                                    className="ml-auto inline-flex items-center gap-1 font-medium underline decoration-dotted underline-offset-4 hover:text-foreground"
                                  />
                                }
                              >
                                {t('Unit / MOQ', '单价 / 起售')}
                                {renderSortIcon('unitPrice')}
                              </TooltipTrigger>
                              <TooltipContent>
                                {t('MOQ = Minimum Order Quantity (+step increment, click to sort)', 'MOQ 为最小起订量，括号内为递增步长（点击排序）')}
                              </TooltipContent>
                            </Tooltip>
                          </TableHead>
                          <TableHead className="w-36 text-right">{t('Quote', '行情状态')}</TableHead>
                        </>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredItems.map((item) => {
                      const isLow = item.quantity < item.safeMin
                      const isZero = item.quantity === 0
                      const isOos = item.jlc.jlcStock === 0 && item.jlc.syncStatus !== 'pending'
                      const ratio = Math.min(100, Math.round((item.quantity / Math.max(1, item.safeMin * 2)) * 100))
                      return (
                        <TableRow
                          key={item.id}
                          className={`cursor-pointer hover:bg-muted/40 ${
                            isZero ? 'bg-destructive/5' : isLow ? 'bg-amber-50/35 dark:bg-amber-950/15' : ''
                          }`}
                          onClick={() => setHistoryItem(item)}
                        >
                          <TableCell
                            className="group/copy cursor-copy p-0"
                            onClick={(event) => {
                              event.stopPropagation()
                              void copyPartCode(item)
                            }}
                          >
                            <button
                              type="button"
                              className="flex w-full cursor-copy items-center gap-1.5 rounded-sm px-2 py-2 text-left font-mono text-xs font-medium focus-visible:outline-2"
                              aria-label={t(`Copy ${item.lcscCode}`, `复制料号 ${item.lcscCode}`)}
                              title={t('Copy LCSC #', '复制料号')}
                            >
                              {item.lcscCode}
                              {copyResult?.id === item.id ? (
                                <Check size={13} className="text-emerald-600" />
                              ) : (
                                <Copy
                                  aria-hidden="true"
                                  size={13}
                                  className="text-muted-foreground opacity-0 group-hover/copy:opacity-100 group-focus-within/copy:opacity-100"
                                />
                              )}
                            </button>
                          </TableCell>
                          <TableCell className="max-w-[250px]">
                            <div className="flex items-center gap-2">
                              {item.imageUrl && (
                                <img
                                  src={item.imageUrl}
                                  loading="lazy"
                                  decoding="async"
                                  alt=""
                                  width={40}
                                  height={40}
                                  className="size-10 shrink-0 rounded-md border bg-white object-contain"
                                  onError={(e) => {
                                    e.currentTarget.hidden = true
                                  }}
                                />
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium" title={item.mpn}>
                                  {item.mpn}
                                </div>
                                <div className="truncate text-xs text-muted-foreground" title={item.name}>
                                  {item.name}
                                </div>
                              </div>
                            </div>
                          </TableCell>

                          {columnPreset === 'engineering' ? (
                            <>
                              <TableCell className="max-w-[108px]">
                                <Badge variant="outline" className="max-w-full truncate" title={item.footprintName}>
                                  {item.footprintName}
                                </Badge>
                              </TableCell>
                              <TableCell className="max-w-[140px]">
                                <div className="truncate text-xs font-medium" title={item.location}>
                                  {item.location}
                                </div>
                                <div className="truncate text-[11px] text-muted-foreground">{item.ownerName}</div>
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                <div className="inline-flex items-center justify-end gap-1">
                                  {(isZero || isLow) && (
                                    <AlertTriangle
                                      className={`size-3.5 shrink-0 ${
                                        isZero ? 'text-destructive' : 'text-amber-600 dark:text-amber-400'
                                      }`}
                                    />
                                  )}
                                  <span
                                    className={
                                      isZero
                                        ? 'font-bold text-destructive'
                                        : isLow
                                          ? 'font-semibold text-amber-600 dark:text-amber-400'
                                          : 'font-medium'
                                    }
                                  >
                                    {item.quantity}
                                  </span>
                                  <span className="text-xs text-muted-foreground">/ {item.safeMin}</span>
                                </div>
                                <div className="mt-1 ml-auto h-1 w-20 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                                  <div
                                    className={`h-full rounded-full ${
                                      isZero ? 'bg-destructive' : isLow ? 'bg-amber-500' : 'bg-foreground/50'
                                    }`}
                                    style={{ width: `${ratio}%` }}
                                  />
                                </div>
                              </TableCell>
                              <TableCell className="text-right">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  {item.ownerId === currentMember.id && (
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        setEditingId(item.id)
                                      }}
                                    >
                                      {t('Adjust', '调整库存')}
                                    </Button>
                                  )}
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    className="text-muted-foreground hover:text-foreground"
                                    title={t('Price history', '查看物料行情')}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setHistoryItem(item)
                                    }}
                                  >
                                    <LineChart className="size-3.5" />
                                    {t('Chart', '行情')}
                                  </Button>
                                </div>
                              </TableCell>
                            </>
                          ) : (
                            <>
                              <TableCell className="text-right tabular-nums">
                                <span
                                  className={
                                    isZero
                                      ? 'font-bold text-destructive'
                                      : isLow
                                        ? 'font-semibold text-amber-600 dark:text-amber-400'
                                        : ''
                                  }
                                >
                                  {item.quantity}
                                </span>
                                <span className="text-xs text-muted-foreground"> / {item.safeMin}</span>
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
                                    <div className="text-[11px] text-muted-foreground">
                                      {t(`MOQ ${item.jlc.moq} (+${item.jlc.minIncrement})`, `${item.jlc.moq} 起（+${item.jlc.minIncrement}）`)}
                                    </div>
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className="text-right">
                                <div className="inline-flex items-center justify-end gap-1.5">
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
                                    size="icon-xs"
                                    aria-label={t('Price history', '查看物料行情')}
                                    title={t('Price history', '查看物料行情')}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setHistoryItem(item)
                                    }}
                                  >
                                    <LineChart className="size-3.5" />
                                  </Button>
                                </div>
                              </TableCell>
                            </>
                          )}
                        </TableRow>
                      )
                    })}
                    {filteredItems.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                          {t('No matching parts in your stash.', '当前个人库存中没有匹配记录')}
                          {query.trim().length >= 2 && (
                            <Button size="sm" variant="link" onClick={() => onSearchCatalog(query.trim())}>
                              {t('Search LCSC Catalog', '到元件目录查商城现货')}
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {editingItem && (() => {
        const editableItems = filteredItems.filter((i) => i.ownerId === currentMember.id)
        const idx = editableItems.findIndex((i) => i.id === editingItem.id)
        return (
          <StockAdjustmentDialog
            key={editingItem.id}
            item={editingItem}
            positionLabel={idx >= 0 ? `${idx + 1}/${editableItems.length}` : undefined}
            onNavigate={
              editableItems.length > 1 && idx >= 0
                ? (dir) => {
                    const nextIdx = (idx + dir + editableItems.length) % editableItems.length
                    setEditingId(editableItems[nextIdx].id)
                  }
                : undefined
            }
            onAdjustStock={onAdjustStock}
            onLoadAdjustmentHistory={onLoadAdjustmentHistory}
            onClose={() => setEditingId(null)}
            onSaved={(message) => {
              setEditingId(null)
              setUploadNotice(message)
              toast.success(message)
            }}
          />
        )
      })()}
      {historyItem && <PriceHistoryDialog key={historyItem.id} lcscCode={historyItem.lcscCode}
        revision={quoteRevision} partTitle={historyItem.mpn} loadPoints={onFetchPriceHistory}
        onClose={() => setHistoryItem(null)} />}
    </div>
  )
}
