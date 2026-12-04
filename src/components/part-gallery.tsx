import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { apiJson, TOKEN_KEY } from '@/lib/api'

export interface CatalogPart {
  lcsc: string
  model?: string | null
  manufacturer?: string | null
  package?: string | null
  subcategory?: string | null
  description?: string | null
  productId?: number
  smtStock?: number
  quote?: { stock: number; currency: string; tiers: { qty: number; price: number }[]; updatedAt: string }
}

export function PartGallery({ code, revision }: { code: string; revision: string }) {
  const [part, setPart] = useState<(CatalogPart & { images: string[] }) | null>(null)
  const [index, setIndex] = useState(0)
  const [failed, setFailed] = useState(false)
  const [broken, setBroken] = useState<number | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    apiJson<CatalogPart & { images: string[] }>('/studio/api/catalog/' + encodeURIComponent(code),
      { signal: abort.signal }, localStorage.getItem(TOKEN_KEY))
      .then(result => { if (!abort.signal.aborted) { setPart(result); setFailed(false) } })
      .catch(() => { if (!abort.signal.aborted) setFailed(true) })
    return () => abort.abort()
  }, [code, attempt, revision])
  const image = part?.images[index]
  return <section aria-label="商品图" className="mb-4 flex flex-wrap items-start gap-4 rounded-lg border p-3.5 sm:p-4">
    {image && broken !== index
      ? <a href={image} target="_blank" rel="noreferrer" aria-label={'查看 ' + code + ' 原图'}
          className="block shrink-0 rounded-md border bg-white p-1">
          <img src={image} alt={code + ' 商品图 ' + (index + 1)} onError={() => setBroken(index)}
            className="h-32 w-40 rounded object-contain sm:h-40 sm:w-52" />
        </a>
      : <div className="flex h-32 w-40 shrink-0 items-center justify-center rounded-md border border-dashed px-3 text-center text-xs text-muted-foreground sm:h-40 sm:w-52">
          {failed || broken === index ? '商品图暂时无法加载' : part ? '商城暂无商品图' : '正在加载商品图…'}
        </div>}
    <div className="flex min-w-0 flex-1 basis-[240px] flex-col gap-2">
      {part?.model && <span className="break-all font-medium">{part.model}</span>}
      <span className="text-xs text-muted-foreground">{[part?.manufacturer, part?.package, part?.subcategory].filter(Boolean).join(' · ')}</span>
      {part?.description && <p className="text-sm">{part.description}</p>}
      {part?.quote && <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
        <span className="whitespace-nowrap">商城现货 {part.quote.stock.toLocaleString('zh-CN')} 件</span>
        {part.smtStock != null && <span className="whitespace-nowrap">SMT 库存 {part.smtStock.toLocaleString('zh-CN')} 件</span>}
      </div>}
      {part?.quote && part.quote.tiers.length > 0 && <div>
        <p className="mb-1 text-xs text-muted-foreground">立创国际商城阶梯价（{part.quote.currency}/件） · {part.quote.updatedAt}</p>
        <dl className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm tabular-nums">
          {part.quote.tiers.map(tier => <div key={tier.qty} className="whitespace-nowrap">
            <dt className="text-xs text-muted-foreground">{tier.qty.toLocaleString('zh-CN')}+ 件</dt>
            <dd className="font-medium">{tier.price}</dd>
          </div>)}
        </dl>
      </div>}
      {part?.productId && <a href={`https://item.szlcsc.com/${part.productId}.html`} target="_blank" rel="noreferrer"
        className="w-fit text-sm underline underline-offset-2">查看立创商城人民币报价</a>}
      {part && part.images.length > 1 && <div className="flex flex-wrap gap-2">
        {part.images.map((url, i) => (
          <button type="button" key={url} aria-label={'查看商品图 ' + (i + 1)} aria-pressed={i === index}
            className="rounded-md border p-0.5 aria-pressed:ring-2 aria-pressed:ring-primary"
            onClick={() => { setBroken(null); setIndex(i) }}>
            <img alt="" width={44} height={44} src={url} className="size-11 rounded bg-white object-contain" />
          </button>
        ))}
      </div>}
      {(failed || broken === index) && <Button size="sm" variant="outline" className="w-fit" onClick={() => {
        setBroken(null); setFailed(false); setAttempt(n => n + 1)
      }}>重试图片</Button>}
    </div>
  </section>
}
