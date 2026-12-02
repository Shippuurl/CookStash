import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CircuitBoard,
  Copy,
  Cpu,
  Flame,
  Layers,
  LayoutDashboard,
  PackageCheck,
  Plug,
  RefreshCw,
  Search,
  Settings,
  Share2,
  ShoppingCart,
  Users,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/lib/i18n'
import type { BoardDesignItem, BomInventoryItem, NavSection } from '@/types/studio'

interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bomItems: BomInventoryItem[]
  boards: BoardDesignItem[]
  onNavigate: (section: NavSection) => void
  onSearchCatalog: (query: string) => void
  onSyncJlc: () => void
  onCopyMcpPrompt: () => Promise<boolean>
}

interface CommandEntry {
  id: string
  group: string
  label: string
  hint?: string
  keywords: string
  icon: typeof Search
  onSelect: () => void
}

export function CommandPalette({
  open,
  onOpenChange,
  bomItems,
  boards,
  onNavigate,
  onSearchCatalog,
  onSyncJlc,
  onCopyMcpPrompt,
}: CommandPaletteProps) {
  const { t, tr } = useI18n()
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        onOpenChange(!open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onOpenChange])

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIdx(0)
      window.setTimeout(() => inputRef.current?.focus(), 20)
    }
  }, [open])

  const entries = useMemo<CommandEntry[]>(() => {
    const closeAnd = (fn: () => void) => () => {
      onOpenChange(false)
      fn()
    }

    const navGroup = t('Navigate', '页面导航')
    const actionGroup = t('Quick Actions', '快捷指令')
    const partGroup = t('Inventory Parts', '个人库存料号')
    const boardGroup = t('Boards', '我的板子')

    const navItems: { id: NavSection; icon: typeof Search; kw: string }[] = [
      { id: 'overview', icon: LayoutDashboard, kw: 'overview home 总览 首页' },
      { id: 'bom', icon: PackageCheck, kw: 'bom inventory stock 库存 料库 理料' },
      { id: 'boards', icon: CircuitBoard, kw: 'boards pcb build 炒料 板子 齐套' },
      { id: 'procurement', icon: ShoppingCart, kw: 'procurement buy order 采购 缺料' },
      { id: 'catalog', icon: Search, kw: 'lcsc catalog 立创 目录 搜索' },
      { id: 'footprints', icon: Cpu, kw: 'footprints 3d 封装' },
      { id: 'plaza', icon: Layers, kw: 'plaza recipe pcb 广场 开源 配方' },
      { id: 'market', icon: Flame, kw: 'market demand peer 料场 共享料场' },
      { id: 'vault', icon: Share2, kw: 'vault private share 私人料库 配料单' },
      { id: 'friends', icon: Users, kw: 'friends profile card 好友 名片' },
      { id: 'mcp', icon: Plug, kw: 'mcp ai claude cursor antigravity 助手 桥接' },
      { id: 'settings', icon: Settings, kw: 'settings invite backup 设置 邀请码 备份' },
    ]

    const base: CommandEntry[] = [
      ...navItems.map((n) => ({
        id: `nav-${n.id}`,
        group: navGroup,
        label: tr(`nav.${n.id}`),
        keywords: `${tr(`nav.${n.id}`)} ${n.kw}`,
        icon: n.icon,
        onSelect: closeAnd(() => onNavigate(n.id)),
      })),
      {
        id: 'act-copy-mcp',
        group: actionGroup,
        label: t('Copy AI MCP Setup Prompt', '一键复制 AI MCP 接入提示词'),
        hint: 'MCP',
        keywords: 'mcp ai prompt copy 提示词 桥接',
        icon: Copy,
        onSelect: closeAnd(() => {
          void onCopyMcpPrompt()
        }),
      },
      {
        id: 'act-sync-jlc',
        group: actionGroup,
        label: t('Sync Live LCSC Quotes', '立即同步立创实时行情'),
        hint: 'JLC',
        keywords: 'sync lcsc jlc quote 同步 行情',
        icon: RefreshCw,
        onSelect: closeAnd(() => onSyncJlc()),
      },
    ]

    const q = query.trim().toLowerCase()
    if (!q) {
      return base.slice(0, 14)
    }

    const matchedBase = base.filter(
      (e) => e.label.toLowerCase().includes(q) || e.keywords.toLowerCase().includes(q)
    )

    const matchedBoards: CommandEntry[] = boards
      .filter((b) => `${b.name} ${b.revision} ${b.mcu} ${b.productModel}`.toLowerCase().includes(q))
      .slice(0, 4)
      .map((b) => ({
        id: `brd-${b.id}`,
        group: boardGroup,
        label: `${b.name} (${b.revision})`,
        hint: b.mcu,
        keywords: `${b.name} ${b.mcu}`,
        icon: CircuitBoard,
        onSelect: closeAnd(() => onNavigate('boards')),
      }))

    const matchedParts: CommandEntry[] = bomItems
      .filter((p) => `${p.lcscCode} ${p.mpn} ${p.name} ${p.footprintName}`.toLowerCase().includes(q))
      .slice(0, 6)
      .map((p) => ({
        id: `part-${p.id}`,
        group: partGroup,
        label: `${p.lcscCode} · ${p.mpn}`,
        hint: `${t('Qty', '库存')} ${p.quantity}`,
        keywords: `${p.lcscCode} ${p.mpn} ${p.name}`,
        icon: PackageCheck,
        onSelect: closeAnd(() => onNavigate('bom')),
      }))

    const fallback: CommandEntry[] =
      q.length >= 2
        ? [
            {
              id: 'search-lcsc-fallback',
              group: actionGroup,
              label: t(`Search "${query.trim()}" in LCSC Catalog`, `去立创目录搜索「${query.trim()}」`),
              hint: 'LCSC',
              keywords: q,
              icon: Search,
              onSelect: closeAnd(() => onSearchCatalog(query.trim())),
            },
          ]
        : []

    return [...matchedParts, ...matchedBoards, ...matchedBase, ...fallback]
  }, [query, bomItems, boards, onNavigate, onSearchCatalog, onSyncJlc, onCopyMcpPrompt, onOpenChange, t, tr])

  const safeIdx = Math.min(activeIdx, Math.max(0, entries.length - 1))

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        translate="no"
        className="notranslate top-[18%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-lg"
      >
        <DialogTitle className="sr-only">{t('Command Palette', '全局命令面板')}</DialogTitle>
        <div className="flex items-center gap-1.5 border-b pr-11 pl-3">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <Input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIdx(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveIdx((i) => (entries.length ? (i + 1) % entries.length : 0))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIdx((i) => (entries.length ? (i - 1 + entries.length) % entries.length : 0))
              } else if (e.key === 'Enter' && entries[safeIdx]) {
                e.preventDefault()
                entries[safeIdx].onSelect()
              }
            }}
            placeholder={t(
              'Jump to view, search C-code / MPN / board…',
              '跳转页面、搜 C 编号 / 型号 / 板卡或执行快捷操作…'
            )}
            className="h-11 border-0 bg-transparent px-2.5 text-sm shadow-none focus-visible:ring-0"
          />
          <kbd className="hidden rounded border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {entries.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {t('No matching commands or parts.', '没有匹配的页面或料号。')}
            </div>
          ) : (
            entries.map((entry, idx) => {
              const Icon = entry.icon
              const prevGroup = idx > 0 ? entries[idx - 1].group : ''
              return (
                <div key={entry.id}>
                  {entry.group !== prevGroup && (
                    <div className="px-2.5 pt-2 pb-1 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
                      {entry.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={entry.onSelect}
                    className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                      idx === safeIdx ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate font-medium">{entry.label}</span>
                    </span>
                    {entry.hint && (
                      <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                        {entry.hint}
                      </Badge>
                    )}
                  </button>
                </div>
              )
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
