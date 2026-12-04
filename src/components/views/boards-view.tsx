import { lazy, Suspense, useCallback, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  Flame,
  History,
  Layers,
  Minus,
  PackageMinus,
  Pencil,
  Plus,
  RefreshCw,
  ShoppingCart,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react'
import { BomHistoryDialog, MaterialPlanDialog } from '@/components/board-material-dialogs'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { PriceHistoryDialog } from '@/components/price-history-dialog'
import { downloadBomCsv } from '@/lib/board-bom-csv'
import { toast } from '@/lib/toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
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
import { useI18n } from '@/lib/i18n'
import type {
  BoardBomLine,
  BomVersion,
  MaterialPlanLine,
  BoardDesignItem,
  BoardMarketInsight,
  BomInventoryItem,
  NavSection,
  PriceHistoryPoint,
  PublishDemandResult,
  StudioMember,
} from '@/types/studio'

import { CopyPartNumber } from '@/components/copy-part-number'

const BomGridEditor = lazy(() => import('@/components/bom-grid-editor'))

interface BoardsViewProps {
  boards: BoardDesignItem[]
  bomItems: BomInventoryItem[]
  marketInsights: BoardMarketInsight[]
  currentMember: StudioMember
  onAddBoard: (board: BoardDesignItem) => void
  onRenameBoard: (
    boardId: string,
    name: string,
    revision: string,
    productModel: string
  ) => Promise<void>
  onRecordBuild: (
    boardId: string,
    qty: number,
    note: string,
    allowNegative: boolean
  ) => Promise<void>
  onSaveBoardBom: (id: string, version: number | null, lines: BoardBomLine[], label: string) => Promise<void>
  onGetVersions: (id: string) => Promise<BomVersion[]>
  onPreviewPlan: (boards: Record<string, number>) => Promise<MaterialPlanLine[]>
  onExportShortage: (
    boardId: string | Record<string, number>,
    plannedQty: number,
    note: string
  ) => Promise<{ added: number; updated: number; totalShortageItems: number }>
  onPublishToMarket: (payload: {
    boardId?: string
    plannedQty?: number
    boards?: Record<string, number>
    title: string
    skipInvalid?: boolean
  }) => Promise<PublishDemandResult>
  onSyncJlc: () => void
  isSyncing: boolean
  quoteRevision: string
  onFetchPriceHistory: (lcscCode: string) => Promise<PriceHistoryPoint[]>
  onNavigate: (section: NavSection) => void
  onRefreshMarket: () => void
}

interface LineAnalysis {
  line: BoardBomLine
  stock: number
  needForOne: number
  buildable: number
}

interface BoardAnalysis {
  hasBom: boolean
  maxBuildable: number
  shortageCount: number
  lines: LineAnalysis[]
  bottlenecks: LineAnalysis[]
}

export function BoardsView({
  boards,
  bomItems,
  marketInsights,
  currentMember,
  onAddBoard,
  onRenameBoard,
  onRecordBuild,
  onSaveBoardBom,
  onGetVersions,
  onPreviewPlan,
  onExportShortage,
  onPublishToMarket,
  onSyncJlc,
  isSyncing,
  quoteRevision,
  onFetchPriceHistory,
  onRefreshMarket,
  onNavigate,
}: BoardsViewProps) {
  const { t } = useI18n()
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null)
  const [planAmounts, setPlanAmounts] = useState<Record<string, number>>({})

  function setBoardPlanAmount(boardId: string, qty: number) {
    setPlanAmounts((prev) => {
      const next = { ...prev }
      if (qty <= 0) {
        delete next[boardId]
      } else {
        next[boardId] = qty
      }
      return next
    })
  }
  const [modelFilter, setModelFilter] = useState<string>('全部型号')
  const [sortMode, setSortMode] = useState<'recommend' | 'replenish' | 'local' | 'cost'>('recommend')
  const [historyCode, setHistoryCode] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [renameTarget, setRenameTarget] = useState<BoardDesignItem | null>(null)
  const [renameName, setRenameName] = useState('')
  const [renameRevision, setRenameRevision] = useState('')
  const [renameModel, setRenameModel] = useState('')
  const [renameSubmitting, setRenameSubmitting] = useState(false)

  // Full-screen workspace state
  const [plannedQtyInput, setPlannedQtyInput] = useState('1')
  const [buildNote, setBuildNote] = useState('')
  const [allowNegative, setAllowNegative] = useState(false)
  const [buildSubmitting, setBuildSubmitting] = useState(false)
  const [exportSubmitting, setExportSubmitting] = useState(false)
  const [marketSubmitting, setMarketSubmitting] = useState(false)
  const [workspaceError, setWorkspaceError] = useState('')
  const [workspaceNotice, setWorkspaceNotice] = useState('')
  const [workspaceNoticeTarget, setWorkspaceNoticeTarget] = useState<'procurement' | 'market' | null>(null)
  const [gridFilter, setGridFilter] = useState<'all' | 'shortage' | 'ok'>('all')
  const [confirmDiscardTarget, setConfirmDiscardTarget] = useState<'editor' | 'workspace' | null>(null)
  const [confirmForceBuildOpen, setConfirmForceBuildOpen] = useState(false)

  const [name, setName] = useState('主板 A5')
  const [revision, setRevision] = useState('V1.1')
  const [productModel, setProductModel] = useState('轮足机器人阿尔法')
  const [mcu, setMcu] = useState('STM32H743ZIT6')
  const [layers, setLayers] = useState('6')
  const [dimensions, setDimensions] = useState('A5 主控板')

  const modelOptions = useMemo(() => {
    const set = new Set<string>()
    for (const b of boards) {
      if (b.productModel) set.add(b.productModel)
    }
    return Array.from(set)
  }, [boards])

  const insightByBoardId = useMemo(() => {
    const map = new Map<string, BoardMarketInsight>()
    for (const item of marketInsights) {
      map.set(item.boardId, item)
    }
    return map
  }, [marketInsights])

  const filteredBoards = useMemo(() => {
    const base =
      modelFilter === '全部型号'
        ? [...boards]
        : boards.filter((b) => b.productModel === modelFilter)
    base.sort((a, b) => {
      const ia = insightByBoardId.get(a.id)
      const ib = insightByBoardId.get(b.id)
      if (!ia && !ib) return 0
      if (!ia) return 1
      if (!ib) return -1
      if (sortMode === 'local') return ib.localBuildable - ia.localBuildable
      if (sortMode === 'replenish') return (ia.replenishCostCny ?? Infinity) - (ib.replenishCostCny ?? Infinity)
      if (sortMode === 'cost') return (ia.singleBoardCostCny ?? Infinity) - (ib.singleBoardCostCny ?? Infinity)
      return ib.recommendScore - ia.recommendScore
    })
    return base
  }, [boards, modelFilter, sortMode, insightByBoardId])

  const topOpportunity = useMemo(() => {
    for (const b of filteredBoards) {
      const ins = insightByBoardId.get(b.id)
      if (ins && (ins.localBuildable > 0 || ins.marketCanBuild)) {
        return { board: b, insight: ins }
      }
    }
    return null
  }, [filteredBoards, insightByBoardId])

  const [editingBom, setEditingBom] = useState(false)
  const [dirtyBom, setDirtyBom] = useState(false)
  const [savingBom, setSavingBom] = useState(false)


  const stockByCode = useMemo(() => {
    const map = new Map<string, number>()
    for (const item of bomItems) {
      const code = item.lcscCode.trim().toUpperCase()
      map.set(code, (map.get(code) ?? 0) + item.quantity)
    }
    return map
  }, [bomItems])

  const analyzeBoard = useCallback((board: BoardDesignItem): BoardAnalysis => {
    const activeLines = (board.materialLines ?? board.bomPreview).filter((l) => l.qtyPerBoard > 0)
    if (activeLines.length === 0) {
      return {
        hasBom: false,
        maxBuildable: 0,
        shortageCount: 0,
        lines: [],
        bottlenecks: [],
      }
    }

    const analyzed: LineAnalysis[] = activeLines.map((line) => {
      const code = line.lcscCode.trim().toUpperCase()
      const stock = stockByCode.get(code) ?? 0
      const needForOne = line.qtyPerBoard
      const buildable = needForOne > 0 ? Math.floor(stock / needForOne) : 0
      return { line, stock, needForOne, buildable }
    })

    const sorted = [...analyzed].sort((a, b) => a.buildable - b.buildable)
    const maxBuildable = sorted[0]?.buildable ?? 0
    const shortageCount = analyzed.filter((x) => x.buildable === 0).length
    const bottlenecks = sorted.slice(0, 3)

    return {
      hasBom: true,
      maxBuildable,
      shortageCount,
      lines: sorted,
      bottlenecks,
    }
  }, [stockByCode])

  const selectedBoard = useMemo(
    () => boards.find((b) => b.id === selectedBoardId) ?? null,
    [boards, selectedBoardId]
  )

  const plannedQty = Math.max(1, Number.parseInt(plannedQtyInput, 10) || 1)

  const workspaceAnalysis = useMemo(() => {
    if (!selectedBoard) return null
    const base = analyzeBoard(selectedBoard)
    const rows = base.lines.map((entry, index) => {
      const needTotal = entry.line.qtyPerBoard * plannedQty
      const shortage = Math.max(0, needTotal - entry.stock)
      const isOk = shortage === 0
      return {
        index: index + 1,
        ...entry,
        needTotal,
        market: insightByBoardId.get(selectedBoard.id)?.marketQuotes?.[entry.line.lcscCode.trim().toUpperCase()],
        shortage,
        isOk,
      }
    })
    const okCount = rows.filter((r) => r.isOk).length
    const shortageRows = rows.filter((r) => !r.isOk)
    const totalShortageUnits = shortageRows.reduce((sum, r) => sum + r.shortage, 0)
    const totalRequiredUnits = rows.reduce((sum, r) => sum + r.needTotal, 0)

    const visibleRows = rows.filter((r) => {
      if (gridFilter === 'shortage') return !r.isOk
      if (gridFilter === 'ok') return r.isOk
      return true
    })

    // Endsley L3 Projection: post-build stock depletion & cross-board impact on shared parts
    const needByCode = new Map<string, number>()
    for (const r of rows) {
      const code = r.line.lcscCode.trim().toUpperCase()
      needByCode.set(code, (needByCode.get(code) ?? 0) + r.needTotal)
    }
    const safeMinByCode = new Map<string, number>()
    for (const item of bomItems) {
      const code = item.lcscCode.trim().toUpperCase()
      safeMinByCode.set(code, Math.max(safeMinByCode.get(code) ?? 0, item.safeMin))
    }
    const projectedStock = new Map<string, number>(stockByCode)
    let willDepleteCount = 0
    let willDropBelowSafeCount = 0
    for (const [code, need] of needByCode.entries()) {
      const before = stockByCode.get(code) ?? 0
      const after = Math.max(0, before - need)
      projectedStock.set(code, after)
      if (before > 0 && after === 0) willDepleteCount += 1
      else if (before >= (safeMinByCode.get(code) ?? 0) && after < (safeMinByCode.get(code) ?? 0)) {
        willDropBelowSafeCount += 1
      }
    }
    const affectedOtherBoards: { id: string; name: string; beforeKits: number; afterKits: number }[] = []
    for (const other of boards) {
      if (other.id === selectedBoard.id) continue
      const oLines = (other.bomPreview ?? []).filter((l) => l.qtyPerBoard > 0)
      if (oLines.length === 0) continue
      const oNeed = new Map<string, number>()
      for (const l of oLines) {
        const c = l.lcscCode.trim().toUpperCase()
        oNeed.set(c, (oNeed.get(c) ?? 0) + l.qtyPerBoard)
      }
      let beforeKits = Number.POSITIVE_INFINITY
      let afterKits = Number.POSITIVE_INFINITY
      for (const [c, perBoard] of oNeed.entries()) {
        beforeKits = Math.min(beforeKits, Math.floor((stockByCode.get(c) ?? 0) / perBoard))
        afterKits = Math.min(afterKits, Math.floor((projectedStock.get(c) ?? 0) / perBoard))
      }
      if (!Number.isFinite(beforeKits)) beforeKits = 0
      if (!Number.isFinite(afterKits)) afterKits = 0
      if (afterKits < beforeKits) {
        affectedOtherBoards.push({ id: other.id, name: other.name, beforeKits, afterKits })
      }
    }

    return {
      hasBom: base.hasBom,
      rows,
      visibleRows,
      okCount,
      shortageCount: shortageRows.length,
      totalShortageUnits,
      totalRequiredUnits,
      willDepleteCount,
      willDropBelowSafeCount,
      affectedOtherBoards,
    }
  }, [selectedBoard, plannedQty, gridFilter, analyzeBoard, insightByBoardId, bomItems, stockByCode, boards])

  function openBoardWorkspace(board: BoardDesignItem) {
    setSelectedBoardId(board.id)
    setPlannedQtyInput('1')
    setBuildNote('')
    setAllowNegative(false)
    setWorkspaceError('')
    setWorkspaceNotice('')
    setWorkspaceNoticeTarget(null)
    setGridFilter('all')
  }

  function openRenameDialog(board: BoardDesignItem) {
    setRenameTarget(board)
    setRenameName(board.name)
    setRenameRevision(board.revision)
    setRenameModel(board.productModel || '轮足机器人阿尔法')
  }

  async function handleConfirmRename(e: React.FormEvent) {
    e.preventDefault()
    if (!renameTarget) return
    const nextName = renameName.trim()
    if (!nextName) return
    setRenameSubmitting(true)
    try {
      await onRenameBoard(
        renameTarget.id,
        nextName,
        renameRevision.trim() || renameTarget.revision,
        renameModel.trim() || renameTarget.productModel || '未归类型号'
      )
      setRenameTarget(null)
    } finally {
      setRenameSubmitting(false)
    }
  }

  function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    onAddBoard({
      id: `brd-${Date.now()}`,
      name: name.trim() || '未命名板卡',
      revision: revision.trim() || 'V1.0',
      productModel: productModel.trim() || '未归类型号',
      mcu: mcu.trim() || '-',
      layers: Math.max(1, Number.parseInt(layers, 10) || 2),
      dimensions: dimensions.trim() || '-',
      ownerId: currentMember.id,
      ownerName: currentMember.name,
      bomVersion: 'BOM-INIT',
      bomVersionId: null,
      totalLines: 0,
      totalCostPerBoard: 0,
      status: '可用',
      updatedAt: new Date().toISOString().slice(0, 10),
      notes: '新建板卡档案，可导入 BOM CSV 后直接核算可打套数与出板扣料。',
      bomPreview: [],
    })
    setCreateOpen(false)
  }

  function handleDownloadBoardBom(board: BoardDesignItem) {
    const srcLines = board.bomPreview.length > 0 ? board.bomPreview : (board.materialLines ?? [])
    if (srcLines.length === 0) {
      toast.info(t('This board has no BOM lines yet.', '该板卡暂未导入 BOM 明细。'))
      return
    }
    const safeName = `${board.name}-${board.revision}`
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, '_')
    downloadBomCsv(
      srcLines.map((line) => ({
        lcscCode: line.lcscCode || '',
        name: line.name || '',
        footprint: line.footprint || '-',
        designator: line.designator || '-',
        qtyPerBoard: String(line.qtyPerBoard),
      })),
      `${safeName}-BOM.csv`
    )
    toast.success(
      t(
        `Downloaded BOM CSV (${srcLines.length} lines) for ${board.name}.`,
        `已下载「${board.name}」BOM CSV（共 ${srcLines.length} 行）。`
      )
    )
  }

  async function handleConfirmBuild() {
    if (!selectedBoard) return
    setBuildSubmitting(true)
    setWorkspaceError('')
    setWorkspaceNotice('')
    setWorkspaceNoticeTarget(null)
    try {
      await onRecordBuild(selectedBoard.id, plannedQty, buildNote.trim(), allowNegative)
      const msg = t(
        `Recorded build of ${plannedQty}x "${selectedBoard.name}"; BOM stock deducted.`,
        `已记录「${selectedBoard.name}」出板 ${plannedQty} 套，对应 BOM 库存已自动扣减。`
      )
      setWorkspaceNotice(msg)
      toast.success(msg)
      setBuildNote('')
    } catch (err) {
      let msg = err instanceof Error ? err.message : String(err)
      try {
        const parsed = JSON.parse(msg) as { detail?: string }
        if (parsed.detail) msg = parsed.detail
      } catch {
        // plain error text
      }
      setWorkspaceError(msg)
      toast.error(msg)
    } finally {
      setBuildSubmitting(false)
    }
  }

  async function handleExportShortageToProcurement() {
    if (!selectedBoard) return
    setExportSubmitting(true)
    setWorkspaceError('')
    setWorkspaceNotice('')
    setWorkspaceNoticeTarget(null)
    try {
      const res = await onExportShortage(
        selectedBoard.id,
        plannedQty,
        buildNote.trim() || `按 ${plannedQty} 套计划出板导出缺料`
      )
      if (res.totalShortageItems === 0) {
        const msg = t(
          `All parts are in stock for ${plannedQty}x; nothing exported.`,
          `按 ${plannedQty} 套核算全部物料齐套，无需导出缺料。`
        )
        setWorkspaceNotice(msg)
        toast.info(msg)
      } else {
        const msg = t(
          `Exported ${res.totalShortageItems} shortages to Procurement (+${res.added} new, ${res.updated} updated).`,
          `已成功导出 ${res.totalShortageItems} 项缺料到「待确认采购」（新增 ${res.added} 项，更新 ${res.updated} 项）。`
        )
        setWorkspaceNotice(msg)
        setWorkspaceNoticeTarget('procurement')
        toast.success(msg, {
          durationMs: 7000,
          actionLabel: t('Go to Procurement', '前往待确认采购'),
          onAction: () => {
            setSelectedBoardId(null)
            onNavigate('procurement')
          },
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setWorkspaceError(msg)
      toast.error(msg)
    } finally {
      setExportSubmitting(false)
    }
  }

  async function handlePublishBoardShortageToMarket() {
    if (!selectedBoard || !workspaceAnalysis || workspaceAnalysis.shortageCount === 0) return
    setMarketSubmitting(true)
    setWorkspaceError('')
    setWorkspaceNotice('')
    setWorkspaceNoticeTarget(null)
    try {
      const res = await onPublishToMarket({
        boardId: selectedBoard.id,
        plannedQty,
        title: `寻料单 · ${workspaceAnalysis.shortageCount} 项元器件`,
        skipInvalid: true,
      })
      const skipped = res.skippedInvalidCodes?.length
        ? `（已跳过 ${res.skippedInvalidCodes.length} 项非立创目录料号）`
        : ''
      const msg = t(
        `Posted ${res.itemCount} shortage items to Stash Market (matched ${res.matchedChefsCount} stashes).`,
        `已发布 ${res.itemCount} 项缺料到料场${skipped}，匹配到 ${res.matchedChefsCount} 位料理人。`
      )
      setWorkspaceNotice(msg)
      setWorkspaceNoticeTarget('market')
      toast.success(msg, {
        durationMs: 7000,
        actionLabel: t('Go to Market', '去料场查看'),
        onAction: () => {
          setSelectedBoardId(null)
          onNavigate('market')
        },
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setWorkspaceError(msg)
      toast.error(msg)
    } finally {
      setMarketSubmitting(false)
    }
  }

  function requestLeaveEditor(target: 'editor' | 'workspace' = 'editor') {
    if (savingBom) return false
    if (dirtyBom) {
      setConfirmDiscardTarget(target)
      return false
    }
    setEditingBom(false)
    setDirtyBom(false)
    if (target === 'workspace') setSelectedBoardId(null)
    return true
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            {t('Boards & Build Readiness', '历史板子与出板扣料')}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t(
              'Click any board to inspect BOM readiness, post shortages to Stash Market, or deduct stock.',
              '点击板子进入 BOM 核算页，支持导出采购、发布缺料到料场或出板扣料。'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onSyncJlc} disabled={isSyncing}>
            <RefreshCw className={isSyncing ? 'animate-spin' : ''} />
            {isSyncing ? t('Syncing…', '正在同步行情…') : t('Sync Quotes', '同步实时市场行情')}
          </Button>
          <MaterialPlanDialog
            boards={boards}
            amounts={planAmounts}
            onChangeAmount={setBoardPlanAmount}
            onPreview={onPreviewPlan}
            onExport={selection => onExportShortage(selection, 1, t('Kit Plan', '整机备料'))}
            onPublishToMarket={(selection, shortageCount) =>
              onPublishToMarket({
                boards: selection,
                title: t(`Kit Shortage · ${shortageCount} parts`, `整机缺料寻单 · ${shortageCount} 项元器件`),
                skipInvalid: true,
              })
            }
            onNavigate={onNavigate}
          />
          <Dialog open={createOpen} onOpenChange={setCreateOpen}>
            <DialogTrigger render={<Button size="sm" />}>
              <Plus />
              {t('New Board', '新增板子')}
            </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('New Board', '新增板卡档案')}</DialogTitle>
              <DialogDescription>
                {t('Create a board and import its BOM CSV to check stock readiness.', '创建后可导入 BOM CSV 核算可打套数与出板扣料。')}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleCreate} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="brd-model">{t('Product Line', '所属产品型号')}</Label>
                <Input
                  id="brd-model"
                  list="product-model-list"
                  placeholder={t('e.g. Robot Alpha', '例如：轮足机器人阿尔法')}
                  value={productModel}
                  onChange={(e) => setProductModel(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="brd-name">{t('Board Name', '板卡名称')}</Label>
                  <Input id="brd-name" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="brd-rev">{t('Revision', '版本号')}</Label>
                  <Input
                    id="brd-rev"
                    value={revision}
                    onChange={(e) => setRevision(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="brd-mcu">{t('MCU', '主控芯片')}</Label>
                  <Input id="brd-mcu" value={mcu} onChange={(e) => setMcu(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="brd-layers">{t('Layers', '板层数')}</Label>
                  <Input
                    id="brd-layers"
                    type="number"
                    min={1}
                    value={layers}
                    onChange={(e) => setLayers(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="brd-dim">{t('Dimensions', '板框尺寸')}</Label>
                  <Input
                    id="brd-dim"
                    value={dimensions}
                    onChange={(e) => setDimensions(e.target.value)}
                  />
                </div>
              </div>

              <DialogFooter>
                <Button type="submit">{t('Create Board', '创建板卡')}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      <datalist id="product-model-list">
        {modelOptions.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>

      {topOpportunity && (
        <div className="flex flex-col gap-2 rounded-lg border border-emerald-500/40 bg-emerald-50/70 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between dark:bg-emerald-950/30">
          <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200">
            <Sparkles className="size-4 shrink-0 text-emerald-600" />
            <span>
              <strong>{t('Build Recommendation:', '打板推荐：')}</strong>{' '}
              {topOpportunity.board.name} {topOpportunity.board.revision} (
              {topOpportunity.board.productModel}) — {topOpportunity.insight.alertText}
            </span>
          </div>
          <Button
            size="xs"
            variant="secondary"
            onClick={() => openBoardWorkspace(topOpportunity.board)}
          >
            {t('Inspect Board', '立即核算此板')}
            <ArrowRight />
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">{t('Product:', '按型号筛选：')}</span>
          <Button
            size="xs"
            variant={modelFilter === '全部型号' ? 'default' : 'outline'}
            onClick={() => setModelFilter('全部型号')}
          >
            {t(`All (${boards.length})`, `全部型号 (${boards.length})`)}
          </Button>
          {modelOptions.map((m) => {
            const count = boards.filter((b) => b.productModel === m).length
            return (
              <Button
                key={m}
                size="xs"
                variant={modelFilter === m ? 'default' : 'outline'}
                onClick={() => setModelFilter(m)}
              >
                {m} ({count})
              </Button>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Sort:', '自动排序：')}</span>
          {(
            [
              ['recommend', t('Recommended', '智能推荐')],
              ['replenish', t('Lowest Replenish', '补齐成本最低')],
              ['cost', t('Lowest BOM Cost', '单板成本最低')],
              ['local', t('Most Buildable', '本地可打最多')],
            ] as const
          ).map(([mode, label]) => (
            <Button
              key={mode}
              size="xs"
              variant={sortMode === mode ? 'default' : 'outline'}
              onClick={() => setSortMode(mode)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {filteredBoards.map((board) => {
          const analysis = analyzeBoard(board)
          const insight = insightByBoardId.get(board.id)
          const builtCount = board.builtCount ?? 0
          const latestBuild = board.recentBuilds?.[0]

          return (
            <Card
              key={board.id}
              className="flex cursor-pointer flex-col justify-between transition-colors hover:border-primary/50"
              onClick={() => openBoardWorkspace(board)}
            >
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="mb-1">
                      <Badge variant="secondary" className="text-[11px] font-normal">
                        {board.productModel}
                      </Badge>
                    </div>
                    <CardTitle className="flex items-center gap-1.5 text-base">
                      <span>{board.name}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {board.revision}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="size-6 text-muted-foreground hover:text-foreground"
                        title={t('Rename board', '重命名板卡')}
                        aria-label={t('Rename board', '重命名板卡')}
                        onClick={(e) => {
                          e.stopPropagation()
                          openRenameDialog(board)
                        }}
                      >
                        <Pencil className="size-3" />
                      </Button>
                    </CardTitle>
                    <CardDescription className="mt-1 flex items-center gap-1.5 text-xs">
                      <Layers className="size-3.5" />
                      <span>
                        {board.mcu} · {board.layers}{t('L', ' 层')} · {board.dimensions}
                      </span>
                    </CardDescription>
                  </div>
                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {(planAmounts[board.id] ?? 0) <= 0 ? (
                      <Button
                        type="button"
                        size="icon-sm"
                        className="size-8 rounded-md font-bold shadow-xs"
                        title={t('Add to kit plan', '添加到整机备料')}
                        aria-label={t('Add to kit plan', '添加到整机备料')}
                        onClick={() => setBoardPlanAmount(board.id, 1)}
                      >
                        <Plus className="size-4" />
                      </Button>
                    ) : (
                      <div className="flex items-center rounded-md border bg-background p-0.5 shadow-xs">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="size-7"
                          title={t('Decrease sets', '减少备料套数')}
                          aria-label={t('Decrease sets', '减少备料套数')}
                          onClick={() =>
                            setBoardPlanAmount(board.id, (planAmounts[board.id] ?? 1) - 1)
                          }
                        >
                          <Minus className="size-3.5" />
                        </Button>
                        <Input
                          type="number"
                          min={0}
                          className="h-7 w-12 border-0 px-1 text-center font-mono text-xs font-semibold tabular-nums focus-visible:ring-0"
                          value={planAmounts[board.id] ?? 0}
                          onChange={(e) =>
                            setBoardPlanAmount(
                              board.id,
                              Math.max(0, Number.parseInt(e.target.value, 10) || 0)
                            )
                          }
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="size-7"
                          title="增加备料套数"
                          onClick={() =>
                            setBoardPlanAmount(board.id, (planAmounts[board.id] ?? 0) + 1)
                          }
                        >
                          <Plus className="size-3.5" />
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-3 text-sm">
                {!analysis.hasBom ? (
                  <div className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
                    {t('No BOM attached yet. Click to edit or import CSV.', '暂未关联 BOM 明细，点击卡片进入后可导入 BOM CSV。')}
                  </div>
                ) : (
                  <div className="space-y-2.5 rounded-lg bg-muted/50 p-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs text-muted-foreground">
                        {t('Buildable Sets', '当前 BOM 可打套数')}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {analysis.maxBuildable > 0 ? (
                          <CheckCircle2 className="size-4 text-emerald-600" />
                        ) : (
                          <AlertTriangle className="size-4 text-red-500" />
                        )}
                        <span
                          className={`text-2xl font-bold tabular-nums ${
                            analysis.maxBuildable > 0
                              ? 'text-emerald-600'
                              : 'text-red-600'
                          }`}
                        >
                          {analysis.maxBuildable} {t('sets', '套')}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>{t(`BOM: ${analysis.lines.length} lines`, `BOM 用料：${analysis.lines.length} 种`)}</span>
                      <span>
                        {analysis.shortageCount > 0
                          ? t(`${analysis.shortageCount} shortages`, `当前缺料 ${analysis.shortageCount} 项`)
                          : t('All parts in stock', '全部物料齐套')}
                      </span>
                    </div>

                    <div className="space-y-1 border-t pt-2">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        {analysis.maxBuildable === 0
                          ? t('Top 3 Bottlenecks', '缺料瓶颈 Top 3')
                          : t('Lowest Stock Parts', '最先见底物料')}
                      </div>
                      {analysis.bottlenecks.map((b) => (
                        <div
                          key={`${b.line.lcscCode}-${b.line.designator}`}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="truncate font-mono text-[11px]">
                            {b.line.lcscCode} · {b.line.name}
                          </span>
                          <span
                            className={`shrink-0 font-mono text-[11px] tabular-nums ${
                              b.buildable === 0
                                ? 'font-semibold text-red-600'
                                : 'text-muted-foreground'
                            }`}
                          >
                            {t(
                              `${b.stock}/${b.line.qtyPerBoard} (${b.buildable}x)`,
                              `余 ${b.stock} / 需 ${b.line.qtyPerBoard} (${b.buildable}套)`
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {insight && analysis.hasBom && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-2 text-[11px]">
                    <div className="flex items-center gap-1.5">
                      <Badge
                        variant={insight.marketCanBuild ? 'secondary' : 'outline'}
                        className="text-[10px]"
                      >
                        {insight.marketCanBuild
                          ? t('Market in stock', '缺料均可补齐')
                          : [
                              insight.marketOosCount > 0 && t(`OOS ${insight.marketOosCount}`, `库存不足 ${insight.marketOosCount} 项`),
                              insight.marketUnknownCount > 0 && t(`Unquoted ${insight.marketUnknownCount}`, `待查询 ${insight.marketUnknownCount} 项`),
                            ].filter(Boolean).join(' · ')}
                      </Badge>
                      {insight.priceDeltaPct !== 0 && (
                        <span
                          className={`inline-flex items-center gap-0.5 font-mono font-medium ${
                            insight.priceDeltaPct < 0
                              ? 'text-emerald-600'
                              : 'text-amber-600'
                          }`}
                        >
                          {insight.priceDeltaPct < 0 ? (
                            <TrendingDown className="size-3" />
                          ) : (
                            <TrendingUp className="size-3" />
                          )}
                          {insight.priceDeltaPct > 0 ? '+' : ''}
                          {insight.priceDeltaPct.toFixed(1)}%
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-muted-foreground tabular-nums">
                      {t('BOM', '单板')} {insight.singleBoardCostCny == null ? '—' : '¥' + insight.singleBoardCostCny.toFixed(1)} · {t('Replenish', '补齐')} {insight.replenishCostCny == null ? '—' : '¥' + insight.replenishCostCny.toFixed(1)}
                    </div>
                  </div>
                )}

                {latestBuild && (
                  <div className="flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] text-muted-foreground">
                    <History className="size-3.5 shrink-0" />
                    <span className="truncate">
                      {t(`Last build ${latestBuild.qty}x · ${latestBuild.createdAt}`, `最近出板 ${latestBuild.qty} 套 · ${latestBuild.createdAt}`)}
                    </span>
                  </div>
                )}
              </CardContent>

              <CardFooter className="flex items-center justify-between gap-2 border-t pt-3">
                <span className="text-xs text-muted-foreground">
                  {t(`Built ${builtCount}x`, `已出板 ${builtCount} 套`)}
                </span>
                <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                  {analysis.hasBom && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      title={t('Download BOM CSV', '下载该板卡 BOM CSV')}
                      aria-label={t(`Download BOM for ${board.name}`, `下载 ${board.name} 的 BOM`)}
                      onClick={() => handleDownloadBoardBom(board)}
                    >
                      <Download className="size-3.5" />
                      {t('BOM', '下载 BOM')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => openBoardWorkspace(board)}
                  >
                    {t('Inspect / Build', '核算 / 出板')}
                    <ArrowRight />
                  </Button>
                </div>
              </CardFooter>
            </Card>
          )
        })}
      </div>

      {/* 点击板子后的全屏 BOM 核算 & 一键导出缺料工作台 */}
      <Dialog
        open={selectedBoard !== null}
        onOpenChange={(open, details) => {
          if (open) return
          if (editingBom && (details.reason === 'escape-key' || details.reason === 'outside-press' || !requestLeaveEditor('workspace'))) {
            details.cancel()
            return
          }
          setSelectedBoardId(null)
        }}
      >
        <DialogContent className="flex h-[94vh] w-[97vw] max-w-[97vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[97vw]">
          {selectedBoard && workspaceAnalysis && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/30 px-5 py-3 pr-12">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-semibold">
                      {selectedBoard.name}{' '}
                      <span className="font-mono text-sm text-muted-foreground">
                        {selectedBoard.revision}
                      </span>
                    </h2>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="size-6 text-muted-foreground hover:text-foreground"
                      title={t('Rename / edit model', '重命名 / 修改型号')}
                      aria-label={t('Rename / edit model', '重命名 / 修改型号')}
                      onClick={() => openRenameDialog(selectedBoard)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Badge variant="secondary">{selectedBoard.productModel}</Badge>
                    <Badge variant="outline">{t(`Built ${selectedBoard.builtCount ?? 0}x`, `已出板 ${selectedBoard.builtCount ?? 0} 套`)}</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {selectedBoard.mcu} · {selectedBoard.layers}L · {selectedBoard.dimensions} · BOM {selectedBoard.bomVersion}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {workspaceAnalysis.hasBom && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleDownloadBoardBom(selectedBoard)}
                    >
                      <Download className="size-3.5" />
                      {t('Download BOM', '下载 BOM')}
                    </Button>
                  )}
                  <BomHistoryDialog key={selectedBoard.id} boardId={selectedBoard.id} onLoad={onGetVersions} />
                  {!editingBom && <Button size="sm" onClick={() => setEditingBom(true)}>
                    <Pencil /> {t('Edit BOM', '编辑 BOM 表格')}
                  </Button>}
                </div>
              </div>

              {editingBom ? <Suspense fallback={<p role="status" className="p-4">{t('Loading grid editor…', '加载表格编辑器…')}</p>}>
                <BomGridEditor board={selectedBoard} onDirty={setDirtyBom} onSaving={setSavingBom}
                  onCancel={() => requestLeaveEditor('editor')} onSave={onSaveBoardBom} onSaved={() => {
                    setEditingBom(false)
                    setDirtyBom(false)
                    setWorkspaceError('')
                    const msg = t('BOM saved and recalculated.', 'BOM 已保存，齐套数量已重新核算。')
                    setWorkspaceNotice(msg)
                    toast.success(msg)
                  }} />
              </Suspense> : (
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:grid md:grid-cols-[330px_minmax(0,1fr)] md:overflow-hidden">
                <div className="flex shrink-0 flex-col gap-3.5 border-b bg-muted/10 p-4 md:min-h-0 md:overflow-y-auto md:border-r md:border-b-0">
                  <div className="space-y-2 rounded-lg border bg-background p-3.5">
                    <Label htmlFor="planned-qty" className="text-xs font-medium">
                      {t('Planned Quantity (sets)', '计划出板数量（套）')}
                    </Label>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label={t('Decrease planned quantity', '减少计划套数')}
                        className="size-9 shrink-0"
                        onClick={() =>
                          setPlannedQtyInput(String(Math.max(1, plannedQty - 1)))
                        }
                      >
                        <Minus className="size-4" />
                      </Button>
                      <Input
                        id="planned-qty"
                        type="number"
                        min={1}
                        className="h-9 text-center font-mono text-base font-semibold tabular-nums"
                        value={plannedQtyInput}
                        onChange={(e) => setPlannedQtyInput(e.target.value)}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label={t('Increase planned quantity', '增加计划套数')}
                        className="size-9 shrink-0"
                        onClick={() => setPlannedQtyInput(String(plannedQty + 1))}
                      >
                        <Plus className="size-4" />
                      </Button>
                    </div>
                    <div className="flex gap-1.5 pt-1">
                      {[1, 2, 5, 10].map((preset) => (
                        <Button
                          key={preset}
                          type="button"
                          variant={plannedQty === preset ? 'default' : 'outline'}
                          size="xs"
                          className="flex-1 font-mono"
                          onClick={() => setPlannedQtyInput(String(preset))}
                        >
                          {preset}{t('x', ' 套')}
                        </Button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <div className="rounded-lg border bg-emerald-50/70 p-3 dark:bg-emerald-950/30">
                      <div className="text-emerald-700 dark:text-emerald-300">{t('In Stock', '库存足够')}</div>
                      <div className="mt-1 text-xl font-bold text-emerald-700 tabular-nums dark:text-emerald-300">
                        {workspaceAnalysis.okCount}
                      </div>
                    </div>
                    <div className="rounded-lg border bg-red-50/80 p-3 dark:bg-red-950/35">
                      <div className="text-red-700 dark:text-red-300">{t('Shortages', '缺料项数')}</div>
                      <div className="mt-1 text-xl font-bold text-red-700 tabular-nums dark:text-red-300">
                        {workspaceAnalysis.shortageCount}
                      </div>
                    </div>
                    <div className="col-span-2 flex items-center justify-between rounded-lg border bg-background px-3 py-2">
                      <span className="text-muted-foreground">
                        {t(`${plannedQty}x Need / Short`, `${plannedQty} 套总需用 / 总缺口器件`)}
                      </span>
                      <span className="font-mono font-semibold tabular-nums">
                        {workspaceAnalysis.totalRequiredUnits} /{' '}
                        <span className="text-red-600">
                          {t(`-${workspaceAnalysis.totalShortageUnits}`, `缺 ${workspaceAnalysis.totalShortageUnits}`)}
                        </span>
                      </span>
                    </div>
                  </div>

                  <div className="space-y-2 rounded-lg border bg-background p-3.5">
                    <div className="text-xs font-medium">{t('Replenish & Stash Market', '缺料补采与料场寻料')}</div>
                    <Button
                      className="w-full"
                      variant={workspaceAnalysis.shortageCount > 0 ? 'default' : 'outline'}
                      disabled={
                        !workspaceAnalysis.hasBom ||
                        workspaceAnalysis.shortageCount === 0 ||
                        exportSubmitting
                      }
                      onClick={() => void handleExportShortageToProcurement()}
                    >
                      <ShoppingCart />
                      {exportSubmitting
                        ? t('Exporting…', '正在导出…')
                        : t(`Export to Procurement (${workspaceAnalysis.shortageCount})`, `一键导出缺料到「待确认采购」(${workspaceAnalysis.shortageCount} 项)`)}
                    </Button>
                    <Button
                      className="w-full"
                      variant="secondary"
                      disabled={
                        !workspaceAnalysis.hasBom ||
                        workspaceAnalysis.shortageCount === 0 ||
                        marketSubmitting
                      }
                      onClick={() => void handlePublishBoardShortageToMarket()}
                    >
                      <Flame />
                      {marketSubmitting
                        ? t('Posting…', '正在发布…')
                        : t(`Post to Stash Market (${workspaceAnalysis.shortageCount})`, `发布缺料到料场 (${workspaceAnalysis.shortageCount} 项)`)}
                    </Button>
                    <div className="grid grid-cols-2 gap-1.5">
                      <Button
                        variant="ghost"
                        size="xs"
                        className="w-full text-muted-foreground"
                        onClick={() => {
                          setSelectedBoardId(null)
                          onNavigate('procurement')
                        }}
                      >
                        {t('Procurement', '待确认采购')}
                        <ArrowRight />
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="w-full text-muted-foreground"
                        onClick={() => {
                          setSelectedBoardId(null)
                          onNavigate('market')
                        }}
                      >
                        {t('Stash Market', '去料场看匹配')}
                        <ArrowRight />
                      </Button>
                    </div>
                  </div>

                  {workspaceNotice && (
                    <div
                      role="status"
                      className="space-y-2 rounded-lg border border-emerald-500/45 bg-emerald-50/80 px-3 py-2.5 text-xs text-emerald-900 dark:bg-emerald-950/35 dark:text-emerald-200"
                    >
                      <div className="flex items-start gap-1.5 font-medium">
                        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        <span>{workspaceNotice}</span>
                      </div>
                      {workspaceNoticeTarget && (
                        <Button
                          type="button"
                          size="xs"
                          className="w-full"
                          onClick={() => {
                            setSelectedBoardId(null)
                            onNavigate(workspaceNoticeTarget)
                          }}
                        >
                          {workspaceNoticeTarget === 'procurement'
                            ? t('Go to Procurement Now', '立即前往「待确认采购」')
                            : t('Go to Stash Market', '立即前往「料场」查看')}
                          <ArrowRight className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  )}
                  {workspaceError && (
                    <div
                      role="alert"
                      className="rounded-lg border border-red-500/40 bg-red-50/80 px-3 py-2 text-xs text-red-700 dark:bg-red-950/35 dark:text-red-300"
                    >
                      {workspaceError}
                    </div>
                  )}

                  <div className="space-y-2.5 rounded-lg border bg-background p-3.5">
                    <div className="text-xs font-medium">{t('Record Build & Deduct Stock', '手动记录出板 · 自动扣库存')}</div>
                    <Input
                      placeholder={t('Build note (optional)', '出板备注（可选）')}
                      value={buildNote}
                      onChange={(e) => setBuildNote(e.target.value)}
                    />
                    {/* Endsley L3 Projection: post-build depletion & cross-board shared-part impact */}
                    {workspaceAnalysis.hasBom && (workspaceAnalysis.willDepleteCount > 0 || workspaceAnalysis.willDropBelowSafeCount > 0 || workspaceAnalysis.affectedOtherBoards.length > 0) && (
                      <div className="space-y-1 rounded-md border border-amber-500/35 bg-amber-50/50 px-2.5 py-2 text-[11px] dark:bg-amber-950/20">
                        <div className="flex items-center gap-1 font-medium text-amber-800 dark:text-amber-300">
                          <AlertTriangle className="size-3.5 shrink-0" />
                          <span>{t(`Build Impact Preview (${plannedQty}x)`, `出板 ${plannedQty} 套后的库存影响推演`)}</span>
                        </div>
                        {(workspaceAnalysis.willDepleteCount > 0 || workspaceAnalysis.willDropBelowSafeCount > 0) && (
                          <p className="text-muted-foreground">
                            {t(
                              `${workspaceAnalysis.willDepleteCount} part(s) will hit 0; ${workspaceAnalysis.willDropBelowSafeCount} will drop below safe min.`,
                              `预计 ${workspaceAnalysis.willDepleteCount} 项料号归零，${workspaceAnalysis.willDropBelowSafeCount} 项跌破安全库存。`
                            )}
                          </p>
                        )}
                        {workspaceAnalysis.affectedOtherBoards.length > 0 && (
                          <div className="space-y-0.5 pt-0.5 text-muted-foreground">
                            {workspaceAnalysis.affectedOtherBoards.slice(0, 3).map((ab) => (
                              <div key={ab.id} className="truncate">
                                {t(
                                  `Shared-part impact · ${ab.name}: ${ab.beforeKits} → ${ab.afterKits} kits`,
                                  `共用料影响 · ${ab.name} 可打套数：${ab.beforeKits} → ${ab.afterKits} 套`
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {workspaceAnalysis.shortageCount > 0 && (
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={allowNegative}
                          onChange={(e) => setAllowNegative(e.target.checked)}
                        />
                        <span>{t('Build anyway (floor shortages at 0)', '忽略缺料强行出板（缺料项库存扣至 0）')}</span>
                      </label>
                    )}
                    <Button
                      variant={allowNegative && workspaceAnalysis.shortageCount > 0 ? 'destructive' : 'secondary'}
                      className="w-full"
                      disabled={!workspaceAnalysis.hasBom || buildSubmitting}
                      onClick={() => {
                        if (allowNegative && workspaceAnalysis.shortageCount > 0) {
                          setConfirmForceBuildOpen(true)
                        } else {
                          void handleConfirmBuild()
                        }
                      }}
                    >
                      <PackageMinus />
                      {buildSubmitting
                        ? t('Deducting…', '正在扣减库存…')
                        : allowNegative && workspaceAnalysis.shortageCount > 0
                          ? t(
                              `Force Build (${plannedQty}x · ${workspaceAnalysis.shortageCount} floored)`,
                              `强制出板 ${plannedQty} 套（${workspaceAnalysis.shortageCount} 项扣至 0）`
                            )
                          : t(`Record Build (${plannedQty}x)`, `确认出板 ${plannedQty} 套并扣减库存`)}
                    </Button>
                  </div>

                  {selectedBoard.recentBuilds && selectedBoard.recentBuilds.length > 0 && (
                    <div className="space-y-1.5 border-t pt-3">
                      <div className="text-xs font-medium text-muted-foreground">
                        最近出板记录
                      </div>
                      {selectedBoard.recentBuilds.slice(0, 4).map((bld) => (
                        <div
                          key={bld.id}
                          className="rounded border bg-background px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="flex justify-between font-medium">
                            <span>出板 {bld.qty} 套</span>
                            <span className="text-muted-foreground">{bld.createdAt}</span>
                          </div>
                          <div className="text-muted-foreground">{bld.deductedSummary}{bld.bomVersionId && ` · BOM #${bld.bomVersionId} ${bld.bomVersion}`}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 右侧：CSV 格子风格 BOM 齐套表（绿=有，红=缺） */}
                <div className="flex min-h-[420px] min-w-0 flex-1 flex-col bg-background md:min-h-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-medium">
                        {t(`BOM Readiness Grid (${plannedQty}x)`, `BOM 齐套对照网格（按 ${plannedQty} 套核算）`)}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        {t('Neutral = OK', '中性灰 = 齐套')}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-medium text-red-800 dark:bg-red-950 dark:text-red-300">
                        <AlertTriangle className="size-3" />
                        {t('Red = Short', '红色高亮 = 缺料异常')}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant={gridFilter === 'all' ? 'default' : 'outline'}
                        onClick={() => setGridFilter('all')}
                      >
                        {t(`All (${workspaceAnalysis.rows.length})`, `全部 (${workspaceAnalysis.rows.length})`)}
                      </Button>
                      <Button
                        size="xs"
                        variant={gridFilter === 'shortage' ? 'destructive' : 'outline'}
                        onClick={() => setGridFilter('shortage')}
                      >
                        {t(`Short (${workspaceAnalysis.shortageCount})`, `仅看缺料 (${workspaceAnalysis.shortageCount})`)}
                      </Button>
                      <Button
                        size="xs"
                        variant={gridFilter === 'ok' ? 'secondary' : 'outline'}
                        onClick={() => setGridFilter('ok')}
                      >
                        {t(`OK (${workspaceAnalysis.okCount})`, `仅看齐套 (${workspaceAnalysis.okCount})`)}
                      </Button>
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 overflow-auto">
                    {!workspaceAnalysis.hasBom ? (
                      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-sm text-muted-foreground">
                        <p>{t('No BOM attached to this board.', '该板卡暂未导入 BOM 明细。')}</p>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setEditingBom(true)}
                        >
                          {t('Edit or Import BOM', '编辑或导入 BOM')}
                        </Button>
                      </div>
                    ) : (
                      <table className="w-full border-collapse font-mono text-xs">
                        <thead className="sticky top-0 z-10 bg-muted">
                          <tr>
                            <th className="border border-border px-2 py-2 text-center font-medium">#</th>
                            <th className="border border-border px-2.5 py-2 text-left font-medium">{t('LCSC #', '立创编号')}</th>
                            <th className="border border-border px-2.5 py-2 text-left font-medium">{t('Part / MPN', '器件 / 型号')}</th>
                            <th className="border border-border px-2.5 py-2 text-left font-medium">{t('Package', '封装')}</th>
                            <th className="border border-border px-2.5 py-2 text-left font-medium">{t('Designators', '位号')}</th>
                            <th className="border border-border px-2.5 py-2 text-right font-medium">{t('1x', '单套')}</th>
                            <th className="border border-border px-2.5 py-2 text-right font-medium">{t(`Need (${plannedQty}x)`, `需用(${plannedQty}套)`)}</th>
                            <th className="border border-border px-2.5 py-2 text-right font-medium">{t('Stock', '当前库存')}</th>
                            <th className="border border-border px-2.5 py-2 text-right font-medium">{t('LCSC', '市场库存')}</th>
                            <th className="border border-border px-2.5 py-2 text-right font-medium">{t('Unit (¥)', '折合单价(¥)')}</th>
                            <th className="border border-border px-2.5 py-2 text-right font-medium">{t('Short', '缺料数量')}</th>
                            <th className="border border-border px-2.5 py-2 text-center font-medium">{t('Status', '状态')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {workspaceAnalysis.visibleRows.map((row) => (
                            <tr
                              key={`${row.line.lcscCode}-${row.line.designator}`}
                              onClick={() => setHistoryCode(row.line.lcscCode)}
                              className={
                                row.isOk
                                  ? 'bg-background hover:bg-muted/30'
                                  : 'border-l-2 border-l-destructive bg-red-50/80 text-red-950 dark:bg-red-950/35 dark:text-red-100'
                              }
                            >
                              <td className="border border-border px-2 py-1.5 text-center tabular-nums text-muted-foreground">
                                {row.index}
                              </td>
                              <td className="border border-border p-0 font-semibold">
                                <CopyPartNumber code={row.line.lcscCode} />
                              </td>
                              <td className="border border-border px-2.5 py-1.5 font-sans font-medium">
                                <button type="button" title={t('View price history', '查看物料行情')}>{row.line.name || t('Price Chart', '查看行情')}</button>
                              </td>
                              <td className="border border-border px-2.5 py-1.5 text-muted-foreground">
                                {row.line.footprint}
                              </td>
                              <td className="max-w-[220px] truncate border border-border px-2.5 py-1.5 text-muted-foreground" title={row.line.designator}>
                                {row.line.designator}
                              </td>
                              <td className="border border-border px-2.5 py-1.5 text-right tabular-nums">
                                {row.line.qtyPerBoard}
                              </td>
                              <td className="border border-border px-2.5 py-1.5 text-right font-semibold tabular-nums">
                                {row.needTotal}
                              </td>
                              <td className="border border-border px-2.5 py-1.5 text-right font-semibold tabular-nums">
                                {row.stock}
                              </td>
                              <td className="border border-border px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">
                                {row.market?.jlcStock.toLocaleString('zh-CN') ?? t('Pending', '待查询')}
                              </td>
                              <td className="border border-border px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">
                                {row.market && row.market.priceCny > 0 ? '¥' + row.market.priceCny.toFixed(4) : '—'}
                              </td>
                              <td
                                className={`border border-border px-2.5 py-1.5 text-right font-bold tabular-nums ${
                                  row.isOk ? 'text-muted-foreground' : 'text-red-600 dark:text-red-400'
                                }`}
                              >
                                {row.isOk ? '—' : row.shortage}
                              </td>
                              <td className="border border-border px-2 py-1.5 text-center">
                                {row.isOk ? (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                    ✓ {t('OK', '齐套')}
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-red-600 px-1.5 py-0.5 text-[11px] font-medium text-white">
                                    ▲ {t(`Short ${row.shortage}`, `缺 ${row.shortage}`)}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmDiscardTarget !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDiscardTarget(null)
        }}
        title={t('Discard unsaved BOM edits?', '放弃未保存的 BOM 修改？')}
        description={t(
          'Your unsaved spreadsheet changes will be lost.',
          '退出后当前未保存的表格修改将会丢失。'
        )}
        confirmLabel={t('Discard', '确认放弃')}
        onConfirm={() => {
          const target = confirmDiscardTarget
          setConfirmDiscardTarget(null)
          setEditingBom(false)
          setDirtyBom(false)
          if (target === 'workspace') setSelectedBoardId(null)
        }}
      />

      <ConfirmDialog
        open={confirmForceBuildOpen}
        onOpenChange={setConfirmForceBuildOpen}
        title={t(`Force build ${plannedQty}x sets?`, `确认强制出板 ${plannedQty} 套？`)}
        description={t(
          `${workspaceAnalysis?.shortageCount ?? 0} shortage item(s) will be floored to 0 in your inventory. This cannot be undone automatically.`,
          `当前仍有 ${workspaceAnalysis?.shortageCount ?? 0} 项缺料，强制出板将把这些料号库存扣至 0。请确认是否继续。`
        )}
        confirmLabel={t('Force Build & Deduct', '确认强制扣库')}
        busy={buildSubmitting}
        onConfirm={() => {
          setConfirmForceBuildOpen(false)
          void handleConfirmBuild()
        }}
      />

      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('Edit Board', '编辑板卡与型号')}</DialogTitle>
            <DialogDescription>{t('Update board name, revision, and product line.', '修改板卡名称、版本号与所属产品型号。')}</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleConfirmRename(e)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="rename-board-model">{t('Product Line', '所属产品型号')}</Label>
              <Input
                id="rename-board-model"
                list="product-model-list"
                value={renameModel}
                onChange={(e) => setRenameModel(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor="rename-board-name">{t('Board Name', '板卡名称')}</Label>
                <Input
                  id="rename-board-name"
                  value={renameName}
                  onChange={(e) => setRenameName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rename-board-rev">{t('Revision', '版本号')}</Label>
                <Input
                  id="rename-board-rev"
                  value={renameRevision}
                  onChange={(e) => setRenameRevision(e.target.value)}
                />
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenameTarget(null)}
              >
                {t('Cancel', '取消')}
              </Button>
              <Button type="submit" disabled={renameSubmitting}>
                {renameSubmitting ? t('Saving…', '保存中…') : t('Save', '保存')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {historyCode && <PriceHistoryDialog key={historyCode} revision={quoteRevision} lcscCode={historyCode} partTitle={bomItems.find(item => item.lcscCode === historyCode)?.mpn}
        loadPoints={onFetchPriceHistory} onClose={() => { setHistoryCode(null); onRefreshMarket() }} />}
    </div>
  )
}
