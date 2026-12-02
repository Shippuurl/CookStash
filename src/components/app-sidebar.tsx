import { useEffect, useRef, useState } from 'react'
import {
  Camera,
  Check,
  ChevronsUpDown,
  CircuitBoard,
  Cpu,
  Flame,
  Layers,
  LayoutDashboard,
  LogOut,
  PackageCheck,
  Plug,
  Search,
  Settings,
  Share2,
  ShoppingCart,
  Trash2,
  UserCheck,
  UserCog,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar'
import { CookStashMascot, type MascotMood } from '@/components/webgl/cookstash-mascot'
import { resolveApiUrl } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { pickNextPcbMeme, type McpBridgeStatus } from '@/lib/mcp'
import type { NavSection, SocialNoticeItem, StudioMember } from '@/types/studio'

export interface ProfilePatchPayload {
  name: string
  department: string
  avatarUrl: string
  contactInfo: string
  tradePlatform: string
  tradeHandle: string
  tradeUrl: string
  tradeNote: string
}

interface AppSidebarProps {
  activeSection: NavSection
  onSelectSection: (section: NavSection) => void
  currentMember: StudioMember
  mcpStatus: McpBridgeStatus | null
  navBadges?: Partial<Record<NavSection, number>>
  socialNotices?: SocialNoticeItem[]
  socialBusyId?: string
  onAcceptFriendRequest?: (memberId: string, name: string) => Promise<void>
  onIgnoreFriendRequest?: (memberId: string, name: string) => Promise<void>
  onDismissSocialNotice?: (noticeId: string) => void
  onOpenFriendStash?: (memberId: string) => void
  onCopyMcpPrompt: () => Promise<boolean>
  onUpdateProfile: (payload: ProfilePatchPayload) => Promise<void>
  onCreateMember: (payload: {
    username: string
    name: string
    password: string
    role: string
    department: string
  }) => Promise<void>
  onLogout: () => void
}

const NAV_GROUPS: {
  labelKey: string
  items: { id: NavSection; key: string; icon: typeof LayoutDashboard }[]
}[] = [
  {
    labelKey: 'nav.groupWorkbench',
    items: [
      { id: 'overview', key: 'nav.overview', icon: LayoutDashboard },
      { id: 'bom', key: 'nav.bom', icon: PackageCheck },
      { id: 'boards', key: 'nav.boards', icon: CircuitBoard },
      { id: 'procurement', key: 'nav.procurement', icon: ShoppingCart },
      { id: 'catalog', key: 'nav.catalog', icon: Search },
      { id: 'footprints', key: 'nav.footprints', icon: Cpu },
    ],
  },
  {
    labelKey: 'nav.groupCommunity',
    items: [
      { id: 'plaza', key: 'nav.plaza', icon: Layers },
      { id: 'market', key: 'nav.market', icon: Flame },
      { id: 'vault', key: 'nav.vault', icon: Share2 },
      { id: 'friends', key: 'nav.friends', icon: Users },
    ],
  },
  {
    labelKey: 'nav.groupSystem',
    items: [
      { id: 'mcp', key: 'nav.mcp', icon: Plug },
      { id: 'settings', key: 'nav.settings', icon: Settings },
    ],
  },
]

function sectionMascotMood(section: NavSection): MascotMood {
  if (section === 'market') return 'cooking'
  if (section === 'boards' || section === 'catalog' || section === 'plaza') return 'scanning'
  if (section === 'vault' || section === 'friends' || section === 'mcp') return 'matched'
  return 'idle'
}

function cropAvatarToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Failed to read image'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('Unsupported image format'))
      img.onload = () => {
        const size = 160
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('Canvas unavailable'))
          return
        }
        const side = Math.min(img.width, img.height)
        const sx = (img.width - side) / 2
        const sy = (img.height - side) / 2
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size)
        const webp = canvas.toDataURL('image/webp', 0.85)
        if (webp.startsWith('data:image/webp')) {
          resolve(webp)
        } else {
          resolve(canvas.toDataURL('image/png'))
        }
      }
      img.src = String(reader.result || '')
    }
    reader.readAsDataURL(file)
  })
}

export function AppSidebar({
  activeSection,
  onSelectSection,
  currentMember,
  mcpStatus,
  navBadges,
  socialNotices = [],
  socialBusyId = '',
  onAcceptFriendRequest,
  onIgnoreFriendRequest,
  onDismissSocialNotice,
  onOpenFriendStash,
  onCopyMcpPrompt,
  onUpdateProfile,
  onCreateMember,
  onLogout,
}: AppSidebarProps) {
  const { tr, t, lang } = useI18n()
  const { isMobile, setOpenMobile } = useSidebar()
  const [addOpen, setAddOpen] = useState(false)
  const [mascotSpeech, setMascotSpeech] = useState<{ text: string; copied?: boolean } | null>(null)
  const lastMemeIdxRef = useRef(-1)
  const speechTimerRef = useRef<number>(0)

  useEffect(() => {
    return () => {
      if (speechTimerRef.current) window.clearTimeout(speechTimerRef.current)
    }
  }, [])

  function showMascotBubble(text: string, copied = false) {
    setMascotSpeech({ text, copied })
    if (speechTimerRef.current) window.clearTimeout(speechTimerRef.current)
    speechTimerRef.current = window.setTimeout(() => {
      setMascotSpeech(null)
    }, 4500)
  }

  function handleMascotPoke() {
    if (!mcpStatus?.connected) {
      showMascotBubble(
        t('Hook me up to your AI!', '把我接到你的 AI 上吧'),
        true
      )
      void onCopyMcpPrompt()
      return
    }
    const { text, index } = pickNextPcbMeme(lang, lastMemeIdxRef.current)
    lastMemeIdxRef.current = index
    showMascotBubble(text, false)
  }
  const [username, setUsername] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [department, setDepartment] = useState('Hardware')
  const [errMsg, setErrMsg] = useState('')

  // Profile dialog state
  const [profileOpen, setProfileOpen] = useState(false)
  const [pName, setPName] = useState('')
  const [pDept, setPDept] = useState('')
  const [pAvatar, setPAvatar] = useState('')
  const [pContact, setPContact] = useState('')
  const [pPlatform, setPPlatform] = useState('')
  const [pHandle, setPHandle] = useState('')
  const [pUrl, setPUrl] = useState('')
  const [pNote, setPNote] = useState('')
  const [pBusy, setPBusy] = useState(false)
  const [pErr, setPErr] = useState('')
  const avatarFileRef = useRef<HTMLInputElement>(null)

  function openProfileDialog() {
    setPName(currentMember.name || '')
    setPDept(currentMember.department || '')
    setPAvatar(currentMember.avatarUrl || '')
    setPContact(currentMember.contactInfo || '')
    setPPlatform(currentMember.tradePlatform || '')
    setPHandle(currentMember.tradeHandle || '')
    setPUrl(currentMember.tradeUrl || '')
    setPNote(currentMember.tradeNote || '')
    setPErr('')
    setProfileOpen(true)
  }

  async function handleAvatarSelected(file: File | null) {
    if (!file) return
    setPErr('')
    try {
      const dataUrl = await cropAvatarToDataUrl(file)
      setPAvatar(dataUrl)
    } catch (err) {
      setPErr(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault()
    if (!pName.trim()) {
      setPErr(t('Display name is required', '昵称不能为空'))
      return
    }
    setPBusy(true)
    setPErr('')
    try {
      await onUpdateProfile({
        name: pName.trim(),
        department: pDept.trim(),
        avatarUrl: pAvatar,
        contactInfo: pContact.trim(),
        tradePlatform: pPlatform.trim() || t('Third-party Platform', '第三方平台'),
        tradeHandle: pHandle.trim(),
        tradeUrl: pUrl.trim(),
        tradeNote: pNote.trim(),
      })
      setProfileOpen(false)
    } catch (err) {
      setPErr(err instanceof Error ? err.message : String(err))
    } finally {
      setPBusy(false)
    }
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault()
    setErrMsg('')
    try {
      await onCreateMember({
        username: username.trim(),
        name: name.trim() || username.trim(),
        password,
        role: tr('common.member'),
        department: department.trim() || 'Hardware',
      })
      setAddOpen(false)
      setUsername('')
      setName('')
      setPassword('')
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err))
    }
  }

  const displayRole =
    currentMember.role === '管理员'
      ? tr('common.admin')
      : currentMember.role === '成员'
        ? tr('common.member')
        : currentMember.role

  return (
    <Sidebar collapsible="icon" translate="no" className="notranslate">
      <SidebarHeader>
        <div className="flex h-10 items-center px-2.5 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
          <span className="truncate text-base font-semibold tracking-tight group-data-[collapsible=icon]:text-xs">
            {tr('brand.name')}
          </span>
        </div>
      </SidebarHeader>

      <SidebarContent>
        {NAV_GROUPS.map((group) => (
          <SidebarGroup key={group.labelKey} className="py-1.5">
            <SidebarGroupLabel>{tr(group.labelKey)}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((item) => {
                  const Icon = item.icon
                  const label = tr(item.key)
                  const count = navBadges?.[item.id] ?? 0
                  return (
                    <SidebarMenuItem key={item.id}>
                      <SidebarMenuButton
                        isActive={activeSection === item.id}
                        tooltip={label}
                        onClick={() => {
                          onSelectSection(item.id)
                          if (isMobile) setOpenMobile(false)
                        }}
                      >
                        <Icon />
                        <span className="flex-1 truncate">{label}</span>
                        {count > 0 && (
                          <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-700 tabular-nums group-data-[collapsible=icon]:hidden dark:text-amber-300">
                            {count > 99 ? '99+' : count}
                          </span>
                        )}
                        {item.id === 'mcp' && (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium group-data-[collapsible=icon]:hidden ${
                              mcpStatus?.connected
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-muted text-muted-foreground'
                            }`}
                            title={
                              mcpStatus?.connected
                                ? t('AI bridged', '已桥接 AI')
                                : t('Not bridged yet', '尚未桥接 AI')
                            }
                          >
                            {mcpStatus?.connected ? t('Live', '已连') : t('Off', '未连')}
                          </span>
                        )}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        {socialNotices.length > 0 && (
          <div
            aria-label={t('Recent friend notifications', '最近好友动态提醒')}
            className="space-y-1.5 px-1 pb-1 group-data-[collapsible=icon]:hidden"
          >
            <div className="flex items-center justify-between px-1 text-[10px] font-medium text-muted-foreground">
              <span className="flex items-center gap-1">
                <span className="size-1.5 rounded-full bg-amber-500" />
                {t('Friend Alerts', '好友动态')} ({socialNotices.length})
              </span>
              {socialNotices.length > 3 && (
                <button
                  type="button"
                  className="text-[10px] text-primary hover:underline"
                  onClick={() => {
                    onSelectSection('friends')
                    if (isMobile) setOpenMobile(false)
                  }}
                >
                  {t(`+${socialNotices.length - 3} more`, `查看全部`)}
                </button>
              )}
            </div>
            {socialNotices.slice(0, 3).map((notice) => {
              const busy = socialBusyId === notice.memberId
              const isIncoming = notice.kind === 'incoming_request'
              return (
                <div
                  key={notice.id}
                  className="rounded-lg border bg-card/95 p-2 text-[11px] shadow-xs transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isIncoming}
                      title={
                        isIncoming
                          ? notice.name
                          : t(`View ${notice.name}'s inventory`, `点击查看 ${notice.name} 的库存`)
                      }
                      onClick={() => {
                        if (!isIncoming && onOpenFriendStash) {
                          onOpenFriendStash(notice.memberId)
                          onDismissSocialNotice?.(notice.id)
                          if (isMobile) setOpenMobile(false)
                        }
                      }}
                      className={isIncoming ? 'shrink-0' : 'shrink-0 rounded-md hover:ring-2 hover:ring-primary'}
                    >
                      <Avatar className="size-6 rounded-md">
                        {notice.avatarUrl && (
                          <AvatarImage src={resolveApiUrl(notice.avatarUrl)} alt={notice.name} />
                        )}
                        <AvatarFallback className="rounded-md text-[10px]">
                          {notice.initials}
                        </AvatarFallback>
                      </Avatar>
                    </button>
                    <div className="min-w-0 flex-1 leading-tight">
                      <div className="truncate font-medium">{notice.name}</div>
                      <div className="truncate text-[10px] text-muted-foreground">
                        {isIncoming
                          ? notice.note || t('Sent a friend request', '请求加你为好友')
                          : t('Accepted your friend request', '已同意你的好友申请')}
                      </div>
                    </div>
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    {isIncoming ? (
                      <>
                        <Button
                          type="button"
                          size="xs"
                          className="h-6 flex-1 px-2 text-[11px]"
                          disabled={busy}
                          onClick={() => void onAcceptFriendRequest?.(notice.memberId, notice.name)}
                        >
                          <Check className="size-3" />
                          {t('Accept', '同意')}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="h-6 flex-1 px-2 text-[11px]"
                          disabled={busy}
                          onClick={() => void onIgnoreFriendRequest?.(notice.memberId, notice.name)}
                        >
                          <X className="size-3" />
                          {t('Ignore', '忽略')}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          type="button"
                          size="xs"
                          variant="secondary"
                          className="h-6 flex-1 px-2 text-[11px]"
                          onClick={() => {
                            onOpenFriendStash?.(notice.memberId)
                            onDismissSocialNotice?.(notice.id)
                            if (isMobile) setOpenMobile(false)
                          }}
                        >
                          <UserCheck className="size-3" />
                          {t('Stash', '看库存')}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="h-6 px-2 text-[11px] text-muted-foreground"
                          onClick={() => onDismissSocialNotice?.(notice.id)}
                        >
                          {t('Ignore', '忽略')}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        <div className="relative flex justify-center py-1 group-data-[collapsible=icon]:hidden">
          {mascotSpeech && (
            <div
              role="status"
              className="animate-in fade-in slide-in-from-bottom-1 absolute bottom-full left-1/2 z-30 mb-1.5 w-[212px] -translate-x-1/2 rounded-xl border bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-md backdrop-blur-sm"
            >
              <p className="leading-relaxed font-medium">{mascotSpeech.text}</p>
              {mascotSpeech.copied && (
                <div className="mt-1 flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                  <Check className="size-3 shrink-0" />
                  <span>{t('AI setup prompt copied', '已自动复制 AI 接入提示词')}</span>
                </div>
              )}
              <div className="absolute -bottom-1 left-1/2 size-2 -translate-x-1/2 rotate-45 border-r border-b bg-popover/95" />
            </div>
          )}
          <CookStashMascot
            size="mini"
            mood={sectionMascotMood(activeSection)}
            onPoke={handleMascotPoke}
            className="h-32 w-32"
          />
        </div>

        <SidebarMenu>
          <SidebarMenuItem>
            <div className="flex items-center gap-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0">
              <button
                type="button"
                onClick={openProfileDialog}
                title={tr('profile.editMenu')}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-1.5 text-left transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:flex-none group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:p-0"
              >
                <Avatar className="size-8 shrink-0 rounded-lg">
                  {currentMember.avatarUrl && (
                    <AvatarImage
                      src={
                        currentMember.avatarUrl.startsWith('/')
                          ? resolveApiUrl(currentMember.avatarUrl)
                          : currentMember.avatarUrl
                      }
                      alt={currentMember.name}
                      className="rounded-lg"
                    />
                  )}
                  <AvatarFallback className="rounded-lg bg-muted text-xs font-medium">
                    {currentMember.initials}
                  </AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-left text-sm leading-tight group-data-[collapsible=icon]:hidden">
                  <span className="truncate font-medium">{currentMember.name}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {currentMember.contactInfo || displayRole}
                  </span>
                </div>
              </button>

              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="size-7 shrink-0 group-data-[collapsible=icon]:hidden"
                      aria-label="Account menu"
                    />
                  }
                >
                  <ChevronsUpDown className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="end" className="notranslate w-52">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel className="text-xs text-muted-foreground">
                      @{currentMember.username} · {displayRole}
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={openProfileDialog}>
                      <UserCog />
                      <span>{tr('profile.editMenu')}</span>
                    </DropdownMenuItem>
                    {currentMember.isAdmin && (
                      <DropdownMenuItem onClick={() => setAddOpen(true)}>
                        <UserPlus />
                        <span>{tr('profile.addMember')}</span>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={onLogout}>
                      <LogOut />
                      <span>{tr('profile.signOut')}</span>
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />

      {/* Profile, avatar & contact editor */}
      <Dialog open={profileOpen} onOpenChange={setProfileOpen}>
        <DialogContent translate="no" className="notranslate max-h-[88svh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{tr('profile.title')}</DialogTitle>
            <DialogDescription>
              @{currentMember.username} · {tr('profile.description')}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-4">
            <div className="flex items-center gap-4 rounded-lg border bg-muted/25 p-3">
              <Avatar className="size-16 rounded-xl">
                {pAvatar && (
                  <AvatarImage
                    src={pAvatar}
                    alt={pName || currentMember.name}
                    className="rounded-xl"
                  />
                )}
                <AvatarFallback className="rounded-xl bg-muted text-lg font-semibold">
                  {(pName.trim() || currentMember.name).slice(0, 1).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={avatarFileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    void handleAvatarSelected(e.target.files?.[0] ?? null)
                    e.target.value = ''
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => avatarFileRef.current?.click()}
                >
                  <Camera />
                  {tr('profile.changeAvatar')}
                </Button>
                {pAvatar && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setPAvatar('')}
                  >
                    <Trash2 />
                    {tr('profile.removeAvatar')}
                  </Button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="prof-name">{tr('profile.displayName')}</Label>
                <Input
                  id="prof-name"
                  value={pName}
                  onChange={(e) => setPName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prof-dept">{tr('profile.group')}</Label>
                <Input
                  id="prof-dept"
                  value={pDept}
                  onChange={(e) => setPDept(e.target.value)}
                  placeholder={tr('login.groupPlaceholder')}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="prof-contact">{tr('profile.contact')}</Label>
              <Input
                id="prof-contact"
                value={pContact}
                onChange={(e) => setPContact(e.target.value)}
                placeholder={tr('profile.contactPlaceholder')}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="prof-plat">{tr('profile.platform')}</Label>
                <Input
                  id="prof-plat"
                  value={pPlatform}
                  onChange={(e) => setPPlatform(e.target.value)}
                  placeholder={tr('profile.platformPlaceholder')}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prof-handle">{tr('profile.handle')}</Label>
                <Input
                  id="prof-handle"
                  value={pHandle}
                  onChange={(e) => setPHandle(e.target.value)}
                  placeholder={tr('profile.handlePlaceholder')}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="prof-url">{tr('profile.url')}</Label>
              <Input
                id="prof-url"
                className="font-mono text-xs"
                value={pUrl}
                onChange={(e) => setPUrl(e.target.value)}
                placeholder="https://..."
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="prof-note">{tr('profile.notes')}</Label>
              <Input
                id="prof-note"
                value={pNote}
                onChange={(e) => setPNote(e.target.value)}
                placeholder={tr('profile.notesPlaceholder')}
              />
            </div>

            {pErr && <p className="text-xs text-destructive">{pErr}</p>}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setProfileOpen(false)}>
                {tr('common.cancel')}
              </Button>
              <Button type="submit" disabled={pBusy}>
                {pBusy ? tr('profile.saving') : tr('profile.save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add member dialog */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent translate="no" className="notranslate">
          <DialogHeader>
            <DialogTitle>{tr('profile.addMember')}</DialogTitle>
            <DialogDescription>
              {t(
                'Create a new account with its own isolated inventory and boards.',
                '创建后该成员可独立登录管理个人库存与板卡。'
              )}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleAddMember} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="new-user">{tr('login.username')}</Label>
                <Input
                  id="new-user"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-name">{tr('login.displayName')}</Label>
                <Input
                  id="new-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="new-pass">{tr('login.password')}</Label>
                <Input
                  id="new-pass"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-dept">{tr('login.group')}</Label>
                <Input
                  id="new-dept"
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                />
              </div>
            </div>
            {errMsg && <p className="text-xs text-destructive">{errMsg}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>
                {tr('common.cancel')}
              </Button>
              <Button type="submit">{tr('login.createAccount')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Sidebar>
  )
}
