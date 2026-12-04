import { useEffect, useMemo, useState } from 'react'
import { Input } from '@/components/ui/input'
import { CopyPartNumber } from '@/components/copy-part-number'
import { Button } from '@/components/ui/button'
import { EnhancedDataTable, type EnhancedColumnDef } from '@/components/ui/enhanced-data-table'
import { PriceHistoryDialog } from '@/components/price-history-dialog'
import type { CatalogPart } from '@/components/part-gallery'
import type { PriceHistoryPoint } from '@/types/studio'
import { apiJson } from '@/lib/api'
import { useI18n } from '@/lib/i18n'

export function CatalogView({ token, loadPoints, initialQuery }: { token: string; initialQuery: string; loadPoints: (code: string) => Promise<PriceHistoryPoint[]> }) {
  const { t } = useI18n()
  const [input, setInput] = useState(initialQuery)
  const [results, setResults] = useState<{ query: string; parts: CatalogPart[] } | null>(null)
  const [error, setError] = useState<{ query: string; message: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [selected, setSelected] = useState<CatalogPart | null>(null)
  const query = input.trim()

  const catalogColumns = useMemo<EnhancedColumnDef<CatalogPart>[]>(
    () => [
      {
        id: 'lcsc',
        size: 120,
        minSize: 96,
        maxSize: 200,
        enableHiding: false,
        meta: {
          label: t('LCSC #', '立创料号'),
          cellClassName: 'p-0',
        },
        header: () => <span className="truncate">{t('LCSC #', '立创料号')}</span>,
        cell: ({ row }) => (
          <div onClick={(e) => e.stopPropagation()}>
            <CopyPartNumber code={row.original.lcsc} />
          </div>
        ),
      },
      {
        id: 'model',
        size: 250,
        minSize: 150,
        maxSize: 460,
        enableHiding: false,
        meta: {
          label: t('MPN', '厂家型号'),
        },
        header: () => <span className="truncate">{t('MPN', '厂家型号')}</span>,
        cell: ({ row }) => {
          const part = row.original
          return (
            <button
              type="button"
              className="block max-w-full truncate text-left font-medium hover:underline"
              title={part.model || t('View price history', '查看物料行情')}
            >
              {part.model || t('View Quote', '查看行情')}
            </button>
          )
        },
      },
      {
        id: 'manufacturer',
        size: 165,
        minSize: 100,
        maxSize: 320,
        meta: {
          label: t('Brand', '品牌'),
        },
        header: () => <span className="truncate">{t('Brand', '品牌')}</span>,
        cell: ({ row }) => (
          <span className="block truncate" title={row.original.manufacturer ?? undefined}>
            {row.original.manufacturer ?? '—'}
          </span>
        ),
      },
      {
        id: 'package',
        size: 150,
        minSize: 96,
        maxSize: 300,
        meta: {
          label: t('Package', '封装'),
        },
        header: () => <span className="truncate">{t('Package', '封装')}</span>,
        cell: ({ row }) => (
          <span className="block truncate" title={row.original.package ?? undefined}>
            {row.original.package ?? '—'}
          </span>
        ),
      },
      {
        id: 'stock',
        size: 140,
        minSize: 100,
        maxSize: 220,
        meta: {
          label: t('LCSC Stock', '商城现货（件）'),
          align: 'right',
          cellClassName: 'tabular-nums',
        },
        header: () => <span className="truncate">{t('LCSC Stock', '商城现货（件）')}</span>,
        cell: ({ row }) => (
          <span>{row.original.quote?.stock.toLocaleString() ?? t('Pending', '待查询')}</span>
        ),
      },
    ],
    [t]
  )

  useEffect(() => {
    if (query.length < 2) return
    const abort = new AbortController()
    const timer = window.setTimeout(() => {
      apiJson<CatalogPart[]>('/studio/api/catalog?q=' + encodeURIComponent(query), { signal: abort.signal }, token)
        .then(parts => { if (!abort.signal.aborted) { setResults({ query, parts }); setError(null) } })
        .catch(err => { if (!abort.signal.aborted) setError({ query, message: err.message || 'Catalog lookup failed' }) })
    }, 220)
    return () => { clearTimeout(timer); abort.abort() }
  }, [query, token, attempt])
  return <div className="flex flex-col gap-4">
    <h1 className="text-xl font-semibold tracking-tight">{t('LCSC Catalog', '立创元件目录')}</h1>
    <Input value={input} onChange={e => setInput(e.target.value)} className="max-w-lg" maxLength={128}
      aria-label={t('Search LCSC catalog', '搜索元件目录')} placeholder={t('Enter LCSC # or MPN (min 2 chars)', '输入立创料号或厂家型号，至少 2 个字符')} />
    {query.length >= 2 && (error?.query === query
      ? <p role="alert">{error.message}. <Button size="xs" variant="outline" onClick={() => { setError(null); setAttempt(n => n + 1) }}>{t('Retry', '重试')}</Button></p>
      : results?.query !== query ? <p role="status">{t('Searching…', '搜索中…')}</p>
      : !results.parts.length ? <p role="status">{t('No matching components found.', '没有找到匹配的元件。')}</p>
      : <div className="space-y-2">
          <EnhancedDataTable
            tableId="catalog"
            data={results.parts}
            columns={catalogColumns}
            getRowId={(part) => part.lcsc}
            onRowClick={(part) => setSelected(part)}
            toolbarLeft={
              <span className="text-[11px] text-muted-foreground">
                {t('Click a row for price history · drag dividers to resize', '点击行查看行情 · 拖拽表头分隔线可调列宽')}
              </span>
            }
          />
          {results.parts.length === 40 && <p className="px-1 text-xs text-muted-foreground">{t('Showing top 40 results — refine your query to narrow down.', '显示前 40 项，可继续输入以缩小范围。')}</p>}
        </div>)}
    {selected && <PriceHistoryDialog key={selected.lcsc} lcscCode={selected.lcsc} partTitle={selected.model ?? undefined}
      revision="" loadPoints={loadPoints} onClose={() => setSelected(null)} />}
  </div>
}
