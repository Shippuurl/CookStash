import { useEffect, useState } from 'react'
import { Lock, UserPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SecurityShieldWidget } from '@/components/security-shield-widget'
import { CookStashMascot } from '@/components/webgl/cookstash-mascot'
import { LuminousArcCanvas } from '@/components/webgl/luminous-arc-canvas'
import { apiJson } from '@/lib/api'
import { LanguageToggle, useI18n } from '@/lib/i18n'
import type { StudioMember } from '@/types/studio'

interface LoginViewProps {
  onLoggedIn: (token: string, member: StudioMember) => void
  onServerChanged?: () => void
}

interface HealthInfo {
  ok: boolean
  needsSetup?: boolean
  deploymentProfile?: 'community' | 'personal_private'
  registrationMode?: 'open' | 'invite_only' | 'approval_required' | 'closed'
  allowRegister?: boolean
  inviteRequired?: boolean
  memberCount?: number
}

export function LoginView({ onLoggedIn }: LoginViewProps) {
  const { tr, t } = useI18n()
  const [health, setHealth] = useState<HealthInfo | null>(null)
  const [healthError, setHealthError] = useState('')

  const [initialInvite] = useState<string>(() => {
    const code = new URLSearchParams(window.location.search).get('signup_invite')
    if (code && code.trim()) {
      const clean = code.trim().toUpperCase()
      const url = new URL(window.location.href)
      url.searchParams.delete('signup_invite')
      window.history.replaceState({}, '', url.pathname + url.search)
      return clean
    }
    return ''
  })

  const [tab, setTab] = useState<'login' | 'register'>(() =>
    initialInvite ? 'register' : 'login'
  )
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [inviteCode, setInviteCode] = useState(initialInvite)
  const [verifyToken, setVerifyToken] = useState('')
  const [shieldRefresh, setShieldRefresh] = useState(0)
  const [loginNeedsShield, setLoginNeedsShield] = useState(false)
  const [honeypot, setHoneypot] = useState({ hpWebsite: '', hpCompany: '' })
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    let active = true
    void apiJson<HealthInfo>('/studio/api/health')
      .then((h) => {
        if (!active) return
        setHealth(h)
        setHealthError('')
        if (h.needsSetup) {
          setTab('register')
        }
      })
      .catch((err) => {
        if (!active) return
        setHealth(null)
        setHealthError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      active = false
    }
  }, [])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if ((tab === 'register' || loginNeedsShield) && !verifyToken) {
      setError(t('Complete verification first.', '请先完成点击验证再提交'))
      return
    }
    setSubmitting(true)
    try {
      const endpoint =
        tab === 'register' ? '/studio/api/auth/register' : '/studio/api/auth/login'
      const body =
        tab === 'register'
          ? {
              username: username.trim(),
              password,
              email: email.trim(),
              name: displayName.trim() || username.trim(),
              department: t('Personal Stash', '个人料库'),
              inviteCode: inviteCode.trim().toUpperCase(),
              verifyToken,
              hpWebsite: honeypot.hpWebsite,
              hpCompany: honeypot.hpCompany,
            }
          : {
              username: username.trim(),
              password,
              verifyToken,
              hpWebsite: honeypot.hpWebsite,
              hpCompany: honeypot.hpCompany,
            }

      const data = await apiJson<{ token: string; member: StudioMember }>(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      onLoggedIn(data.token, data.member)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      if (tab === 'login' && (msg.includes('人机安全验证') || msg.includes('行为验证'))) {
        setLoginNeedsShield(true)
      }
      setVerifyToken('')
      setShieldRefresh((k) => k + 1)
    } finally {
      setSubmitting(false)
    }
  }

  const canRegister = Boolean(health?.needsSetup || health?.allowRegister)
  const isRegister = tab === 'register' || Boolean(health?.needsSetup)

  return (
    <div translate="no" className="notranslate flex min-h-svh bg-background text-foreground">
      {/* Left obsidian rounded panel with GLSL Luminous Arc + 3D mascot */}
      <div className="relative m-3 hidden overflow-hidden rounded-xl bg-[#050507] lg:flex lg:w-1/2">
        <LuminousArcCanvas />

        <div className="absolute top-0 right-0 left-0 z-20 flex items-center justify-between p-6">
          <span className="text-sm font-semibold tracking-tight text-white">
            {tr('brand.name')}
          </span>
        </div>

        <div className="relative z-10 flex h-full w-full flex-col items-center justify-center gap-5 px-12 text-center">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(5,5,7,0.68)_0%,rgba(5,5,7,0.22)_46%,transparent_72%)]"
          />
          <CookStashMascot
            size="hero"
            mood="idle"
            className="relative z-10 h-56 w-56 transition-transform duration-300 hover:scale-105"
          />
          <p className="relative z-10 max-w-md text-2xl leading-relaxed font-normal tracking-tight text-white/75 [text-shadow:0_2px_18px_rgba(0,0,0,0.85)]">
            {tr('brand.sloganPrefix')}{' '}
            <span className="font-medium text-white">{tr('brand.sloganHighlight')}</span>
          </p>
        </div>
      </div>

      {/* Right clean auth panel */}
      <div className="relative flex w-full flex-col items-center justify-center bg-background px-8 py-12 lg:w-1/2">
        <div className="absolute top-5 right-5 z-20 flex items-center gap-2">
          <LanguageToggle className="rounded-none" />
        </div>

        <div className="w-full max-w-[380px] space-y-7">
          <div className="space-y-2 text-center">
            <div className="mx-auto flex justify-center lg:hidden">
              <CookStashMascot size="mini" mood="idle" className="h-32 w-32" />
            </div>
            <h1 className="text-2xl font-medium tracking-tight text-foreground">
              {tr('login.welcome')}
            </h1>
            <p className="text-sm text-muted-foreground">
              {health?.needsSetup
                ? t('Create the administrator account to initialize this server.', '创建管理员账号以初始化服务器。')
                : isRegister
                  ? health?.inviteRequired
                    ? t('Register with an invite code.', '使用邀请码注册。')
                    : t('Create your account.', '创建新账号。')
                  : tr('login.subtitle')}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="login-username" className="text-xs font-normal text-muted-foreground">
                  {tr('login.username')}
                </Label>
                <Input
                  id="login-username"
                  className="h-10 rounded-none border-border bg-transparent px-3 text-sm shadow-none focus-visible:ring-1"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={tr('login.usernamePlaceholder')}
                  autoComplete="username"
                  required
                  autoFocus
                />
              </div>

              {isRegister && (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1.5">
                      <Label htmlFor="reg-name" className="text-xs font-normal text-muted-foreground">
                        {tr('login.displayName')}
                      </Label>
                      <Input
                        id="reg-name"
                        className="h-10 rounded-none border-border bg-transparent px-3 text-sm shadow-none"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder={tr('login.displayNamePlaceholder')}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="reg-email" className="text-xs font-normal text-muted-foreground">
                        {t('Email (Optional)', '邮箱（选填）')}
                      </Label>
                      <Input
                        id="reg-email"
                        type="email"
                        className="h-10 rounded-none border-border bg-transparent px-3 text-sm shadow-none"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="name@example.com"
                        autoComplete="email"
                      />
                    </div>
                  </div>
                </>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="login-password" className="text-xs font-normal text-muted-foreground">
                  {tr('login.password')}
                </Label>
                <Input
                  id="login-password"
                  type="password"
                  className="h-10 rounded-none border-border bg-transparent px-3 text-sm shadow-none focus-visible:ring-1"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    isRegister
                      ? tr('login.newPasswordPlaceholder')
                      : tr('login.passwordPlaceholder')
                  }
                  autoComplete={isRegister ? 'new-password' : 'current-password'}
                  required
                />
              </div>

              {isRegister && health?.inviteRequired && !health?.needsSetup && (
                <div className="space-y-1.5">
                  <Label htmlFor="reg-invite" className="text-xs font-normal text-muted-foreground">
                    {tr('login.inviteCode')}
                  </Label>
                  <Input
                    id="reg-invite"
                    className="h-10 rounded-none border-border bg-transparent px-3 font-mono text-sm uppercase shadow-none"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="CS-XXXX-XXXX"
                    required
                  />
                </div>
              )}

              {(isRegister || loginNeedsShield) && health?.ok && (
                <SecurityShieldWidget
                  scene={isRegister ? 'register' : 'login'}
                  refreshKey={shieldRefresh}
                  onVerified={(tok) => {
                    setVerifyToken(tok)
                    setError('')
                  }}
                  onReset={() => setVerifyToken('')}
                  onHoneypotChange={setHoneypot}
                />
              )}
            </div>

            {error && <p className="text-xs text-destructive">{error}</p>}
            {!health?.ok && healthError && (
              <p className="text-xs text-destructive">{healthError}</p>
            )}

            <Button
              type="submit"
              className="h-11 w-full rounded-none bg-[#121212] text-sm font-medium text-white shadow-none transition-colors hover:bg-[#27272a]"
              disabled={submitting}
            >
              {isRegister ? <UserPlus className="size-4" /> : <Lock className="size-4" />}
              {submitting
                ? tr('login.submitting')
                : health?.needsSetup
                  ? tr('login.initAdmin')
                  : isRegister
                    ? tr('login.createAccount')
                    : tr('login.continueSignIn')}
            </Button>
          </form>

          {!health?.needsSetup && canRegister && (
            <div className="space-y-3 text-center">
              <div className="text-xs text-muted-foreground">{tr('login.or')}</div>
              <button
                type="button"
                onClick={() => {
                  setTab(isRegister ? 'login' : 'register')
                  setError('')
                  setVerifyToken('')
                  setShieldRefresh((k) => k + 1)
                }}
                className="text-sm font-medium text-foreground underline-offset-4 transition-opacity hover:underline hover:opacity-80"
              >
                {isRegister
                  ? tr('login.signIn')
                  : health?.inviteRequired
                    ? t('Register with Invite Code', '使用邀请码注册')
                    : tr('login.createAccount')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
