import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Ban,
  Check,
  Copy,
  Download,
  Globe,
  KeyRound,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react'
import { ConfirmDialog } from '@/components/confirm-dialog'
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
import { apiJson } from '@/lib/api'
import { copyText } from '@/lib/copy-text'
import { useI18n } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import type { StudioMember } from '@/types/studio'

interface SettingsViewProps {
  currentMember: StudioMember
  token: string
  onServerConfigChanged?: () => void
  onDataRestored: () => Promise<void>
}

interface RegisterInviteRecord {
  code: string
  note: string
  maxUses: number
  usedCount: number
  usedByUsername: string
  revoked: boolean
  status: 'active' | 'used' | 'revoked' | 'expired'
  expiresAt: string
  createdAt: string
  usedAt: string
}

interface FederationPeerRecord {
  id: string
  peerUrl: string
  displayName: string
  trustStatus: string
  lastSyncedAt: string
  createdAt: string
}

export function SettingsView({
  currentMember,
  token,
  onDataRestored,
}: SettingsViewProps) {
  const { t } = useI18n()

  // Admin invite codes
  const [invites, setInvites] = useState<RegisterInviteRecord[]>([])
  const [inviteNote, setInviteNote] = useState('')
  const [inviteMaxUses, setInviteMaxUses] = useState(1)
  const [inviteDays, setInviteDays] = useState(7)
  const [inviteBusy, setInviteBusy] = useState(false)
  const [copiedKey, setCopiedKey] = useState('')

  // Connected Peer ECS Servers
  const [peers, setPeers] = useState<FederationPeerRecord[]>([])
  const [peerUrlInput, setPeerUrlInput] = useState('')
  const [peerNameInput, setPeerNameInput] = useState('')
  const [peerBusy, setPeerBusy] = useState(false)
  const [peerMsg, setPeerMsg] = useState('')
  const [peerErr, setPeerErr] = useState('')

  // Personal JSON Backup & Restore
  const [backupNotice, setBackupNotice] = useState('')
  const [backupError, setBackupError] = useState('')
  const [busy, setBusy] = useState(false)
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge')
  const [pendingRestore, setPendingRestore] = useState<{
    fileName: string
    bomItems: unknown[]
    boards: unknown[]
    footprints: unknown[]
  } | null>(null)
  const [revokeTargetCode, setRevokeTargetCode] = useState<string | null>(null)
  const [removePeerTarget, setRemovePeerTarget] = useState<FederationPeerRecord | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const loadSettingsData = useCallback(async () => {
    try {
      const peerList = await apiJson<FederationPeerRecord[]>(
        '/studio/api/federation/peers',
        undefined,
        token
      )
      setPeers(peerList)
    } catch {
      // ignore
    }
    if (currentMember.isAdmin) {
      try {
        const list = await apiJson<RegisterInviteRecord[]>(
          '/studio/api/admin/register-invites',
          undefined,
          token
        )
        setInvites(list)
      } catch {
        // ignore
      }
    }
  }, [token, currentMember.isAdmin])

  useEffect(() => {
    let active = true
    void (async () => {
      if (active) await loadSettingsData()
    })()
    return () => {
      active = false
    }
  }, [loadSettingsData])

  function markCopied(key: string, text: string) {
    void copyText(text)
    setCopiedKey(key)
    toast.success(t('Copied to clipboard.', '已复制到剪贴板。'), { durationMs: 2000 })
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1500)
  }

  async function handleGenerateInvite(e: React.FormEvent) {
    e.preventDefault()
    setInviteBusy(true)
    try {
      await apiJson<{ ok: boolean; invites: RegisterInviteRecord[] }>(
        '/studio/api/admin/register-invites',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            note: inviteNote.trim(),
            count: 1,
            maxUses: Number.isFinite(Number(inviteMaxUses))
              ? Math.max(0, Math.min(1000, Math.trunc(Number(inviteMaxUses))))
              : 1,
            expiresDays: Number.isFinite(Number(inviteDays))
              ? Math.max(0, Math.min(365, Math.trunc(Number(inviteDays))))
              : 7,
          }),
        },
        token
      )
      setInviteNote('')
      await loadSettingsData()
      toast.success(t('Invite code generated.', '已生成新的注册邀请码。'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setInviteBusy(false)
    }
  }

  async function handleRevokeInvite(code: string) {
    try {
      await apiJson(
        `/studio/api/admin/register-invites/${encodeURIComponent(code)}/revoke`,
        { method: 'POST' },
        token
      )
      await loadSettingsData()
      toast.info(t(`Invite ${code} revoked.`, `邀请码 ${code} 已立即注销。`))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleDeleteInvite(code: string) {
    try {
      await apiJson(
        `/studio/api/admin/register-invites/${encodeURIComponent(code)}`,
        { method: 'DELETE' },
        token
      )
      await loadSettingsData()
      toast.info(t(`Invite ${code} removed.`, `已清理邀请码记录 ${code}。`))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleAddPeer(e: React.FormEvent) {
    e.preventDefault()
    if (!peerUrlInput.trim()) return
    setPeerBusy(true)
    setPeerErr('')
    setPeerMsg('')
    try {
      const res = await apiJson<{
        ok: boolean
        displayName: string
        openDemandCount: number
        publicPcbCount: number
      }>(
        '/studio/api/federation/peers',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            peerUrl: peerUrlInput.trim(),
            displayName: peerNameInput.trim(),
          }),
        },
        token
      )
      setPeerUrlInput('')
      setPeerNameInput('')
      setPeerMsg(
        t(
          `Connected ${res.displayName} (${res.openDemandCount} market demands, ${res.publicPcbCount} PCBs).`,
          `已接入友邻节点「${res.displayName}」（料场 ${res.openDemandCount} 单 · PCB ${res.publicPcbCount} 张）。`
        )
      )
      await loadSettingsData()
    } catch (err) {
      setPeerErr(err instanceof Error ? err.message : String(err))
    } finally {
      setPeerBusy(false)
    }
  }

  async function handleRemovePeer(id: string) {
    await apiJson(
      `/studio/api/federation/peers/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      token
    )
    await loadSettingsData()
  }

  async function handleDownloadJsonBackup() {
    setBusy(true)
    setBackupError('')
    setBackupNotice('')
    try {
      const bundle = await apiJson<Record<string, unknown>>(
        '/studio/api/backup/export',
        undefined,
        token
      )
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: 'application/json;charset=utf-8',
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `cookstash-backup-${currentMember.username}-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      setBackupNotice(t('JSON backup exported.', '已导出个人资产 JSON 备份文件。'))
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleImportJsonFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBackupError('')
    setBackupNotice('')
    try {
      const parsed = JSON.parse(await file.text()) as {
        bomItems?: unknown[]
        boards?: unknown[]
        footprints?: unknown[]
      }
      // Endsley L3 Dry-Run Preview before mutating inventory/boards/footprints
      setPendingRestore({
        fileName: file.name,
        bomItems: Array.isArray(parsed.bomItems) ? parsed.bomItems : [],
        boards: Array.isArray(parsed.boards) ? parsed.boards : [],
        footprints: Array.isArray(parsed.footprints) ? parsed.footprints : [],
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setBackupError(msg)
      toast.error(msg)
    }
  }

  async function confirmExecuteRestore() {
    if (!pendingRestore) return
    const payload = pendingRestore
    setPendingRestore(null)
    setBusy(true)
    setBackupError('')
    setBackupNotice('')
    try {
      const res = await apiJson<{
        ok: boolean
        bomImported: number
        boardsImported: number
        footprintsImported: number
      }>(
        '/studio/api/backup/import',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            mode: importMode,
            bomItems: payload.bomItems,
            boards: payload.boards,
            footprints: payload.footprints,
          }),
        },
        token
      )
      await onDataRestored()
      const msg = t(
        `Restored (${importMode}): ${res.bomImported} parts, ${res.boardsImported} boards, ${res.footprintsImported} footprints.`,
        `导入成功：料库 ${res.bomImported} 项、板卡 ${res.boardsImported} 块、封装 ${res.footprintsImported} 个。`
      )
      setBackupNotice(msg)
      toast.success(msg)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setBackupError(msg)
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  const myNodeOrigin = window.location.origin

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          {t('Settings', '设置')}
        </h1>
      </div>

      {/* Admin One-Time Registration Invite Codes */}
      {currentMember.isAdmin && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <KeyRound className="size-4" />
              {t('Invite Codes', '注册邀请码')}
            </CardTitle>
            <CardDescription>
              {t('Set usage limit (0 = unlimited) or revoke immediately.', '可设使用次数（0 为不限），支持随时立即注销。')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={(e) => void handleGenerateInvite(e)} className="flex flex-wrap items-end gap-2">
              <div className="min-w-[160px] flex-1 space-y-1">
                <Label className="text-xs">{t('Note', '备注')}</Label>
                <Input
                  value={inviteNote}
                  onChange={(e) => setInviteNote(e.target.value)}
                  placeholder={t('e.g. For Alex', '例如：给老王用')}
                />
              </div>
              <div className="w-32 space-y-1">
                <Label className="text-xs">{t('Max Uses (0=∞)', '可用次数 (0=不限)')}</Label>
                <Input
                  type="number"
                  min={0}
                  max={1000}
                  value={inviteMaxUses}
                  onChange={(e) => setInviteMaxUses(Math.max(0, Math.min(1000, Math.trunc(Number(e.target.value) || 0))))}
                />
              </div>
              <div className="w-32 space-y-1">
                <Label className="text-xs">{t('Days (0=Never)', '有效天数 (0=永久)')}</Label>
                <Input
                  type="number"
                  min={0}
                  max={365}
                  value={inviteDays}
                  onChange={(e) => setInviteDays(Math.max(0, Math.min(365, Math.trunc(Number(e.target.value) || 0))))}
                />
              </div>
              <Button type="submit" size="sm" disabled={inviteBusy}>
                <Plus className="size-4" />
                {t('New Code', '生成邀请码')}
              </Button>
            </form>

            {invites.length > 0 && (
              <div className="space-y-2">
                {invites.map((inv) => {
                  const signupLink = `${myNodeOrigin}/?signup_invite=${inv.code}`
                  const usageLabel = `${inv.usedCount}/${inv.maxUses === 0 ? '∞' : inv.maxUses}`
                  return (
                    <div
                      key={inv.code}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold">{inv.code}</span>
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {usageLabel}
                        </Badge>
                        <Badge
                          variant={
                            inv.status === 'active'
                              ? 'default'
                              : inv.status === 'used'
                                ? 'secondary'
                                : 'outline'
                          }
                          className="text-[10px]"
                        >
                          {inv.status === 'active'
                            ? t('Active', '可用')
                            : inv.status === 'used'
                              ? t('Used up', '已用完')
                              : inv.status === 'revoked'
                                ? t('Revoked', '已注销')
                                : t('Expired', '已过期')}
                        </Badge>
                        {inv.note && <span className="text-muted-foreground">{inv.note}</span>}
                        {inv.usedByUsername && (
                          <span className="text-[11px] text-muted-foreground">
                            @{inv.usedByUsername}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {inv.status === 'active' ? (
                          <>
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => markCopied(`code-${inv.code}`, inv.code)}
                            >
                              {copiedKey === `code-${inv.code}` ? <Check className="size-3" /> : <Copy className="size-3" />}
                              {t('Code', '复制码')}
                            </Button>
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => markCopied(`link-${inv.code}`, signupLink)}
                            >
                              {copiedKey === `link-${inv.code}` ? <Check className="size-3" /> : <Copy className="size-3" />}
                              {t('Link', '复制链接')}
                            </Button>
                            <Button
                              size="xs"
                              variant="destructive"
                              onClick={() => setRevokeTargetCode(inv.code)}
                            >
                              <Ban className="size-3" />
                              {t('Revoke Now', '立即注销')}
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={t(`Delete invite ${inv.code}`, `删除邀请码 ${inv.code}`)}
                            title={t('Delete record', '删除记录')}
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => void handleDeleteInvite(inv.code)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Connected Peer ECS Nodes */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Globe className="size-4" />
              {t('Shared Markets', '共享料场')}
            </CardTitle>
            <CardDescription>
              {t(
                'Add other CookStash server links to browse their markets.',
                '添加其他服务器的共享链接，即可直接浏览对方料场。'
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/25 px-3 py-2 text-xs">
              <div className="min-w-0">
                <div className="text-[11px] text-muted-foreground">{t('My Node Link', '本机共享节点链接')}</div>
                <div className="truncate font-mono">{myNodeOrigin}</div>
              </div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => markCopied('my-origin', myNodeOrigin)}
              >
                {copiedKey === 'my-origin' ? <Check className="size-3" /> : <Copy className="size-3" />}
                {t('Copy', '复制')}
              </Button>
            </div>

            <form onSubmit={(e) => void handleAddPeer(e)} className="space-y-2">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_130px]">
                <Input
                  className="font-mono text-xs"
                  placeholder="https://friend-stash.example.com"
                  value={peerUrlInput}
                  onChange={(e) => setPeerUrlInput(e.target.value)}
                  required
                />
                <Input
                  className="text-xs"
                  placeholder={t('Label (Optional)', '备注名（可选）')}
                  value={peerNameInput}
                  onChange={(e) => setPeerNameInput(e.target.value)}
                />
              </div>
              <Button type="submit" size="sm" className="w-full" disabled={peerBusy}>
                <Plus className="size-4" />
                {peerBusy ? t('Connecting…', '连接中…') : t('Connect', '接入')}
              </Button>
            </form>

            {peerMsg && (
              <div className="rounded-md border border-emerald-500/40 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                {peerMsg}
              </div>
            )}
            {peerErr && (
              <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {peerErr}
              </div>
            )}

            {peers.length > 0 && (
              <div className="space-y-2 border-t pt-3">
                {peers.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{p.displayName}</div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {p.peerUrl}
                      </div>
                    </div>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={t(`Remove peer ${p.displayName}`, `移除共享料场 ${p.displayName}`)}
                      title={t('Disconnect peer', '断开共享料场')}
                      className="text-destructive hover:text-destructive"
                      onClick={() => setRemovePeerTarget(p)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Personal JSON Backup & Restore */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('Backup & Restore', '个人资产备份与恢复')}</CardTitle>
            <CardDescription>
              {t(
                'Export or restore your inventory, boards, and footprints as JSON.',
                '以 JSON 导出或恢复你名下的料库、板卡 BOM 与封装。'
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => void handleImportJsonFile(e)}
            />

            <div className="flex items-center justify-between rounded-md border bg-muted/30 px-3 py-2 text-xs">
              <span className="text-muted-foreground">{t('Restore Mode', '恢复策略')}</span>
              <div className="flex gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant={importMode === 'merge' ? 'default' : 'outline'}
                  onClick={() => setImportMode('merge')}
                >
                  {t('Merge', '合并更新')}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={importMode === 'replace' ? 'destructive' : 'outline'}
                  onClick={() => setImportMode('replace')}
                >
                  {t('Replace', '覆盖本人库')}
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void handleDownloadJsonBackup()}
              >
                <Download />
                {t('Export JSON', '导出 JSON 备份')}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload />
                {t('Restore JSON', '从 JSON 恢复')}
              </Button>
            </div>

            {backupNotice && (
              <div className="rounded-md border border-emerald-500/40 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                {backupNotice}
              </div>
            )}
            {backupError && (
              <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {backupError}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <ConfirmDialog
        open={revokeTargetCode !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTargetCode(null)
        }}
        title={t(`Revoke invite ${revokeTargetCode ?? ''}?`, `立即注销邀请码 ${revokeTargetCode ?? ''}？`)}
        description={t(
          'Once revoked, nobody can register with this invite code anymore.',
          '注销后该邀请码立即失效，后续使用此码的新注册将被全部拦截。'
        )}
        confirmLabel={t('Revoke Now', '确认立即注销')}
        onConfirm={() => {
          const code = revokeTargetCode
          setRevokeTargetCode(null)
          if (code) void handleRevokeInvite(code)
        }}
      />

      <ConfirmDialog
        open={removePeerTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemovePeerTarget(null)
        }}
        title={t(`Disconnect "${removePeerTarget?.displayName ?? ''}"?`, `断开共享料场「${removePeerTarget?.displayName ?? ''}」？`)}
        description={t(
          `Remove ${removePeerTarget?.peerUrl ?? ''} from your connected shared markets? You can re-add its URL anytime.`,
          `移除后将不再聚合展示 ${removePeerTarget?.peerUrl ?? ''} 的公开需求与配方（随时可重新接入）。`
        )}
        confirmLabel={t('Disconnect', '确认断开')}
        onConfirm={() => {
          const peer = removePeerTarget
          setRemovePeerTarget(null)
          if (peer) {
            void handleRemovePeer(peer.id).then(() => {
              toast.info(t(`Disconnected ${peer.displayName}.`, `已断开共享料场「${peer.displayName}」。`))
            })
          }
        }}
      />

      <ConfirmDialog
        open={pendingRestore !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRestore(null)
        }}
        destructive={importMode === 'replace'}
        title={
          importMode === 'replace'
            ? t('Replace your stash with JSON backup?', '确认以备份覆盖本人库？')
            : t('Merge JSON backup into your stash?', '确认合并恢复 JSON 备份？')
        }
        description={
          pendingRestore
            ? t(
                `File "${pendingRestore.fileName}" contains ${pendingRestore.bomItems.length} parts, ${pendingRestore.boards.length} boards, and ${pendingRestore.footprints.length} footprints. ${importMode === 'replace' ? 'Replace mode will overwrite your existing personal records.' : 'Merge mode will add missing items and update existing ones.'}`,
                `备份文件「${pendingRestore.fileName}」包含 ${pendingRestore.bomItems.length} 项料库、${pendingRestore.boards.length} 块板卡、${pendingRestore.footprints.length} 个封装。${importMode === 'replace' ? '当前为「覆盖本人库」策略，会替换你名下已有数据！' : '当前为「合并更新」策略，将保留现有数据并合并补全。'}`
              )
            : ''
        }
        confirmLabel={importMode === 'replace' ? t('Overwrite & Restore', '确认覆盖恢复') : t('Merge & Restore', '确认合并恢复')}
        busy={busy}
        onConfirm={() => void confirmExecuteRestore()}
      />
    </div>
  )
}
