import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  Flame,
  Globe,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Users,
  XCircle,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CookStashMotionCanvas } from '@/components/webgl/motion-scenes'
import { apiJson } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import type {
  CatalogMatchItem,
  MyMarketDemand,
  NavSection,
  PublishDemandResult,
  RecommendedDemand,
  StudioMember,
} from '@/types/studio'

interface MarketViewProps {
  token: string
  currentMember: StudioMember
  pendingProcurementCount: number
  onNavigate: (section: NavSection) => void
}

interface DraftRow {
  id: string
  lcscCode: string
  mpn: string
  footprintName: string
  needQty: number
  catalogVerified: boolean
}

function parseCsvShortages(text: string): Omit<DraftRow, 'catalogVerified'>[] {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length === 0) return []

  const splitLine = (line: string): string[] => {
    const out: string[] = []
    let cur = ''
    let inQuotes = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"'
          i++
        } else {
          inQuotes = !inQuotes
        }
      } else if ((ch === ',' || ch === '\t') && !inQuotes) {
        out.push(cur.trim())
        cur = ''
      } else {
        cur += ch
      }
    }
    out.push(cur.trim())
    return out
  }

  const firstCols = splitLine(lines[0])
  const hasHeader = firstCols.some((c) =>
    /编号|LCSC|型号|MPN|数量|用量|缺口|缺料|qty|part/i.test(c)
  )

  let idxCode = 0
  let idxMpn = 1
  let idxFp = 2
  let idxQty = 3

  if (hasHeader) {
    const findIdx = (patterns: RegExp[], fallback: number) => {
      const found = firstCols.findIndex((h) => patterns.some((p) => p.test(h)))
      return found >= 0 ? found : fallback
    }
    idxCode = findIdx([/嘉立创编号|商品编号|LCSC|料号|part/i], 0)
    idxMpn = findIdx([/型号|MPN|名称|器件|model/i], 1)
    idxFp = findIdx([/封装|footprint|package/i], -1)
    idxQty = findIdx([/缺口|缺料|拟采购|数量|用量|qty|need/i], firstCols.length - 1)
  }

  const start = hasHeader ? 1 : 0
  const parsed: Omit<DraftRow, 'catalogVerified'>[] = []
  for (let i = start; i < lines.length; i++) {
    const cols = splitLine(lines[i])
    const code = (cols[idxCode] ?? '').trim().toUpperCase()
    if (!code) continue
    const qtyRaw = Number.parseInt((cols[idxQty] ?? '1').replace(/[^\d-]/g, ''), 10)
    const needQty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1
    const mpn = idxMpn >= 0 && cols[idxMpn] ? cols[idxMpn].trim() : code
    const fp = idxFp >= 0 && cols[idxFp] ? cols[idxFp].trim() : '-'
    parsed.push({
      id: `row-${Date.now()}-${i}`,
      lcscCode: code,
      mpn,
      footprintName: fp || '-',
      needQty,
    })
  }
  return parsed
}

function matchScoreBadgeClass(score: number): string {
  if (score >= 80) {
    return 'bg-emerald-600 text-white hover:bg-emerald-600'
  }
  if (score > 0) {
    return 'bg-amber-500 text-white hover:bg-amber-500'
  }
  return 'bg-muted text-muted-foreground'
}

export function MarketView({
  token,
  currentMember,
  pendingProcurementCount,
  onNavigate,
}: MarketViewProps) {
  const { t } = useI18n()
  const [activeTab, setActiveTab] = useState<'recommended' | 'mine' | 'publish' | 'peers'>('recommended')
  const [onlyMatched, setOnlyMatched] = useState(false)
  const [recommended, setRecommended] = useState<RecommendedDemand[]>([])
  const [myDemands, setMyDemands] = useState<MyMarketDemand[]>([])
  const [peerUrlInput, setPeerUrlInput] = useState('')
  const [peerBusy, setPeerBusy] = useState(false)
  const [peerFeed, setPeerFeed] = useState<{
    peers: { id: string; peerUrl: string; displayName: string; online: boolean; demandCount: number; pcbCount: number }[]
    demands: {
      id: string
      peerUrl: string
      peerName: string
      requesterName: string
      title: string
      note: string
      createdAt: string
      items: { lcscCode: string; mpn: string; name: string; footprintName: string; needQty: number }[]
    }[]
  }>({ peers: [], demands: [] })
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState('')
  const [noticeHasVaultLink, setNoticeHasVaultLink] = useState(false)
  const [error, setError] = useState('')

  // Chef offer inline form state
  const [offeringDemandId, setOfferingDemandId] = useState<string | null>(null)
  const [offerPrice, setOfferPrice] = useState('')
  const [offerMessage, setOfferMessage] = useState('')
  const [offerBusy, setOfferBusy] = useState(false)

  // Accepting / closing busy ids
  const [actionBusyId, setActionBusyId] = useState<string | null>(null)

  // Publish form state
  const [pubTitle, setPubTitle] = useState('')
  const [pubPlatform, setPubPlatform] = useState('')
  const [pubNote, setPubNote] = useState('')
  const [draftRows, setDraftRows] = useState<DraftRow[]>([])
  const [pasteText, setPasteText] = useState('')
  const [pubBusy, setPubBusy] = useState(false)
  const [validating, setValidating] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Catalog search picker state
  const [catQuery, setCatQuery] = useState('')
  const [catResults, setCatResults] = useState<CatalogMatchItem[]>([])
  const [catSearching, setCatSearching] = useState(false)

  const refreshAll = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [rec, mine, feed] = await Promise.all([
        apiJson<RecommendedDemand[]>(
          `/studio/api/market/demands/recommended?only_matched=${onlyMatched ? 'true' : 'false'}`,
          undefined,
          token
        ),
        apiJson<MyMarketDemand[]>('/studio/api/market/demands/mine', undefined, token),
        apiJson<typeof peerFeed>('/studio/api/federation/feed', undefined, token).catch(() => ({
          peers: [],
          demands: [],
        })),
      ])
      setRecommended(rec)
      setMyDemands(mine)
      setPeerFeed(feed)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [token, onlyMatched])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  // Debounced LCSC catalog search
  useEffect(() => {
    const q = catQuery.trim()
    if (q.length < 2) {
      setCatResults([])
      return
    }
    let active = true
    const timer = window.setTimeout(async () => {
      setCatSearching(true)
      try {
        const list = await apiJson<CatalogMatchItem[]>(
          `/studio/api/catalog?q=${encodeURIComponent(q)}`,
          undefined,
          token
        )
        if (active) setCatResults(list.slice(0, 12))
      } catch {
        if (active) setCatResults([])
      } finally {
        if (active) setCatSearching(false)
      }
    }, 250)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [catQuery, token])

  const matchedRecCount = useMemo(
    () => recommended.filter((d) => d.matchScorePct > 0).length,
    [recommended]
  )
  const openMineCount = useMemo(
    () => myDemands.filter((d) => d.status === 'open').length,
    [myDemands]
  )
  const totalReceivedOffers = useMemo(
    () => myDemands.reduce((sum, d) => sum + d.offers.length, 0),
    [myDemands]
  )
  const invalidDraftCount = useMemo(
    () => draftRows.filter((r) => !r.catalogVerified).length,
    [draftRows]
  )

  function openOfferEditor(demand: RecommendedDemand) {
    setOfferingDemandId(demand.id)
    setOfferPrice(
      demand.myOffer?.quotedPriceCny != null ? String(demand.myOffer.quotedPriceCny) : ''
    )
    setOfferMessage(
      demand.myOffer?.message ||
        t(
          `In stock: ${demand.fullMatchedCount} full${demand.partialMatchedCount > 0 ? ` + ${demand.partialMatchedCount} partial` : ''}.`,
          `可配齐 ${demand.fullMatchedCount} 项满配${demand.partialMatchedCount > 0 ? ` + ${demand.partialMatchedCount} 项部分现货` : ''}。`
        )
    )
  }

  async function handleSubmitOffer(demandId: string) {
    setOfferBusy(true)
    setError('')
    setNotice('')
    setNoticeHasVaultLink(false)
    try {
      const priceNum = offerPrice.trim() ? Number.parseFloat(offerPrice.trim()) : null
      if (offerPrice.trim() && (priceNum === null || !Number.isFinite(priceNum) || priceNum < 0)) {
        throw new Error(t('Enter a valid quote amount', '报价金额请输入合法数字'))
      }
      await apiJson(
        `/studio/api/market/demands/${demandId}/offer`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            quotedPriceCny: priceNum,
            message: offerMessage.trim(),
          }),
        },
        token
      )
      setOfferingDemandId(null)
      setNotice(
        t(
          'Offer sent. Contact details unlock once the requester sends a material order and you approve it.',
          '已发送接单报价，待对方发起配料单并由你同意后双方可见联系方式。'
        )
      )
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setOfferBusy(false)
    }
  }

  async function handleAcceptOffer(offerId: string) {
    setActionBusyId(offerId)
    setError('')
    setNotice('')
    setNoticeHasVaultLink(false)
    try {
      const res = await apiJson<{ ok: boolean; materialRequestId: string }>(
        `/studio/api/market/offers/${offerId}/accept`,
        { method: 'POST' },
        token
      )
      setNotice(
        t(
          `Order request sent (${res.materialRequestId}). Counterparty account & contact will unlock in Shared Stashes after approval.`,
          `已发送配料单请求（${res.materialRequestId}），待对方同意后即可在「共享料库与配单」查看对方账号与联系方式。`
        )
      )
      setNoticeHasVaultLink(true)
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setActionBusyId(null)
    }
  }

  async function handleCloseDemand(demandId: string) {
    setActionBusyId(demandId)
    setError('')
    setNotice('')
    setNoticeHasVaultLink(false)
    try {
      await apiJson(`/studio/api/market/demands/${demandId}/close`, { method: 'POST' }, token)
      setNotice(t('Shortage request closed.', '寻料单已关闭。'))
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setActionBusyId(null)
    }
  }

  async function handlePublishFromProcurement() {
    setPubBusy(true)
    setError('')
    setNotice('')
    setNoticeHasVaultLink(false)
    try {
      const res = await apiJson<PublishDemandResult>(
        '/studio/api/market/demands/from-procurement',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: pubTitle.trim(),
            tradePlatform: pubPlatform.trim() || t('Third-party Platform', '第三方平台'),
            note: pubNote.trim(),
            skipInvalid: true,
          }),
        },
        token
      )
      setPubTitle('')
      setPubNote('')
      const skippedCount = res.skippedInvalidCodes?.length ?? 0
      setNotice(
        t(
          `Posted "${res.title}" (${res.itemCount} items${skippedCount ? `, skipped ${skippedCount} non-LCSC` : ''}) · matched ${res.matchedChefsCount} stashes.`,
          `已发布「${res.title}」（共 ${res.itemCount} 项${skippedCount ? `，跳过 ${skippedCount} 项非目录料号` : ''}），匹配到 ${res.matchedChefsCount} 位料理人。`
        )
      )
      setActiveTab('mine')
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPubBusy(false)
    }
  }

  function addCatalogPart(part: CatalogMatchItem) {
    const code = part.lcsc.trim().toUpperCase()
    setDraftRows((prev) => {
      const existing = prev.find((r) => r.lcscCode === code)
      if (existing) {
        return prev.map((r) =>
          r.lcscCode === code ? { ...r, needQty: r.needQty + 10, catalogVerified: true } : r
        )
      }
      return [
        ...prev,
        {
          id: `cat-${Date.now()}-${code}`,
          lcscCode: code,
          mpn: part.model || code,
          footprintName: part.package || '-',
          needQty: 10,
          catalogVerified: true,
        },
      ]
    })
  }

  async function appendValidatedRows(rawRows: Omit<DraftRow, 'catalogVerified'>[], replace = false) {
    if (rawRows.length === 0) return
    setValidating(true)
    setError('')
    setNoticeHasVaultLink(false)
    try {
      const res = await apiJson<{ valid: CatalogMatchItem[]; invalid: string[] }>(
        '/studio/api/market/validate-codes',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ codes: rawRows.map((r) => r.lcscCode) }),
        },
        token
      )
      const validMap = new Map(res.valid.map((v) => [v.lcsc.trim().toUpperCase(), v]))
      const enriched: DraftRow[] = rawRows.map((r) => {
        const hit = validMap.get(r.lcscCode.trim().toUpperCase())
        return {
          ...r,
          mpn: hit?.model || r.mpn,
          footprintName: hit?.package || r.footprintName || '-',
          catalogVerified: Boolean(hit),
        }
      })
      setDraftRows((prev) => (replace ? enriched : [...prev, ...enriched]))
      if (res.invalid.length > 0) {
        setNotice(
          t(
            `Parsed ${enriched.length} items; ${res.invalid.length} not in LCSC catalog. Remove them before posting.`,
            `已解析 ${enriched.length} 项，其中 ${res.invalid.length} 项不在立创元件目录中，请先移除后再发布。`
          )
        )
      } else {
        setNotice(
          t(
            `Verified ${enriched.length} LCSC catalog parts.`,
            `已校验通过 ${enriched.length} 项立创目录物料。`
          )
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setValidating(false)
    }
  }

  async function handlePublishManual(e: React.FormEvent) {
    e.preventDefault()
    if (draftRows.length === 0) {
      setError(
        t(
          'Search the LCSC catalog above or import a CSV first.',
          '请先从立创元件目录搜索添加，或导入缺料 CSV'
        )
      )
      return
    }
    if (invalidDraftCount > 0) {
      setError(
        t(
          `${invalidDraftCount} part(s) are not in the LCSC catalog. Remove them before posting.`,
          `存在 ${invalidDraftCount} 项不在立创元件目录中的料号，请先移除后再发布`
        )
      )
      return
    }
    const valid = draftRows.map((r) => ({
      lcscCode: r.lcscCode.trim().toUpperCase(),
      mpn: r.mpn.trim() || r.lcscCode.trim().toUpperCase(),
      name: r.mpn.trim() || r.lcscCode.trim().toUpperCase(),
      footprintName: r.footprintName.trim() || '-',
      needQty: Math.max(1, Number(r.needQty) || 1),
    }))
    setPubBusy(true)
    setError('')
    setNotice('')
    setNoticeHasVaultLink(false)
    try {
      const res = await apiJson<PublishDemandResult>(
        '/studio/api/market/demands',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: pubTitle.trim(),
            tradePlatform: pubPlatform.trim() || t('Third-party Platform', '第三方平台'),
            note: pubNote.trim(),
            items: valid,
          }),
        },
        token
      )
      setPubTitle('')
      setPubNote('')
      setDraftRows([])
      setNotice(
        t(
          `Posted "${res.title}" (${res.itemCount} items) · matched ${res.matchedChefsCount} stashes.`,
          `已发布「${res.title}」（共 ${res.itemCount} 项），匹配到 ${res.matchedChefsCount} 位料理人。`
        )
      )
      setActiveTab('mine')
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPubBusy(false)
    }
  }

  function handleImportCsvFile(file: File | null) {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : ''
      const rows = parseCsvShortages(text)
      if (rows.length === 0) {
        setError(t('No valid LCSC rows found in CSV.', '未在 CSV 中解析到有效的立创编号行'))
        return
      }
      void appendValidatedRows(rows, true)
    }
    reader.readAsText(file, 'utf-8')
  }

  function handleApplyPaste() {
    const rows = parseCsvShortages(pasteText)
    if (rows.length === 0) {
      setError(
        t(
          'Could not parse pasted lines. Example: C25804, 100nF, 0402, 50',
          '未识别到粘贴的缺料行，格式示例：C25804, 100nF, 0402, 50'
        )
      )
      return
    }
    setPasteText('')
    void appendValidatedRows(rows, false)
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t('Stash Market', '料场')}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {t(
              'Post your shortages to match in-stock makers. Contact details unlock after an order is approved.',
              '发布缺料单自动匹配现货料理人，配料单获同意后解锁对方联系方式。'
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void refreshAll()} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />
            {t('Refresh', '刷新匹配')}
          </Button>
          <Button size="sm" onClick={() => setActiveTab('publish')}>
            <Plus />
            {t('Post Shortages', '发布缺料单')}
          </Button>
        </div>
      </div>

      {notice && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-50/75 px-3.5 py-2.5 text-xs text-emerald-900 dark:bg-emerald-950/35 dark:text-emerald-200">
          <span>{notice}</span>
          {noticeHasVaultLink && (
            <Button size="xs" variant="outline" onClick={() => onNavigate('vault')}>
              {t('Open Shared Stashes', '前往共享料库与配单')}
              <ArrowRight />
            </Button>
          )}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-50/80 px-3.5 py-2.5 text-xs text-red-700 dark:bg-red-950/35 dark:text-red-300">
          {error}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t('Matched For You', '推送给我的需求单')}</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{recommended.length}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {t(`${matchedRecCount} match your stash`, `其中 ${matchedRecCount} 单有现货可配`)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t('Active Posts', '我发布的进行中寻料')}</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{openMineCount}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {t(`${myDemands.length} total posted`, `累计发布 ${myDemands.length} 单`)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t('Offers Received', '收到的料理人报价')}</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{totalReceivedOffers}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {t('Select an offer to request parts', '选定后向对方发送配料单')}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t('Pending Procurement', '待确认采购可一键发布')}</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{pendingProcurementCount}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {t(`Signed in as ${currentMember.name}`, `当前账号：${currentMember.name}`)}
          </CardContent>
        </Card>
      </div>

      {/* Main Tabs */}
      <Tabs
        className="w-full min-w-0"
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as 'recommended' | 'mine' | 'publish' | 'peers')}
      >
        <TabsList className="max-w-full">
          <TabsTrigger value="recommended" className="gap-1.5">
            <Flame className="size-3.5" />
            {t('Matched Requests', '推送给我的单')}
            {matchedRecCount > 0 && (
              <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px]">
                {matchedRecCount}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="mine" className="gap-1.5">
            <ClipboardList className="size-3.5" />
            {t('My Shortages', '我发布的缺料')}
            {myDemands.length > 0 && (
              <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px]">
                {myDemands.length}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="publish" className="gap-1.5">
            <Upload className="size-3.5" />
            {t('Post Shortages', '上传缺料到料场')}
          </TabsTrigger>
          <TabsTrigger value="peers" className="gap-1.5">
            <Globe className="size-3.5" />
            {t('Shared Markets', '共享料场')}
            {peerFeed.demands.length > 0 && (
              <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px]">
                {peerFeed.demands.length}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Recommended demands */}
        <TabsContent value="recommended" className="mt-4 w-full min-w-0 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {t(
                'Ranked automatically by live availability in your personal stash.',
                '按你的可用现货实时计算匹配度并由高到低排序。'
              )}
            </p>
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={onlyMatched}
                onChange={(e) => setOnlyMatched(e.target.checked)}
              />
              <span>{t('In-stock matches only', '仅看我有现货匹配的')}</span>
            </label>
          </div>

          {recommended.length === 0 ? (
            <Card className="overflow-hidden">
              <CardContent className="flex flex-col items-center justify-center gap-4 py-8 text-center">
                <div className="h-44 w-full max-w-md overflow-hidden">
                  <CookStashMotionCanvas scene="cook" />
                </div>
                <div className="text-sm font-medium">
                  {onlyMatched
                    ? t('No open requests match your current stash', '暂无与你现货匹配的缺料单')
                    : t('No shortage requests from other accounts yet', '料场暂时没有其他账号发布的缺料单')}
                </div>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {recommended.map((demand) => {
                const isEditingOffer = offeringDemandId === demand.id
                const canOffer = demand.matchScorePct > 0
                return (
                  <Card key={demand.id} className="overflow-hidden">
                    <CardHeader className="border-b bg-muted/25 pb-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <CardTitle className="text-base">{demand.title}</CardTitle>
                            <Badge className={matchScoreBadgeClass(demand.matchScorePct)}>
                              {t(`${demand.matchScorePct}% Match`, `匹配度 ${demand.matchScorePct}%`)}
                            </Badge>
                            <Badge variant="outline">{demand.tradePlatform}</Badge>
                          </div>
                          <CardDescription className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                            <span>{t(`By ${demand.requesterName}`, `发布方：${demand.requesterName}`)}</span>
                            <span>{demand.createdAt}</span>
                            <span>
                              {t(
                                `${demand.fullMatchedCount} full · ${demand.partialMatchedCount} partial / ${demand.totalItems} total`,
                                `满配 ${demand.fullMatchedCount} · 部分 ${demand.partialMatchedCount} / 共 ${demand.totalItems} 项`
                              )}
                            </span>
                            <span>{t(`${demand.offerCount} offers`, `已有 ${demand.offerCount} 位响应`)}</span>
                          </CardDescription>
                          {demand.note && (
                            <p className="text-xs text-foreground/80">
                              {t('Note:', '备注：')} {demand.note}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          {demand.myOffer ? (
                            demand.myOffer.status === 'accepted' ? (
                              <Button
                                size="sm"
                                variant="default"
                                onClick={() => onNavigate('vault')}
                              >
                                <CheckCircle2 />
                                {t('Order Received · Review', '已收到配料单 · 去审批')}
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openOfferEditor(demand)}
                              >
                                {t('Edit Offer', '修改报价')}
                              </Button>
                            )
                          ) : (
                            <Button
                              size="sm"
                              disabled={!canOffer}
                              onClick={() => openOfferEditor(demand)}
                            >
                              <Send />
                              {canOffer ? t('Make Offer', '接单报价') : t('No Stock Match', '暂无匹配现货')}
                            </Button>
                          )}
                        </div>
                      </div>
                    </CardHeader>

                    <CardContent className="space-y-3 pt-3">
                      <div className="overflow-x-auto rounded-lg border">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>{t('LCSC #', '立创编号')}</TableHead>
                              <TableHead>{t('MPN / Model', '型号')}</TableHead>
                              <TableHead>{t('Package', '封装')}</TableHead>
                              <TableHead className="text-right">{t('Need', '需求数')}</TableHead>
                              <TableHead className="text-right">{t('My Avail', '我的可用库存')}</TableHead>
                              <TableHead>{t('Status', '状态')}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {demand.items.map((it) => (
                              <TableRow
                                key={it.id}
                                className={
                                  it.matchState === 'full'
                                    ? 'bg-emerald-50/60 dark:bg-emerald-950/20'
                                    : it.matchState === 'partial'
                                      ? 'bg-amber-50/60 dark:bg-amber-950/20'
                                      : ''
                                }
                              >
                                <TableCell className="font-mono text-xs font-medium">
                                  {it.lcscCode}
                                </TableCell>
                                <TableCell className="text-xs">{it.mpn || it.name}</TableCell>
                                <TableCell className="font-mono text-xs text-muted-foreground">
                                  {it.footprintName}
                                </TableCell>
                                <TableCell className="text-right font-mono text-xs tabular-nums">
                                  {it.needQty}
                                </TableCell>
                                <TableCell className="text-right font-mono text-xs font-semibold tabular-nums">
                                  {it.myAvailableQty}
                                </TableCell>
                                <TableCell>
                                  {it.matchState === 'full' ? (
                                    <Badge className="bg-emerald-600 text-white">
                                      {t('Full', '现货齐套')}
                                    </Badge>
                                  ) : it.matchState === 'partial' ? (
                                    <Badge className="bg-amber-500 text-white">
                                      {t('Partial', '部分可配')}
                                    </Badge>
                                  ) : (
                                    <Badge variant="outline" className="text-muted-foreground">
                                      {t('None', '无货')}
                                    </Badge>
                                  )}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>

                      {demand.myOffer && !isEditingOffer && (
                        <div className="rounded-lg border bg-muted/35 px-3 py-2 text-xs">
                          <span className="font-medium">{t('My Offer:', '我的报价：')} </span>
                          {demand.myOffer.quotedPriceCny != null
                            ? `¥${demand.myOffer.quotedPriceCny} · `
                            : `${t('Negotiable', '面议')} · `}
                          {t(
                            `${demand.myOffer.matchedCount}/${demand.myOffer.totalItems} parts`,
                            `可提供 ${demand.myOffer.matchedCount}/${demand.myOffer.totalItems} 项`
                          )}{' '}
                          · {demand.myOffer.message || t('No note', '无留言')}
                        </div>
                      )}

                      {isEditingOffer && (
                        <div className="space-y-3 rounded-lg border bg-muted/30 p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
                            <span>
                              {t(
                                `Send offer (${demand.fullMatchedCount + demand.partialMatchedCount} matched parts attached)`,
                                `提交接单报价（附上你可供应的 ${demand.fullMatchedCount + demand.partialMatchedCount} 项现货）`
                              )}
                            </span>
                            <span className="flex items-center gap-1 font-normal text-muted-foreground">
                              <Lock className="size-3" />
                              {t('Contacts unlock after order approval', '联系方式在配料单同意后可见')}
                            </span>
                          </div>
                          <div className="grid gap-3 sm:grid-cols-2">
                            <div className="space-y-1">
                              <Label className="text-xs">
                                {t('Estimated Quote (CNY, optional)', '参考报价（CNY，可选）')}
                              </Label>
                              <Input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder={t('Leave blank to discuss', '留空表示协商定价')}
                                value={offerPrice}
                                onChange={(e) => setOfferPrice(e.target.value)}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">{t('Message', '给需求方留言')}</Label>
                              <Input
                                placeholder={t('e.g. Ready to ship within 24h', '例如：现货齐全，24 小时内可发出')}
                                value={offerMessage}
                                onChange={(e) => setOfferMessage(e.target.value)}
                              />
                            </div>
                          </div>
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setOfferingDemandId(null)}
                            >
                              {t('Cancel', '取消')}
                            </Button>
                            <Button
                              size="sm"
                              disabled={offerBusy}
                              onClick={() => void handleSubmitOffer(demand.id)}
                            >
                              <Send />
                              {offerBusy ? t('Sending…', '提交中…') : t('Submit Offer', '发送接单报价')}
                            </Button>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          )}
        </TabsContent>

        {/* Tab 2: My published demands */}
        <TabsContent value="mine" className="mt-4 w-full min-w-0 space-y-4">
          {myDemands.length === 0 ? (
            <Card className="overflow-hidden">
              <CardContent className="flex flex-col items-center justify-center gap-4 py-8 text-center">
                <div className="h-44 w-full max-w-md overflow-hidden">
                  <CookStashMotionCanvas scene="dispatch" />
                </div>
                <div className="text-sm font-medium">
                  {t('No shortage posts yet', '暂无发布的缺料单')}
                </div>
                <Button size="sm" onClick={() => setActiveTab('publish')}>
                  <Plus />
                  {t('Post Shortages', '发布缺料单')}
                </Button>
              </CardContent>
            </Card>
          ) : (
            myDemands.map((d) => (
              <Card key={d.id} className="overflow-hidden">
                <CardHeader className="border-b bg-muted/25 pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <CardTitle className="text-base">{d.title}</CardTitle>
                        <Badge
                          variant={
                            d.status === 'open'
                              ? 'default'
                              : d.status === 'matched'
                                ? 'secondary'
                                : 'outline'
                          }
                        >
                          {d.status === 'open'
                            ? t('Matching', '匹配中')
                            : d.status === 'matched'
                              ? t('Order Sent', '已发送配料单')
                              : t('Closed', '已关闭')}
                        </Badge>
                        <Badge variant="outline">{d.tradePlatform}</Badge>
                      </div>
                      <CardDescription className="text-xs">
                        {t(`${d.items.length} items`, `共 ${d.items.length} 项`)} · {d.createdAt}
                        {d.note ? ` · ${d.note}` : ''}
                      </CardDescription>
                    </div>
                    {d.status === 'open' && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={actionBusyId === d.id}
                        onClick={() => void handleCloseDemand(d.id)}
                      >
                        <XCircle />
                        {t('Close', '关闭')}
                      </Button>
                    )}
                  </div>
                </CardHeader>

                <CardContent className="space-y-4 pt-4">
                  {d.status === 'open' && (
                    <div className="rounded-lg border bg-muted/25 p-3">
                      <div className="flex items-center gap-1.5 text-xs font-medium">
                        <Users className="size-3.5 text-emerald-600" />
                        {t(
                          `Matched Stashes (${d.autoMatchedChefs.length})`,
                          `已匹配并推送的料理人（${d.autoMatchedChefs.length} 位）`
                        )}
                      </div>
                      {d.autoMatchedChefs.length === 0 ? (
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          {t(
                            'No matching stashes yet. New stock is matched automatically.',
                            '暂未匹配到有现货的料理人，有新库存入库时将自动推送。'
                          )}
                        </p>
                      ) : (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {d.autoMatchedChefs.map((ch) => (
                            <div
                              key={ch.chefId}
                              className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-xs"
                            >
                              <span className="font-medium">{ch.chefName}</span>
                              <Badge className={matchScoreBadgeClass(ch.matchScorePct)}>
                                {ch.matchScorePct}%
                              </Badge>
                              <span className="text-muted-foreground">
                                {t(
                                  `${ch.fullMatchedCount} full / ${ch.partialMatchedCount} partial`,
                                  `满配 ${ch.fullMatchedCount} / 部分 ${ch.partialMatchedCount}`
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
                      <span>{t(`Offers (${d.offers.length})`, `收到的接单响应（${d.offers.length}）`)}</span>
                      <span className="flex items-center gap-1 font-normal text-muted-foreground">
                        <Lock className="size-3" />
                        {t(
                          'Account & contact unlock after the seller approves your order request',
                          '选定并获对方同意配料单后可见对方账号与联系方式'
                        )}
                      </span>
                    </div>
                    {d.offers.length === 0 ? (
                      <div className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
                        {t('Waiting for offers…', '等待料理人报价响应…')}
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {d.offers.map((offer) => (
                          <div
                            key={offer.id}
                            className="space-y-2 rounded-lg border bg-background p-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="text-sm font-semibold">{offer.chefName}</span>
                                <Badge className={matchScoreBadgeClass(offer.matchRate)}>
                                  {offer.matchRate}% ({offer.matchedCount}/{offer.totalItems})
                                </Badge>
                                {offer.quotedPriceCny != null && (
                                  <Badge variant="secondary" className="font-mono">
                                    ¥{offer.quotedPriceCny}
                                  </Badge>
                                )}
                                <Badge variant="outline">{offer.tradePlatform}</Badge>
                              </div>

                              <div className="flex items-center gap-2">
                                {offer.status === 'accepted' ? (
                                  <Button
                                    size="xs"
                                    variant="default"
                                    onClick={() => onNavigate('vault')}
                                  >
                                    <CheckCircle2 />
                                    {t('View Order', '查看配料单进度')}
                                  </Button>
                                ) : (
                                  <Button
                                    size="xs"
                                    disabled={actionBusyId === offer.id || d.status !== 'open'}
                                    onClick={() => void handleAcceptOffer(offer.id)}
                                  >
                                    {actionBusyId === offer.id
                                      ? t('Sending…', '发送中…')
                                      : t('Select & Send Order', '选定并发送配料单')}
                                  </Button>
                                )}
                              </div>
                            </div>

                            {offer.message && (
                              <p className="text-xs text-muted-foreground">
                                {t('Message:', '留言：')} {offer.message}
                              </p>
                            )}

                            <div className="flex flex-wrap gap-1.5">
                              {offer.suppliedItems.map((si, idx) => (
                                <Badge
                                  key={`${si.bomItemId}-${idx}`}
                                  variant="outline"
                                  className="font-mono text-[11px] font-normal"
                                >
                                  {si.lcscCode} × {si.supplyQty}/{si.needQty}
                                </Badge>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <details className="rounded-lg border px-3 py-2 text-xs">
                    <summary className="cursor-pointer font-medium text-muted-foreground">
                      {t(`View items (${d.items.length})`, `查看缺料明细（${d.items.length} 项）`)}
                    </summary>
                    <div className="mt-2 overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>{t('LCSC #', '立创编号')}</TableHead>
                            <TableHead>{t('Model', '型号')}</TableHead>
                            <TableHead>{t('Package', '封装')}</TableHead>
                            <TableHead className="text-right">{t('Qty', '需求数')}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {d.items.map((it) => (
                            <TableRow key={it.id}>
                              <TableCell className="font-mono text-xs">{it.lcscCode}</TableCell>
                              <TableCell className="text-xs">{it.mpn || it.name}</TableCell>
                              <TableCell className="font-mono text-xs text-muted-foreground">
                                {it.footprintName}
                              </TableCell>
                              <TableCell className="text-right font-mono text-xs tabular-nums">
                                {it.needQty}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </details>
                </CardContent>
              </Card>
            ))
          )}
        </TabsContent>

        {/* Tab 3: Publish shortages */}
        <TabsContent value="publish" className="mt-4 w-full min-w-0 space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                {t('Post from Pending Procurement', '从待确认采购一键发布')}
              </CardTitle>
              <CardDescription>
                {t(
                  `${pendingProcurementCount} pending items ready (only LCSC catalog parts will be posted).`,
                  `当前有 ${pendingProcurementCount} 项待确认采购，仅发布立创元件目录中存在的物料。`
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
              <Button
                disabled={pubBusy || pendingProcurementCount === 0}
                onClick={() => void handlePublishFromProcurement()}
              >
                <Sparkles />
                {pubBusy
                  ? t('Posting…', '正在发布…')
                  : t(
                      `Post Pending Procurement (${pendingProcurementCount})`,
                      `发布待确认采购缺料 (${pendingProcurementCount} 项)`
                    )}
              </Button>
              <Button variant="outline" size="sm" onClick={() => onNavigate('boards')}>
                {t('Post from Boards', '从历史板子核算发布')}
                <ArrowRight />
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                {t('Add from LCSC Catalog or Import CSV', '按立创元件目录添加或导入 CSV')}
              </CardTitle>
              <CardDescription>
                {t(
                  'Only parts listed in the LCSC component catalog can be posted.',
                  '缺料单仅支持立创元件目录中已收录的元器件。'
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void handlePublishManual(e)} className="space-y-4">
                <div className="grid grid-cols-1 items-end gap-3 md:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">{t('Title', '寻料单标题')}</Label>
                    <Input
                      placeholder={t('e.g. 0402 passives & power ICs', '例如：0402 阻容与电源芯片一批')}
                      value={pubTitle}
                      onChange={(e) => setPubTitle(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">{t('Trade Platform', '交易平台')}</Label>
                    <Input
                      placeholder={t('Third-party Platform', '第三方平台')}
                      value={pubPlatform}
                      onChange={(e) => setPubPlatform(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">{t('Note', '补充说明')}</Label>
                    <Input
                      placeholder={t('Shipping or kit preference', '发货时效或配齐要求')}
                      value={pubNote}
                      onChange={(e) => setPubNote(e.target.value)}
                    />
                  </div>
                </div>

                <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
                  <Label className="flex items-center gap-1.5 text-xs font-medium">
                    <Search className="size-3.5" />
                    {t(
                      'Search LCSC Catalog (enter C-code or MPN)',
                      '从立创元件目录搜索添加（输入 C 编号或器件型号）'
                    )}
                  </Label>
                  <Input
                    placeholder="C25804 / STM32F103 / AMS1117"
                    value={catQuery}
                    onChange={(e) => setCatQuery(e.target.value)}
                  />
                  {catSearching && (
                    <p className="text-xs text-muted-foreground">
                      {t('Searching LCSC catalog…', '正在检索立创元件目录…')}
                    </p>
                  )}
                  {!catSearching && catQuery.trim().length >= 2 && catResults.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      {t('No matching parts found in LCSC catalog.', '立创元件目录中未找到匹配物料')}
                    </p>
                  )}
                  {catResults.length > 0 && (
                    <div className="max-h-56 overflow-y-auto rounded-md border bg-background">
                      {catResults.map((part) => (
                        <div
                          key={part.lcsc}
                          className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs last:border-b-0"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-semibold">{part.lcsc}</span>
                              <span className="truncate font-medium">{part.model || part.lcsc}</span>
                              {part.package && (
                                <Badge variant="outline" className="font-mono text-[10px]">
                                  {part.package}
                                </Badge>
                              )}
                            </div>
                            {part.manufacturer && (
                              <div className="truncate text-[11px] text-muted-foreground">
                                {part.manufacturer}
                                {part.category ? ` · ${part.category}` : ''}
                              </div>
                            )}
                          </div>
                          <Button
                            type="button"
                            size="xs"
                            variant="secondary"
                            className="shrink-0"
                            onClick={() => addCatalogPart(part)}
                          >
                            <Plus className="size-3" />
                            {t('Add', '加入')}
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 rounded-lg border bg-muted/25 p-3 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label className="text-xs">
                      {t('Import CSV (auto-verified against LCSC)', '导入缺料 CSV（自动校验立创目录）')}
                    </Label>
                    <div className="flex items-center gap-2">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".csv,.txt"
                        className="hidden"
                        onChange={(e) => {
                          handleImportCsvFile(e.target.files?.[0] ?? null)
                          e.target.value = ''
                        }}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={validating}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload />
                        {validating ? t('Verifying…', '校验中…') : t('Choose CSV', '选择 CSV 文件')}
                      </Button>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label className="text-xs">
                      {t('Quick Paste (LCSC, Model, Package, Qty)', '批量粘贴（每行：C编号, 型号, 封装, 数量）')}
                    </Label>
                    <div className="flex gap-2">
                      <Input
                        placeholder="C25804, 100nF, 0402, 50"
                        value={pasteText}
                        onChange={(e) => setPasteText(e.target.value)}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        disabled={validating}
                        onClick={handleApplyPaste}
                      >
                        {t('Verify & Add', '校验导入')}
                      </Button>
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label className="text-xs">
                      {t(`Shortage List (${draftRows.length})`, `待发布缺料明细（共 ${draftRows.length} 项）`)}
                    </Label>
                    {invalidDraftCount > 0 && (
                      <Button
                        type="button"
                        size="xs"
                        variant="destructive"
                        onClick={() =>
                          setDraftRows((prev) => prev.filter((r) => r.catalogVerified))
                        }
                      >
                        <AlertCircle className="size-3" />
                        {t(
                          `Remove ${invalidDraftCount} Non-Catalog`,
                          `移除 ${invalidDraftCount} 项非目录料号`
                        )}
                      </Button>
                    )}
                  </div>

                  {draftRows.length === 0 ? (
                    <div className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
                      {t(
                        'Search the LCSC catalog above, import a CSV, or paste lines to get started.',
                        '请通过上方立创元件目录搜索添加，或导入 CSV / 批量粘贴。'
                      )}
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-lg border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-28">{t('LCSC #', '立创编号')}</TableHead>
                            <TableHead>{t('Model', '型号')}</TableHead>
                            <TableHead className="w-28">{t('Package', '封装')}</TableHead>
                            <TableHead className="w-24">{t('Catalog', '目录校验')}</TableHead>
                            <TableHead className="w-24">{t('Qty', '缺料数量')}</TableHead>
                            <TableHead className="w-10" />
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {draftRows.map((row) => (
                            <TableRow
                              key={row.id}
                              className={
                                row.catalogVerified ? '' : 'bg-red-50/70 dark:bg-red-950/30'
                              }
                            >
                              <TableCell className="font-mono text-xs font-medium">
                                {row.lcscCode}
                              </TableCell>
                              <TableCell className="text-xs">{row.mpn}</TableCell>
                              <TableCell className="font-mono text-xs text-muted-foreground">
                                {row.footprintName}
                              </TableCell>
                              <TableCell>
                                {row.catalogVerified ? (
                                  <Badge className="bg-emerald-600 text-[10px] text-white">
                                    {t('Verified', '目录已收录')}
                                  </Badge>
                                ) : (
                                  <Badge variant="destructive" className="text-[10px]">
                                    {t('Not Found', '不在目录')}
                                  </Badge>
                                )}
                              </TableCell>
                              <TableCell>
                                <Input
                                  type="number"
                                  min="1"
                                  className="h-8 font-mono text-xs tabular-nums"
                                  value={row.needQty}
                                  onChange={(e) =>
                                    setDraftRows((prev) =>
                                      prev.map((r) =>
                                        r.id === row.id
                                          ? {
                                              ...r,
                                              needQty: Math.max(
                                                1,
                                                Number.parseInt(e.target.value, 10) || 1
                                              ),
                                            }
                                          : r
                                      )
                                    )
                                  }
                                />
                              </TableCell>
                              <TableCell>
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label={t('Remove item row', '删除此行')}
                                  title={t('Remove row', '删除此行')}
                                  onClick={() =>
                                    setDraftRows((prev) => prev.filter((r) => r.id !== row.id))
                                  }
                                >
                                  <Trash2 className="size-3.5 text-muted-foreground" />
                                </Button>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </div>

                <div className="flex justify-end">
                  <Button
                    type="submit"
                    disabled={pubBusy || draftRows.length === 0 || invalidDraftCount > 0}
                  >
                    <Flame />
                    {pubBusy ? t('Posting…', '发布中…') : t('Post to Stash Market', '发布到料场')}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 4: Peer ECS Shared Markets */}
        <TabsContent value="peers" className="mt-4 w-full min-w-0 space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Globe className="size-4" />
                {t('Add Shared Market', '接入共享料场')}
              </CardTitle>
              <CardDescription>
                {t(
                  'Paste another server URL to browse its open shortages.',
                  '粘贴其他服务器的共享链接，即可浏览对方缺料单。'
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <form
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (!peerUrlInput.trim()) return
                  setPeerBusy(true)
                  setError('')
                  setNotice('')
                  try {
                    const res = await apiJson<{ displayName: string; openDemandCount: number }>(
                      '/studio/api/federation/peers',
                      {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ peerUrl: peerUrlInput.trim() }),
                      },
                      token
                    )
                    setPeerUrlInput('')
                    setNotice(
                      t(
                        `Connected peer node ${res.displayName} (${res.openDemandCount} demands).`,
                        `已接入友邻节点「${res.displayName}」（当前开放缺料 ${res.openDemandCount} 单）。`
                      )
                    )
                    await refreshAll()
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err))
                  } finally {
                    setPeerBusy(false)
                  }
                }}
                className="flex flex-wrap gap-2"
              >
                <Input
                  className="min-w-[240px] flex-1 font-mono text-xs"
                  placeholder="https://other-ecs.example.com"
                  value={peerUrlInput}
                  onChange={(e) => setPeerUrlInput(e.target.value)}
                />
                <Button type="submit" size="sm" disabled={peerBusy}>
                  <Plus className="size-4" />
                  {peerBusy ? t('Connecting…', '连接中…') : t('Connect', '接入节点')}
                </Button>
              </form>

              {peerFeed.peers.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {peerFeed.peers.map((p) => (
                    <Badge key={p.id} variant={p.online ? 'secondary' : 'outline'} className="gap-1.5 text-xs">
                      <span>{p.displayName}</span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {p.online ? `${p.demandCount}d · ${p.pcbCount}p` : t('offline', '离线')}
                      </span>
                      <button
                        type="button"
                        className="ml-0.5 text-muted-foreground hover:text-destructive"
                        onClick={async () => {
                          await apiJson(`/studio/api/federation/peers/${encodeURIComponent(p.id)}`, { method: 'DELETE' }, token)
                          await refreshAll()
                        }}
                      >
                        ×
                      </button>
                    </Badge>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {peerFeed.demands.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center text-xs text-muted-foreground">
                {peerFeed.peers.length === 0
                  ? t('No peer ECS nodes connected yet.', '暂未接入任何友邻 ECS 料场节点。')
                  : t('Connected peers currently have no open shortage demands.', '已连接的友邻节点当前暂无开放中的缺料单。')}
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {peerFeed.demands.map((d) => (
                <Card key={`${d.peerUrl}-${d.id}`}>
                  <CardHeader className="pb-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <CardTitle className="text-base">{d.title}</CardTitle>
                        <CardDescription className="text-xs">
                          {d.requesterName} · {d.createdAt}
                        </CardDescription>
                      </div>
                      <a
                        href={d.peerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] text-muted-foreground hover:border-foreground/40 hover:text-foreground"
                      >
                        {d.peerName}
                        <ExternalLink className="size-3" />
                      </a>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    {d.note && <p className="text-muted-foreground">{d.note}</p>}
                    <div className="rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>LCSC</TableHead>
                            <TableHead>{t('Part', '元件')}</TableHead>
                            <TableHead className="text-right">{t('Qty', '需求')}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {d.items.map((it, idx) => (
                            <TableRow key={`${it.lcscCode}-${idx}`}>
                              <TableCell className="font-mono text-xs">{it.lcscCode}</TableCell>
                              <TableCell className="text-xs">{it.name || it.mpn}</TableCell>
                              <TableCell className="text-right font-mono">{it.needQty}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}
