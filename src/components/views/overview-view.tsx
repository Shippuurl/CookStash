import { useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CookStashMotionCanvas, type MotionSceneKind } from '@/components/webgl/motion-scenes'
import { useI18n } from '@/lib/i18n'
import type { McpBridgeStatus } from '@/lib/mcp'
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
  mcpStatus: McpBridgeStatus | null
  onCopyMcpPrompt: () => Promise<boolean>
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

export function OverviewView({
  currentMember,
  backendOnline,
  bomItems,
  uploadBatches,
  footprints,
  boards,
  mcpStatus,
  onCopyMcpPrompt,
  onNavigate,
  onSyncJlc,
  isSyncing,
}: OverviewViewProps) {
  const { tr, t, lang } = useI18n()
  const [promptCopied, setPromptCopied] = useState(false)
  const myItemsCount = bomItems.filter((i) => i.ownerId === currentMember.id).length
  const lowOrOosCount = bomItems.filter(
    (i) => i.quantity < i.safeMin || i.jlc.jlcStock === 0
  ).length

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
      window.setTimeout(() => setPromptCopied(false), 2200)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            {t(`Hi, ${currentMember.name}`, `你好，${currentMember.name}`)}
          </h1>
          {!backendOnline && (
            <p className="text-sm text-destructive">
              {t('Backend offline', '后端离线')}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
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

      {/* 4 KPI cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">{t('Parts in Stash', '库存料号条目')}</CardTitle>
            <Package className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{bomItems.length}</div>
            <p className="text-xs text-muted-foreground">
              {t(`${myItemsCount} owned by ${currentMember.name}`, `${currentMember.name} 名下 ${myItemsCount} 项`)}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">{t('Low Stock / Alerts', '缺货 / 预警料号')}</CardTitle>
            <AlertTriangle className="size-4 text-amber-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{lowOrOosCount}</div>
            <p className="text-xs text-muted-foreground">
              {t('Below safe min or zero market stock', '低于安全库存或市场零库存')}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">{t('Footprints', '标准封装库')}</CardTitle>
            <Cpu className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{footprints.length}</div>
            <p className="text-xs text-muted-foreground">
              {t(
                `${footprints.filter((f) => f.has3dModel).length} with 3D models`,
                `含 3D 模型 ${footprints.filter((f) => f.has3dModel).length} 个`
              )}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">{t('Boards', '历史设计板子')}</CardTitle>
            <CircuitBoard className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{boards.length}</div>
            <p className="text-xs text-muted-foreground">
              {t(
                `${boards.reduce((sum, b) => sum + (b.builtCount ?? 0), 0)} total builds`,
                `累计出板 ${boards.reduce((sum, b) => sum + (b.builtCount ?? 0), 0)} 套`
              )}
            </p>
          </CardContent>
        </Card>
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
            </div>
            <CardDescription>
              {mcpStatus?.connected
                ? t(
                    `Active via ${mcpStatus.activeClients.length} client(s) · ${mcpStatus.totalCalls} tool calls recorded.`,
                    `已接入 ${mcpStatus.activeClients.length} 个 AI 客户端，累计调用 ${mcpStatus.totalCalls} 次。现在点左下角料仔听听 PCB 梗吧。`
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
        <CardContent>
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
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('Owner', '上传人')}</TableHead>
                  <TableHead>{t('File', '文件名')}</TableHead>
                  <TableHead>{t('Board', '关联板卡')}</TableHead>
                  <TableHead className="text-right">{t('Matched', '匹配料号')}</TableHead>
                  <TableHead>{t('Status', '状态')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {uploadBatches.map((batch) => (
                  <TableRow key={batch.id}>
                    <TableCell className="font-medium">{batch.ownerName}</TableCell>
                    <TableCell
                      className="max-w-[180px] truncate font-mono text-xs"
                      title={batch.fileName}
                    >
                      {batch.fileName}
                    </TableCell>
                    <TableCell className="max-w-[140px] truncate" title={batch.boardName}>
                      {batch.boardName}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {batch.matchedCount}/{batch.itemCount}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={batch.status === '已入库' ? 'secondary' : 'outline'}
                      >
                        {batch.status === '已入库'
                          ? t('Stocked', '已入库')
                          : t('Review', '待校对')}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('Quick Actions', '快捷入口')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-xs">
            <Button
              size="sm"
              variant="outline"
              className="justify-between"
              onClick={() => onNavigate('plaza')}
            >
              <span>{t('PCB Plaza', 'PCB 广场')}</span>
              <ArrowUpRight className="size-3.5" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="justify-between"
              onClick={() => onNavigate('market')}
            >
              <span>{t('Market', '料场')}</span>
              <ArrowUpRight className="size-3.5" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="justify-between"
              onClick={() => onNavigate('friends')}
            >
              <span>{t('Friends', '好友')}</span>
              <ArrowUpRight className="size-3.5" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="justify-between"
              onClick={() => onNavigate('boards')}
            >
              <span>{t('Boards', '我的板子')}</span>
              <ArrowUpRight className="size-3.5" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="justify-between"
              onClick={() => onNavigate('settings')}
            >
              <span>{t('Settings', '设置')}</span>
              <ArrowUpRight className="size-3.5" />
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
