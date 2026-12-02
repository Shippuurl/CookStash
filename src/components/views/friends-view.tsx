import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Ban,
  Camera,
  Check,
  ExternalLink,
  Globe,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Unlock,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { apiJson, resolveApiUrl } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import type {
  FriendshipEntry,
  PublicProfile,
  SocialLinkItem,
  StudioMember,
  TradeProfileDetail,
} from '@/types/studio'

interface FriendsViewProps {
  token: string
  currentMember: StudioMember
  onMemberSynced?: () => void
}

const PLATFORM_LABELS: Record<string, string> = {
  bilibili: 'Bilibili',
  douyin: 'Douyin',
  github: 'GitHub',
  oshwhub: 'OSHWHub',
  youtube: 'YouTube',
  other: 'Link',
}

export function FriendsView({ token, currentMember, onMemberSynced }: FriendsViewProps) {
  const { t } = useI18n()
  const [tab, setTab] = useState('friends')
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  // Own two-layer profiles
  const [myPublic, setMyPublic] = useState<PublicProfile | null>(null)
  const [pubName, setPubName] = useState(currentMember.name)
  const [pubDept, setPubDept] = useState(currentMember.department)
  const [pubBio, setPubBio] = useState('')
  const [pubTagsText, setPubTagsText] = useState('')
  const [pubLinks, setPubLinks] = useState<SocialLinkItem[]>([])
  const [savingPub, setSavingPub] = useState(false)
  const [uploadingAvatar, setUploadingAvatar] = useState(false)
  const avatarInputRef = useRef<HTMLInputElement>(null)

  const [trIm, setTrIm] = useState('')
  const [trPlatform, setTrPlatform] = useState('')
  const [trHandle, setTrHandle] = useState('')
  const [trUrl, setTrUrl] = useState('')
  const [trRegion, setTrRegion] = useState('')
  const [trNotes, setTrNotes] = useState('')
  const [trVisibility, setTrVisibility] = useState<'friends_only' | 'friends_or_deal'>('friends_or_deal')
  const [savingTrade, setSavingTrade] = useState(false)

  // Friendships
  const [friends, setFriends] = useState<FriendshipEntry[]>([])
  const [incoming, setIncoming] = useState<FriendshipEntry[]>([])
  const [outgoing, setOutgoing] = useState<FriendshipEntry[]>([])
  const [blocked, setBlocked] = useState<FriendshipEntry[]>([])

  // Discover users
  const [searchQ, setSearchQ] = useState('')
  const [directory, setDirectory] = useState<PublicProfile[]>([])
  const [requestTarget, setRequestTarget] = useState<PublicProfile | null>(null)
  const [requestNote, setRequestNote] = useState('')
  const [busyAction, setBusyAction] = useState('')

  // Trade profile reveal modal
  const [tradeModalUser, setTradeModalUser] = useState<PublicProfile | null>(null)
  const [revealedTrade, setRevealedTrade] = useState<TradeProfileDetail | null>(null)
  const [tradeModalErr, setTradeModalErr] = useState('')

  const loadAll = useCallback(async () => {
    setErr('')
    try {
      const [meRes, frRes, dirRes] = await Promise.all([
        apiJson<{ publicProfile: PublicProfile; tradeProfile: TradeProfileDetail }>(
          '/studio/api/social/me',
          undefined,
          token
        ),
        apiJson<{
          friends: FriendshipEntry[]
          incoming: FriendshipEntry[]
          outgoing: FriendshipEntry[]
          blocked: FriendshipEntry[]
        }>('/studio/api/social/friends', undefined, token),
        apiJson<PublicProfile[]>(
          `/studio/api/social/users${searchQ.trim() ? `?q=${encodeURIComponent(searchQ.trim())}` : ''}`,
          undefined,
          token
        ),
      ])
      setMyPublic(meRes.publicProfile)
      setPubName(meRes.publicProfile.name)
      setPubDept(meRes.publicProfile.department)
      setPubBio(meRes.publicProfile.bio)
      setPubTagsText(meRes.publicProfile.tags.join(', '))
      setPubLinks(meRes.publicProfile.socialLinks)

      setTrIm(meRes.tradeProfile.wechatOrIm)
      setTrPlatform(meRes.tradeProfile.tradePlatform)
      setTrHandle(meRes.tradeProfile.tradeHandle)
      setTrUrl(meRes.tradeProfile.tradeUrl)
      setTrRegion(meRes.tradeProfile.shippingRegion)
      setTrNotes(meRes.tradeProfile.tradeNotes)
      setTrVisibility(meRes.tradeProfile.visibilityMode)

      setFriends(frRes.friends)
      setIncoming(frRes.incoming)
      setOutgoing(frRes.outgoing)
      setBlocked(frRes.blocked)
      setDirectory(dirRes.filter((u) => u.memberId !== currentMember.id))
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [token, currentMember.id, searchQ])

  useEffect(() => {
    let active = true
    void (async () => {
      if (active) await loadAll()
    })()
    return () => {
      active = false
    }
  }, [loadAll])

  async function handleAvatarUpload(file: File | null) {
    if (!file) return
    setUploadingAvatar(true)
    setErr('')
    setMsg('')
    try {
      const form = new FormData()
      form.append('file', file)
      await apiJson<{ imageId: string; avatarUrl: string }>(
        '/studio/api/social/avatar',
        { method: 'POST', body: form },
        token
      )
      setMsg(t('Avatar updated.', '头像已更新'))
      await loadAll()
      onMemberSynced?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setUploadingAvatar(false)
    }
  }

  async function handleSavePublic(e: React.FormEvent) {
    e.preventDefault()
    setSavingPub(true)
    setErr('')
    setMsg('')
    try {
      const tags = pubTagsText
        .split(/[,，]+/)
        .map((x) => x.trim())
        .filter(Boolean)
      const links = pubLinks.filter((l) => l.url.trim())
      const updated = await apiJson<PublicProfile>(
        '/studio/api/social/public-profile',
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: pubName.trim(),
            department: pubDept.trim(),
            bio: pubBio.trim(),
            tags,
            socialLinks: links,
          }),
        },
        token
      )
      setMyPublic(updated)
      setPubLinks(updated.socialLinks)
      setMsg(t('Public social profile saved.', '公开社交名片已保存。'))
      onMemberSynced?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingPub(false)
    }
  }

  async function handleSaveTrade(e: React.FormEvent) {
    e.preventDefault()
    setSavingTrade(true)
    setErr('')
    setMsg('')
    try {
      await apiJson<TradeProfileDetail>(
        '/studio/api/social/trade-profile',
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            wechatOrIm: trIm.trim(),
            tradePlatform: trPlatform.trim() || t('Third-party Platform', '第三方平台'),
            tradeHandle: trHandle.trim(),
            tradeUrl: trUrl.trim(),
            shippingRegion: trRegion.trim(),
            tradeNotes: trNotes.trim(),
            visibilityMode: trVisibility,
          }),
        },
        token
      )
      setMsg(t('Private trade profile updated.', '好友交易信息栏已更新。'))
      onMemberSynced?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingTrade(false)
    }
  }

  async function handleSendRequest() {
    if (!requestTarget) return
    setBusyAction(requestTarget.memberId)
    setErr('')
    setMsg('')
    try {
      const res = await apiJson<{ ok: boolean; status: string }>(
        '/studio/api/social/friends/request',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            targetMemberId: requestTarget.memberId,
            note: requestNote.trim(),
          }),
        },
        token
      )
      setRequestTarget(null)
      setRequestNote('')
      setMsg(
        res.status === 'accepted'
          ? t('Mutual request accepted — you are now friends.', '双方互申已自动成为好友。')
          : t('Friend request sent.', '好友申请已发送。')
      )
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyAction('')
    }
  }

  async function handleRespond(memberId: string, decision: 'accept' | 'reject') {
    setBusyAction(memberId)
    setErr('')
    try {
      await apiJson(
        `/studio/api/social/friends/${encodeURIComponent(memberId)}/respond`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ decision }),
        },
        token
      )
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyAction('')
    }
  }

  async function handleRemoveOrBlock(memberId: string, block: boolean) {
    setBusyAction(memberId)
    setErr('')
    setMsg('')
    try {
      await apiJson(
        `/studio/api/social/friends/${encodeURIComponent(memberId)}?block=${block ? 'true' : 'false'}`,
        { method: 'DELETE' },
        token
      )
      setMsg(
        block
          ? t('Blocked.', '已拉黑')
          : t('Friend removed.', '已解除好友')
      )
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyAction('')
    }
  }

  async function handleUnblock(memberId: string) {
    setBusyAction(memberId)
    setErr('')
    try {
      await apiJson(
        `/studio/api/social/friends/${encodeURIComponent(memberId)}/unblock`,
        { method: 'POST' },
        token
      )
      await loadAll()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyAction('')
    }
  }

  async function openTradeCard(profile: PublicProfile) {
    setTradeModalUser(profile)
    setRevealedTrade(null)
    setTradeModalErr('')
    try {
      const data = await apiJson<TradeProfileDetail>(
        `/studio/api/social/users/${encodeURIComponent(profile.memberId)}/trade`,
        undefined,
        token
      )
      setRevealedTrade(data)
    } catch (e) {
      setTradeModalErr(e instanceof Error ? e.message : String(e))
    }
  }

  const avatarSrc = myPublic?.avatarUrl ? resolveApiUrl(myPublic.avatarUrl) : ''

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-xl font-semibold tracking-tight">
          {t('Friends', '好友')}
        </h1>
        <div className="flex items-center gap-2">
          <Badge variant="secondary">
            <Users className="mr-1 size-3.5" />
            {t(`${friends.length} Friends`, `${friends.length} 位好友`)}
          </Badge>
          {incoming.length > 0 && (
            <Badge variant="default">
              {t(`${incoming.length} Incoming`, `${incoming.length} 条新申请`)}
            </Badge>
          )}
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

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList>
          <TabsTrigger value="friends">
            {t(`Friends (${friends.length})`, `好友 (${friends.length})`)}
          </TabsTrigger>
          <TabsTrigger value="requests">
            {t(
              `Requests (${incoming.length + outgoing.length})`,
              `申请 (${incoming.length + outgoing.length})`
            )}
          </TabsTrigger>
          <TabsTrigger value="discover">
            {t('Discover', '发现')}
          </TabsTrigger>
          <TabsTrigger value="profiles">
            {t('My Card', '名片')}
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Accepted Friends */}
        <TabsContent value="friends" className="space-y-4">
          {loading ? (
            <div className="text-sm text-muted-foreground">{t('Loading…', '加载中…')}</div>
          ) : friends.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
                <Users className="size-8 text-muted-foreground/60" />
                <div className="space-y-1">
                  <p className="text-sm font-medium">{t('No friends yet', '暂无双向好友')}</p>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      'Find hardware makers in Discover or PCB Plaza and send a friend request.',
                      '前往「发现料理人」或「PCB 广场」添加好友，互认后即可实时查看对方交易栏。'
                    )}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setTab('discover')}>
                  <UserPlus className="size-4" />
                  {t('Discover Makers', '去发现料理人')}
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {friends.map((entry) => (
                <Card key={entry.id}>
                  <CardHeader className="pb-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <Avatar className="size-11 rounded-xl">
                          {entry.profile.avatarUrl && (
                            <AvatarImage
                              src={resolveApiUrl(entry.profile.avatarUrl)}
                              alt={entry.profile.name}
                            />
                          )}
                          <AvatarFallback className="rounded-xl">
                            {entry.profile.initials}
                          </AvatarFallback>
                        </Avatar>
                        <div>
                          <CardTitle className="text-base">{entry.profile.name}</CardTitle>
                          <CardDescription className="text-xs">
                            @{entry.profile.username}
                            {entry.profile.department ? ` · ${entry.profile.department}` : ''}
                          </CardDescription>
                        </div>
                      </div>
                      <Badge variant="secondary" className="gap-1 text-[11px]">
                        <UserCheck className="size-3" />
                        {t('Friend', '互为好友')}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    {entry.profile.bio && (
                      <p className="text-muted-foreground">{entry.profile.bio}</p>
                    )}
                    {entry.profile.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {entry.profile.tags.map((tg) => (
                          <Badge key={tg} variant="outline" className="text-[10px] font-normal">
                            {tg}
                          </Badge>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        size="xs"
                        variant="default"
                        onClick={() => void openTradeCard(entry.profile)}
                      >
                        <Unlock className="size-3.5" />
                        {t('View Trade Profile', '查看交易信息栏')}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busyAction === entry.memberId}
                        onClick={() => void handleRemoveOrBlock(entry.memberId, false)}
                      >
                        <UserMinus className="size-3.5" />
                        {t('Unfriend', '解除好友')}
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        disabled={busyAction === entry.memberId}
                        onClick={() => void handleRemoveOrBlock(entry.memberId, true)}
                      >
                        <Ban className="size-3.5" />
                        {t('Block', '拉黑')}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          {blocked.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">{t('Blocked Users', '黑名单')}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {blocked.map((b) => (
                  <div
                    key={b.id}
                    className="flex items-center justify-between rounded-md border px-3 py-2 text-xs"
                  >
                    <span>
                      {b.profile.name} (@{b.profile.username})
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busyAction === b.memberId}
                      onClick={() => void handleUnblock(b.memberId)}
                    >
                      {t('Unblock', '解除拉黑')}
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Tab 2: Pending Requests */}
        <TabsContent value="requests" className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {t(`Incoming Requests (${incoming.length})`, `收到的好友申请 (${incoming.length})`)}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {incoming.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('No pending incoming requests.', '暂无待处理的收件申请。')}
                </p>
              ) : (
                incoming.map((req) => (
                  <div key={req.id} className="space-y-2 rounded-lg border p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">
                        {req.profile.name} (@{req.profile.username})
                      </span>
                      <span className="text-[11px] text-muted-foreground">{req.updatedAt}</span>
                    </div>
                    {req.note && <p className="text-muted-foreground">{req.note}</p>}
                    <div className="flex gap-2">
                      <Button
                        size="xs"
                        disabled={busyAction === req.memberId}
                        onClick={() => void handleRespond(req.memberId, 'accept')}
                      >
                        <Check className="size-3.5" />
                        {t('Accept', '同意互加')}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busyAction === req.memberId}
                        onClick={() => void handleRespond(req.memberId, 'reject')}
                      >
                        <X className="size-3.5" />
                        {t('Decline', '拒绝')}
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {t(`Sent Requests (${outgoing.length})`, `发出的申请 (${outgoing.length})`)}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {outgoing.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('No outgoing requests.', '暂无等待对方通过的申请。')}
                </p>
              ) : (
                outgoing.map((req) => (
                  <div key={req.id} className="flex items-center justify-between rounded-lg border p-3 text-xs">
                    <div>
                      <div className="font-medium">
                        {req.profile.name} (@{req.profile.username})
                      </div>
                      {req.note && <div className="text-muted-foreground">{req.note}</div>}
                    </div>
                    <Badge variant="outline">{t('Pending', '待确认')}</Badge>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: Discover Makers */}
        <TabsContent value="discover" className="space-y-4">
          <div className="flex max-w-md items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
              <Input
                className="pl-8"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder={t('Search makers by name, bio, or tags…', '按昵称、简介或领域标签搜索料理人…')}
              />
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {directory.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('No other makers found on this node.', '当前节点暂无其他成员。')}
              </p>
            ) : (
              directory.map((u) => (
                <Card key={u.memberId}>
                  <CardHeader className="pb-2">
                    <div className="flex items-center gap-3">
                      <Avatar className="size-10 rounded-xl">
                        {u.avatarUrl && (
                          <AvatarImage src={resolveApiUrl(u.avatarUrl)} alt={u.name} />
                        )}
                        <AvatarFallback className="rounded-xl">{u.initials}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <CardTitle className="truncate text-sm">{u.name}</CardTitle>
                        <CardDescription className="truncate text-xs">
                          @{u.username}
                          {u.department ? ` · ${u.department}` : ''}
                        </CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <p className="line-clamp-2 text-muted-foreground">
                      {u.bio || t('No public bio yet.', '暂未填写个人简介。')}
                    </p>
                    {u.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {u.tags.map((tg) => (
                          <Badge key={tg} variant="outline" className="text-[10px] font-normal">
                            {tg}
                          </Badge>
                        ))}
                      </div>
                    )}
                    <div className="flex gap-3 text-[11px] text-muted-foreground">
                      <span>
                        {t('Original', '原创')} {u.stats.originalPcbCount}
                      </span>
                      <span>
                        {t('Curated', '整理')} {u.stats.curatedPcbCount}
                      </span>
                      <span>
                        {t('Deals', '履约')} {u.stats.fulfilledDealsCount}
                      </span>
                    </div>
                    {u.socialLinks.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {u.socialLinks.map((lk, idx) => (
                          <a
                            key={`${lk.url}-${idx}`}
                            href={lk.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:border-foreground/40 hover:text-foreground"
                          >
                            {PLATFORM_LABELS[lk.platform] ?? lk.platform}
                            <ExternalLink className="size-2.5" />
                          </a>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center gap-2 pt-1">
                      {u.friendshipStatus === 'accepted' ? (
                        <Button size="xs" variant="secondary" onClick={() => void openTradeCard(u)}>
                          <Unlock className="size-3.5" />
                          {t('Trade Profile', '查看交易栏')}
                        </Button>
                      ) : u.friendshipStatus === 'pending_sent' ? (
                        <Badge variant="outline">{t('Request Sent', '已申请')}</Badge>
                      ) : u.friendshipStatus === 'pending_received' ? (
                        <Button
                          size="xs"
                          onClick={() => void handleRespond(u.memberId, 'accept')}
                        >
                          <Check className="size-3.5" />
                          {t('Accept Request', '同意申请')}
                        </Button>
                      ) : u.friendshipStatus === 'blocked_by_me' || u.friendshipStatus === 'blocked_by_them' ? (
                        <Badge variant="destructive">{t('Unavailable', '不可添加')}</Badge>
                      ) : (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setRequestTarget(u)
                            setRequestNote('')
                          }}
                        >
                          <UserPlus className="size-3.5" />
                          {t('Add Friend', '申请加好友')}
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        </TabsContent>

        {/* Tab 4: Own Two-Layer Profile Editor */}
        <TabsContent value="profiles" className="grid gap-6 lg:grid-cols-2">
          {/* Layer 1: Public Social Profile */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Globe className="size-4" />
                  {t('Public Card', '公开名片')}
                </CardTitle>
                <Badge variant="secondary">{t('Public', '公开')}</Badge>
              </div>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void handleSavePublic(e)} className="space-y-4">
                <div className="flex items-center gap-4 rounded-lg border bg-muted/20 p-3">
                  <Avatar className="size-14 rounded-xl">
                    {avatarSrc && <AvatarImage src={avatarSrc} alt={pubName} />}
                    <AvatarFallback className="rounded-xl text-base font-semibold">
                      {(pubName || currentMember.name).slice(0, 1).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="space-y-1">
                    <input
                      ref={avatarInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        void handleAvatarUpload(e.target.files?.[0] ?? null)
                        e.target.value = ''
                      }}
                    />
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={uploadingAvatar}
                      onClick={() => avatarInputRef.current?.click()}
                    >
                      <Camera className="size-3.5" />
                      {uploadingAvatar
                        ? t('Uploading…', '上传中…')
                        : t('Upload Avatar', '上传头像')}
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>{t('Display Name', '显示昵称')}</Label>
                    <Input value={pubName} onChange={(e) => setPubName(e.target.value)} required />
                  </div>
                  <div className="space-y-1.5">
                    <Label>{t('Group / Lab', '常驻分组')}</Label>
                    <Input value={pubDept} onChange={(e) => setPubDept(e.target.value)} />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label>{t('Bio', '个人简介')}</Label>
                  <textarea
                    className="flex min-h-20 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                    value={pubBio}
                    onChange={(e) => setPubBio(e.target.value)}
                    placeholder={t('e.g. STM32 motor control, power electronics & audio DIY', '例如：专注 STM32 电机驱动、开关电源与音频 DIY')}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>{t('Domain Tags (comma-separated)', '擅长领域标签（逗号分隔）')}</Label>
                  <Input
                    value={pubTagsText}
                    onChange={(e) => setPubTagsText(e.target.value)}
                    placeholder="STM32, ESP32-S3, Power, Audio DIY"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label>{t('Public Social Links (https://)', '公开社交外链（仅限 https://）')}</Label>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        setPubLinks((prev) => [...prev, { platform: 'other', label: '', url: '' }])
                      }
                    >
                      <Plus className="size-3.5" />
                      {t('Add Link', '添加外链')}
                    </Button>
                  </div>
                  {pubLinks.map((lk, idx) => (
                    <div key={idx} className="grid grid-cols-[120px_1fr_auto] gap-2">
                      <Input
                        placeholder={t('Label', '名称')}
                        value={lk.label}
                        onChange={(e) =>
                          setPubLinks((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x))
                          )
                        }
                      />
                      <Input
                        className="font-mono text-xs"
                        placeholder="https://github.com/..."
                        value={lk.url}
                        onChange={(e) =>
                          setPubLinks((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, url: e.target.value } : x))
                          )
                        }
                      />
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t('Remove link', '移除链接')}
                        title={t('Remove', '移除')}
                        onClick={() => setPubLinks((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>

                <Button type="submit" size="sm" disabled={savingPub}>
                  {savingPub ? t('Saving…', '保存中…') : t('Save Public Profile', '保存公开社交栏')}
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* Layer 2: Private Trade Profile */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Lock className="size-4" />
                  {t('Trade Info', '交易信息')}
                </CardTitle>
                <Badge variant="outline" className="gap-1">
                  <ShieldCheck className="size-3" />
                  {t('Friends Only', '仅好友')}
                </Badge>
              </div>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void handleSaveTrade(e)} className="space-y-4">
                <div className="space-y-1.5">
                  <Label>{t('Visibility Policy', '解锁门禁策略')}</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      size="xs"
                      variant={trVisibility === 'friends_or_deal' ? 'default' : 'outline'}
                      onClick={() => setTrVisibility('friends_or_deal')}
                    >
                      {t('Friends or Approved Deal', '好友或已审批料单')}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant={trVisibility === 'friends_only' ? 'default' : 'outline'}
                      onClick={() => setTrVisibility('friends_only')}
                    >
                      {t('Friends Only (Strict)', '仅限双向好友（严格）')}
                    </Button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label>{t('Direct Contact (IM / Email / Handle)', '直接联系方式（微信 / QQ / 邮箱）')}</Label>
                  <Input
                    value={trIm}
                    onChange={(e) => setTrIm(e.target.value)}
                    placeholder={t('e.g. WeChat / Discord / Email', '例如：微信号 / QQ / 邮箱')}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>{t('Third-Party Trade Platform', '常用第三方交易平台')}</Label>
                    <Input
                      value={trPlatform}
                      onChange={(e) => setTrPlatform(e.target.value)}
                      placeholder={t('e.g. Third-party Escrow', '例如：第三方担保平台')}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>{t('Platform Handle / Store', '平台账号 / 店铺名')}</Label>
                    <Input
                      value={trHandle}
                      onChange={(e) => setTrHandle(e.target.value)}
                      placeholder={t('Your handle on the platform', '对方通过此账号找到你')}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>{t('Shipping Region', '发货省市 / 地区')}</Label>
                    <Input
                      value={trRegion}
                      onChange={(e) => setTrRegion(e.target.value)}
                      placeholder={t('e.g. Shenzhen / Shanghai', '例如：广东 深圳')}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>{t('Store / Listing URL (https://)', '交易主页链接（https://）')}</Label>
                    <Input
                      className="font-mono text-xs"
                      value={trUrl}
                      onChange={(e) => setTrUrl(e.target.value)}
                      placeholder="https://..."
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label>{t('Trade & Shipping Notes', '交易与发货备注')}</Label>
                  <Input
                    value={trNotes}
                    onChange={(e) => setTrNotes(e.target.value)}
                    placeholder={t('e.g. Ships within 24h after order confirmation', '例如：确认料单后 24 小时内发货')}
                  />
                </div>

                <Button type="submit" size="sm" disabled={savingTrade}>
                  {savingTrade ? t('Saving…', '保存中…') : t('Save Private Trade Profile', '保存交易信息栏')}
                </Button>
              </form>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Send Friend Request Dialog */}
      <Dialog open={Boolean(requestTarget)} onOpenChange={(v) => !v && setRequestTarget(null)}>
        <DialogContent translate="no" className="notranslate sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('Send Friend Request', '发起双向好友申请')}
            </DialogTitle>
            <DialogDescription>
              {requestTarget
                ? `${requestTarget.name} (@${requestTarget.username})`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label>{t('Verification Note (Optional)', '验证附言（可选）')}</Label>
            <Input
              value={requestNote}
              onChange={(e) => setRequestNote(e.target.value)}
              placeholder={t('e.g. Saw your STM32 board on PCB Plaza', '例如：在 PCB 广场看到你的电源板，想互加好友交流配料')}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRequestTarget(null)}>
              {t('Cancel', '取消')}
            </Button>
            <Button onClick={() => void handleSendRequest()} disabled={Boolean(busyAction)}>
              <UserPlus className="size-4" />
              {t('Send Request', '发送申请')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Gated Trade Profile Modal */}
      <Dialog open={Boolean(tradeModalUser)} onOpenChange={(v) => !v && setTradeModalUser(null)}>
        <DialogContent translate="no" className="notranslate sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Unlock className="size-4 text-emerald-600" />
              {tradeModalUser?.name} · {t('Trade Info', '交易信息')}
            </DialogTitle>
          </DialogHeader>
          {tradeModalErr ? (
            <p className="text-xs text-destructive">{tradeModalErr}</p>
          ) : !revealedTrade ? (
            <p className="text-xs text-muted-foreground">{t('Loading…', '读取中…')}</p>
          ) : (
            <div className="space-y-2 rounded-lg border bg-muted/20 p-3 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('Contact', '联系方式')}</span>
                <span className="font-mono font-medium">{revealedTrade.wechatOrIm || '-'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('Platform', '交易平台')}</span>
                <span>{revealedTrade.tradePlatform || '-'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('Handle / Store', '账号 / 店铺')}</span>
                <span className="font-mono">{revealedTrade.tradeHandle || '-'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('Shipping Region', '发货地区')}</span>
                <span>{revealedTrade.shippingRegion || '-'}</span>
              </div>
              {revealedTrade.tradeUrl && (
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">{t('Trade URL', '主页链接')}</span>
                  <a
                    href={revealedTrade.tradeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 truncate font-mono text-primary underline"
                  >
                    {revealedTrade.tradeUrl}
                    <ExternalLink className="size-3 shrink-0" />
                  </a>
                </div>
              )}
              {revealedTrade.tradeNotes && (
                <div className="border-t pt-2 text-muted-foreground">
                  {revealedTrade.tradeNotes}
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setTradeModalUser(null)}>
              {t('Close', '关闭')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
