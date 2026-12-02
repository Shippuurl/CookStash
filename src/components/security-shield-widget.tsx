import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, RefreshCw, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { apiJson } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { solveAltchaPow } from '@/lib/pow-solver'

export type SecurityScene = 'register' | 'login' | 'publish' | 'report'

interface ClickInteractive {
  type: 'click'
  width: number
  height: number
  targetLabels: string[]
  imageDataUrl: string
  promptEn: string
  promptZh: string
}

interface ChallengeResponse {
  challengeId: string
  scene: SecurityScene
  issuedAt: number
  expiresAt: number
  riskLevel: string
  requireInteractive: boolean
  pow: {
    algorithm: string
    challenge: string
    salt: string
    maxNumber: number
    signature: string
  }
  interactive: ClickInteractive | null
}

interface SecurityShieldWidgetProps {
  scene: SecurityScene
  refreshKey?: number
  onVerified: (verifyToken: string) => void
  onReset?: () => void
  onHoneypotChange?: (hp: { hpWebsite: string; hpCompany: string }) => void
}

export function SecurityShieldWidget({
  scene,
  refreshKey = 0,
  onVerified,
  onReset,
  onHoneypotChange,
}: SecurityShieldWidgetProps) {
  const { t } = useI18n()
  const [challenge, setChallenge] = useState<ChallengeResponse | null>(null)
  const [powNumber, setPowNumber] = useState<number | null>(null)
  const [powMs, setPowMs] = useState<number | null>(null)
  const [phase, setPhase] = useState<
    'loading' | 'solving' | 'interactive' | 'verifying' | 'verified' | 'error'
  >('loading')
  const [errorMsg, setErrorMsg] = useState('')

  // Hidden honeypot decoy fields
  const [hpWebsite, setHpWebsite] = useState('')
  const [hpCompany, setHpCompany] = useState('')

  const [clickPoints, setClickPoints] = useState<{ x: number; y: number; t: number }[]>([])
  const startTimeRef = useRef<number>(0)
  const abortRef = useRef<AbortController | null>(null)

  const submitVerify = useCallback(
    async (
      ch: ChallengeResponse,
      solvedNumber: number,
      extra: {
        interactiveType: 'none' | 'click'
        clickPoints?: { x: number; y: number; t: number }[]
        durationMs?: number
      }
    ) => {
      setPhase('verifying')
      setErrorMsg('')
      try {
        const res = await apiJson<{ ok: boolean; verifyToken: string }>('/studio/api/security/verify', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            challengeId: ch.challengeId,
            scene: ch.scene,
            powNumber: solvedNumber,
            powSalt: ch.pow.salt,
            powChallenge: ch.pow.challenge,
            powSignature: ch.pow.signature,
            interactiveType: extra.interactiveType,
            clickPoints: extra.clickPoints ?? [],
            durationMs: extra.durationMs ?? 0,
            hpWebsite,
            hpCompany,
          }),
        })
        setPhase('verified')
        onVerified(res.verifyToken)
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
        setPhase('error')
        onReset?.()
      }
    },
    [hpWebsite, hpCompany, onVerified, onReset]
  )

  const loadChallenge = useCallback(async () => {
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl

    onReset?.()
    setPhase('loading')
    setErrorMsg('')
    setPowNumber(null)
    setPowMs(null)
    setClickPoints([])
    startTimeRef.current = 0

    try {
      const ch = await apiJson<ChallengeResponse>(
        `/studio/api/security/challenge?scene=${encodeURIComponent(scene)}&mode=click`
      )
      if (ctrl.signal.aborted) return
      setChallenge(ch)
      setPhase('solving')

      const solved = await solveAltchaPow(
        ch.pow.salt,
        ch.pow.challenge,
        ch.pow.maxNumber,
        ctrl.signal
      )
      if (ctrl.signal.aborted) return
      setPowNumber(solved.number)
      setPowMs(solved.elapsedMs)

      if (!ch.requireInteractive) {
        await submitVerify(ch, solved.number, { interactiveType: 'none' })
      } else {
        setPhase('interactive')
      }
    } catch (err) {
      if (ctrl.signal.aborted) return
      setErrorMsg(err instanceof Error ? err.message : String(err))
      setPhase('error')
    }
  }, [scene, onReset, submitVerify])

  useEffect(() => {
    void loadChallenge()
    return () => {
      abortRef.current?.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, refreshKey])

  function handleCanvasClick(e: React.MouseEvent<HTMLDivElement>) {
    if (!challenge || !challenge.interactive || powNumber === null || phase !== 'interactive') {
      return
    }
    const rect = e.currentTarget.getBoundingClientRect()
    const scaleX = challenge.interactive.width / Math.max(rect.width, 1)
    const scaleY = challenge.interactive.height / Math.max(rect.height, 1)
    const x = Math.round((e.clientX - rect.left) * scaleX)
    const y = Math.round((e.clientY - rect.top) * scaleY)
    const now = performance.now()
    if (!startTimeRef.current) startTimeRef.current = now
    const tRel = Math.round(now - startTimeRef.current)

    const next = [...clickPoints, { x, y, t: tRel }]
    setClickPoints(next)

    if (next.length >= challenge.interactive.targetLabels.length) {
      const durationMs = Math.max(300, Math.round(now - startTimeRef.current) + 280)
      void submitVerify(challenge, powNumber, {
        interactiveType: 'click',
        clickPoints: next,
        durationMs,
      })
    }
  }

  const activeInter = challenge?.interactive

  return (
    <div className="space-y-2 border border-border bg-muted/20 p-3 text-xs">
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: '-9999px',
          width: '1px',
          height: '1px',
          overflow: 'hidden',
        }}
      >
        <input
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          value={hpWebsite}
          onChange={(e) => {
            setHpWebsite(e.target.value)
            onHoneypotChange?.({ hpWebsite: e.target.value, hpCompany })
          }}
        />
        <input
          type="text"
          name="companyUrl"
          tabIndex={-1}
          autoComplete="off"
          value={hpCompany}
          onChange={(e) => {
            setHpCompany(e.target.value)
            onHoneypotChange?.({ hpWebsite, hpCompany: e.target.value })
          }}
        />
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium">
          {phase === 'verified' ? (
            <CheckCircle2 className="size-4 text-emerald-600" />
          ) : (
            <ShieldCheck className="size-4 text-foreground/75" />
          )}
          <span>
            {phase === 'verified'
              ? t('Verified', '已通过验证')
              : phase === 'solving' || phase === 'loading'
                ? t('Verifying…', '验证准备中…')
                : phase === 'verifying'
                  ? t('Checking…', '核验中…')
                  : t('Verification', '安全验证')}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {powMs !== null && (
            <span className="font-mono text-[10px] text-muted-foreground">
              {powMs}ms
            </span>
          )}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t('Refresh verification challenge', '刷新验证码')}
            title={t('Refresh', '刷新')}
            onClick={() => void loadChallenge()}
          >
            <RefreshCw
              className={`size-3.5 ${phase === 'loading' || phase === 'solving' ? 'animate-spin' : ''}`}
            />
          </Button>
        </div>
      </div>

      {phase === 'interactive' && activeInter && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-foreground">
              {t(activeInter.promptEn, activeInter.promptZh)}
            </span>
            <span className="font-mono text-muted-foreground">
              {clickPoints.length}/{activeInter.targetLabels.length}
            </span>
          </div>
          <div
            onClick={handleCanvasClick}
            className="relative mx-auto cursor-crosshair overflow-hidden border border-border bg-[#0e1117] select-none"
            style={{ width: activeInter.width, height: activeInter.height }}
          >
            <img
              src={activeInter.imageDataUrl}
              alt="Verification canvas"
              draggable={false}
              className="block h-full w-full"
            />
            {clickPoints.map((pt, idx) => (
              <span
                key={idx}
                style={{ left: pt.x - 10, top: pt.y - 10 }}
                className="pointer-events-none absolute flex size-5 items-center justify-center rounded-full bg-emerald-500 font-mono text-[10px] font-bold text-black shadow"
              >
                {idx + 1}
              </span>
            ))}
          </div>
        </div>
      )}

      {phase === 'error' && (
        <div className="flex items-center justify-between gap-2 text-destructive">
          <span>{errorMsg || t('Verification failed', '验证未通过')}</span>
          <Button type="button" size="xs" variant="outline" onClick={() => void loadChallenge()}>
            {t('Retry', '重试')}
          </Button>
        </div>
      )}
    </div>
  )
}
