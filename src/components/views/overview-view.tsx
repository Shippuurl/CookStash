import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Circle,
  CircuitBoard,
  Copy,
  Cpu,
  Flame,
  KeyRound,
  Layers,
  Package,
  Plug,
  RefreshCw,
  ShoppingCart,
  Sparkles,
  X,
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
import { EnhancedDataTable, type EnhancedColumnDef } from '@/components/ui/enhanced-data-table'
import { CookStashMotionCanvas, type MotionSceneKind } from '@/components/webgl/motion-scenes'
import { copyText } from '@/lib/copy-text'
import { useI18n } from '@/lib/i18n'
import { AI_WORKFLOW_PROMPTS, type McpBridgeStatus } from '@/lib/mcp'
import { toast } from '@/lib/toast'
import type {
  BoardDesignItem,
  BomInventoryItem,
  BomUploadBatch,
  FootprintItem,
  NavSection,
  StudioMember,
} from '@/types/studio'

interface OverviewViewProps {
  currentMember: StudioMember
  backendOnline: boolean
  bomItems: BomInventoryItem[]
  uploadBatches: BomUploadBatch[]
  footprints: FootprintItem[]
  boards: BoardDesignItem[]
  pendingProcurementCount: number
  lastQuoteSyncAt?: string
  mcpStatus: McpBridgeStatus | null
  onCopyMcpPrompt: () => Promise<boolean>
  onOpenLowStock: () => void
  onNavigate: (section: NavSection) => void
  onSyncJlc: () => void
  isSyncing: boolean
}

const MCP_CATEGORY_ICONS: Record<string, typeof Package> = {
  inventory: Package,
  boards: CircuitBoard,
  procurement: ShoppingCart,
  market: Flame,
  plaza: Layers,
  workspace: KeyRound,
}

const MOTION_STAGES: {
  scene: MotionSceneKind
  titleKey: string
  captionKey: string
  target: NavSection
}[] = [
  {
    scene: 'sort',
    titleKey: 'motion.sortTitle',
    captionKey: 'motion.sortCaption',
    target: 'boards',
  },
  {
    scene: 'dispatch',
    titleKey: 'motion.dispatchTitle',
    captionKey: 'motion.dispatchCaption',
    target: 'market',
  },
  {
    scene: 'cook',
    titleKey: 'motion.cookTitle',
    captionKey: 'motion.cookCaption',
    target: 'vault',
  },
]

const ONBOARDING_DISMISS_KEY = 'cookstash_onboarding_dismissed'

export function OverviewView({
  currentMember,
  backendOnline,
  bomItems,
  uploadBatches,
  footprints,
  boards,
  pendingProcurementCount,
  lastQuoteSyncAt,
  mcpStatus,
  onCopyMcpPrompt,
  onOpenLowStock,
  onNavigate,
  onSyncJlc,
  isSyncing,
}: OverviewViewProps) {
  const { tr, t, lang } = useI18n()
  const [promptCopied, setPromptCopied] = useState(false)
  const [copiedStarterId, setCopiedStarterId] = useState('')
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(ONBOARDING_DISMISS_KEY) === '1'
    } catch {
      return false
    }
  })

  const myItemsCount = bomItems.filter((i) => i.ownerId === currentMember.id).length

  const uploadBatchColumns = useMemo<EnhancedColumnDef<BomUploadBatch>[]>(
    () => [
      {
        id: 'ownerName',
        size: 110,
        minSize: 80,
        maxSize: 200,
        meta: {
          label: t('Owner', '上传人'),
          cellClassName: 'font-medium',
        },
        header: () => <span className="truncate">{t('Owner', '上传人')}</span>,
        cell: ({ row }) => (
          <span className="block truncate" title={row.original.ownerName}>
            {row.original.ownerName}
          </span>
        ),
      },
      {
        id: 'fileName',
        size: 200,
        minSize: 120,
        maxSize: 380,
        enableHiding: false,
        meta: {
          label: t('File', '文件名'),
          cellClassName: 'font-mono text-xs',
        },
        header: () => <span className="truncate">{t('File', '文件名')}</span>,
        cell: ({ row }) => (
          <span className="block truncate" title={row.original.fileName}>
            {row.original.fileName}
          </span>
        ),
      },
      {
        id: 'boardName',
        size: 150,
        minSize: 100,
        maxSize: 300,
        meta: {
          label: t('Board', '关联板卡'),
        },
        header: () => <span className="truncate">{t('Board', '关联板卡')}</span>,
        cell: ({ row }) => (
          <span className="block truncate" title={row.original.boardName}>
            {row.original.boardName}
          </span>
        ),
      },
      {
        id: 'matchedCount',
        size: 98,
        minSize: 78,
        maxSize: 160,
        meta: {
          label: t('Matched', '匹配料号'),
          align: 'right',
          cellClassName: 'tabular-nums',
        },
        header: () => <span className="truncate">{t('Matched', '匹配料号')}</span>,
        cell: ({ row }) => (
          <span>
            {row.original.matchedCount}/{row.original.itemCount}
          </span>
        ),
      },
      {
        id: 'status',
        size: 98,
        minSize: 78,
        maxSize: 160,
        meta: {
          label: t('Status', '状态'),
        },
        header: () => <span className="truncate">{t('Status', '状态')}</span>,
        cell: ({ row }) => (
          <Badge variant={row.original.status === '已入库' ? 'secondary' : 'outline'}>
            {row.original.status === '已入库' ? t('Stocked', '已入库') : t('Review', '待校对')}
          </Badge>
        ),
      },
    ],
    [t]
  )
  const lowOrOosItems = bomItems.filter(
    (i) => i.quantity < i.safeMin || (i.jlc.jlcStock === 0 && i.jlc.syncStatus !== 'pending')
  )
  const lowOrOosCount = lowOrOosItems.length
  const totalBuilds = boards.reduce((sum, b) => sum + (b.builtCount ?? 0), 0)
  const healthPct =
    bomItems.length > 0
      ? Math.max(0, Math.min(100, Math.round(((bomItems.length - lowOrOosCount) / bomItems.length) * 100)))
      : 100

  // ISO 9241-210 progressive onboarding checklist
  const onboardingSteps = [
    {
      id: 'bom',
      done: bomItems.length > 0,
      label: t('Import or add your first parts', '导入立创订单或手动录入首批元器件'),
      actionLabel: t('Go to Inventory', '去录库存'),
      onClick: () => onNavigate('bom'),
    },
    {
      id: 'board',
      done: boards.length > 0,
      label: t('Create a board & attach BOM', '创建第一块板卡并关联 BOM 清单'),
      actionLabel: t('My Boards', '建板卡'),
      onClick: () => onNavigate('boards'),
    },
    {
      id: 'shortage',
      done: pendingProcurementCount > 0 || totalBuilds > 0,
      label: t('Check kit readiness & export shortages', '核算齐套率并导出缺料或记录出板'),
      actionLabel: t('Check Kits', '去炒料'),
      onClick: () => onNavigate('boards'),
    },
    {
      id: 'mcp',
      done: Boolean(mcpStatus?.connected),
      label: t('Bridge your AI assistant via MCP', '复制提示词将 CookStash 桥接到你的 AI'),
      actionLabel: t('Open MCP', '去桥接'),
      onClick: () => onNavigate('mcp'),
    },
  ]
  const completedSteps = onboardingSteps.filter((s) => s.done).length
  const showOnboarding = !onboardingDismissed && completedSteps < onboardingSteps.length

  const mcpCategories = mcpStatus?.categories ?? [
    { id: 'inventory', titleEn: 'Inventory & LCSC', titleZh: '库存与立创目录', descEn: 'Search stash, adjust stock & quotes', descZh: '查库存、盘点报损、查立创目录与行情' },
    { id: 'boards', titleEn: 'Boards & Cooking', titleZh: '炒料与板卡齐套', descEn: 'Write BOMs, plan kits & deduct builds', descZh: '写板卡 BOM、多板算缺料、出板扣料' },
    { id: 'procurement', titleEn: 'Procurement Loop', titleZh: '采购单闭环', descEn: 'Export shortages & receive into stock', descZh: '缺料导采购单、确认收货自动入库' },
    { id: 'market', titleEn: 'Market & Peers', titleZh: '料场与共享节点', descEn: 'Post shortages & browse peer nodes', descZh: '发缺料到料场、聚合浏览共享料场' },
    { id: 'plaza', titleEn: 'PCB Plaza', titleZh: 'PCB 广场与封装库', descEn: 'Compare community recipes vs. stash', descZh: '对比广场配方算缺料、查封装库' },
    { id: 'workspace', titleEn: 'Invites & Backup', titleZh: '邀请码与备份', descEn: 'Manage invites & JSON snapshots', descZh: '管理限次/注销邀请码与资产快照' },
  ]

  async function handleCopyPromptClick() {
    const ok = await onCopyMcpPrompt()
    if (ok) {
      setPromptCopied(true)
      toast.success(t('AI MCP setup prompt copied.', '已复制 AI 接入提示词，直接粘贴给你的 AI 即可。'))
      window.setTimeout(() => setPromptCopied(false), 2200)
    }
  }

  function handleDismissOnboarding() {
    setOnboardingDismissed(true)
    try {
      localStorage.setItem(ONBOARDING_DISMISS_KEY, '1')
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            {t(`Hi, ${currentMember.name}`, `你好，${currentMember.name}`)}
          </h1>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {!backendOnline && (
              <span className="font-medium text-destructive">
                {t('Backend offline', '后端离线')}
              </span>
            )}
            {lastQuoteSyncAt && (
              <span>
                {t(`Quotes synced: ${lastQuoteSyncAt}`, `行情最近同步：${lastQuoteSyncAt}`)}
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onSyncJlc} disabled={isSyncing}>
            <RefreshCw className={isSyncing ? 'animate-spin' : ''} />
            {isSyncing
              ? t('Syncing LCSC…', '正在同步 JLC…')
              : t('Sync LCSC Quotes', '同步 JLC 行情')}
          </Button>
          <Button size="sm" onClick={() => onNavigate('bom')}>
            {t('Upload BOM', '上传我的 BOM')}
            <ArrowUpRight />
          </Button>
        </div>
      </div>

      {/* ISO 9241-210 First-Run Progressive Onboarding Strip */}
      {showOnboarding && (
        <Card className="border-dashed bg-muted/20">
          <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
            <div className="flex items-center gap-2">
              <Sparkles className="size-4 text-muted-foreground" />
              <CardTitle className="text-sm">
                {t(
                  `Quick Start Guide (${completedSteps}/${onboardingSteps.length})`,
                  `新手首航清单（已完成 ${completedSteps}/${onboardingSteps.length}）`
                )}
              </CardTitle>
            </div>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={t('Dismiss guide', '关闭引导清单')}
              onClick={handleDismissOnboarding}
            >
              <X className="size-3.5" />
            </Button>
          </CardHeader>
          <CardContent className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {onboardingSteps.map((step, i) => (
              <button
                key={step.id}
                type="button"
                onClick={step.onClick}
                className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                  step.done
                    ? 'border-emerald-500/30 bg-emerald-50/40 text-muted-foreground dark:bg-emerald-950/20'
                    : 'bg-background hover:border-foreground/30'
                }`}
              >
                {step.done ? (
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                )}
                <div className="min-w-0 flex-1">
                  <div className={`font-medium ${step.done ? 'line-through' : ''}`}>
                    {i + 1}. {step.label}
                  </div>
                  {!step.done && (
                    <span className="mt-0.5 inline-flex items-center gap-0.5 text-[11px] text-primary">
                      {step.actionLabel}
                      <ArrowUpRight className="size-3" />
                    </span>
                  )}
                </div>
              </button>
            ))}
          </CardContent>
        </Card>
      )}

      {/* 4 ISA-101 L1 Drill-down KPI cards with Moving Analog Indicators */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => onNavigate('bom')}
          className="group text-left"
        >
          <Card className="h-full transition-colors group-hover:border-foreground/30">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">{t('Parts in Stash', '库存料号条目')}</CardTitle>
              <Package className="size-4 text-muted-foreground" />
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex items-baseline justify-between">
                <span className="text-2xl font-bold tabular-nums">{bomItems.length}</span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {t(`${healthPct}% healthy`, `健康率 ${healthPct}%`)}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <div
                  className={`h-full rounded-full transition-all ${
                    healthPct >= 85 ? 'bg-foreground/70' : healthPct >= 60 ? 'bg-amber-500' : 'bg-destructive'
                  }`}
                  style={{ width: `${healthPct}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {t(`${myItemsCount} owned by ${currentMember.name}`, `${currentMember.name} 名下 ${myItemsCount} 项`)}
              </p>
            </CardContent>
          </Card>
        </button>

        <button
          type="button"
          onClick={onOpenLowStock}
          className="group text-left"
        >
          <Card
            className={`h-full transition-colors group-hover:border-foreground/30 ${
              lowOrOosCount > 0 ? 'border-amber-500/45 bg-amber-50/30 dark:bg-amber-950/15' : ''
            }`}
          >
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">{t('Low Stock / Alerts', '缺货 / 预警料号')}</CardTitle>
              <AlertTriangle
                className={`size-4 ${lowOrOosCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}`}
              />
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex items-baseline justify-between">
                <span
                  className={`text-2xl font-bold tabular-nums ${
                    lowOrOosCount > 0 ? 'text-amber-700 dark:text-amber-300' : ''
                  }`}
                >
                  {lowOrOosCount}
                </span>
                <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground group-hover:text-foreground">
                  {t('Inspect', '点此排查')}
                  <ArrowUpRight className="size-3" />
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {t('Below safe min or zero market stock', '低于安全库存或市场零库存')}
              </p>
            </CardContent>
          </Card>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('footprints')}
          className="group text-left"
        >
          <Card className="h-full transition-colors group-hover:border-foreground/30">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">{t('Footprints', '标准封装库')}</CardTitle>
              <Cpu className="size-4 text-muted-foreground" />
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex items-baseline justify-between">
                <span className="text-2xl font-bold tabular-nums">{footprints.length}</span>
                <ArrowUpRight className="size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  `${footprints.filter((f) => f.has3dModel).length} with 3D models`,
                  `含 3D 模型 ${footprints.filter((f) => f.has3dModel).length} 个`
                )}
              </p>
            </CardContent>
          </Card>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('boards')}
          className="group text-left"
        >
          <Card className="h-full transition-colors group-hover:border-foreground/30">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">{t('Boards', '历史设计板子')}</CardTitle>
              <CircuitBoard className="size-4 text-muted-foreground" />
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex items-baseline justify-between">
                <span className="text-2xl font-bold tabular-nums">{boards.length}</span>
                <ArrowUpRight className="size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
              </div>
              <p className="text-xs text-muted-foreground">
                {t(`${totalBuilds} total builds`, `累计出板 ${totalBuilds} 套`)}
              </p>
            </CardContent>
          </Card>
        </button>
      </div>

      {/* Interactive workflow motion cards */}
      <div className="grid gap-4 md:grid-cols-3">
        {MOTION_STAGES.map((stage) => (
          <button
            key={stage.scene}
            type="button"
            onClick={() => onNavigate(stage.target)}
            className="group overflow-hidden rounded-xl border bg-card text-left transition-colors hover:border-foreground/30"
          >
            <div className="relative h-44 w-full overflow-hidden">
              <CookStashMotionCanvas scene={stage.scene} />
            </div>
            <div className="flex items-center justify-between gap-2 px-4 py-3">
              <div className="min-w-0">
                <div className="text-sm font-medium tracking-tight">{tr(stage.titleKey)}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {tr(stage.captionKey)}
                </div>
              </div>
              <ArrowUpRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground" />
            </div>
          </button>
        ))}
      </div>

      {/* Prominent MCP AI Bridge Card */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Plug className="size-4 text-foreground" />
              <CardTitle className="text-base">
                {t('MCP · Connect Your AI', 'MCP · 桥接你的 AI')}
              </CardTitle>
              <Badge
                variant={mcpStatus?.connected ? 'default' : 'outline'}
                className={
                  mcpStatus?.connected
                    ? 'bg-emerald-600 text-white hover:bg-emerald-600'
                    : ''
                }
              >
                {mcpStatus?.connected
                  ? t(
                      `Bridged · ${mcpStatus.activeClients[0]?.clientName || 'AI'}`,
                      `已桥接 · ${mcpStatus.activeClients[0]?.clientName || 'AI'}`
                    )
                  : t('Not bridged', '未桥接 AI')}
              </Badge>
              <Badge variant="secondary" className="font-mono text-[11px]">
                {t(`${mcpStatus?.toolCount ?? 28} tools`, `${mcpStatus?.toolCount ?? 28} 项能力`)}
              </Badge>
              {mcpStatus?.hasApiKey && (
                <Badge variant="outline" className="text-[11px]">
                  {mcpStatus.apiKeyScope === 'read_only'
                    ? t('Read-Only Key', '只读安全密钥')
                    : t('Read+Write Key', '读写协作密钥')}
                </Badge>
              )}
            </div>
            <CardDescription>
              {mcpStatus?.connected
                ? t(
                    `Active via ${mcpStatus.activeClients.length} client(s) · ${mcpStatus.totalCalls} tool calls recorded.`,
                    `已接入 ${mcpStatus.activeClients.length} 个 AI 客户端，累计调用 ${mcpStatus.totalCalls} 次。点左下角料仔听听 PCB 梗，或直接复制下方实战指令发给 AI。`
                  )
                : t(
                    'Copy one prompt into Claude Code, Cursor, Antigravity, or Cline to give your AI full CookStash control.',
                    '一键复制提示词发给 Claude Code / Cursor / Antigravity / Cline，立刻让 AI 帮你管库存、炒料算齐套、逛料场。'
                  )}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => void handleCopyPromptClick()}>
              {promptCopied ? <Check className="size-4" /> : <Copy className="size-4" />}
              {promptCopied
                ? t('Prompt Copied', '已复制 AI 提示词')
                : t('Copy AI Prompt', '复制 AI 提示词')}
            </Button>
            <Button size="sm" variant="outline" onClick={() => onNavigate('mcp')}>
              {t('MCP Console', '进入 MCP 控制台')}
              <ArrowUpRight className="size-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {mcpStatus?.connected && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-muted/25 px-3 py-2">
              <span className="mr-1 text-[11px] font-medium text-muted-foreground">
                {t('Try asking AI:', '复制实战指令发给 AI：')}
              </span>
              {AI_WORKFLOW_PROMPTS.map((item) => (
                <Button
                  key={item.id}
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    void copyText(lang === 'en' ? item.promptEn : item.promptZh)
                    setCopiedStarterId(item.id)
                    toast.success(
                      t(`Copied prompt: ${item.titleEn}`, `已复制指令「${item.titleZh}」`)
                    )
                    window.setTimeout(
                      () => setCopiedStarterId((prev) => (prev === item.id ? '' : prev)),
                      1800
                    )
                  }}
                >
                  {copiedStarterId === item.id ? (
                    <Check className="size-3 text-emerald-600" />
                  ) : (
                    <Copy className="size-3" />
                  )}
                  {lang === 'en' ? item.titleEn : item.titleZh}
                </Button>
              ))}
            </div>
          )}

          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {mcpCategories.map((cat) => {
              const Icon = MCP_CATEGORY_ICONS[cat.id] ?? Plug
              const toolCount =
                mcpStatus?.tools.filter((tl) => tl.category === cat.id).length ?? 0
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => onNavigate('mcp')}
                  className="group flex items-start gap-2.5 rounded-lg border bg-muted/20 p-3 text-left transition-colors hover:border-foreground/30 hover:bg-muted/40"
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold">
                        {lang === 'en' ? cat.titleEn : cat.titleZh}
                      </span>
                      {toolCount > 0 && (
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {toolCount}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                      {lang === 'en' ? cat.descEn : cat.descZh}
                    </p>
                  </div>
                </button>
              )
            })}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">{t('Recent BOM Imports', '最近 BOM 上传记录')}</CardTitle>
          </CardHeader>
          <CardContent>
            {uploadBatches.length === 0 ? (
              <div className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
                {t('No BOM files imported yet.', '暂无 BOM 上传记录，可前往库存页导入立创订单或补料表。')}
              </div>
            ) : (
              <EnhancedDataTable
                tableId="overview-batches"
                data={uploadBatches}
                columns={uploadBatchColumns}
                getRowId={(batch) => batch.id}
              />
            )}
          </CardContent>
        </Card>

        {/* ISA-101 / Sweller: Actionable Alerts & Pending Queue (replaces redundant Quick Actions) */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">{t('Needs Attention', '待处理异常与待办')}</CardTitle>
              <CardDescription className="text-xs">
                {t('Low stock & pending procurement', '优先处理缺货预警与待确认采购')}
              </CardDescription>
            </div>
            {lowOrOosCount > 0 && (
              <Button size="xs" variant="outline" onClick={onOpenLowStock}>
                {t('All', '全部')} ({lowOrOosCount})
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {pendingProcurementCount > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('procurement')}
                className="flex w-full items-center justify-between rounded-lg border border-amber-500/35 bg-amber-50/40 px-3 py-2 text-left transition-colors hover:bg-amber-50/80 dark:bg-amber-950/20"
              >
                <span className="flex items-center gap-2 font-medium">
                  <ShoppingCart className="size-3.5 text-amber-600 dark:text-amber-400" />
                  {t(
                    `${pendingProcurementCount} pending procurement items`,
                    `${pendingProcurementCount} 条待确认采购`
                  )}
                </span>
                <ArrowUpRight className="size-3.5 text-muted-foreground" />
              </button>
            )}

            {lowOrOosItems.slice(0, 5).map((item) => {
              const isOos = item.quantity === 0
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={onOpenLowStock}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors hover:border-foreground/30 hover:bg-muted/30"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono font-semibold">{item.lcscCode}</span>
                      <span className="truncate text-muted-foreground">{item.mpn}</span>
                    </div>
                  </div>
                  <Badge
                    variant={isOos ? 'destructive' : 'outline'}
                    className={`shrink-0 font-mono text-[10px] ${
                      !isOos ? 'border-amber-500/40 text-amber-700 dark:text-amber-300' : ''
                    }`}
                  >
                    {item.quantity}/{item.safeMin}
                  </Badge>
                </button>
              )
            })}

            {lowOrOosCount === 0 && pendingProcurementCount === 0 && (
              <div className="rounded-lg border border-dashed py-6 text-center text-muted-foreground">
                {t('All parts above safe min and no pending orders.', '当前无缺货预警或待办采购，状态健康。')}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
