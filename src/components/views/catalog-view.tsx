import { useEffect, useState } from 'react'
import { Input } from '@/components/ui/input'
import { CopyPartNumber } from '@/components/copy-part-number'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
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
      : <div className="rounded-lg border"><Table>
          <TableHeader><TableRow><TableHead>{t('LCSC #', '立创料号')}</TableHead><TableHead>{t('MPN', '厂家型号')}</TableHead><TableHead>{t('Brand', '品牌')}</TableHead><TableHead>{t('Package', '封装')}</TableHead><TableHead className="text-right">{t('LCSC Stock', '商城现货（件）')}</TableHead></TableRow></TableHeader>
          <TableBody>{results.parts.map(part => <TableRow key={part.lcsc} className="cursor-pointer" onClick={() => setSelected(part)}>
            <TableCell className="p-0"><CopyPartNumber code={part.lcsc} /></TableCell>
            <TableCell><button type="button" title={t('View price history', '查看物料行情')}>{part.model || t('View Quote', '查看行情')}</button></TableCell>
            <TableCell>{part.manufacturer ?? '—'}</TableCell><TableCell>{part.package ?? '—'}</TableCell>
            <TableCell className="text-right tabular-nums">{part.quote?.stock.toLocaleString() ?? t('Pending', '待查询')}</TableCell>
          </TableRow>)}</TableBody>
        </Table>{results.parts.length === 40 && <p className="p-2 text-xs text-muted-foreground">{t('Showing top 40 results — refine your query to narrow down.', '显示前 40 项，可继续输入以缩小范围。')}</p>}</div>)}
    {selected && <PriceHistoryDialog key={selected.lcsc} lcscCode={selected.lcsc} partTitle={selected.model ?? undefined}
      revision="" loadPoints={loadPoints} onClose={() => setSelected(null)} />}
  </div>
}
