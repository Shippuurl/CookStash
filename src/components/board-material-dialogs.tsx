import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useI18n } from '@/lib/i18n'
import type { BoardDesignItem, BomVersion, MaterialPlanLine, PublishDemandResult } from '@/types/studio'

interface PlanProps {
  boards: BoardDesignItem[]
  amounts: Record<string, number>
  onChangeAmount: (boardId: string, qty: number) => void
  onPreview: (selection: Record<string, number>) => Promise<MaterialPlanLine[]>
  onExport: (selection: Record<string, number>) => Promise<{ totalShortageItems: number }>
  onPublishToMarket?: (
    selection: Record<string, number>,
    shortageCount: number
  ) => Promise<PublishDemandResult>
}

export function MaterialPlanDialog({
  boards,
  amounts,
  onChangeAmount,
  onPreview,
  onExport,
  onPublishToMarket,
}: PlanProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [lines, setLines] = useState<MaterialPlanLine[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const selectedBoardsCount = boards.filter((b) => (amounts[b.id] ?? 0) > 0).length
  const totalSelectedUnits = boards.reduce((sum, b) => sum + Math.max(0, amounts[b.id] ?? 0), 0)

  async function calculate(exporting: boolean) {
    setBusy(true)
    setMessage('')
    const selection: Record<string, number> = {}
    for (const board of boards) {
      if ((amounts[board.id] ?? 0) > 0) selection[board.id] = amounts[board.id]
    }
    if (Object.keys(selection).length === 0) {
      setLines(null)
      setBusy(false)
      return
    }
    try {
      if (exporting) {
        const result = await onExport(selection)
        setMessage(
          t(
            `Exported ${result.totalShortageItems} shortages to Procurement.`,
            `已导出到待确认采购，缺料 ${result.totalShortageItems} 项。`
          )
        )
      } else {
        setLines(await onPreview(selection))
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (open && totalSelectedUnits > 0) {
      void calculate(false)
    } else if (!open) {
      setMessage('')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const okLines = lines ? lines.filter((l) => l.short === 0) : []
  const shortLines = lines ? lines.filter((l) => l.short > 0) : []

  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger render={<Button size="sm" variant={totalSelectedUnits > 0 ? 'default' : 'outline'} />}>
      {totalSelectedUnits > 0
        ? t(`Kit Planner (${selectedBoardsCount}b · ${totalSelectedUnits}x)`, `整机备料 (${selectedBoardsCount}板 ${totalSelectedUnits}套)`)
        : t('Kit Planner', '整机备料')}
    </DialogTrigger>
    <DialogContent className="max-h-[88svh] overflow-y-auto sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle>{t('Multi-Board Kit Planner', '整机备料统计')}</DialogTitle>
        <DialogDescription>
          {t('Adjust planned quantities per board or use +/- on board cards.', '可直接通过卡片右上角 +/- 快捷增减，或在此调整每种板卡的计划套数。')}
        </DialogDescription>
      </DialogHeader>
      <form className="grid gap-3" onSubmit={e => { e.preventDefault(); void calculate(false) }}>
        {boards.map(board => <div key={board.id} className="flex items-center justify-between gap-3">
          <Label htmlFor={`plan-${board.id}`}>{board.name} · {board.revision}</Label>
          <Input id={`plan-${board.id}`} className="w-24 text-center font-mono tabular-nums" type="number" min="0" step="1"
            disabled={busy} value={amounts[board.id] ?? 0}
            onChange={e => {
              onChangeAmount(board.id, Math.max(0, Number.parseInt(e.target.value, 10) || 0))
              setLines(null)
              setMessage('')
            }} />
        </div>)}
        <Button type="submit" disabled={busy || totalSelectedUnits === 0}>
          {t('Recalculate', '重新核算用料')}
        </Button>
      </form>
      {lines && <>
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-50/80 p-3 text-emerald-900 dark:bg-emerald-950/35 dark:text-emerald-200">
            <div className="font-medium">{t('In Stock', '绿色 = 库存够')}</div>
            <div className="mt-1 text-2xl font-bold tabular-nums">{okLines.length}</div>
          </div>
          <div className="rounded-lg border border-red-500/40 bg-red-50/85 p-3 text-red-900 dark:bg-red-950/35 dark:text-red-200">
            <div className="font-medium">{t('Shortage', '红色 = 缺料')}</div>
            <div className="mt-1 text-2xl font-bold tabular-nums">{shortLines.length}</div>
          </div>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              {[t('LCSC #', '料号'), t('Part', '器件'), t('Need', '总用量'), t('Stock', '库存'), t('Short', '缺料'), t('Status', '状态')].map(h => <TableHead key={h}>{h}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map(l => {
              const isOk = l.short === 0
              return (
                <TableRow
                  key={l.lcscCode}
                  className={
                    isOk
                      ? 'bg-emerald-50/75 text-emerald-950 dark:bg-emerald-950/30 dark:text-emerald-100'
                      : 'bg-red-50/85 text-red-950 dark:bg-red-950/35 dark:text-red-100'
                  }
                >
                  <TableCell className="font-mono text-xs font-medium">{l.lcscCode}</TableCell>
                  <TableCell>{l.name}</TableCell>
                  <TableCell className="font-mono tabular-nums">{l.need}</TableCell>
                  <TableCell className="font-mono tabular-nums">{l.stock}</TableCell>
                  <TableCell className={`font-mono font-semibold tabular-nums ${isOk ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-600 dark:text-red-400'}`}>
                    {l.short}
                  </TableCell>
                  <TableCell>
                    <Badge className={isOk ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'}>
                      {isOk ? t('OK', '库存够') : t(`Short ${l.short}`, `缺 ${l.short}`)}
                    </Badge>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || shortLines.length === 0} onClick={() => void calculate(true)}>
            {t(`Export to Procurement (${shortLines.length})`, `导出缺料到待确认采购 (${shortLines.length} 项)`)}
          </Button>
          {onPublishToMarket && (
            <Button
              variant="secondary"
              disabled={busy || shortLines.length === 0}
              onClick={async () => {
                const selection: Record<string, number> = {}
                for (const board of boards) {
                  if ((amounts[board.id] ?? 0) > 0) selection[board.id] = amounts[board.id]
                }
                setBusy(true)
                setMessage('')
                try {
                  const res = await onPublishToMarket(selection, shortLines.length)
                  const skipped = res.skippedInvalidCodes?.length ?? 0
                  setMessage(
                    t(
                      `Posted ${res.itemCount} items to Stash Market${skipped ? ` (skipped ${skipped} non-LCSC)` : ''} · matched ${res.matchedChefsCount} stashes.`,
                      `已发布 ${res.itemCount} 项缺料到料场${skipped ? `（跳过 ${skipped} 项非立创目录料号）` : ''}，匹配到 ${res.matchedChefsCount} 位料理人。`
                    )
                  )
                } catch (err) {
                  setMessage(err instanceof Error ? err.message : String(err))
                } finally {
                  setBusy(false)
                }
              }}
            >
              {t('Post Shortages to Market', '发布缺料到料场')}
            </Button>
          )}
        </div>
      </>}
      {message && <p role="status" className="text-sm">{message}</p>}
    </DialogContent>
  </Dialog>
}

export function BomHistoryDialog({ boardId, onLoad }: {
  boardId: string
  onLoad: (boardId: string) => Promise<BomVersion[]>
}) {
  const { t } = useI18n()
  const [versions, setVersions] = useState<BomVersion[]>([])
  const [message, setMessage] = useState('')
  async function load() {
    setMessage(t('Loading…', '加载中…'))
    setVersions([])
    try {
      const result = await onLoad(boardId)
      setVersions(result)
      setMessage(result.length ? '' : t('No BOM versions yet', '尚无 BOM 版本'))
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err))
    }
  }
  return <Dialog onOpenChange={open => { if (open) void load() }}>
    <DialogTrigger render={<Button size="sm" variant="outline" />}>{t('Versions', '版本历史')}</DialogTrigger>
    <DialogContent className="max-h-[80svh] overflow-y-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{t('BOM Version History', 'BOM 版本历史')}</DialogTitle>
        <DialogDescription>{t('Expand any revision to inspect its parts and per-board qty.', '展开版本查看导入时的料号、位号和单板用量。')}</DialogDescription>
      </DialogHeader>
      {message && <p role="status">{message}</p>}
      {versions.map(v => <details key={v.id} className="rounded-md border p-2 text-sm">
        <summary className="cursor-pointer">#{v.id} · {v.label} · {v.lines.length} {t('lines', '行')} · {v.createdAt}</summary>
        <Table>
          <TableHeader><TableRow><TableHead>{t('LCSC #', '料号')}</TableHead><TableHead>{t('Designator', '位号')}</TableHead><TableHead>{t('Qty', '用量')}</TableHead></TableRow></TableHeader>
          <TableBody>{v.lines.map((l, i) => <TableRow key={i}><TableCell>{l.lcscCode}</TableCell><TableCell>{l.designator}</TableCell><TableCell>{l.qtyPerBoard}</TableCell></TableRow>)}</TableBody>
        </Table>
      </details>)}
    </DialogContent>
  </Dialog>
}
