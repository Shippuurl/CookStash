import { useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  CircuitBoard,
  Download,
  ExternalLink,
  Flag,
  Flame,
  ImagePlus,
  Layers,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  UserPlus,
} from 'lucide-react'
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
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SecurityShieldWidget } from '@/components/security-shield-widget'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { apiJson, resolveApiUrl } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import type {
  BoardDesignItem,
  NavSection,
  PcbDemandPreview,
  PcbListingDetail,
  PcbListingSummary,
  StudioMember,
} from '@/types/studio'

interface PcbPlazaViewProps {
  token: string
  currentMember: StudioMember
  myBoards: BoardDesignItem[]
  onNavigate: (section: NavSection) => void
}

const HARDWARE_LICENSES = [
  { value: 'CERN-OHL-P-2.0', label: 'CERN-OHL-P v2 (Permissive · Hardware)' },
  { value: 'CERN-OHL-W-2.0', label: 'CERN-OHL-W v2 (Weakly Reciprocal)' },
  { value: 'CERN-OHL-S-2.0', label: 'CERN-OHL-S v2 (Strongly Reciprocal)' },
  { value: 'Solderpad-2.1', label: 'Solderpad Hardware License 2.1' },
  { value: 'CC-BY-SA-4.0', label: 'CC BY-SA 4.0' },
  { value: 'CC-BY-NC-SA-4.0', label: 'CC BY-NC-SA 4.0' },
  { value: 'MIT', label: 'MIT License' },
]

const PLATFORM_BADGES: Record<string, string> = {
  bilibili: 'Bilibili',
  douyin: 'Douyin',
  github: 'GitHub',
  oshwhub: 'OSHWHub',
  youtube: 'YouTube',
  other: 'External',
}

interface DraftBomRow {
  lcscCode: string
  partName: string
  specFootprint: string
  qtyPerBoard: number
  designators: string
  remark: string
}

interface DraftLinkRow {
  label: string
  url: string
}

export function PcbPlazaView({ token, currentMember, myBoards, onNavigate }: PcbPlazaViewProps) {
  const { t } = useI18n()
  const [listings, setListings] = useState<PcbListingSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  const [filterType, setFilterType] = useState<'all' | 'original' | 'curated'>('all')
  const [searchQ, setSearchQ] = useState('')

  // Publish modal state
  const [publishOpen, setPublishOpen] = useState(false)
  const [sourceType, setSourceType] = useState<'original' | 'curated'>('original')
  const [sourceBoardId, setSourceBoardId] = useState('')
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [generalInfoMd, setGeneralInfoMd] = useState('')
  const [versionLabel, setVersionLabel] = useState('v1.0')
  const [licenseSpdx, setLicenseSpdx] = useState('CERN-OHL-P-2.0')
  const [originalAuthorName, setOriginalAuthorName] = useState('')
  const [originalSourceUrl, setOriginalSourceUrl] = useState('')
  const [originalLicenseNote, setOriginalLicenseNote] = useState('')
  const [coverImageId, setCoverImageId] = useState('')
  const [coverPreviewUrl, setCoverPreviewUrl] = useState('')
  const [uploadingCover, setUploadingCover] = useState(false)
  const coverInputRef = useRef<HTMLInputElement>(null)
  const bomFileInputRef = useRef<HTMLInputElement>(null)
  const [importingBom, setImportingBom] = useState(false)
  const [bomImportNote, setBomImportNote] = useState('')
  const [draftBom, setDraftBom] = useState<DraftBomRow[]>([
    { lcscCode: '', partName: '', specFootprint: '', qtyPerBoard: 1, designators: '', remark: '' },
  ])
  const [draftLinks, setDraftLinks] = useState<DraftLinkRow[]>([])
  const [publishing, setPublishing] = useState(false)
  const [publishVerifyToken, setPublishVerifyToken] = useState('')
  const [publishShieldKey, setPublishShieldKey] = useState(0)

  // Detail modal state
  const [detail, setDetail] = useState<PcbListingDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  // 1-Click Publish to Stash Market drawer
  const [demandOpen, setDemandOpen] = useState(false)
  const [boardSets, setBoardSets] = useState(1)
  const [demandMode, setDemandMode] = useState<'deduct_stock' | 'full'>('deduct_stock')
  const [demandPreview, setDemandPreview] = useState<PcbDemandPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [pushingDemand, setPushingDemand] = useState(false)

  // Outbound confirmation modal for non-whitelisted links
  const [outboundUrl, setOutboundUrl] = useState<string | null>(null)

  // Abuse report modal
  const [reportOpen, setReportOpen] = useState(false)
  const [reporterIdentity, setReporterIdentity] = useState('')
  const [reportEvidence, setReportEvidence] = useState('')
  const [reporting, setReporting] = useState(false)
  const [reportVerifyToken, setReportVerifyToken] = useState('')
  const [reportShieldKey, setReportShieldKey] = useState(0)

  const loadListings = useCallback(async () => {
    setErr('')
    try {
      const qs = new URLSearchParams()
      if (filterType !== 'all') qs.set('sourceType', filterType)
      if (searchQ.trim()) qs.set('q', searchQ.trim())
      const res = await apiJson<{ items: PcbListingSummary[]; total: number }>(
        `/studio/api/pcb-market/listings${qs.toString() ? `?${qs.toString()}` : ''}`,
        undefined,
        token
      )
      setListings(res.items)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [token, filterType, searchQ])

  useEffect(() => {
    let active = true
    void (async () => {
      if (active) await loadListings()
    })()
    return () => {
      active = false
    }
  }, [loadListings])

  async function openDetail(id: string) {
    setDetailLoading(true)
    setErr('')
    try {
      const d = await apiJson<PcbListingDetail>(
        `/studio/api/pcb-market/listings/${encodeURIComponent(id)}`,
        undefined,
        token
      )
      setDetail(d)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setDetailLoading(false)
    }
  }

  function handleSelectSourceBoard(boardId: string) {
    setSourceBoardId(boardId)
    const b = myBoards.find((x) => x.id === boardId)
    if (!b) return
    if (!title.trim()) setTitle(`${b.name} ${b.revision}`.trim())
    const srcLines = b.materialLines && b.materialLines.length > 0 ? b.materialLines : b.bomPreview
    if (srcLines.length > 0) {
      setDraftBom(
        srcLines.map((l) => ({
          lcscCode: l.lcscCode || '',
          partName: l.name || l.lcscCode || '',
          specFootprint: l.footprint || '-',
          qtyPerBoard: Math.max(1, Number(l.qtyPerBoard) || 1),
          designators: l.designator || '',
          remark: '',
        }))
      )
    }
  }

  async function handleCoverUpload(file: File | null) {
    if (!file) return
    setUploadingCover(true)
    setErr('')
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await apiJson<{ imageId: string; imageUrl: string }>(
        '/studio/api/pcb-market/cover-image',
        { method: 'POST', body: form },
        token
      )
      setCoverImageId(res.imageId)
      setCoverPreviewUrl(resolveApiUrl(res.imageUrl))
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setUploadingCover(false)
    }
  }

  async function handleBomFileUpload(file: File | null) {
    if (!file) return
    setImportingBom(true)
    setErr('')
    setBomImportNote('')
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await apiJson<{
        ok: boolean
        filename: string
        totalLines: number
        catalogMatchedCount: number
        items: DraftBomRow[]
      }>('/studio/api/pcb-market/parse-bom', { method: 'POST', body: form }, token)
      setDraftBom(
        res.items.map((row) => ({
          lcscCode: row.lcscCode || '',
          partName: row.partName || row.lcscCode || '',
          specFootprint: row.specFootprint || '-',
          qtyPerBoard: Math.max(1, Number(row.qtyPerBoard) || 1),
          designators: row.designators || '',
          remark: row.remark || '',
        }))
      )
      if (!title.trim()) {
        const cleanTitle = file.name
          .replace(/\.(csv|tsv|txt|xls|xlsx)$/i, '')
          .replace(/^bom[_\-\s]*/i, '')
          .trim()
        if (cleanTitle) setTitle(cleanTitle)
      }
      const note = t(
        `Imported ${res.totalLines} BOM lines from ${file.name} (${res.catalogMatchedCount} matched LCSC catalog).`,
        `已从 ${file.name} 导入 ${res.totalLines} 行 BOM（其中 ${res.catalogMatchedCount} 项匹配立创元件库）。`
      )
      setBomImportNote(note)
      toast.success(note)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      setErr(message)
      toast.error(message)
    } finally {
      setImportingBom(false)
    }
  }

  function handleDownloadBomTemplate() {
    const csv =
      '\uFEFF嘉立创编号,器件名称,封装,位号,单板用量,备注\n' +
      'C25804,10kΩ ±1% 1/10W,0603,"R1,R2",2,\n' +
      'C14663,100nF 50V X7R,0603,"C1,C2,C3",3,\n' +
      ',定制 CNC 铝壳 / Custom Enclosure,CNC,-,1,非标件可留空立创编号\n'
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'cookstash-pcb-bom-template.csv'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  async function handleCreateListing(e: React.FormEvent) {
    e.preventDefault()
    setPublishing(true)
    setErr('')
    setMsg('')
    try {
      const cleanedBom = draftBom
        .filter((r) => r.partName.trim() || r.lcscCode.trim())
        .map((r) => ({
          lcscCode: r.lcscCode.trim().toUpperCase(),
          partName: (r.partName.trim() || r.lcscCode.trim()).slice(0, 160),
          specFootprint: r.specFootprint.trim() || '-',
          qtyPerBoard: Math.max(1, Number(r.qtyPerBoard) || 1),
          designators: r.designators.trim(),
          remark: r.remark.trim(),
        }))
      const cleanedLinks = draftLinks.filter((l) => l.url.trim())

      const created = await apiJson<PcbListingDetail>(
        '/studio/api/pcb-market/listings',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sourceType,
            sourceBoardId: sourceType === 'original' ? sourceBoardId : '',
            title: title.trim(),
            summary: summary.trim(),
            generalInfoMd: generalInfoMd.trim(),
            coverImageId: sourceType === 'original' ? coverImageId : '',
            licenseSpdx: sourceType === 'original' ? licenseSpdx : '',
            originalAuthorName: sourceType === 'curated' ? originalAuthorName.trim() : '',
            originalSourceUrl: originalSourceUrl.trim(),
            originalLicenseNote: sourceType === 'curated' ? originalLicenseNote.trim() : '',
            versionLabel: versionLabel.trim() || 'v1.0',
            bomItems: cleanedBom,
            links: cleanedLinks,
            verifyToken: publishVerifyToken,
          }),
        },
        token
      )
      setPublishOpen(false)
      setPublishVerifyToken('')
      setPublishShieldKey((k) => k + 1)
      setTitle('')
      setSummary('')
      setGeneralInfoMd('')
      setSourceBoardId('')
      setCoverImageId('')
      setCoverPreviewUrl('')
      setOriginalAuthorName('')
      setOriginalSourceUrl('')
      setOriginalLicenseNote('')
      setDraftBom([
        { lcscCode: '', partName: '', specFootprint: '', qtyPerBoard: 1, designators: '', remark: '' },
      ])
      setBomImportNote('')
      setDraftLinks([])
      setMsg(t(`Published "${created.title}" to PCB Plaza.`, `已发布「${created.title}」到 PCB 广场。`))
      await loadListings()
      setDetail(created)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPublishing(false)
    }
  }

  async function refreshDemandPreview(listingId: string, sets: number, mode: 'full' | 'deduct_stock') {
    setPreviewLoading(true)
    setErr('')
    try {
      const res = await apiJson<PcbDemandPreview>(
        `/studio/api/pcb-market/listings/${encodeURIComponent(listingId)}/preview-demand`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ boardSets: sets, mode }),
        },
        token
      )
      setDemandPreview(res)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPreviewLoading(false)
    }
  }

  function openDemandModal() {
    if (!detail) return
    setBoardSets(1)
    setDemandMode('deduct_stock')
    setDemandOpen(true)
    void refreshDemandPreview(detail.id, 1, 'deduct_stock')
  }

  async function handlePushDemandToMarket() {
    if (!detail) return
    setPushingDemand(true)
    setErr('')
    try {
      const res = await apiJson<{
        ok: boolean
        demandId: string
        publishedCount: number
        skippedNonCatalogCount: number
        matchedChefs: unknown[]
      }>(
        `/studio/api/pcb-market/listings/${encodeURIComponent(detail.id)}/publish-demand`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            boardSets,
            mode: demandMode,
          }),
        },
        token
      )
      setDemandOpen(false)
      setDetail(null)
      setMsg(
        t(
          `Published ${res.publishedCount} verified LCSC lines to Stash Market (${res.matchedChefs.length} matched chefs).`,
          `已将 ${res.publishedCount} 项立创标准缺料推入料场（匹配到 ${res.matchedChefs.length} 位料理人）。`
        )
      )
      onNavigate('market')
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPushingDemand(false)
    }
  }

  async function handleQuickAddFriend(authorId: string) {
    setErr('')
    try {
      await apiJson(
        '/studio/api/social/friends/request',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            targetMemberId: authorId,
            note: detail ? `From PCB Plaza: ${detail.title}` : 'From PCB Plaza',
          }),
        },
        token
      )
      setMsg(t('Friend request sent to author.', '已向作者发送好友申请。'))
      if (detail) await openDetail(detail.id)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }

  async function handleDeleteListing(id: string) {
    setErr('')
    try {
      await apiJson(`/studio/api/pcb-market/listings/${encodeURIComponent(id)}`, { method: 'DELETE' }, token)
      setDetail(null)
      setMsg(t('PCB listing removed (your private board snapshot was untouched).', '广场卡片已删除（不影响工作台私有 PCB）。'))
      await loadListings()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }

  async function handleSubmitReport(e: React.FormEvent) {
    e.preventDefault()
    if (!detail) return
    setReporting(true)
    setErr('')
    try {
      await apiJson(
        `/studio/api/pcb-market/listings/${encodeURIComponent(detail.id)}/report`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            reporterIdentity: reporterIdentity.trim(),
            evidenceText: reportEvidence.trim(),
            verifyToken: reportVerifyToken,
          }),
        },
        token
      )
      setReportOpen(false)
      setReportVerifyToken('')
      setReportShieldKey((k) => k + 1)
      setReporterIdentity('')
      setReportEvidence('')
      setMsg(t('Infringement / abuse report logged for admin review.', '侵权/违规申诉已记录，将按通知—删除流程核查处理。'))
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setReporting(false)
    }
  }

  function handleExternalLinkClick(platform: string, url: string) {
    if (platform === 'other') {
      setOutboundUrl(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-xl font-semibold tracking-tight">
          {t('PCB Plaza', 'PCB 广场')}
        </h1>
        <Button size="sm" onClick={() => setPublishOpen(true)}>
          <Plus className="size-4" />
          {t('Publish PCB', '发布 PCB')}
        </Button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1 max-w-md">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder={t('Search title, ESP32-S3, C12345, or 电容…', '搜索标题、料号 ESP32-S3、C编号或中文元器件…')}
          />
        </div>
        <div className="flex items-center gap-1">
          {(['all', 'original', 'curated'] as const).map((tp) => (
            <Button
              key={tp}
              size="xs"
              variant={filterType === tp ? 'default' : 'outline'}
              onClick={() => setFilterType(tp)}
            >
              {tp === 'all'
                ? t('All', '全部')
                : tp === 'original'
                  ? t('Original', '原创开源')
                  : t('Curated BOM', '整理配料')}
            </Button>
          ))}
        </div>
      </div>

      {err && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {err}
        </div>
      )}
      {msg && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-700">
          {msg}
        </div>
      )}

      {/* Cards Grid */}
      {loading ? (
        <div className="text-sm text-muted-foreground">{t('Loading…', '加载中…')}</div>
      ) : listings.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <CircuitBoard className="size-9 text-muted-foreground/60" />
            <div className="space-y-1">
              <p className="text-sm font-medium">{t('No PCB cards published yet', '广场暂无 PCB 卡片')}</p>
              <p className="text-xs text-muted-foreground">
                {t(
                  'Snapshot one of your private boards as Original Hardware or curate a structured BOM with attribution.',
                  '可以从你的私有板卡一键克隆快照发布原创开源硬件，或整理他人公开工程的结构化配料表。'
                )}
              </p>
            </div>
            <Button size="sm" onClick={() => setPublishOpen(true)}>
              <Plus className="size-4" />
              {t('Publish First PCB', '发布第一张 PCB 卡片')}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {listings.map((item) => (
            <Card
              key={item.id}
              className="group cursor-pointer overflow-hidden transition-colors hover:border-foreground/30"
              onClick={() => void openDetail(item.id)}
            >
              {item.coverImageUrl ? (
                <div className="h-40 w-full overflow-hidden bg-muted">
                  <img
                    src={resolveApiUrl(item.coverImageUrl)}
                    alt={item.title}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                </div>
              ) : (
                <div className="flex h-28 items-center justify-between bg-[#0c0c10] px-4 text-white">
                  <div className="space-y-1">
                    <span className="font-mono text-[10px] tracking-widest text-white/45 uppercase">
                      {item.sourceType === 'original' ? 'ORIGINAL HARDWARE' : 'CURATED RECIPE'}
                    </span>
                    <div className="font-mono text-xs text-white/80">
                      {item.totalBomLines} BOM lines · {item.versionLabel}
                    </div>
                  </div>
                  <Layers className="size-6 text-white/30" />
                </div>
              )}
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <CardTitle className="line-clamp-1 text-base">{item.title}</CardTitle>
                  <Badge variant={item.sourceType === 'original' ? 'default' : 'secondary'} className="shrink-0 text-[10px]">
                    {item.sourceType === 'original' ? t('Original', '原创') : t('Curated', '整理')}
                  </Badge>
                </div>
                <CardDescription className="line-clamp-2 text-xs">
                  {item.summary || t('No summary provided.', '暂无简介')}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="font-mono text-[10px] font-normal">
                    {t(`${item.catalogMatchedLines}/${item.totalBomLines} LCSC`, `立创核验 ${item.catalogMatchedLines}/${item.totalBomLines}`)}
                  </Badge>
                  {item.licenseSpdx && (
                    <Badge variant="outline" className="text-[10px] font-normal">
                      {item.licenseSpdx}
                    </Badge>
                  )}
                  {item.sourceType === 'curated' && item.originalAuthorName && (
                    <Badge variant="outline" className="text-[10px] font-normal">
                      {t(`By ${item.originalAuthorName}`, `原作: ${item.originalAuthorName}`)}
                    </Badge>
                  )}
                </div>

                <div className="flex items-center justify-between border-t pt-2.5">
                  <div className="flex items-center gap-2">
                    <Avatar className="size-6 rounded-md">
                      {item.authorProfile.avatarUrl && (
                        <AvatarImage
                          src={resolveApiUrl(item.authorProfile.avatarUrl)}
                          alt={item.authorName}
                        />
                      )}
                      <AvatarFallback className="rounded-md text-[10px]">
                        {item.authorProfile.initials}
                      </AvatarFallback>
                    </Avatar>
                    <span className="truncate text-muted-foreground">{item.authorName}</span>
                  </div>
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-foreground">
                    {t('Inspect', '查看配料')}
                    <ArrowUpRight className="size-3.5" />
                  </span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Publish PCB Listing Dialog */}
      <Dialog open={publishOpen} onOpenChange={setPublishOpen}>
        <DialogContent translate="no" className="notranslate max-h-[90svh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t('Publish PCB', '发布 PCB')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreateListing(e)} className="space-y-4">
            {/* Source Type Switch */}
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant={sourceType === 'original' ? 'default' : 'outline'}
                onClick={() => setSourceType('original')}
              >
                {t('Original', '原创')}
              </Button>
              <Button
                type="button"
                variant={sourceType === 'curated' ? 'default' : 'outline'}
                onClick={() => {
                  setSourceType('curated')
                  setSourceBoardId('')
                }}
              >
                {t('Curated BOM', '整理他人配料')}
              </Button>
            </div>

            {sourceType === 'original' ? (
              <div className="grid gap-3 rounded-lg border bg-muted/20 p-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>{t('Import from My Boards (Optional)', '从我的板子导入（可选）')}</Label>
                  <select
                    className="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm"
                    value={sourceBoardId}
                    onChange={(e) => handleSelectSourceBoard(e.target.value)}
                  >
                    <option value="">{t('— Manual BOM —', '— 手动填写 —')}</option>
                    {myBoards.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.revision} · {b.totalLines} lines)
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label>{t('License', '开源协议')}</Label>
                  <select
                    className="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm"
                    value={licenseSpdx}
                    onChange={(e) => setLicenseSpdx(e.target.value)}
                  >
                    {HARDWARE_LICENSES.map((lic) => (
                      <option key={lic.value} value={lic.value}>
                        {lic.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2 flex items-center gap-3">
                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      void handleCoverUpload(e.target.files?.[0] ?? null)
                      e.target.value = ''
                    }}
                  />
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={uploadingCover}
                    onClick={() => coverInputRef.current?.click()}
                  >
                    <ImagePlus className="size-3.5" />
                    {uploadingCover
                      ? t('Uploading…', '上传中…')
                      : t('Upload Cover', '上传封面')}
                  </Button>
                  {coverPreviewUrl && (
                    <img
                      src={coverPreviewUrl}
                      alt="Cover preview"
                      className="h-10 w-16 rounded border object-cover"
                    />
                  )}
                </div>
              </div>
            ) : (
              <div className="grid gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>{t('Original Author *', '原作者 *')}</Label>
                  <Input
                    required
                    value={originalAuthorName}
                    onChange={(e) => setOriginalAuthorName(e.target.value)}
                    placeholder={t('Creator name', '原作者昵称')}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>{t('Source URL (https://) *', '原出处链接（https://）*')}</Label>
                  <Input
                    required
                    className="font-mono text-xs"
                    value={originalSourceUrl}
                    onChange={(e) => setOriginalSourceUrl(e.target.value)}
                    placeholder="https://oshwhub.com/... or https://www.bilibili.com/..."
                  />
                </div>
                <div className="sm:col-span-2 space-y-1.5">
                  <Label>{t('License Note', '协议说明')}</Label>
                  <Input
                    value={originalLicenseNote}
                    onChange={(e) => setOriginalLicenseNote(e.target.value)}
                    placeholder="CC BY-NC-SA 4.0"
                  />
                </div>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-[1fr_110px]">
              <div className="space-y-1.5">
                <Label>{t('Card Title *', '标题 *')}</Label>
                <Input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t('e.g. ESP32-S3 USB-PD Smart Soldering Controller', '例如：ESP32-S3 PD 便携焊台控制板')}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('Version', '版本')}</Label>
                <Input value={versionLabel} onChange={(e) => setVersionLabel(e.target.value)} />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>{t('Short Summary', '一句话简介')}</Label>
              <Input
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder={t('Key specs, MCU, power rail, or soldering tips', '核心芯片、尺寸、供电或复刻亮点')}
              />
            </div>

            {/* Structured BOM Editor */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Label>{t('BOM Recipe Lines *', '配料表（BOM 清单）*')}</Label>
                  <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                    {t(`${draftBom.filter((r) => r.partName.trim() || r.lcscCode.trim()).length} lines`, `${draftBom.filter((r) => r.partName.trim() || r.lcscCode.trim()).length} 行`)}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    ref={bomFileInputRef}
                    type="file"
                    accept=".csv,.tsv,.txt,.xls,.xlsx"
                    className="hidden"
                    onChange={(e) => {
                      void handleBomFileUpload(e.target.files?.[0] ?? null)
                      e.target.value = ''
                    }}
                  />
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={importingBom}
                    onClick={() => bomFileInputRef.current?.click()}
                  >
                    <Upload className="size-3.5" />
                    {importingBom
                      ? t('Parsing…', '解析中…')
                      : t('Import BOM (CSV/Excel)', '导入 BOM (CSV/Excel)')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    title={t('Download CSV BOM template', '下载 BOM 模板 CSV')}
                    onClick={handleDownloadBomTemplate}
                  >
                    <Download className="size-3.5" />
                    {t('Template', '模板')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      setDraftBom((prev) => [
                        ...prev,
                        { lcscCode: '', partName: '', specFootprint: '', qtyPerBoard: 1, designators: '', remark: '' },
                      ])
                    }
                  >
                    <Plus className="size-3.5" />
                    {t('Add Part', '添加元件')}
                  </Button>
                </div>
              </div>
              {bomImportNote && (
                <div className="rounded-md border border-emerald-500/35 bg-emerald-50/70 px-2.5 py-1.5 text-xs text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                  {bomImportNote}
                </div>
              )}
              <div className="max-h-56 space-y-2 overflow-y-auto rounded-md border p-2">
                {draftBom.map((row, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-[100px_1fr_95px_64px_95px_auto] items-center gap-1.5"
                  >
                    <Input
                      className="h-8 font-mono text-xs"
                      placeholder="C25804"
                      value={row.lcscCode}
                      onChange={(e) =>
                        setDraftBom((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, lcscCode: e.target.value } : x))
                        )
                      }
                    />
                    <Input
                      className="h-8 text-xs"
                      placeholder={t('Part / Value *', '元件名 / 规格 *')}
                      value={row.partName}
                      onChange={(e) =>
                        setDraftBom((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, partName: e.target.value } : x))
                        )
                      }
                    />
                    <Input
                      className="h-8 text-xs"
                      placeholder="0603"
                      value={row.specFootprint}
                      onChange={(e) =>
                        setDraftBom((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, specFootprint: e.target.value } : x))
                        )
                      }
                    />
                    <Input
                      className="h-8 text-xs"
                      type="number"
                      min={1}
                      value={row.qtyPerBoard}
                      onChange={(e) =>
                        setDraftBom((prev) =>
                          prev.map((x, i) =>
                            i === idx ? { ...x, qtyPerBoard: Math.max(1, Number(e.target.value) || 1) } : x
                          )
                        )
                      }
                    />
                    <Input
                      className="h-8 text-xs"
                      placeholder="R1,R2"
                      value={row.designators}
                      onChange={(e) =>
                        setDraftBom((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, designators: e.target.value } : x))
                        )
                      }
                    />
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={t('Remove BOM row', '删除此行')}
                      title={t('Remove row', '删除此行')}
                      onClick={() =>
                        setDraftBom((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev))
                      }
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t(
                  'Standard LCSC codes are auto-verified against the 486k catalog; non-standard parts remain visible for reference.',
                  '立创编号将自动核验 48.6 万元件库；非标件（外壳/排线等）可留空编号照常展示，转料场时会自动提示自采。'
                )}
              </p>
            </div>

            {/* External Links */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>{t('External Links (Bilibili / Douyin / GitHub / OSHWHub)', '通用信息栏外链（B站 / 抖音 / GitHub / 立创开源）')}</Label>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setDraftLinks((prev) => [...prev, { label: '', url: '' }])}
                >
                  <Plus className="size-3.5" />
                  {t('Add Link', '添加链接')}
                </Button>
              </div>
              {draftLinks.map((lk, idx) => (
                <div key={idx} className="grid grid-cols-[140px_1fr_auto] gap-2">
                  <Input
                    className="h-8 text-xs"
                    placeholder={t('Label (e.g. Demo Video)', '标签（如：演示视频）')}
                    value={lk.label}
                    onChange={(e) =>
                      setDraftLinks((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x))
                      )
                    }
                  />
                  <Input
                    className="h-8 font-mono text-xs"
                    placeholder="https://..."
                    value={lk.url}
                    onChange={(e) =>
                      setDraftLinks((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, url: e.target.value } : x))
                      )
                    }
                  />
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t('Remove external link', '移除外链')}
                    title={t('Remove link', '移除外链')}
                    onClick={() => setDraftLinks((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
            </div>

            <div className="space-y-1.5">
              <Label>{t('Build Notes & Details (Markdown)', '复刻说明与通用信息栏（Markdown）')}</Label>
              <textarea
                className="flex min-h-24 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                value={generalInfoMd}
                onChange={(e) => setGeneralInfoMd(e.target.value)}
                placeholder={t('Soldering tips, firmware repo notes, calibration steps…', '焊接注意事项、固件烧录说明、调试步骤等（禁止原始 HTML）')}
              />
            </div>

            {publishOpen && (
              <SecurityShieldWidget
                scene="publish"
                refreshKey={publishShieldKey}
                onVerified={setPublishVerifyToken}
                onReset={() => setPublishVerifyToken('')}
              />
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPublishOpen(false)}>
                {t('Cancel', '取消')}
              </Button>
              <Button type="submit" disabled={publishing || !publishVerifyToken}>
                {publishing ? t('Publishing…', '发布中…') : t('Publish', '发布')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* PCB Detail Dialog */}
      <Dialog open={Boolean(detail) || detailLoading} onOpenChange={(v) => !v && setDetail(null)}>
        <DialogContent translate="no" className="notranslate max-h-[90svh] overflow-y-auto sm:max-w-3xl">
          {detailLoading || !detail ? (
            <div className="py-10 text-center text-sm text-muted-foreground">
              {t('Loading PCB card…', '正在加载卡片详情…')}
            </div>
          ) : (
            <div className="space-y-5">
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={detail.sourceType === 'original' ? 'default' : 'secondary'}>
                    {detail.sourceType === 'original'
                      ? t('Original Hardware', '原创开源硬件')
                      : t('Curated BOM', '社区整理配料')}
                  </Badge>
                  <Badge variant="outline" className="font-mono text-xs">
                    {detail.versionLabel}
                  </Badge>
                  {detail.licenseSpdx && <Badge variant="outline">{detail.licenseSpdx}</Badge>}
                </div>
                <DialogTitle className="text-xl">{detail.title}</DialogTitle>
                {detail.summary && <DialogDescription>{detail.summary}</DialogDescription>}
              </DialogHeader>

              {detail.coverImageUrl && (
                <div className="overflow-hidden rounded-lg border bg-muted">
                  <img
                    src={resolveApiUrl(detail.coverImageUrl)}
                    alt={detail.title}
                    loading="lazy"
                    decoding="async"
                    className="max-h-72 w-full object-contain"
                  />
                </div>
              )}

              {/* Attribution Banner for Curated */}
              {detail.sourceType === 'curated' && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
                  <div>
                    <span className="font-medium">
                      {t('Original Creator:', '原作者：')} {detail.originalAuthorName}
                    </span>
                    {detail.originalLicenseNote && (
                      <span className="ml-2 text-muted-foreground">
                        ({detail.originalLicenseNote})
                      </span>
                    )}
                  </div>
                  {detail.originalSourceUrl && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => handleExternalLinkClick('other', detail.originalSourceUrl)}
                    >
                      {t('Visit Original Source', '访问原工程出处')}
                      <ExternalLink className="size-3" />
                    </Button>
                  )}
                </div>
              )}

              {/* Author Strip + 1-Click Publish to Stash Market CTA */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 p-3">
                <div className="flex items-center gap-3">
                  <Avatar className="size-10 rounded-xl">
                    {detail.authorProfile.avatarUrl && (
                      <AvatarImage
                        src={resolveApiUrl(detail.authorProfile.avatarUrl)}
                        alt={detail.authorName}
                      />
                    )}
                    <AvatarFallback className="rounded-xl">
                      {detail.authorProfile.initials}
                    </AvatarFallback>
                  </Avatar>
                  <div>
                    <div className="text-sm font-medium">{detail.authorProfile.name}</div>
                    <div className="text-xs text-muted-foreground">
                      @{detail.authorProfile.username}
                      {detail.authorProfile.department ? ` · ${detail.authorProfile.department}` : ''}
                    </div>
                  </div>
                  {detail.authorId !== currentMember.id &&
                    detail.authorProfile.friendshipStatus === 'none' && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void handleQuickAddFriend(detail.authorId)}
                      >
                        <UserPlus className="size-3.5" />
                        {t('Add Friend', '加好友')}
                      </Button>
                    )}
                  {detail.authorProfile.friendshipStatus === 'accepted' && (
                    <Badge variant="secondary" className="text-[11px]">
                      {t('Friend', '互为好友')}
                    </Badge>
                  )}
                </div>

                <Button size="sm" onClick={openDemandModal}>
                  <Flame className="size-4" />
                  {t('Post to Market', '发到料场')}
                </Button>
              </div>

              {/* BOM Table */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-medium">
                    {t(`BOM Recipe (${detail.bomItems.length} lines)`, `配料明细（共 ${detail.bomItems.length} 项）`)}
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    {t(
                      `${detail.catalogMatchedLines} verified LCSC · ${detail.nonCatalogLines} non-catalog`,
                      `立创核验 ${detail.catalogMatchedLines} 项 · 非标自采 ${detail.nonCatalogLines} 项`
                    )}
                  </span>
                </div>
                <div className="max-h-72 overflow-y-auto rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('LCSC', '立创编号')}</TableHead>
                        <TableHead>{t('Part', '元件名称')}</TableHead>
                        <TableHead>{t('Footprint', '封装')}</TableHead>
                        <TableHead className="text-right">{t('Qty/Board', '单板用量')}</TableHead>
                        <TableHead>{t('Catalog', '目录核验')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {detail.bomItems.map((it) => (
                        <TableRow key={it.id}>
                          <TableCell className="font-mono text-xs">{it.lcscCode || '-'}</TableCell>
                          <TableCell className="text-xs">
                            <div className="font-medium">{it.partName}</div>
                            {it.designators && (
                              <div className="text-[10px] text-muted-foreground">{it.designators}</div>
                            )}
                          </TableCell>
                          <TableCell className="text-xs">{it.specFootprint}</TableCell>
                          <TableCell className="text-right font-mono text-xs">{it.qtyPerBoard}</TableCell>
                          <TableCell>
                            {it.catalogMatched ? (
                              <Badge variant="secondary" className="gap-1 text-[10px] text-emerald-700">
                                <CheckCircle2 className="size-3" />
                                {t('Verified', '标准件')}
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-[10px] text-amber-700">
                                {t('Self-source', '非标自采')}
                              </Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>

              {/* Links & Safe Markdown General Info */}
              {(detail.links.length > 0 || detail.generalInfoMd) && (
                <div className="space-y-3 rounded-lg border p-3.5">
                  <h3 className="text-sm font-medium">{t('Links & Notes', '链接与说明')}</h3>
                  {detail.links.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {detail.links.map((lk) => (
                        <Button
                          key={lk.id}
                          size="xs"
                          variant="outline"
                          onClick={() => handleExternalLinkClick(lk.platform, lk.url)}
                        >
                          <Badge variant="secondary" className="mr-1 px-1 text-[10px]">
                            {PLATFORM_BADGES[lk.platform] ?? lk.platform}
                          </Badge>
                          {lk.label}
                          <ExternalLink className="ml-1 size-3" />
                        </Button>
                      ))}
                    </div>
                  )}
                  {detail.generalInfoMd && (
                    <div className="prose prose-sm dark:prose-invert max-w-none text-xs">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{detail.generalInfoMd}</ReactMarkdown>
                    </div>
                  )}
                </div>
              )}

              {/* Footer Actions: Delete (author/admin) & Notice-and-Takedown Report */}
              <div className="flex items-center justify-between border-t pt-3">
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => setReportOpen(true)}
                >
                  <Flag className="size-3.5" />
                  {t('Report Infringement / Abuse', '侵权 / 违规申诉')}
                </Button>
                <div className="flex items-center gap-2">
                  {(detail.authorId === currentMember.id || currentMember.isAdmin) && (
                    <Button
                      size="xs"
                      variant="destructive"
                      onClick={() => void handleDeleteListing(detail.id)}
                    >
                      <Trash2 className="size-3.5" />
                      {t('Delete Card', '删除卡片')}
                    </Button>
                  )}
                  <Button size="xs" variant="outline" onClick={() => setDetail(null)}>
                    {t('Close', '关闭')}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* 1-Click Publish Recipe / Shortage to Stash Market Dialog */}
      <Dialog open={demandOpen} onOpenChange={setDemandOpen}>
        <DialogContent translate="no" className="notranslate max-h-[88svh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Flame className="size-4" />
              {t('Publish Recipe to Stash Market', '一键发布料单到料场')}
            </DialogTitle>
            <DialogDescription>
              {detail?.title}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t('Prototype Sets', '打样套数')}</Label>
                <Input
                  type="number"
                  min={1}
                  max={500}
                  value={boardSets}
                  onChange={(e) => {
                    const v = Math.max(1, Math.min(500, Number(e.target.value) || 1))
                    setBoardSets(v)
                    if (detail) void refreshDemandPreview(detail.id, v, demandMode)
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('Calculation Mode', '发单模式')}</Label>
                <div className="grid grid-cols-2 gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant={demandMode === 'deduct_stock' ? 'default' : 'outline'}
                    onClick={() => {
                      setDemandMode('deduct_stock')
                      if (detail) void refreshDemandPreview(detail.id, boardSets, 'deduct_stock')
                    }}
                  >
                    {t('Deduct My Stash', '扣本人现货')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={demandMode === 'full' ? 'default' : 'outline'}
                    onClick={() => {
                      setDemandMode('full')
                      if (detail) void refreshDemandPreview(detail.id, boardSets, 'full')
                    }}
                  >
                    {t('Full BOM', '全量发料单')}
                  </Button>
                </div>
              </div>
            </div>

            {previewLoading || !demandPreview ? (
              <p className="text-xs text-muted-foreground">{t('Calculating against your stash…', '正在核对本人库存齐套…')}</p>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-md border p-2.5">
                    <div className="text-muted-foreground">{t('Push to Market', '推入料场')}</div>
                    <div className="text-lg font-semibold">{demandPreview.summary.readyCount}</div>
                  </div>
                  <div className="rounded-md border p-2.5">
                    <div className="text-muted-foreground">{t('Covered by Stash', '本人现货满足')}</div>
                    <div className="text-lg font-semibold text-emerald-600">
                      {demandPreview.summary.coveredCount}
                    </div>
                  </div>
                  <div className="rounded-md border p-2.5">
                    <div className="text-muted-foreground">{t('Self-Source', '非标跳过')}</div>
                    <div className="text-lg font-semibold text-amber-600">
                      {demandPreview.summary.nonCatalogCount}
                    </div>
                  </div>
                </div>

                {demandPreview.readyToPublish.length > 0 && (
                  <div className="max-h-48 overflow-y-auto rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>LCSC</TableHead>
                          <TableHead>{t('Part', '元件')}</TableHead>
                          <TableHead className="text-right">{t('Need', '需求')}</TableHead>
                          <TableHead className="text-right">{t('In Stash', '本人现货')}</TableHead>
                          <TableHead className="text-right">{t('Shortage', '发单数量')}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {demandPreview.readyToPublish.map((r) => (
                          <TableRow key={r.lcscCode}>
                            <TableCell className="font-mono text-xs">{r.lcscCode}</TableCell>
                            <TableCell className="text-xs">{r.partName}</TableCell>
                            <TableCell className="text-right font-mono">{r.requiredQty}</TableCell>
                            <TableCell className="text-right font-mono">{r.myAvailableQty ?? 0}</TableCell>
                            <TableCell className="text-right font-mono font-semibold">
                              {r.shortageQty}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}

                {demandPreview.nonCatalogItems.length > 0 && (
                  <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2.5 text-amber-800 dark:text-amber-300">
                    <div className="flex items-center gap-1.5 font-medium">
                      <AlertTriangle className="size-3.5" />
                      {t(
                        `${demandPreview.nonCatalogItems.length} non-catalog item(s) require self-sourcing and will not be pushed to Stash Market:`,
                        `以下 ${demandPreview.nonCatalogItems.length} 项非立创标准件需自行采购，不会推入料场：`
                      )}
                    </div>
                    <div className="mt-1 text-[11px]">
                      {demandPreview.nonCatalogItems.map((x) => `${x.partName} (×${x.requiredQty})`).join(' · ')}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDemandOpen(false)}>
              {t('Cancel', '取消')}
            </Button>
            <Button
              disabled={
                pushingDemand ||
                !demandPreview ||
                demandPreview.readyToPublish.length === 0
              }
              onClick={() => void handlePushDemandToMarket()}
            >
              <Flame className="size-4" />
              {pushingDemand
                ? t('Dispatching…', '发布中…')
                : t('Confirm & Push to Market', '确认发布至料场')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Outbound External Link Confirmation Dialog */}
      <Dialog open={Boolean(outboundUrl)} onOpenChange={(v) => !v && setOutboundUrl(null)}>
        <DialogContent translate="no" className="notranslate sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="size-4 text-amber-600" />
              {t('Leaving CookStash', '即将离开本站')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'You are opening an external link submitted by a user. Verify the target domain before continuing:',
                '你即将访问用户提交的第三方外链，请确认目标域名安全后再继续：'
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="break-all rounded-md border bg-muted/40 p-2.5 font-mono text-xs">
            {outboundUrl}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOutboundUrl(null)}>
              {t('Cancel', '取消')}
            </Button>
            <Button
              onClick={() => {
                if (outboundUrl) window.open(outboundUrl, '_blank', 'noopener,noreferrer')
                setOutboundUrl(null)
              }}
            >
              {t('Continue to External Site', '继续访问')}
              <ExternalLink className="size-3.5" />
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Notice-and-Takedown Report Dialog */}
      <Dialog open={reportOpen} onOpenChange={setReportOpen}>
        <DialogContent translate="no" className="notranslate sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('Infringement / Abuse Report', '侵权 / 违规申诉（通知—删除）')}</DialogTitle>
            <DialogDescription>
              {t(
                'Submit verifiable identity and preliminary evidence. Node admins will review and take down infringing content.',
                '请提供真实联系身份与初步侵权/违规证据，站长核实后将依规执行下架并转送上传者。'
              )}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleSubmitReport(e)} className="space-y-3">
            <div className="space-y-1.5">
              <Label>{t('Your Name & Contact *', '申诉人身份与联系方式 *')}</Label>
              <Input
                required
                value={reporterIdentity}
                onChange={(e) => setReporterIdentity(e.target.value)}
                placeholder={t('Name + email or handle', '姓名 / 权利人名称 + 邮箱')}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t('Evidence & Original Link *', '侵权/违规说明与证据链接 *')}</Label>
              <textarea
                required
                minLength={8}
                className="flex min-h-24 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                value={reportEvidence}
                onChange={(e) => setReportEvidence(e.target.value)}
                placeholder={t('Describe the original work URL or policy violation…', '请写明原作品出处链接、权属证明或违规事实…')}
              />
            </div>
            {reportOpen && (
              <SecurityShieldWidget
                scene="report"
                refreshKey={reportShieldKey}
                onVerified={setReportVerifyToken}
                onReset={() => setReportVerifyToken('')}
              />
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setReportOpen(false)}>
                {t('Cancel', '取消')}
              </Button>
              <Button type="submit" variant="destructive" disabled={reporting || !reportVerifyToken}>
                {reporting ? t('Submitting…', '提交中…') : t('Submit Report', '提交申诉')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
