import { useEffect, useState } from 'react'
import { PartGallery } from '@/components/part-gallery'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { PriceHistoryPoint } from '@/types/studio'

interface PriceHistoryDialogProps {
  lcscCode: string
  revision: string
  partTitle?: string
  loadPoints: (code: string) => Promise<PriceHistoryPoint[]>
  onClose: () => void
}

const sourceLabels: Record<string, string> = {
  lcsc_sync: '立创商城行情',
  lcsc_cache: '立创商城最近报价',
  jlc_sync: 'JLC 行情同步',
  jlc_cache: 'JLC 最近报价',
  baseline: '期初参考',
  order_restock: '订单成交价',
}
const priceFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 })
const stockFormat = new Intl.NumberFormat('zh-CN')
const isJlc = (point: PriceHistoryPoint) => point.source === 'lcsc_sync' || point.source === 'lcsc_cache'

function price(value: number, currency: string) {
  if (value <= 0) return '—'
  const prefix = currency === 'USD' ? 'US$' : currency === 'CNY' ? '¥' : currency + ' '
  return prefix + priceFormat.format(value)
}

function MarketChart({ points, metric }: { points: PriceHistoryPoint[]; metric: 'price' | 'stock' }) {
  const stock = metric === 'stock'
  const data = points.map(point => ({
    point,
    time: Date.parse(point.recordedAt.replace(' ', 'T')),
    value: stock ? point.jlcStock : point.priceCny,
    available: stock ? point.jlcStock >= 0 : point.unitPrice > 0,
  })).filter(d => Number.isFinite(d.time))
  const values = data.filter(d => d.available).map(d => d.value)
  if (!values.length) {
    return <p className="grid min-h-48 place-items-center px-4 text-center text-muted-foreground">
      {stock ? '暂无 JLC 市场库存记录' : '暂无 JLC 单价记录'}。可在库存页更新 JLC 库存/价格。
    </p>
  }

  const first = data[0]
  const last = data[data.length - 1]
  const min = Math.min(...values)
  const max = Math.max(...values)
  const middle = stock ? Math.round((min + max) / 2) : (min + max) / 2
  const ticks = [...new Set([max, middle, min])]
  const y = (value: number) => max === min ? 50 : 100 * (max - value) / (max - min)
  const format = (value: number) => stock ? stockFormat.format(value) : '¥' + priceFormat.format(value)
  const dots = data.map(d => ({
    ...d,
    x: first.time === last.time ? 50 : 100 * (d.time - first.time) / (last.time - first.time),
    y: y(d.value),
  }))
  // Start a new segment after a sync with no quote.
  const path = dots.map((d, i) => d.available
    ? (i > 0 && dots[i - 1].available ? 'L' : 'M') + d.x + ' ' + d.y
    : '').join(' ')
  const label = stock ? '商城现货（件）' : '商城单价（折合人民币/件）'
  const delta = !stock && values.length > 1 && first.available && last.available && first.value > 0
    ? (last.value / first.value - 1) * 100
    : null

  return (
    <figure className="flex flex-col gap-2 px-3 py-4 sm:px-5">
      <figcaption className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{label}{delta !== null && ' · 区间涨跌 ' + (delta > 0 ? '+' : '') + delta.toFixed(1) + '%'}</span>
        <span>{values.length === 1 ? '仅 1 个数据点' : values.length + ' 个数据点'}</span>
      </figcaption>
      <div className="mt-2 mr-2 mb-1 ml-[4.8rem] h-44 sm:h-60 lg:h-72">
        <div className="relative size-full">
          {ticks.map(value => (
            <div key={value} style={{ top: y(value) + '%' }} className="pointer-events-none absolute inset-x-0 border-t border-dashed">
              <span className="absolute right-full -translate-y-1/2 pr-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums">{format(value)}</span>
            </div>
          ))}
          <svg role="img" aria-label={label} className="relative size-full overflow-visible text-primary">
            {values.length > 1 && <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" overflow="visible">
              <path d={path} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </svg>}
            {dots.filter(d => d.available).map(d => (
              <circle key={d.point.id} cx={d.x + '%'} cy={d.y + '%'} r="4" fill="currentColor" stroke="var(--background)" strokeWidth="1.5">
                <title>{d.point.recordedAt + ' · ' + format(d.value) + (stock ? ' 件' : '/件')}</title>
              </circle>
            ))}
          </svg>
        </div>
      </div>
      <div className="ml-[4.8rem] flex justify-between gap-2 text-xs text-muted-foreground tabular-nums">
        {first.time === last.time
          ? <span className="grow text-center">{first.point.recordedAt}</span>
          : <><span>{first.point.recordedAt}</span><span className="text-right">{last.point.recordedAt}</span></>}
      </div>
    </figure>
  )
}

export function PriceHistoryDialog({ lcscCode, partTitle, revision, loadPoints, onClose }: PriceHistoryDialogProps) {
  const [points, setPoints] = useState<PriceHistoryPoint[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    loadPoints(lcscCode).then(
      result => { if (active) { setPoints(result); setFailed(false) } },
      () => { if (active) setFailed(true) },
    )
    return () => { active = false }
  }, [lcscCode, loadPoints, attempt, revision])

  const market = points ? points.filter(isJlc).reverse() : []
  const latest = market.at(-1)
  const prices = market.filter(p => p.unitPrice > 0).map(p => p.priceCny)
  const stats = [
    ['最近商城单价', latest ? price(latest.unitPrice, latest.currency) : '—'],
    ['最近市场库存', latest ? stockFormat.format(latest.jlcStock) + ' 件' : '—'],
    ['区间最低单价（折合）', prices.length ? price(Math.min(...prices), 'CNY') : '—'],
    ['区间最高单价（折合）', prices.length ? price(Math.max(...prices), 'CNY') : '—'],
  ]

  return (
    <Sheet open onOpenChange={open => { if (!open) onClose() }}>
      <SheetContent side="right" className="flex h-full w-[96vw] flex-col gap-0 overflow-hidden p-0 sm:w-[92vw] sm:max-w-4xl">
        <SheetHeader className="shrink-0 border-b px-4 py-4 pr-12 sm:px-6 sm:py-5">
          <div className="flex items-center gap-3"><SheetTitle>物料行情</SheetTitle><Badge variant="secondary">立创商城</Badge></div>
          <SheetDescription className="break-words"><strong className="font-mono text-foreground">{lcscCode}</strong>
            {partTitle && partTitle !== lcscCode && ' · ' + partTitle}
          </SheetDescription>
        </SheetHeader>
        <div className="@container min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-7 sm:py-5">
          <PartGallery key={lcscCode} code={lcscCode} revision={revision} />
          {failed ? (
            <div role="alert" className="flex flex-wrap items-center gap-3">
              行情记录加载失败。
              <Button variant="outline" size="sm" onClick={() => { setFailed(false); setAttempt(n => n + 1) }}>重试</Button>
            </div>
          ) : points === null ? <p role="status" className="text-muted-foreground">正在加载行情…</p> : (
            <div className="flex flex-col gap-5">
              <dl className="grid grid-cols-2 gap-2.5 @lg:grid-cols-4">
                {stats.map(([name, value]) => (
                  <div key={name} className="min-w-0 rounded-lg border px-3 py-3 sm:px-4">
                    <dt className="text-xs leading-snug text-muted-foreground">{name}</dt>
                    <dd className="mt-1 break-words text-base font-semibold tabular-nums sm:text-lg">{value}</dd>
                  </div>
                ))}
              </dl>
              <Tabs defaultValue="price" className="rounded-lg border">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3 sm:px-5">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h3 className="font-medium">立创商城行情走势</h3>
                    {latest && <p className="text-xs text-muted-foreground">最近行情时间 {latest.recordedAt}</p>}
                  </div>
                  <TabsList aria-label="行情指标">
                    <TabsTrigger value="price">单价</TabsTrigger>
                    <TabsTrigger value="stock">市场库存</TabsTrigger>
                  </TabsList>
                </div>
                <TabsContent value="price" className="data-ending-style:hidden"><MarketChart points={market} metric="price" /></TabsContent>
                <TabsContent value="stock" className="data-ending-style:hidden"><MarketChart points={market} metric="stock" /></TabsContent>
              </Tabs>
              <section className="flex min-w-0 flex-col gap-2">
                <h3 className="font-medium">历史明细</h3>
                {points.length === 0 ? <p className="text-muted-foreground">该料号暂无历史记录。</p> : (
                  <div className="min-w-0 rounded-lg border">
                    <Table className="text-xs sm:text-sm">
                      <TableHeader><TableRow>
                        <TableHead>记录时间</TableHead><TableHead>来源</TableHead><TableHead className="text-right">原币单价</TableHead>
                        <TableHead className="text-right">折合人民币</TableHead><TableHead className="text-right">市场库存（件）</TableHead>
                      </TableRow></TableHeader>
                      <TableBody>{points.map(p => (
                        <TableRow key={p.id}>
                          <TableCell className="tabular-nums">{p.recordedAt}</TableCell><TableCell>{sourceLabels[p.source] ?? p.source}</TableCell>
                          <TableCell className="text-right tabular-nums">{price(p.unitPrice, p.currency)}</TableCell>
                          <TableCell className="text-right tabular-nums">{price(p.priceCny, 'CNY')}</TableCell>
                          <TableCell className="text-right tabular-nums">{isJlc(p) ? stockFormat.format(p.jlcStock) : '—'}</TableCell>
                        </TableRow>
                      ))}</TableBody>
                    </Table>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
