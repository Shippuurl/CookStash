import { useCallback, useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { AppSidebar, type ProfilePatchPayload } from '@/components/app-sidebar'
import { CommandPalette } from '@/components/command-palette'
import { ErrorBoundary } from '@/components/error-boundary'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from '@/components/ui/sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BoardsView } from '@/components/views/boards-view'
import { BomInventoryView } from '@/components/views/bom-inventory-view'
import { FootprintsView } from '@/components/views/footprints-view'

import { LoginView } from '@/components/views/login-view'
import { OverviewView } from '@/components/views/overview-view'
import { ProcurementView } from '@/components/views/procurement-view'
import type {
  BoardBomLine,
  BomVersion,
  MaterialPlanLine,
  PurchaseReceipt,
  BoardDesignItem,
  BoardMarketInsight,
  BomInventoryItem,
  StockAdjustment,
  StockAdjustmentRecord,
  BomUploadBatch,
  FootprintItem,
  FriendshipEntry,
  GatewayStatus,
  NavSection,
  PriceHistoryPoint,
  PublishDemandResult,
  PurchaseRequestItem,
  SocialNoticeItem,
  StudioMember,
} from '@/types/studio'

import {
  apiJson,
  clearStoredToken,
  getStoredToken,
  PENDING_INVITE_KEY,
  resolveApiUrl,
  setStoredToken,
} from '@/lib/api'
import { LanguageToggle, useI18n } from '@/lib/i18n'
import { copyText } from '@/lib/copy-text'
import { ThemeToggle } from '@/lib/theme'
import { Toaster, toast } from '@/lib/toast'
import {
  buildAiBridgePrompt,
  clearCachedMcpKey,
  getCachedMcpKey,
  getMcpEndpointUrl,
  setCachedMcpKey,
  type McpBridgeStatus,
} from '@/lib/mcp'
import { CatalogView } from '@/components/views/catalog-view'
import { FriendsView } from '@/components/views/friends-view'
import { MarketView } from '@/components/views/market-view'
import { McpView } from '@/components/views/mcp-view'
import { PcbPlazaView } from '@/components/views/pcb-plaza-view'
import { SettingsView } from '@/components/views/settings-view'
import { VaultView } from '@/components/views/vault-view'

const SECTION_KEY = 'studio_active_section'

const SECTION_TITLES: Record<NavSection, { en: string; zh: string }> = {
  overview: { en: 'Overview', zh: '工作台总览' },
  bom: { en: 'Inventory', zh: 'BOM 与个人库存' },
  catalog: { en: 'LCSC Catalog', zh: '立创元件目录' },
  footprints: { en: 'Footprints', zh: '封装库管理' },
  boards: { en: 'Boards', zh: '历史板子' },
  plaza: { en: 'PCB Plaza', zh: 'PCB 广场' },
  procurement: { en: 'Procurement', zh: '待确认采购' },
  market: { en: 'Stash Market', zh: '料场' },
  vault: { en: 'Shared Stashes', zh: '共享料库与配单' },
  friends: { en: 'Friends & Card', zh: '好友与名片' },
  mcp: { en: 'MCP Bridge', zh: 'MCP 助手' },
  settings: { en: 'Settings', zh: '设置与云备份' },
}

const resourceNames = {
  members: { en: 'Members', zh: '成员' },
  bom: { en: 'Inventory', zh: '库存' },
  batches: { en: 'Batches', zh: '入库批次' },
  footprints: { en: 'Footprints', zh: '封装' },
  boards: { en: 'Boards', zh: '板卡' },
  insights: { en: 'Market quotes', zh: '市场行情' },
  procurement: { en: 'Procurement', zh: '采购' },
} as const
type Resource = keyof typeof resourceNames
const sectionResources: Partial<Record<NavSection, Resource[]>> = {
  overview: ['bom', 'batches', 'footprints', 'boards', 'procurement'], bom: ['members', 'bom'],
  footprints: ['footprints'], boards: ['boards', 'bom', 'insights'], plaza: ['boards'],
  procurement: ['procurement'], market: ['procurement'],
}

const SECTION_GROUP_LABELS: Record<NavSection, { en: string; zh: string }> = {
  overview: { en: 'Workbench', zh: '备料与制造' },
  bom: { en: 'Workbench', zh: '备料与制造' },
  boards: { en: 'Workbench', zh: '备料与制造' },
  procurement: { en: 'Workbench', zh: '备料与制造' },
  catalog: { en: 'Workbench', zh: '备料与制造' },
  footprints: { en: 'Workbench', zh: '备料与制造' },
  plaza: { en: 'Community', zh: '社区与协同' },
  market: { en: 'Community', zh: '社区与协同' },
  vault: { en: 'Community', zh: '社区与协同' },
  friends: { en: 'Community', zh: '社区与协同' },
  mcp: { en: 'AI & System', zh: 'AI 与系统' },
  settings: { en: 'AI & System', zh: 'AI 与系统' },
}

function readSectionFromHash(): NavSection | null {
  const raw = window.location.hash.replace(/^#\/?/, '').trim()
  return raw && raw in SECTION_TITLES ? (raw as NavSection) : null
}

export function App() {
  const { tr, t, lang } = useI18n()
  // Capture shared vault invite link (?invite=...) before login
  const [hasInviteParam] = useState<boolean>(() => {
    const inv = new URLSearchParams(window.location.search).get('invite')
    if (inv && inv.trim()) {
      sessionStorage.setItem(PENDING_INVITE_KEY, inv.trim())
      window.history.replaceState({}, '', window.location.pathname)
      return true
    }
    return Boolean(sessionStorage.getItem(PENDING_INVITE_KEY))
  })

  const [serverRev, setServerRev] = useState(0)
  const [token, setToken] = useState<string | null>(() => getStoredToken())
  const [currentMember, setCurrentMember] = useState<StudioMember | null>(null)
  const [authChecking, setAuthChecking] = useState<boolean>(() =>
    Boolean(getStoredToken())
  )

  const [activeSection, setActiveSectionState] = useState<NavSection>(() => {
    if (hasInviteParam) return 'vault'
    const fromHash = readSectionFromHash()
    if (fromHash) return fromHash
    const saved = localStorage.getItem(SECTION_KEY)
    return saved && saved in SECTION_TITLES ? (saved as NavSection) : 'overview'
  })
  const [bomInitialFilter, setBomInitialFilter] = useState<'all' | 'alert'>('all')
  const [bomInitialOwner, setBomInitialOwner] = useState<string>('mine')
  const [cmdOpen, setCmdOpen] = useState(false)

  const setActiveSection = useCallback((section: NavSection) => {
    if (section !== 'bom') {
      setBomInitialFilter('all')
      setBomInitialOwner('mine')
    }
    localStorage.setItem(SECTION_KEY, section)
    if (window.location.hash !== `#${section}`) {
      window.history.pushState(null, '', `#${section}`)
    }
    setActiveSectionState(section)
  }, [])

  const handleOpenFriendStash = useCallback((memberId: string) => {
    setBomInitialFilter('all')
    setBomInitialOwner(memberId)
    localStorage.setItem(SECTION_KEY, 'bom')
    if (window.location.hash !== '#bom') {
      window.history.pushState(null, '', '#bom')
    }
    setActiveSectionState('bom')
  }, [])

  useEffect(() => {
    const onHashOrPop = () => {
      const target = readSectionFromHash()
      if (target) {
        localStorage.setItem(SECTION_KEY, target)
        setActiveSectionState(target)
      }
    }
    window.addEventListener('hashchange', onHashOrPop)
    window.addEventListener('popstate', onHashOrPop)
    if (!window.location.hash) {
      window.history.replaceState(null, '', `#${activeSection}`)
    }
    return () => {
      window.removeEventListener('hashchange', onHashOrPop)
      window.removeEventListener('popstate', onHashOrPop)
    }
  }, [activeSection])
  const [catalogQuery, setCatalogQuery] = useState('')
  const [members, setMembers] = useState<StudioMember[]>([])
  const [bomItems, setBomItems] = useState<BomInventoryItem[]>([])
  const [uploadBatches, setUploadBatches] = useState<BomUploadBatch[]>([])
  const [footprints, setFootprints] = useState<FootprintItem[]>([])
  const [boards, setBoards] = useState<BoardDesignItem[]>([])
  const [marketInsights, setMarketInsights] = useState<BoardMarketInsight[]>([])
  const [procurementItems, setProcurementItems] = useState<PurchaseRequestItem[]>([])
  const [gateway, setGateway] = useState<GatewayStatus | null>(null)
  const [syncError, setSyncError] = useState('')
  const [quoteRevision, setQuoteRevision] = useState('')
  const [isSyncing, setIsSyncing] = useState(false)
  const [backendOnline, setBackendOnline] = useState(false)
  const [mcpStatus, setMcpStatus] = useState<McpBridgeStatus | null>(null)
  const [mcpLoading, setMcpLoading] = useState(false)
  const [cachedMcpKey, setCachedMcpKeyState] = useState('')
  const prevAuditIdRef = useRef<string>('')

  // Real-time social / friend request polling + persistent mascot notification stack
  const [acceptedFriends, setAcceptedFriends] = useState<FriendshipEntry[]>([])
  const [incomingRequests, setIncomingRequests] = useState<FriendshipEntry[]>([])
  const [acceptedNotices, setAcceptedNotices] = useState<SocialNoticeItem[]>([])
  const [socialRev, setSocialRev] = useState(0)
  const [socialBusyId, setSocialBusyId] = useState('')
  const prevIncomingIdsRef = useRef<Set<string> | null>(null)
  const prevSocialSigRef = useRef<string>('')

  const readSeenFriends = useCallback((uid: string): Set<string> | null => {
    try {
      const raw = localStorage.getItem(`cookstash_seen_friends_${uid}`)
      if (!raw) return null
      return new Set(JSON.parse(raw) as string[])
    } catch {
      return null
    }
  }, [])

  const writeSeenFriends = useCallback((uid: string, ids: Set<string>) => {
    try {
      localStorage.setItem(`cookstash_seen_friends_${uid}`, JSON.stringify(Array.from(ids)))
    } catch {
      // ignore storage quota
    }
  }, [])

  const saveAcceptedNotices = useCallback((uid: string, list: SocialNoticeItem[]) => {
    setAcceptedNotices(list)
    try {
      localStorage.setItem(`cookstash_accepted_notices_${uid}`, JSON.stringify(list.slice(0, 10)))
    } catch {
      // ignore storage quota
    }
  }, [])

  const refreshSocialStatus = useCallback(async (authToken: string, uid: string) => {
    try {
      const frRes = await apiJson<{
        friends: FriendshipEntry[]
        incoming: FriendshipEntry[]
        outgoing: FriendshipEntry[]
        blocked: FriendshipEntry[]
      }>('/studio/api/social/friends', undefined, authToken)

      setAcceptedFriends(frRes.friends)
      setIncomingRequests(frRes.incoming)

      const sig = [
        frRes.friends.map((f) => `${f.memberId}:${f.updatedAt}`).join(','),
        frRes.incoming.map((i) => `${i.id}:${i.updatedAt}`).join(','),
        frRes.outgoing.map((o) => `${o.id}:${o.updatedAt}`).join(','),
      ].join('|')
      if (prevSocialSigRef.current && sig !== prevSocialSigRef.current) {
        setSocialRev((r) => r + 1)
      }
      prevSocialSigRef.current = sig

      // Detect newly arrived incoming friend requests
      const currIncomingIds = new Set(frRes.incoming.map((i) => i.id))
      if (prevIncomingIdsRef.current !== null) {
        for (const req of frRes.incoming) {
          if (!prevIncomingIdsRef.current.has(req.id)) {
            toast.info(
              lang === 'en'
                ? `${req.profile.name} sent you a friend request`
                : `${req.profile.name} 请求加你为好友`,
              {
                actionLabel: lang === 'en' ? 'Review' : '去处理',
                onAction: () => setActiveSection('friends'),
              }
            )
          }
        }
      }
      prevIncomingIdsRef.current = currIncomingIds

      // Detect newly accepted outgoing friend requests
      const seen = readSeenFriends(uid)
      const currentFriendIds = new Set(frRes.friends.map((f) => f.memberId))
      if (seen === null) {
        writeSeenFriends(uid, currentFriendIds)
      } else {
        const newlyAccepted = frRes.friends.filter((f) => !seen.has(f.memberId))
        if (newlyAccepted.length > 0) {
          const nextSeen = new Set([...seen, ...currentFriendIds])
          writeSeenFriends(uid, nextSeen)
          setAcceptedNotices((prev) => {
            const existingIds = new Set(prev.map((n) => n.memberId))
            const additions: SocialNoticeItem[] = newlyAccepted
              .filter((f) => !existingIds.has(f.memberId))
              .map((f) => ({
                id: `acc-${f.id}-${f.updatedAt}`,
                kind: 'request_accepted',
                memberId: f.memberId,
                name: f.profile.name,
                username: f.profile.username,
                initials: f.profile.initials,
                avatarUrl: f.profile.avatarUrl,
                timestamp: f.updatedAt,
              }))
            const merged = [...additions, ...prev].slice(0, 10)
            try {
              localStorage.setItem(`cookstash_accepted_notices_${uid}`, JSON.stringify(merged))
            } catch {
              // ignore
            }
            return merged
          })
          for (const f of newlyAccepted) {
            toast.success(
              lang === 'en'
                ? `${f.profile.name} accepted your friend request`
                : `${f.profile.name} 已同意你的好友申请`,
              {
                actionLabel: lang === 'en' ? 'View Stash' : '看TA库存',
                onAction: () => handleOpenFriendStash(f.memberId),
              }
            )
          }
        } else {
          // Prune unfriended ids from seen set so future re-accepts notify cleanly
          const pruned = new Set([...seen].filter((id) => currentFriendIds.has(id)))
          if (pruned.size !== seen.size) writeSeenFriends(uid, pruned)
        }
      }
    } catch {
      // ignore transient network errors during background polling
    }
  }, [lang, setActiveSection, handleOpenFriendStash, readSeenFriends, writeSeenFriends])

  useEffect(() => {
    if (!token || !currentMember) return
    const uid = currentMember.id
    prevIncomingIdsRef.current = null
    prevSocialSigRef.current = ''
    try {
      const saved = localStorage.getItem(`cookstash_accepted_notices_${uid}`)
      setAcceptedNotices(saved ? (JSON.parse(saved) as SocialNoticeItem[]) : [])
    } catch {
      setAcceptedNotices([])
    }
    let active = true
    void refreshSocialStatus(token, uid)
    const onResume = () => {
      if (active && !document.hidden) void refreshSocialStatus(token, uid)
    }
    window.addEventListener('focus', onResume)
    document.addEventListener('visibilitychange', onResume)
    const timer = window.setInterval(() => {
      if (active && !document.hidden) void refreshSocialStatus(token, uid)
    }, 8000)
    return () => {
      active = false
      window.removeEventListener('focus', onResume)
      document.removeEventListener('visibilitychange', onResume)
      window.clearInterval(timer)
    }
  }, [token, currentMember, refreshSocialStatus])

  const handleAcceptFriendFromSidebar = useCallback(async (memberId: string, name: string) => {
    if (!token || !currentMember) return
    setSocialBusyId(memberId)
    try {
      // Pre-mark as seen so WE do not receive an "accepted your request" alert for our own accept click
      const seen = readSeenFriends(currentMember.id) ?? new Set<string>()
      seen.add(memberId)
      writeSeenFriends(currentMember.id, seen)
      await apiJson(
        `/studio/api/social/friends/${encodeURIComponent(memberId)}/respond`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'accept' }),
        },
        token
      )
      toast.success(
        lang === 'en'
          ? `You and ${name} are now friends.`
          : `已同意 ${name} 的好友申请，现在可直接查看 TA 的库存。`,
        {
          actionLabel: lang === 'en' ? 'View Stash' : '看TA库存',
          onAction: () => handleOpenFriendStash(memberId),
        }
      )
      await refreshSocialStatus(token, currentMember.id)
      setSocialRev((r) => r + 1)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSocialBusyId('')
    }
  }, [token, currentMember, lang, readSeenFriends, writeSeenFriends, handleOpenFriendStash, refreshSocialStatus])

  const handleIgnoreFriendFromSidebar = useCallback(async (memberId: string, name: string) => {
    if (!token || !currentMember) return
    setSocialBusyId(memberId)
    try {
      await apiJson(
        `/studio/api/social/friends/${encodeURIComponent(memberId)}/respond`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'reject' }),
        },
        token
      )
      toast.info(lang === 'en' ? `Ignored ${name}'s request.` : `已忽略 ${name} 的好友申请。`)
      await refreshSocialStatus(token, currentMember.id)
      setSocialRev((r) => r + 1)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSocialBusyId('')
    }
  }, [token, currentMember, lang, refreshSocialStatus])

  const handleDismissSocialNotice = useCallback((noticeId: string) => {
    if (!currentMember) return
    saveAcceptedNotices(
      currentMember.id,
      acceptedNotices.filter((n) => n.id !== noticeId)
    )
  }, [currentMember, acceptedNotices, saveAcceptedNotices])

  const refreshMcpStatus = useCallback(async (authToken: string) => {
    setMcpLoading(true)
    try {
      const status = await apiJson<McpBridgeStatus>('/studio/api/mcp/status', undefined, authToken)
      const latestLog = status.recentAuditLogs?.[0]
      if (latestLog && prevAuditIdRef.current && latestLog.id !== prevAuditIdRef.current) {
        toast.info(
          lang === 'en'
            ? `AI (${latestLog.clientName}) ran ${latestLog.toolName}`
            : `AI（${latestLog.clientName}）刚调用了 ${latestLog.toolName}`,
          {
            actionLabel: lang === 'en' ? 'Inspect' : '查看审计',
            onAction: () => setActiveSection('mcp'),
          }
        )
      }
      if (latestLog) prevAuditIdRef.current = latestLog.id
      setMcpStatus(status)
    } catch {
      // keep previous state on transient network hiccup
    } finally {
      setMcpLoading(false)
    }
  }, [lang, setActiveSection])

  useEffect(() => {
    if (!token || !currentMember) return
    let active = true
    const cached = getCachedMcpKey(currentMember.id)
    if (active) setCachedMcpKeyState(cached)
    void refreshMcpStatus(token)
    const onFocus = () => {
      if (active) void refreshMcpStatus(token)
    }
    window.addEventListener('focus', onFocus)
    const timer = window.setInterval(() => {
      if (active) void refreshMcpStatus(token)
    }, 12000)
    return () => {
      active = false
      window.removeEventListener('focus', onFocus)
      window.clearInterval(timer)
    }
  }, [token, currentMember, refreshMcpStatus])

  const handleRotateMcpKey = useCallback(async (scope: 'read_only' | 'read_write' = 'read_only'): Promise<string> => {
    if (!token || !currentMember) return ''
    const res = await apiJson<{ ok: boolean; apiKey: string }>(
      '/studio/api/mcp/key',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'AI Bridge', scope }),
      },
      token
    )
    setCachedMcpKey(currentMember.id, res.apiKey)
    setCachedMcpKeyState(res.apiKey)
    await refreshMcpStatus(token)
    return res.apiKey
  }, [token, currentMember, refreshMcpStatus])

  const handleRevokeMcpKey = useCallback(async () => {
    if (!token || !currentMember) return
    await apiJson('/studio/api/mcp/key', { method: 'DELETE' }, token)
    clearCachedMcpKey(currentMember.id)
    setCachedMcpKeyState('')
    await refreshMcpStatus(token)
  }, [token, currentMember, refreshMcpStatus])

  const handleDisconnectMcpClients = useCallback(async () => {
    if (!token) return
    await apiJson('/studio/api/mcp/disconnect', { method: 'POST' }, token)
    await refreshMcpStatus(token)
  }, [token, refreshMcpStatus])

  const handleEnsureAndCopyMcpPrompt = useCallback(async (): Promise<boolean> => {
    let keyToUse = cachedMcpKey
    if (!keyToUse && token && currentMember && !mcpStatus?.hasApiKey) {
      try {
        keyToUse = await handleRotateMcpKey()
      } catch {
        keyToUse = ''
      }
    }
    const prompt = buildAiBridgePrompt(
      lang,
      getMcpEndpointUrl(),
      keyToUse,
      mcpStatus?.toolCount ?? 28
    )
    return copyText(prompt)
  }, [cachedMcpKey, token, currentMember, mcpStatus, handleRotateMcpKey, lang])

  const [resourceState, setResourceState] = useState<Partial<Record<Resource, 'loading' | 'error'>>>({})
  const requestIds = useRef<Partial<Record<Resource, number>>>({})
  const refreshStudioData = useCallback(async (authToken: string, resources: Resource[]) => {
    async function load<T>(path: string, save: (data: T) => void, current: () => boolean) {
      const data = await apiJson<T>(`/studio/api/${path}`, undefined, authToken)
      if (current()) save(data)
    }
    const tasks: Record<Resource, (current: () => boolean) => Promise<void>> = {
      members: current => load<StudioMember[]>('members', setMembers, current),
      bom: current => load<BomInventoryItem[]>('bom', setBomItems, current),
      batches: current => load<BomUploadBatch[]>('batches', setUploadBatches, current),
      footprints: current => load<FootprintItem[]>('footprints', setFootprints, current),
      boards: current => load<BoardDesignItem[]>('boards', setBoards, current),
      insights: current => load<BoardMarketInsight[]>('boards/market-insights', setMarketInsights, current),
      procurement: current => load<PurchaseRequestItem[]>('procurement', setProcurementItems, current),
    }
    await Promise.all(resources.map(async key => {
      const id = (requestIds.current[key] ?? 0) + 1
      requestIds.current[key] = id
      const current = () => requestIds.current[key] === id && getStoredToken() === authToken
      setResourceState(prev => ({ ...prev, [key]: 'loading' }))
      try {
        await tasks[key](current)
        if (!current()) return
        setResourceState(prev => ({ ...prev, [key]: undefined }))
      } catch (err) {
        if (!current()) return
        if ((err as { status?: number }).status === 401) {
          clearStoredToken()
          setToken(null)
          setCurrentMember(null)
        }
        setResourceState(prev => ({ ...prev, [key]: 'error' }))
      }
    }))
  }, [])

  useEffect(() => {
    if (!token) {
      setAuthChecking(false)
      return
    }
    let active = true
    setAuthChecking(true)
    void apiJson<StudioMember>('/studio/api/auth/me', undefined, token)
      .then(member => { if (active) setCurrentMember(member) })
      .catch(err => {
        if (!active) return
        if (err.status === 401) {
          clearStoredToken()
          setToken(null)
          setCurrentMember(null)
        }
      })
      .finally(() => { if (active) setAuthChecking(false) })
    void apiJson<{ ok: boolean }>('/studio/api/health')
      .then(h => { if (active) setBackendOnline(h.ok) })
      .catch(() => { if (active) setBackendOnline(false) })
    return () => {
      active = false
    }
  }, [token, serverRev])

  useEffect(() => {
    if (token && currentMember) void refreshStudioData(token, sectionResources[activeSection] ?? [])
  }, [token, currentMember, activeSection, refreshStudioData])

  useEffect(() => {
    if (!token || !currentMember || !['bom', 'overview', 'boards'].includes(activeSection)) return
    let active = true
    let timer = 0
    let revision: string | undefined
    async function poll() {
      try {
        const result = await apiJson<GatewayStatus>('/studio/api/jlc/gateway', undefined, token)
        if (!active) return
        setGateway(result)
        const updated = result.lastSync?.syncedAt ?? ''
        if (updated && updated !== revision) {
          setQuoteRevision(updated)
          await refreshStudioData(token!, activeSection === 'boards' ? ['bom', 'insights'] : ['bom'])
        }
        revision = updated
      } catch {
        if (active) setGateway(null)
      } finally {
        if (active) timer = window.setTimeout(poll, 10000)
      }
    }
    void poll()
    return () => { active = false; window.clearTimeout(timer) }
  }, [token, currentMember, activeSection, refreshStudioData])

  function handleServerChanged() {
    const nextTok = getStoredToken()
    setCurrentMember(null)
    setBomItems([])
    setBoards([])
    setMarketInsights([])
    setProcurementItems([])
    setToken(nextTok)
    setAuthChecking(Boolean(nextTok))
    setServerRev((r) => r + 1)
  }

  function handleLoggedIn(newToken: string, member: StudioMember) {
    setStoredToken(newToken)
    setToken(newToken)
    setCurrentMember(member)
    setBackendOnline(true)
    if (sessionStorage.getItem(PENDING_INVITE_KEY)) {
      setActiveSection('vault')
    }
  }

  async function handleLogout() {
    if (token) {
      await fetch(resolveApiUrl('/studio/api/auth/logout'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => undefined)
    }
    clearStoredToken()
    setToken(null)
    setCurrentMember(null)
  }

  async function handleUpdateProfile(payload: ProfilePatchPayload) {
    if (!token) throw new Error(t('Please sign in first', '请先登录'))
    const updated = await apiJson<StudioMember>(
      '/studio/api/profile',
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      },
      token
    )
    setCurrentMember(updated)
  }

  async function handleCreateMember(payload: {
    username: string
    name: string
    password: string
    role: string
    department: string
  }) {
    if (!token) return
    const created = await apiJson<StudioMember>(
      '/studio/api/members',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      },
      token
    )
    setMembers((prev) => [...prev, created])
  }

  async function handleSyncJlc() {
    if (!token) return
    setIsSyncing(true)
    try {
      setSyncError('')
      const result = await apiJson<NonNullable<GatewayStatus['lastSync']>>(
        '/studio/api/jlc/sync',
        {
          method: 'POST',
          signal: AbortSignal.timeout(180000),
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        },
        token
      )
      setQuoteRevision(result.syncedAt)
      setGateway(prev => prev ? { ...prev, lastSync: result } : prev)
      await refreshStudioData(token, ['bom', 'insights'])
    } catch {
      setSyncError(t('Catalog sync failed. Please try again later.', '商城同步请求失败，可稍后重试。'))
    } finally {
      setIsSyncing(false)
    }
  }

  async function handleAddBomItem(item: BomInventoryItem) {
    if (!token) return
    const created = await apiJson<BomInventoryItem>(
      '/studio/api/bom/item',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          lcscCode: item.lcscCode,
          mpn: item.mpn,
          name: item.name,
          category: item.category,
          footprintName: item.footprintName,
          quantity: item.quantity,
          safeMin: item.safeMin,
          location: item.location,
        }),
      },
      token
    )
    setBomItems((prev) => [created, ...prev])
  }

  const loadAdjustmentHistory = useCallback(async (id: string) => {
    if (!token) throw new Error(t('Please sign in first', '请先登录'))
    return apiJson<StockAdjustmentRecord[]>(`/studio/api/bom/item/${encodeURIComponent(id)}/adjustments`, undefined, token)
  }, [token])

  async function handleAdjustStock(id: string, adjustmentId: string, change: StockAdjustment) {
    if (!token) throw new Error(t('Please sign in first', '请先登录'))
    try {
      const updated = await apiJson<BomInventoryItem>(
        `/studio/api/bom/item/${encodeURIComponent(id)}/adjustments/${adjustmentId}`,
        { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) },
        token,
      )
      setBomItems(prev => prev.map(row => row.id === id ? updated : row))
      void refreshStudioData(token, ['bom', 'insights'])
      return updated
    } catch (err) {
      if ((err as { status?: number }).status === 409) await refreshStudioData(token, ['bom'])
      throw err
    }
  }

  async function handleUploadBomCsv(file: File, batchRef: string): Promise<{
    inserted: number
    updated: number
    totalQtyAdded: number
    batchRef: string
    duplicate: boolean
    orderNo?: string
  }> {
    if (!token) {
      throw new Error(t('Backend offline or not signed in', '后端离线或未登录'))
    }
    const form = new FormData()
    form.append('file', file)
    form.append('batch_ref', batchRef)
    form.append('board_name', file.name.replace(/\.(csv|xls|xlsx)$/i, ''))
    const res = await apiJson<{
      ok: boolean
      inserted: number
      updated: number
      totalQtyAdded: number
      batchRef: string
      duplicate: boolean
      orderNo?: string
    }>('/studio/api/bom/upload-csv', { method: 'POST', body: form }, token)
    await refreshStudioData(token, ['bom', 'batches', 'insights'])
    return res
  }

  async function handleAddFootprint(fp: FootprintItem) {
    if (!token) return
    const created = await apiJson<FootprintItem>(
      '/studio/api/footprints',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: fp.name,
          category: fp.category,
          pinCount: fp.pinCount,
          dimensions: fp.dimensions,
          pitch: fp.pitch,
          edaLibrary: fp.edaLibrary,
          has3dModel: fp.has3dModel,
        }),
      },
      token
    )
    setFootprints((prev) => [created, ...prev])
  }

  async function handleAddBoard(board: BoardDesignItem) {
    if (!token) return
    const created = await apiJson<BoardDesignItem>(
      '/studio/api/boards',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: board.name,
          revision: board.revision,
          productModel: board.productModel,
          mcu: board.mcu,
          layers: board.layers,
          dimensions: board.dimensions,
          status: '可用',
          notes: board.notes,
        }),
      },
      token
    )
    setBoards((prev) => [created, ...prev])
  }

  async function handleRenameBoard(
    boardId: string,
    name: string,
    revision: string,
    productModel: string
  ) {
    if (!token) return
    const updated = await apiJson<BoardDesignItem>(
      `/studio/api/boards/${boardId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, revision, productModel }),
      },
      token
    )
    setBoards((prev) => prev.map((b) => (b.id === boardId ? updated : b)))
  }

  async function handleRecordBoardBuild(
    boardId: string,
    qty: number,
    note: string,
    allowNegative: boolean
  ) {
    if (!token) return
    await apiJson(
      `/studio/api/boards/${boardId}/build`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ qty, note, allowNegative }),
      },
      token
    )
    await refreshStudioData(token, ['boards', 'bom', 'insights'])
  }

  async function handleSaveBoardBom(boardId: string, baseVersionId: number | null, lines: BoardBomLine[], label: string) {
    if (!token) throw new Error(t('Please sign in first', '请先登录'))
    try {
      const result = await apiJson<{ board: BoardDesignItem }>(`/studio/api/boards/${boardId}/bom`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ baseVersionId, lines, label }),
      }, token)
      requestIds.current.boards = (requestIds.current.boards ?? 0) + 1
      setBoards(prev => prev.map(board => board.id === boardId ? result.board : board))
      void refreshStudioData(token, ['boards', 'insights'])
    } catch (err) {
      if ((err as { status?: number }).status === 409) await refreshStudioData(token, ['boards'])
      throw err
    }
  }

  async function handleExportShortage(
    boardId: string | Record<string, number>,
    plannedQty: number,
    note: string
  ) {
    if (!token) return { added: 0, updated: 0, totalShortageItems: 0 }
    const res = await apiJson<{
      ok: boolean
      added: number
      updated: number
      totalShortageItems: number
    }>(
      '/studio/api/procurement/export-shortage',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(typeof boardId === 'string' ? { boardId, plannedQty, note } : { boards: boardId, note }),
      },
      token
    )
    await refreshStudioData(token, ['procurement'])
    return res
  }

  async function handlePublishShortageToMarket(payload: {
    boardId?: string
    plannedQty?: number
    boards?: Record<string, number>
    title: string
    skipInvalid?: boolean
  }): Promise<PublishDemandResult> {
    if (!token) throw new Error(t('Please sign in first', '请先登录'))
    return apiJson<PublishDemandResult>(
      '/studio/api/market/demands',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      },
      token
    )
  }

  async function handleReceive(id: string, receipt: PurchaseReceipt) {
    if (!token) throw new Error(t('Please sign in first', '请先登录'))
    await apiJson(`/studio/api/procurement/${id}/receive`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(receipt),
    }, token)
    await refreshStudioData(token, ['procurement', 'bom', 'insights'])
  }

  async function handleUpdateProcurement(
    id: string,
    patch: { orderQty?: number; status?: string; note?: string }
  ) {
    if (!token) return
    const updated = await apiJson<PurchaseRequestItem>(
      `/studio/api/procurement/${id}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      },
      token
    )
    setProcurementItems((prev) => prev.map((p) => (p.id === id ? updated : p)))
  }

  async function handleDeleteProcurement(id: string) {
    if (!token) return
    await apiJson(`/studio/api/procurement/${id}`, { method: 'DELETE' }, token)
    setProcurementItems((prev) => prev.filter((p) => p.id !== id))
  }

  async function handleBatchDeleteProcurement(ids: string[]) {
    if (!token) return { deletedIds: [], deletedCount: 0, skippedReceivedCount: 0 }
    const result = await apiJson<{
      ok: boolean
      deletedIds: string[]
      deletedCount: number
      skippedReceivedCount: number
    }>(
      '/studio/api/procurement/batch-delete',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids }),
      },
      token
    )
    const deletedSet = new Set(result.deletedIds)
    setProcurementItems((prev) => prev.filter((p) => !deletedSet.has(p.id)))
    return result
  }

  const handleFetchPriceHistory = useCallback(async (lcscCode: string): Promise<PriceHistoryPoint[]> => {
    if (!token) return []
    return apiJson<PriceHistoryPoint[]>(
      `/studio/api/price-history/${encodeURIComponent(lcscCode)}?refresh=true`,
      undefined,
      token
    )
  }, [token])

  if (token && authChecking) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-background text-sm text-muted-foreground">
        {t('Checking session…', '正在校验登录状态…')}
      </div>
    )
  }

  if (!token || !currentMember) {
    return (
      <LoginView
        onLoggedIn={handleLoggedIn}
        onServerChanged={handleServerChanged}
      />
    )
  }

  const memberRoleLabel =
    currentMember.role === '管理员'
      ? tr('common.admin')
      : currentMember.role === '成员'
        ? tr('common.member')
        : currentMember.role

  const pendingProcurementCount = procurementItems.filter((p) => p.status === '待确认').length
  const groupBreadcrumb = SECTION_GROUP_LABELS[activeSection]
  const lastQuoteSyncAt = gateway?.lastSync?.syncedAt
    ? gateway.lastSync.syncedAt.slice(0, 19).replace('T', ' ')
    : ''

  const socialNotices: SocialNoticeItem[] = [
    ...incomingRequests.map((req): SocialNoticeItem => ({
      id: `req-${req.id}`,
      kind: 'incoming_request',
      memberId: req.memberId,
      name: req.profile.name,
      username: req.profile.username,
      initials: req.profile.initials,
      avatarUrl: req.profile.avatarUrl,
      note: req.note,
      timestamp: req.updatedAt,
    })),
    ...acceptedNotices,
  ].sort((a, b) => b.timestamp.localeCompare(a.timestamp))

  return (
    <TooltipProvider>
      <SidebarProvider>
        <AppSidebar
          activeSection={activeSection}
          onSelectSection={setActiveSection}
          currentMember={currentMember}
          mcpStatus={mcpStatus}
          navBadges={{
            procurement: pendingProcurementCount,
            friends: socialNotices.length,
          }}
          socialNotices={socialNotices}
          socialBusyId={socialBusyId}
          onAcceptFriendRequest={handleAcceptFriendFromSidebar}
          onIgnoreFriendRequest={handleIgnoreFriendFromSidebar}
          onDismissSocialNotice={handleDismissSocialNotice}
          onOpenFriendStash={handleOpenFriendStash}
          onCopyMcpPrompt={handleEnsureAndCopyMcpPrompt}
          onUpdateProfile={handleUpdateProfile}
          onCreateMember={handleCreateMember}
          onLogout={() => void handleLogout()}
        />
        <SidebarInset translate="no" className="notranslate">
          <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-4">
            <div className="flex min-w-0 items-center gap-2">
              <SidebarTrigger className="-ml-1" />
              <Separator orientation="vertical" className="mr-1 h-4" />
              <span className="hidden text-xs text-muted-foreground sm:inline">
                {t(groupBreadcrumb.en, groupBreadcrumb.zh)}
              </span>
              <span className="hidden text-xs text-muted-foreground/60 sm:inline">/</span>
              <span className="truncate text-sm font-medium">{tr(`nav.${activeSection}`)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setCmdOpen(true)}
                aria-label={t('Open command palette', '打开全局命令面板')}
                className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
              >
                <Search className="size-3.5" />
                <span className="hidden md:inline">{t('Search…', '搜料号 / 跳转…')}</span>
                <kbd className="hidden rounded border bg-muted px-1 font-mono text-[10px] sm:inline">⌘K</kbd>
              </Button>
              <ThemeToggle />
              <LanguageToggle />
              {!backendOnline && (
                <Badge variant="destructive">
                  {t('Offline', '服务离线')}
                </Badge>
              )}
              <Badge variant="secondary" className="hidden sm:inline-flex">
                {currentMember.name} · {memberRoleLabel}
              </Badge>
            </div>
          </header>

          <main className="min-w-0 w-full flex-1 p-4 md:p-6">
            {syncError && ['bom', 'overview', 'boards'].includes(activeSection) && (
              <p role="alert" className="mb-3 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {syncError}
              </p>
            )}
            {(sectionResources[activeSection] ?? []).map(key =>
              resourceState[key] === 'error' && (
                <div key={key} role="status" className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
                  {t(resourceNames[key].en, resourceNames[key].zh)} {t('failed to load', '加载失败')}
                  <Button size="xs" variant="outline" onClick={() => void refreshStudioData(token, [key])}>
                    {t('Retry', '重试')}
                  </Button>
                </div>
              )
            )}
            <ErrorBoundary key={activeSection} onBackOverview={() => setActiveSection('overview')}>
            {activeSection === 'overview' && (
              <OverviewView
                currentMember={currentMember}
                backendOnline={backendOnline}
                bomItems={bomItems}
                uploadBatches={uploadBatches}
                footprints={footprints}
                boards={boards}
                pendingProcurementCount={pendingProcurementCount}
                lastQuoteSyncAt={lastQuoteSyncAt}
                mcpStatus={mcpStatus}
                onCopyMcpPrompt={handleEnsureAndCopyMcpPrompt}
                onOpenLowStock={() => {
                  setBomInitialFilter('alert')
                  setActiveSection('bom')
                }}
                onNavigate={setActiveSection}
                onSyncJlc={() => void handleSyncJlc()}
                isSyncing={isSyncing || !!gateway?.syncing}
              />
            )}
            {activeSection === 'bom' && (
              <BomInventoryView
                token={token}
                gateway={gateway}
                members={members}
                acceptedFriends={acceptedFriends}
                currentMember={currentMember}
                items={bomItems}
                loading={resourceState.bom === 'loading'}
                initialStatusFilter={bomInitialFilter}
                initialOwnerFilter={bomInitialOwner}
                onAddBomItem={(item) => void handleAddBomItem(item)}
                onUploadCsvFile={handleUploadBomCsv}
                onSearchCatalog={query => { setCatalogQuery(query); setActiveSection('catalog') }}
                onAdjustStock={handleAdjustStock}
                onLoadAdjustmentHistory={loadAdjustmentHistory}
                onSyncJlc={() => void handleSyncJlc()}
                isSyncing={isSyncing || !!gateway?.syncing}
                quoteRevision={quoteRevision}
                onFetchPriceHistory={handleFetchPriceHistory}
              />
            )}
            {activeSection === 'catalog' && <CatalogView token={token} initialQuery={catalogQuery} loadPoints={handleFetchPriceHistory} />}
            {activeSection === 'footprints' && (
              <FootprintsView
                footprints={footprints}
                onAddFootprint={(fp) => void handleAddFootprint(fp)}
              />
            )}
            {activeSection === 'boards' && (
              <BoardsView
                boards={boards}
                bomItems={bomItems}
                marketInsights={marketInsights}
                currentMember={currentMember}
                onAddBoard={(board) => void handleAddBoard(board)}
                onRenameBoard={handleRenameBoard}
                onRecordBuild={handleRecordBoardBuild}
                onSaveBoardBom={handleSaveBoardBom}
                onExportShortage={handleExportShortage}
                onPublishToMarket={handlePublishShortageToMarket}
                onPreviewPlan={boards => apiJson<MaterialPlanLine[]>('/studio/api/material-plan', {
                  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ boards }),
                }, token)}
                onGetVersions={id => apiJson<BomVersion[]>(`/studio/api/boards/${id}/bom-versions`, undefined, token)}
                onSyncJlc={() => void handleSyncJlc()}
                isSyncing={isSyncing || !!gateway?.syncing}
                quoteRevision={quoteRevision}
                onFetchPriceHistory={handleFetchPriceHistory}
                onRefreshMarket={() => void refreshStudioData(token, ['insights'])}
                onNavigate={setActiveSection}
              />
            )}
            {activeSection === 'plaza' && (
              <PcbPlazaView
                token={token}
                currentMember={currentMember}
                myBoards={boards}
                onNavigate={setActiveSection}
              />
            )}
            {activeSection === 'procurement' && (
              <ProcurementView
                items={procurementItems}
                boards={boards}
                bomItems={bomItems}
                onReceive={handleReceive}
                onUpdateItem={handleUpdateProcurement}
                onDeleteItem={handleDeleteProcurement}
                onBatchDeleteItems={handleBatchDeleteProcurement}
              />
            )}
            {activeSection === 'market' && (
              <MarketView
                token={token}
                currentMember={currentMember}
                pendingProcurementCount={
                  procurementItems.filter((p) => p.status === '待确认').length
                }
                onNavigate={setActiveSection}
              />
            )}
            {activeSection === 'vault' && (
              <VaultView
                token={token}
                currentMember={currentMember}
                onInventoryChanged={() =>
                  refreshStudioData(token, ['bom', 'boards', 'insights'])
                }
              />
            )}
            {activeSection === 'friends' && (
              <FriendsView
                token={token}
                currentMember={currentMember}
                socialRev={socialRev}
                onOpenFriendStash={handleOpenFriendStash}
                onSocialChanged={(acceptedMemberId) => {
                  if (acceptedMemberId) {
                    const seen = readSeenFriends(currentMember.id) ?? new Set<string>()
                    seen.add(acceptedMemberId)
                    writeSeenFriends(currentMember.id, seen)
                  }
                  void refreshSocialStatus(token, currentMember.id)
                  void refreshStudioData(token, ['members'])
                }}
                onMemberSynced={() => {
                  void apiJson<StudioMember>('/studio/api/auth/me', undefined, token)
                    .then(setCurrentMember)
                    .catch(() => undefined)
                }}
              />
            )}
            {activeSection === 'mcp' && (
              <McpView
                token={token}
                mcpStatus={mcpStatus}
                cachedApiKey={cachedMcpKey}
                loading={mcpLoading}
                onRefresh={() => refreshMcpStatus(token)}
                onRotateKey={handleRotateMcpKey}
                onRevokeKey={handleRevokeMcpKey}
                onDisconnectClients={handleDisconnectMcpClients}
                onCopyMcpPrompt={handleEnsureAndCopyMcpPrompt}
              />
            )}
            {activeSection === 'settings' && (
              <SettingsView
                currentMember={currentMember}
                token={token}
                onServerConfigChanged={handleServerChanged}
                onDataRestored={() =>
                  refreshStudioData(token, [
                    'bom',
                    'boards',
                    'insights',
                    'footprints',
                    'batches',
                  ])
                }
              />
            )}
            </ErrorBoundary>
          </main>
        </SidebarInset>
      </SidebarProvider>
      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        bomItems={bomItems}
        boards={boards}
        onNavigate={setActiveSection}
        onSearchCatalog={(q) => {
          setCatalogQuery(q)
          setActiveSection('catalog')
        }}
        onSyncJlc={() => void handleSyncJlc()}
        onCopyMcpPrompt={handleEnsureAndCopyMcpPrompt}
      />
      <Toaster />
    </TooltipProvider>
  )
}

export default App
