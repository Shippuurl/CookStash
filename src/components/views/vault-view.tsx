import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Check,
  ClipboardCopy,
  ExternalLink,
  Link2,
  Lock,
  PackageCheck,
  ReceiptText,
  Send,
  Share2,
  ShieldCheck,
  Store,
  Unlock,
  UserCheck,
  UserX,
  X,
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
import { EnhancedDataTable, type EnhancedColumnDef } from '@/components/ui/enhanced-data-table'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { apiJson, PENDING_INVITE_KEY } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import type {
  MaterialRequestRecord,
  SharedVaultBomItem,
  StudioMember,
  TradeProfile,
  UnlockedAccountInfo,
  VaultInviteItem,
  VaultMembershipIncoming,
  VaultMembershipJoined,
} from '@/types/studio'

interface VaultViewProps {
  token: string
  currentMember: StudioMember
  onInventoryChanged: () => Promise<void>
}

function extractInviteToken(raw: string): string {
  const s = raw.trim()
  if (!s) return ''
  try {
    if (s.includes('invite=')) {
      const u = new URL(
        s.startsWith('http') ? s : `https://x.local/?${s.split('?').pop()}`
      )
      return (u.searchParams.get('invite') ?? '').trim()
    }
  } catch {
    /* fallback */
  }
  return s
}

function buildOrderText(req: MaterialRequestRecord, isEn: boolean): string {
  const totalQty = req.items.reduce((s, i) => s + i.requestedQty, 0)
  const lines = req.items.map(
    (it, idx) =>
      `${idx + 1}. ${it.lcscCode} | ${it.mpn} (${it.footprintName}) × ${it.requestedQty}`
  )
  if (isEn) {
    return [
      `[CookStash Order] #${req.id} (${req.tradePlatform || 'Third-party Platform'})`,
      `Owner: ${req.ownerName} | Requester: ${req.requesterName}${req.boardName ? ` | Ref: ${req.boardName}` : ''}`,
      `------------------------------`,
      ...lines,
      `------------------------------`,
      `Total: ${req.items.length} lines / ${totalQty} pcs`,
      req.tradeOrderNo ? `Order #: ${req.tradeOrderNo}` : '',
      req.contactUnlocked && req.tradeLink ? `Link: ${req.tradeLink}` : '',
    ]
      .filter(Boolean)
      .join('\n')
  }
  return [
    `【电子料理 · ${req.tradePlatform || '第三方平台'}配料单】单号：${req.id}`,
    `料主：${req.ownerName} ｜ 申领人：${req.requesterName}${req.boardName ? ` ｜ 用途：${req.boardName}` : ''}`,
    `------------------------------`,
    ...lines,
    `------------------------------`,
    `合计：${req.items.length} 种 / ${totalQty} 颗器件`,
    req.tradeOrderNo ? `第三方订单号：${req.tradeOrderNo}` : '',
    req.contactUnlocked && req.tradeLink ? `交易链接：${req.tradeLink}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

function CounterpartyAccountBox({
  label,
  unlocked,
  account,
  onCopy,
}: {
  label: string
  unlocked?: boolean
  account?: UnlockedAccountInfo | null
  onCopy: (text: string, msg: string) => void
}) {
  const { t } = useI18n()
  if (!unlocked || !account) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-dashed bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
        <Lock className="size-3.5 shrink-0" />
        <span>
          {t(
            `${label} account & contact will unlock after this order is approved`,
            `${label}账号与联系方式将在配料单获同意后解锁显示`
          )}
        </span>
      </div>
    )
  }
  return (
    <div className="space-y-1.5 rounded-md border border-emerald-500/35 bg-emerald-50/40 px-3 py-2.5 text-xs dark:bg-emerald-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Avatar className="size-6 rounded-md">
            {account.avatarUrl && (
              <AvatarImage src={account.avatarUrl} alt={account.name} className="rounded-md" />
            )}
            <AvatarFallback className="rounded-md text-[10px]">
              {account.name.slice(0, 1).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <Unlock className="size-3.5 text-emerald-600" />
          <span className="font-medium">
            {label}: {account.name} (@{account.username})
          </span>
          {account.department && (
            <Badge variant="outline" className="text-[10px]">
              {account.department}
            </Badge>
          )}
        </div>
        {account.contactInfo && (
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              onCopy(account.contactInfo, t('Contact copied', `已复制${label}联系方式`))
            }
          >
            <ClipboardCopy className="size-3" />
            {t('Copy Contact', '复制联系方式')}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
        <span>
          {t('Contact:', '联系方式：')} {account.contactInfo || t('Not provided', '对方暂未填写')}
        </span>
        {account.tradeHandle && (
          <span>
            {account.tradePlatform || t('Platform', '第三方平台')}: {account.tradeHandle}
          </span>
        )}
        {account.tradeNote && (
          <span>
            {t('Note:', '说明：')} {account.tradeNote}
          </span>
        )}
      </div>
    </div>
  )
}

export function VaultView({ token, currentMember, onInventoryChanged }: VaultViewProps) {
  const { lang, t } = useI18n()
  const [activeTab, setActiveTab] = useState<'share' | 'browse' | 'incoming' | 'outgoing'>(() =>
    sessionStorage.getItem(PENDING_INVITE_KEY) ? 'browse' : 'share'
  )

  const [invites, setInvites] = useState<VaultInviteItem[]>([])
  const [incomingMembers, setIncomingMembers] = useState<VaultMembershipIncoming[]>([])
  const [joinedVaults, setJoinedVaults] = useState<VaultMembershipJoined[]>([])
  const [incomingRequests, setIncomingRequests] = useState<MaterialRequestRecord[]>([])
  const [outgoingRequests, setOutgoingRequests] = useState<MaterialRequestRecord[]>([])

  const [tradePlatform, setTradePlatform] = useState('')
  const [tradeHandle, setTradeHandle] = useState('')
  const [tradeUrl, setTradeUrl] = useState('')
  const [tradeNote, setTradeNote] = useState('')

  const [inviteLabel, setInviteLabel] = useState(`${currentMember.name}'s Stash`)
  const [hidePrice, setHidePrice] = useState(true)

  const [joinInput, setJoinInput] = useState(
    () => sessionStorage.getItem(PENDING_INVITE_KEY) ?? ''
  )
  const [applyNote, setApplyNote] = useState('')
  const [invitePreview, setInvitePreview] = useState<{
    token: string
    label: string
    ownerName: string
    ownerDepartment: string
    partCount: number
    isSelf: boolean
    membershipStatus: string | null
  } | null>(null)

  const [activeVaultOwnerId, setActiveVaultOwnerId] = useState<string | null>(null)
  const [sharedVault, setSharedVault] = useState<{
    ownerId: string
    ownerName: string
    ownerDepartment: string
    canViewPrice: boolean
    tradeProfile?: TradeProfile
    items: SharedVaultBomItem[]
  } | null>(null)
  const [vaultSearch, setVaultSearch] = useState('')
  const [draftQty, setDraftQty] = useState<Record<string, number>>({})
  const [reqBoardName, setReqBoardName] = useState('')
  const [reqNote, setReqNote] = useState('')
  const [reqPlatform, setReqPlatform] = useState('')
  const [transferOnFulfill, setTransferOnFulfill] = useState(true)

  const [tradeLinkDraft, setTradeLinkDraft] = useState<Record<string, string>>({})
  const [tradeOrderDraft, setTradeOrderDraft] = useState<Record<string, string>>({})

  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const statusMeta = (
    status: string
  ): { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' } => {
    switch (status) {
      case 'pending':
        return { label: t('Pending', '待同意'), variant: 'outline' }
      case 'approved':
        return { label: t('Approved · Reserved', '已同意 · 已锁料'), variant: 'default' }
      case 'fulfilled':
        return { label: t('Fulfilled', '已发料完成'), variant: 'secondary' }
      case 'rejected':
        return { label: t('Rejected', '已拒绝'), variant: 'destructive' }
      case 'cancelled':
        return { label: t('Cancelled', '已取消'), variant: 'outline' }
      case 'revoked':
        return { label: t('Revoked', '已停权'), variant: 'destructive' }
      default:
        return { label: status, variant: 'outline' }
    }
  }

  const refreshAll = useCallback(async () => {
    try {
      const [inv, ms, reqs, tp] = await Promise.all([
        apiJson<VaultInviteItem[]>('/studio/api/vault/invites', undefined, token),
        apiJson<{
          incoming: VaultMembershipIncoming[]
          joined: VaultMembershipJoined[]
        }>('/studio/api/vault/memberships', undefined, token),
        apiJson<{
          incoming: MaterialRequestRecord[]
          outgoing: MaterialRequestRecord[]
        }>('/studio/api/material-requests', undefined, token),
        apiJson<TradeProfile>('/studio/api/vault/trade-profile', undefined, token),
      ])
      setInvites(inv)
      setIncomingMembers(ms.incoming)
      setJoinedVaults(ms.joined)
      setIncomingRequests(reqs.incoming)
      setOutgoingRequests(reqs.outgoing)
      setTradePlatform(tp.tradePlatform || '')
      setTradeHandle(tp.tradeHandle || '')
      setTradeUrl(tp.tradeUrl || '')
      setTradeNote(tp.tradeNote || '')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [token])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  async function handleSaveTradeProfile(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setNotice('')
    try {
      await apiJson(
        '/studio/api/vault/trade-profile',
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            tradePlatform: tradePlatform.trim() || t('Third-party Platform', '第三方平台'),
            tradeHandle: tradeHandle.trim(),
            tradeUrl: tradeUrl.trim(),
            tradeNote: tradeNote.trim(),
          }),
        },
        token
      )
      setNotice(t('Trade card saved.', '已保存交易名片。'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleCreateInvite(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setNotice('')
    try {
      const created = await apiJson<VaultInviteItem>(
        '/studio/api/vault/invites',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ label: inviteLabel.trim(), hidePrice, maxUses: 0 }),
        },
        token
      )
      setInvites((prev) => [created, ...prev])
      setNotice(t('Invite link created.', '已生成新的私人料库分享链接。'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleRevokeInvite(invToken: string) {
    setError('')
    await apiJson(`/studio/api/vault/invites/${invToken}/revoke`, { method: 'POST' }, token)
    await refreshAll()
  }

  function buildShareUrl(invToken: string) {
    const base = `${window.location.origin}${window.location.pathname}`
    return `${base}?invite=${encodeURIComponent(invToken)}`
  }

  async function copyText(text: string, label: string) {
    await navigator.clipboard.writeText(text).catch(() => undefined)
    setNotice(label)
  }

  async function handleLookupInvite() {
    setError('')
    setNotice('')
    const tok = extractInviteToken(joinInput)
    if (!tok) return
    try {
      const info = await apiJson<{
        token: string
        label: string
        ownerName: string
        ownerDepartment: string
        partCount: number
        isSelf: boolean
        membershipStatus: string | null
      }>(`/studio/api/vault/invite-info/${encodeURIComponent(tok)}`, undefined, token)
      setInvitePreview(info)
    } catch (err) {
      setInvitePreview(null)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleApplyJoin() {
    const tok = extractInviteToken(joinInput)
    if (!tok) return
    setError('')
    setNotice('')
    try {
      await apiJson(
        '/studio/api/vault/apply',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: tok, applyNote: applyNote.trim() }),
        },
        token
      )
      sessionStorage.removeItem(PENDING_INVITE_KEY)
      setNotice(t('Join request submitted.', '已提交加入申请，待料主同意。'))
      setInvitePreview(null)
      setJoinInput('')
      setApplyNote('')
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleUpdateMembership(
    id: string,
    patch: { status?: 'approved' | 'rejected' | 'revoked'; canViewPrice?: boolean }
  ) {
    setError('')
    await apiJson(
      `/studio/api/vault/memberships/${id}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      },
      token
    )
    await refreshAll()
  }

  async function openSharedVault(ownerId: string) {
    setActiveVaultOwnerId(ownerId)
    setDraftQty({})
    setError('')
    try {
      const data = await apiJson<{
        ownerId: string
        ownerName: string
        ownerDepartment: string
        canViewPrice: boolean
        tradeProfile?: TradeProfile
        items: SharedVaultBomItem[]
      }>(`/studio/api/vault/${ownerId}/bom`, undefined, token)
      setSharedVault(data)
      if (data.tradeProfile?.tradePlatform) {
        setReqPlatform(data.tradeProfile.tradePlatform)
      }
    } catch (err) {
      setSharedVault(null)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const filteredSharedItems = useMemo(() => {
    if (!sharedVault) return []
    const q = vaultSearch.trim().toLowerCase()
    if (!q) return sharedVault.items
    return sharedVault.items.filter(
      (it) =>
        it.lcscCode.toLowerCase().includes(q) ||
        it.mpn.toLowerCase().includes(q) ||
        it.name.toLowerCase().includes(q) ||
        it.footprintName.toLowerCase().includes(q)
    )
  }, [sharedVault, vaultSearch])

  const selectedRequestItems = useMemo(
    () =>
      Object.entries(draftQty)
        .filter(([, q]) => q > 0)
        .map(([bomItemId, qty]) => ({ bomItemId, qty })),
    [draftQty]
  )

  const sharedVaultColumns = useMemo<EnhancedColumnDef<SharedVaultBomItem>[]>(
    () => [
      {
        id: 'lcscCode',
        size: 112,
        minSize: 88,
        maxSize: 180,
        enableHiding: false,
        meta: {
          label: t('LCSC #', '料号'),
          cellClassName: 'font-mono text-xs font-medium',
        },
        header: () => <span className="truncate">{t('LCSC #', '料号')}</span>,
        cell: ({ row }) => <span className="block truncate">{row.original.lcscCode}</span>,
      },
      {
        id: 'mpnName',
        size: 240,
        minSize: 140,
        maxSize: 440,
        enableHiding: false,
        meta: {
          label: t('MPN / Name', '型号 / 名称'),
        },
        header: () => <span className="truncate">{t('MPN / Name', '型号 / 名称')}</span>,
        cell: ({ row }) => {
          const it = row.original
          return (
            <div className="min-w-0">
              <div className="truncate text-xs font-medium" title={it.mpn}>
                {it.mpn}
              </div>
              <div className="truncate text-[11px] text-muted-foreground" title={it.name}>
                {it.name}
              </div>
            </div>
          )
        },
      },
      {
        id: 'footprintName',
        size: 118,
        minSize: 80,
        maxSize: 220,
        meta: {
          label: t('Package', '封装'),
          cellClassName: 'text-xs',
        },
        header: () => <span className="truncate">{t('Package', '封装')}</span>,
        cell: ({ row }) => (
          <span className="block truncate" title={row.original.footprintName}>
            {row.original.footprintName}
          </span>
        ),
      },
      {
        id: 'availableQty',
        size: 116,
        minSize: 88,
        maxSize: 180,
        meta: {
          label: t('Avail', '可用余量'),
          align: 'right',
          cellClassName: 'font-mono text-xs tabular-nums',
        },
        header: () => <span className="truncate">{t('Avail', '可用余量')}</span>,
        cell: ({ row }) => {
          const it = row.original
          return (
            <div>
              <span
                className={
                  it.availableQty > 0
                    ? 'font-semibold text-emerald-700'
                    : 'text-muted-foreground'
                }
              >
                {it.availableQty}
              </span>
              {it.reservedQty > 0 && (
                <span className="ml-1 text-[10px] text-amber-600">
                  ({t('res', '锁')} {it.reservedQty})
                </span>
              )}
            </div>
          )
        },
      },
      {
        id: 'requestQty',
        size: 112,
        minSize: 88,
        maxSize: 180,
        meta: {
          label: t('Request', '申请数量'),
          align: 'right',
        },
        header: () => <span className="truncate">{t('Request', '申请数量')}</span>,
        cell: ({ row }) => {
          const it = row.original
          return (
            <Input
              type="number"
              min={0}
              max={it.availableQty}
              disabled={it.availableQty <= 0}
              className="ml-auto h-7 w-full max-w-20 text-right font-mono text-xs"
              value={draftQty[it.id] ?? ''}
              placeholder="0"
              onChange={(e) => {
                const v = Math.min(
                  it.availableQty,
                  Math.max(0, Number.parseInt(e.target.value, 10) || 0)
                )
                setDraftQty((prev) => ({ ...prev, [it.id]: v }))
              }}
            />
          )
        },
      },
    ],
    [draftQty, t]
  )

  async function handleSubmitMaterialRequest() {
    if (!sharedVault || selectedRequestItems.length === 0) return
    setError('')
    setNotice('')
    try {
      await apiJson(
        '/studio/api/material-requests',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            vaultOwnerId: sharedVault.ownerId,
            boardName: reqBoardName.trim(),
            note: reqNote.trim(),
            tradePlatform: reqPlatform.trim() || t('Third-party Platform', '第三方平台'),
            transferToRequester: true,
            items: selectedRequestItems,
          }),
        },
        token
      )
      setDraftQty({})
      setReqBoardName('')
      setReqNote('')
      setNotice(
        t(
          `Order sent to ${sharedVault.ownerName} (${selectedRequestItems.length} parts).`,
          `已向 ${sharedVault.ownerName} 发送配料单（${selectedRequestItems.length} 种物料）。`
        )
      )
      await refreshAll()
      setActiveTab('outgoing')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleRequestDecision(
    requestId: string,
    action: 'approve' | 'reject' | 'fulfill' | 'cancel'
  ) {
    setError('')
    setNotice('')
    try {
      const linkOverride = tradeLinkDraft[requestId]
      await apiJson(
        `/studio/api/material-requests/${requestId}/decision`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action,
            tradeLink: linkOverride !== undefined ? linkOverride : undefined,
            transferToRequester: transferOnFulfill,
          }),
        },
        token
      )
      const actionLabels = {
        approve: t(
          'Approved & stock reserved. Both parties can now view account & contact details.',
          '已同意并锁料，双方现可查看对方账号与联系方式。'
        ),
        reject: t('Order rejected.', '已拒绝该配料单。'),
        fulfill: t('Fulfilled and stock deducted.', '已确认发料并自动扣减库存。'),
        cancel: t('Cancelled and reservation released.', '已取消配料单并释放预占库存。'),
      }
      setNotice(actionLabels[action])
      await refreshAll()
      await onInventoryChanged()
      if (activeVaultOwnerId) {
        void openSharedVault(activeVaultOwnerId)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleSaveTradeMeta(req: MaterialRequestRecord) {
    setError('')
    setNotice('')
    try {
      await apiJson(
        `/studio/api/material-requests/${req.id}/trade`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            tradeLink: tradeLinkDraft[req.id] ?? req.tradeLink,
            tradeOrderNo: tradeOrderDraft[req.id] ?? req.tradeOrderNo,
          }),
        },
        token
      )
      setNotice(t(`Updated order ${req.id}.`, `已更新配料单 ${req.id} 的交易信息。`))
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const pendingMemberCount = incomingMembers.filter((m) => m.status === 'pending').length
  const pendingReqCount = incomingRequests.filter(
    (r) => r.status === 'pending' || r.status === 'approved'
  ).length

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">
          {t('Shared Stashes & Orders', '共享料库与配单')}
        </h1>
      </div>

      {notice && (
        <div className="flex items-center justify-between rounded-md border border-emerald-500/40 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
          <span>{notice}</span>
          <Button variant="ghost" size="xs" onClick={() => setNotice('')}>
            {t('Dismiss', '关闭')}
          </Button>
        </div>
      )}
      {error && (
        <div className="flex items-center justify-between rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <span>{error}</span>
          <Button variant="ghost" size="xs" onClick={() => setError('')}>
            {t('Dismiss', '关闭')}
          </Button>
        </div>
      )}

      <Tabs
        className="w-full min-w-0"
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as typeof activeTab)}
      >
        <TabsList>
          <TabsTrigger value="share">
            {t('Share & Trade Card', '我的分享与交易名片')}{' '}
            {pendingMemberCount > 0 ? `(${pendingMemberCount})` : ''}
          </TabsTrigger>
          <TabsTrigger value="browse">
            {t('Browse Stashes', '浏览共享料库')} (
            {joinedVaults.filter((j) => j.status === 'approved').length})
          </TabsTrigger>
          <TabsTrigger value="incoming">
            {t('Incoming Orders', '收到的配料单')}{' '}
            {pendingReqCount > 0 ? `(${pendingReqCount})` : ''}
          </TabsTrigger>
          <TabsTrigger value="outgoing">
            {t('Sent Orders', '发出的配料单')} ({outgoingRequests.length})
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Trade profile + Invites + Membership approvals */}
        <TabsContent value="share" className="mt-4 space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Store className="size-4" />
                {t('Trade Card', '第三方交易名片')}
              </CardTitle>
              <CardDescription>
                {t(
                  'Configure your platform handle and link (also editable from your avatar menu).',
                  '配置你的第三方交易入口（也可点击左下角头像同步编辑个人资料与联系方式）。'
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => void handleSaveTradeProfile(e)}
                className="grid gap-3 md:grid-cols-4"
              >
                <div className="space-y-1.5">
                  <Label htmlFor="tp-plat">{t('Platform', '常用交易平台')}</Label>
                  <Input
                    id="tp-plat"
                    value={tradePlatform}
                    onChange={(e) => setTradePlatform(e.target.value)}
                    placeholder={t('Third-party Platform', '第三方平台')}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="tp-handle">{t('Handle / Store', '平台账号 / 店铺名')}</Label>
                  <Input
                    id="tp-handle"
                    value={tradeHandle}
                    onChange={(e) => setTradeHandle(e.target.value)}
                    placeholder={t('Your handle on platform', '输入平台账号或店铺名')}
                  />
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <Label htmlFor="tp-url">{t('Listing / Store URL', '主页 / 专拍链接')}</Label>
                  <Input
                    id="tp-url"
                    className="font-mono text-xs"
                    value={tradeUrl}
                    onChange={(e) => setTradeUrl(e.target.value)}
                    placeholder="https://..."
                  />
                </div>
                <div className="space-y-1.5 md:col-span-3">
                  <Label htmlFor="tp-note">{t('Shipping & Trade Notes', '交易与发货说明')}</Label>
                  <Input
                    id="tp-note"
                    value={tradeNote}
                    onChange={(e) => setTradeNote(e.target.value)}
                    placeholder={t('e.g. Ships within 48h', '如：确认料单后 48 小时内发货')}
                  />
                </div>
                <div className="flex items-end">
                  <Button type="submit" className="w-full">
                    {t('Save Trade Card', '保存交易名片')}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Share2 className="size-4" />
                  {t('Share Stash Link', '生成私人料库分享链接')}
                </CardTitle>
                <CardDescription>
                  {t(
                    'Recipients apply to view your available parts and send material requests.',
                    '对方通过链接申请并获你同意后可查看库存并发起配单。'
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <form onSubmit={(e) => void handleCreateInvite(e)} className="space-y-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="inv-label">{t('Link Label', '链接备注名称')}</Label>
                    <Input
                      id="inv-label"
                      value={inviteLabel}
                      onChange={(e) => setInviteLabel(e.target.value)}
                      placeholder={t('e.g. Lab Spare Parts', '例如：余料分享链接')}
                    />
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={hidePrice}
                      onChange={(e) => setHidePrice(e.target.checked)}
                    />
                    <span>
                      {t(
                        'Hide purchase cost & drawer locations',
                        '隐藏进货成本与库位（仅展示料号、型号、封装与可用余量）'
                      )}
                    </span>
                  </label>
                  <Button type="submit" size="sm">
                    <Link2 />
                    {t('Create Invite Link', '生成分享链接')}
                  </Button>
                </form>

                <div className="space-y-2 border-t pt-3">
                  <div className="text-xs font-medium text-muted-foreground">
                    {t('Active Links', '已生成的链接')}
                  </div>
                  {invites.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t('No links yet', '暂无分享链接')}</p>
                  ) : (
                    invites.map((inv) => (
                      <div
                        key={inv.token}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-medium">
                            <span>{inv.label}</span>
                            {inv.revoked ? (
                              <Badge variant="destructive" className="text-[10px]">
                                {t('Revoked', '已作废')}
                              </Badge>
                            ) : (
                              <Badge variant="secondary" className="text-[10px]">
                                {t(`Active · ${inv.usedCount} used`, `有效 · 已申请 ${inv.usedCount} 次`)}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                            {buildShareUrl(inv.token)}
                          </div>
                        </div>
                        {!inv.revoked && (
                          <div className="flex gap-1">
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() =>
                                void copyText(
                                  buildShareUrl(inv.token),
                                  t('Invite link copied', '已复制分享链接')
                                )
                              }
                            >
                              <ClipboardCopy className="size-3" />
                              {t('Copy', '复制链接')}
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => void handleRevokeInvite(inv.token)}
                            >
                              {t('Revoke', '作废')}
                            </Button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <ShieldCheck className="size-4" />
                  {t('Access Approvals', '私人料库访问审批')}
                </CardTitle>
                <CardDescription>
                  {t(
                    'Approved members can browse your available stock and request parts.',
                    '审批通过的成员才能查看你的可用库存并发起配料单。'
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {incomingMembers.length === 0 ? (
                  <p className="py-6 text-center text-xs text-muted-foreground">
                    {t('No access requests yet', '暂无人申请加入你的私人料库')}
                  </p>
                ) : (
                  incomingMembers.map((ms) => {
                    const st = statusMeta(ms.status)
                    return (
                      <div
                        key={ms.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-xs"
                      >
                        <div>
                          <div className="flex items-center gap-1.5 font-medium">
                            <span>
                              {ms.guestName} (@{ms.guestUsername})
                            </span>
                            <Badge variant={st.variant} className="text-[10px]">
                              {st.label}
                            </Badge>
                          </div>
                          <div className="mt-0.5 text-muted-foreground">
                            {ms.guestDepartment} · {ms.applyNote || t('No note', '无说明')}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {ms.status === 'pending' && (
                            <>
                              <Button
                                size="xs"
                                onClick={() =>
                                  void handleUpdateMembership(ms.id, { status: 'approved' })
                                }
                              >
                                <UserCheck className="size-3.5" />
                                {t('Approve', '同意')}
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  void handleUpdateMembership(ms.id, { status: 'rejected' })
                                }
                              >
                                <UserX className="size-3.5" />
                                {t('Reject', '拒绝')}
                              </Button>
                            </>
                          )}
                          {ms.status === 'approved' && (
                            <>
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  void handleUpdateMembership(ms.id, {
                                    canViewPrice: !ms.canViewPrice,
                                  })
                                }
                              >
                                {ms.canViewPrice
                                  ? t('Hide Price', '隐藏参考价')
                                  : t('Show Price', '开放参考价')}
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() =>
                                  void handleUpdateMembership(ms.id, { status: 'revoked' })
                                }
                              >
                                {t('Revoke', '停权')}
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Tab 2: Join & Browse shared stashes */}
        <TabsContent value="browse" className="mt-4 space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                {t('Join a Shared Stash', '通过分享链接申请加入私人料库')}
              </CardTitle>
              <CardDescription>
                {t(
                  'Paste an invite URL or token to apply for access.',
                  '粘贴料主发来的分享链接或邀请码，提交申请后等待同意。'
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  placeholder={t('Paste invite URL (?invite=...) or token', '粘贴分享链接（?invite=...）或邀请 Token')}
                  value={joinInput}
                  onChange={(e) => setJoinInput(e.target.value)}
                  className="font-mono text-xs"
                />
                <Button
                  variant="outline"
                  onClick={() => void handleLookupInvite()}
                  className="shrink-0"
                >
                  {t('Look Up', '识别链接')}
                </Button>
              </div>

              {invitePreview && (
                <div className="space-y-3 rounded-md border bg-muted/30 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-medium">
                        {invitePreview.ownerName} · {invitePreview.label}
                      </div>
                      <div className="text-muted-foreground">
                        {invitePreview.ownerDepartment} ·{' '}
                        {t(`${invitePreview.partCount} parts`, `在库料号 ${invitePreview.partCount} 种`)}
                      </div>
                    </div>
                    {invitePreview.membershipStatus && (
                      <Badge variant="secondary">
                        {statusMeta(invitePreview.membershipStatus).label}
                      </Badge>
                    )}
                  </div>

                  {!invitePreview.isSelf && invitePreview.membershipStatus !== 'approved' && (
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        placeholder={t('Add a short note (optional)', '填写申请说明')}
                        value={applyNote}
                        onChange={(e) => setApplyNote(e.target.value)}
                      />
                      <Button onClick={() => void handleApplyJoin()} className="shrink-0">
                        {t('Request Access', '提交加入申请')}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">{t('Joined Stashes', '我加入的私人料库')}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {joinedVaults.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t('Not joined any stash yet', '暂未加入他人料库')}
                  </p>
                ) : (
                  joinedVaults.map((v) => {
                    const st = statusMeta(v.status)
                    const isApproved = v.status === 'approved'
                    return (
                      <button
                        key={v.id}
                        type="button"
                        disabled={!isApproved}
                        onClick={() => void openSharedVault(v.vaultOwnerId)}
                        className={`w-full rounded-md border p-2.5 text-left text-xs transition-colors ${
                          activeVaultOwnerId === v.vaultOwnerId
                            ? 'border-primary bg-primary/5'
                            : 'hover:bg-muted/40'
                        } disabled:cursor-not-allowed disabled:opacity-60`}
                      >
                        <div className="flex items-center justify-between gap-1 font-medium">
                          <span>{v.ownerName}</span>
                          <Badge variant={st.variant} className="text-[10px]">
                            {st.label}
                          </Badge>
                        </div>
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          {v.ownerDepartment} · {t(`${v.partCount} parts`, `${v.partCount} 种物料`)}
                        </div>
                      </button>
                    )
                  })
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">
                      {sharedVault
                        ? t(`${sharedVault.ownerName}'s Stash`, `${sharedVault.ownerName} 的料库详情`)
                        : t('Select an approved stash', '选择左侧已授权料库')}
                    </CardTitle>
                    <CardDescription>
                      {sharedVault
                        ? t(
                            `${sharedVault.items.length} parts · enter quantities to send a material order`,
                            `共 ${sharedVault.items.length} 种料号 · 填写需求数量后发送配料单`
                          )
                        : t('Pick an approved stash on the left', '点击已通过审批的私人料库查看余量并配单')}
                    </CardDescription>
                  </div>
                  {sharedVault && (
                    <Input
                      className="w-56"
                      placeholder={t('Filter LCSC / MPN / package…', '搜料号 / 型号 / 封装…')}
                      value={vaultSearch}
                      onChange={(e) => setVaultSearch(e.target.value)}
                    />
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {sharedVault && (
                  <>
                    <EnhancedDataTable
                      tableId="vault-shared"
                      data={filteredSharedItems}
                      columns={sharedVaultColumns}
                      getRowId={(it) => it.id}
                      tableContainerClassName="max-h-96 overflow-y-auto"
                      emptyState={t('No shared parts found.', '共享仓暂无匹配物料')}
                    />

                    <div className="grid gap-2 rounded-md border bg-muted/30 p-3 sm:grid-cols-4">
                      <Input
                        placeholder={t('Trade platform', '交易平台')}
                        value={reqPlatform}
                        onChange={(e) => setReqPlatform(e.target.value)}
                      />
                      <Input
                        placeholder={t('Reference (optional)', '用途备注（可选）')}
                        value={reqBoardName}
                        onChange={(e) => setReqBoardName(e.target.value)}
                      />
                      <Input
                        placeholder={t('Note (optional)', '给料主留言（可选）')}
                        value={reqNote}
                        onChange={(e) => setReqNote(e.target.value)}
                      />
                      <Button
                        disabled={selectedRequestItems.length === 0}
                        onClick={() => void handleSubmitMaterialRequest()}
                      >
                        <Send />
                        {t(
                          `Send Order (${selectedRequestItems.length})`,
                          `发送配料单 (${selectedRequestItems.length} 项)`
                        )}
                      </Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Tab 3: Incoming orders */}
        <TabsContent value="incoming" className="mt-4 space-y-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={transferOnFulfill}
              onChange={(e) => setTransferOnFulfill(e.target.checked)}
            />
            <span>
              {t(
                'Transfer fulfilled quantities directly into the requester’s stash',
                '确认发料时同步转入对方库存'
              )}
            </span>
          </label>

          {incomingRequests.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center text-xs text-muted-foreground">
                {t('No incoming orders yet', '暂未收到他人发来的配料单')}
              </CardContent>
            </Card>
          ) : (
            incomingRequests.map((req) => {
              const st = statusMeta(req.status)
              return (
                <Card key={req.id}>
                  <CardHeader className="pb-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
                          <span>{t(`From ${req.requesterName}`, `申请方：${req.requesterName}`)}</span>
                          <Badge variant="secondary">
                            {req.tradePlatform || t('Third-party Platform', '第三方平台')}
                          </Badge>
                          {req.boardName && <Badge variant="outline">{req.boardName}</Badge>}
                          <Badge variant={st.variant}>{st.label}</Badge>
                        </CardTitle>
                        <CardDescription className="mt-1 font-mono text-[11px]">
                          #{req.id} · {req.note || t('No note', '无留言')} · {req.createdAt}
                        </CardDescription>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            void copyText(
                              buildOrderText(req, lang === 'en'),
                              t('Order summary copied', '已复制配料单文案')
                            )
                          }
                        >
                          <ReceiptText className="size-3.5" />
                          {t('Copy Summary', '复制配单文案')}
                        </Button>
                        {req.status === 'pending' && (
                          <>
                            <Button
                              size="xs"
                              variant="secondary"
                              onClick={() => void handleRequestDecision(req.id, 'approve')}
                            >
                              <Check className="size-3.5" />
                              {t('Approve & Reserve', '同意并锁料')}
                            </Button>
                            <Button
                              size="xs"
                              onClick={() => void handleRequestDecision(req.id, 'fulfill')}
                            >
                              <PackageCheck className="size-3.5" />
                              {t('Fulfill Now', '直接发料扣库存')}
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => void handleRequestDecision(req.id, 'reject')}
                            >
                              <X className="size-3.5" />
                              {t('Reject', '拒绝')}
                            </Button>
                          </>
                        )}
                        {req.status === 'approved' && (
                          <>
                            <Button
                              size="xs"
                              onClick={() => void handleRequestDecision(req.id, 'fulfill')}
                            >
                              <PackageCheck className="size-3.5" />
                              {t('Confirm Fulfill', '确认发料扣库存')}
                            </Button>
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => void handleRequestDecision(req.id, 'cancel')}
                            >
                              {t('Cancel & Release', '取消并释放锁料')}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <CounterpartyAccountBox
                      label={t('Requester', '对方')}
                      unlocked={req.contactUnlocked}
                      account={req.requesterAccount}
                      onCopy={(text, msg) => void copyText(text, msg)}
                    />

                    <div className="flex flex-wrap gap-1.5">
                      {req.items.map((it) => (
                        <Badge key={it.id} variant="secondary" className="font-mono text-xs">
                          {it.lcscCode} · {it.mpn} × {it.requestedQty}
                        </Badge>
                      ))}
                    </div>

                    {req.contactUnlocked && (
                      <div className="grid gap-2 rounded-md border bg-muted/30 p-2.5 text-xs sm:grid-cols-[1fr_1fr_auto]">
                        <Input
                          className="h-8 bg-background font-mono text-xs"
                          placeholder={t('Listing / checkout URL', '粘贴交易链接或口令')}
                          value={tradeLinkDraft[req.id] ?? req.tradeLink}
                          onChange={(e) =>
                            setTradeLinkDraft((prev) => ({ ...prev, [req.id]: e.target.value }))
                          }
                        />
                        <Input
                          className="h-8 bg-background font-mono text-xs"
                          placeholder={t('External order #', '第三方订单号')}
                          value={tradeOrderDraft[req.id] ?? req.tradeOrderNo}
                          onChange={(e) =>
                            setTradeOrderDraft((prev) => ({ ...prev, [req.id]: e.target.value }))
                          }
                        />
                        <Button
                          size="xs"
                          variant="outline"
                          className="h-8"
                          onClick={() => void handleSaveTradeMeta(req)}
                        >
                          {t('Save', '保存交易信息')}
                        </Button>
                      </div>
                    )}
                  </CardContent>
                </Card>
              )
            })
          )}
        </TabsContent>

        {/* Tab 4: Outgoing orders */}
        <TabsContent value="outgoing" className="mt-4 space-y-3">
          {outgoingRequests.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center text-xs text-muted-foreground">
                {t('No outgoing orders yet', '暂无发出的配料单')}
              </CardContent>
            </Card>
          ) : (
            outgoingRequests.map((req) => {
              const st = statusMeta(req.status)
              return (
                <Card key={req.id}>
                  <CardHeader className="pb-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
                          <span>{t(`To ${req.ownerName}`, `向 ${req.ownerName} 配料`)}</span>
                          <Badge variant="secondary">
                            {req.tradePlatform || t('Third-party Platform', '第三方平台')}
                          </Badge>
                          {req.boardName && <Badge variant="outline">{req.boardName}</Badge>}
                          <Badge variant={st.variant}>{st.label}</Badge>
                        </CardTitle>
                        <CardDescription className="mt-1 font-mono text-[11px]">
                          #{req.id} · {req.note || t('No note', '无留言')} · {req.createdAt}
                        </CardDescription>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            void copyText(
                              buildOrderText(req, lang === 'en'),
                              t('Order summary copied', '已复制配料单文案')
                            )
                          }
                        >
                          <ReceiptText className="size-3.5" />
                          {t('Copy Summary', '复制配单文案')}
                        </Button>
                        {req.contactUnlocked &&
                          req.tradeLink &&
                          /^https?:\/\//i.test(req.tradeLink) && (
                            <Button
                              size="xs"
                              variant="secondary"
                              nativeButton={false}
                              render={
                                <a href={req.tradeLink} target="_blank" rel="noreferrer" />
                              }
                            >
                              {t('Open Link', '打开交易链接')}
                              <ExternalLink className="size-3" />
                            </Button>
                          )}
                        {(req.status === 'pending' || req.status === 'approved') && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => void handleRequestDecision(req.id, 'cancel')}
                          >
                            {t('Withdraw', '撤回配料单')}
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <CounterpartyAccountBox
                      label={t('Seller', '料主')}
                      unlocked={req.contactUnlocked}
                      account={req.ownerAccount}
                      onCopy={(text, msg) => void copyText(text, msg)}
                    />

                    <div className="flex flex-wrap gap-1.5">
                      {req.items.map((it) => (
                        <Badge key={it.id} variant="secondary" className="font-mono text-xs">
                          {it.lcscCode} · {it.mpn} × {it.requestedQty}
                        </Badge>
                      ))}
                    </div>

                    {req.contactUnlocked && (
                      <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-2.5 text-xs sm:flex-row sm:items-center">
                        {req.tradeLink && (
                          <Button
                            size="xs"
                            variant="outline"
                            className="shrink-0"
                            onClick={() =>
                              void copyText(req.tradeLink, t('Link copied', '已复制交易链接'))
                            }
                          >
                            <ClipboardCopy className="size-3" />
                            {t('Copy Link', '复制交易链接')}
                          </Button>
                        )}
                        <Input
                          className="h-8 bg-background font-mono text-xs"
                          placeholder={t('Enter external order # after checkout', '下单后可在此回填第三方订单号')}
                          value={tradeOrderDraft[req.id] ?? req.tradeOrderNo}
                          onChange={(e) =>
                            setTradeOrderDraft((prev) => ({ ...prev, [req.id]: e.target.value }))
                          }
                        />
                        <Button
                          size="xs"
                          className="h-8 shrink-0"
                          onClick={() => void handleSaveTradeMeta(req)}
                        >
                          {t('Save Order #', '回填订单号')}
                        </Button>
                      </div>
                    )}
                  </CardContent>
                </Card>
              )
            })
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}
