import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  Ban,
  Check,
  Copy,
  History,
  KeyRound,
  Play,
  Plug,
  RefreshCw,
  Shield,
  Terminal,
  Unplug,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { resolveApiUrl } from '@/lib/api'
import { copyText } from '@/lib/copy-text'
import { useI18n } from '@/lib/i18n'
import {
  AI_WORKFLOW_PROMPTS,
  buildAiBridgePrompt,
  buildMcpHttpConfig,
  buildMcpStdioConfig,
  getMcpEndpointUrl,
  type McpBridgeStatus,
  type McpToolMeta,
} from '@/lib/mcp'
import { toast } from '@/lib/toast'

interface McpViewProps {
  token: string
  mcpStatus: McpBridgeStatus | null
  cachedApiKey: string
  loading: boolean
  onRefresh: () => Promise<void>
  onRotateKey: (scope: 'read_only' | 'read_write') => Promise<string>
  onRevokeKey: () => Promise<void>
  onDisconnectClients: () => Promise<void>
  onCopyMcpPrompt: () => Promise<boolean>
}

export function McpView({
  token,
  mcpStatus,
  cachedApiKey,
  loading,
  onRefresh,
  onRotateKey,
  onRevokeKey,
  onDisconnectClients,
  onCopyMcpPrompt,
}: McpViewProps) {
  const { t, lang } = useI18n()
  const [copiedId, setCopiedId] = useState('')
  const [keyBusy, setKeyBusy] = useState(false)
  const [desiredScope, setDesiredScope] = useState<'read_only' | 'read_write'>(
    mcpStatus?.apiKeyScope ?? 'read_only'
  )
  const [confirmRevokeOpen, setConfirmRevokeOpen] = useState(false)
  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [toolFilter, setToolFilter] = useState('')
  const [probeBusy, setProbeBusy] = useState('')
  const [probeOutput, setProbeOutput] = useState('')
  const [probeLabel, setProbeLabel] = useState('')

  const endpoint = getMcpEndpointUrl()
  const origin = window.location.origin
  const toolCount = mcpStatus?.toolCount ?? 28
  const currentScope = mcpStatus?.apiKeyScope ?? desiredScope
  const auditLogs = mcpStatus?.recentAuditLogs ?? []

  const promptText = useMemo(
    () => buildAiBridgePrompt(lang, endpoint, cachedApiKey, toolCount),
    [lang, endpoint, cachedApiKey, toolCount]
  )
  const httpJson = useMemo(
    () => buildMcpHttpConfig(endpoint, cachedApiKey),
    [endpoint, cachedApiKey]
  )
  const stdioJson = useMemo(
    () => buildMcpStdioConfig(origin, cachedApiKey),
    [origin, cachedApiKey]
  )

  const filteredTools = useMemo(() => {
    const tools = mcpStatus?.tools ?? []
    const q = toolFilter.trim().toLowerCase()
    return tools.filter((item) => {
      if (selectedCategory !== 'all' && item.category !== selectedCategory) return false
      if (!q) return true
      return `${item.name} ${item.titleZh} ${item.titleEn} ${item.description} ${item.descriptionZh ?? ''}`
        .toLowerCase()
        .includes(q)
    })
  }, [mcpStatus, selectedCategory, toolFilter])

  function flashCopy(id: string, text: string, label?: string) {
    void copyText(text)
    setCopiedId(id)
    if (label) toast.success(label, { durationMs: 2200 })
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? '' : prev)), 1800)
  }

  async function handleCopyPrompt() {
    const ok = await onCopyMcpPrompt()
    if (ok) {
      setCopiedId('prompt')
      toast.success(t('AI MCP setup prompt copied.', '已复制 AI 接入提示词。'))
      window.setTimeout(() => setCopiedId((prev) => (prev === 'prompt' ? '' : prev)), 1800)
    }
  }

  async function handleRotateKey(scope: 'read_only' | 'read_write' = desiredScope) {
    setKeyBusy(true)
    try {
      setDesiredScope(scope)
      await onRotateKey(scope)
      toast.success(
        scope === 'read_only'
          ? t('Generated Read-Only MCP key (16 safe read tools).', '已签发「只读安全」MCP 密钥（仅放行 16 个查询/分析工具）。')
          : t('Generated Read+Write MCP key (all 28 tools).', '已签发「读写协作」MCP 密钥（放行全部 28 个工具）。')
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setKeyBusy(false)
    }
  }

  async function handleRevokeKeyConfirmed() {
    setConfirmRevokeOpen(false)
    setKeyBusy(true)
    try {
      await onRevokeKey()
      toast.info(t('MCP key revoked and bridged sessions cleared.', '已吊销 MCP 密钥并清空活跃桥接。'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setKeyBusy(false)
    }
  }

  async function runReadOnlyProbe(tool: McpToolMeta) {
    setProbeBusy(tool.name)
    setProbeLabel(`${tool.name} …`)
    try {
      const res = await fetch(resolveApiUrl('/studio/api/mcp'), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'X-CookStash-Ui-Probe': '1',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: {
            name: tool.name,
            arguments: tool.name === 'bom_search_catalog' ? { query: '100nF', limit: 5 } : {},
          },
        }),
      })
      const data = (await res.json()) as {
        result?: { content?: { text?: string }[]; isError?: boolean }
        error?: { message?: string }
      }
      if (data.error) throw new Error(data.error.message || 'RPC Error')
      const text = data.result?.content?.[0]?.text || '{}'
      setProbeOutput(text.length > 5000 ? `${text.slice(0, 5000)}\n…` : text)
      setProbeLabel(
        data.result?.isError
          ? `${tool.name} · ${t('Returned error', '返回错误')}`
          : `${tool.name} · OK`
      )
    } catch (err) {
      setProbeLabel(`${tool.name} · ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setProbeBusy('')
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">
              {t('MCP · AI Bridge', 'MCP · AI 助手桥接')}
            </h1>
            <Badge
              variant={mcpStatus?.connected ? 'default' : 'outline'}
              className={
                mcpStatus?.connected ? 'bg-emerald-600 text-white hover:bg-emerald-600' : ''
              }
            >
              {mcpStatus?.connected ? t('Bridged', '已桥接 AI') : t('Not Bridged', '未桥接 AI')}
            </Badge>
            <Badge variant="secondary" className="font-mono text-xs">
              {toolCount} {t('tools', '工具')}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'Built-in Streamable HTTP MCP (/studio/api/mcp) & stdio bridge with Read-Only / Read+Write permission levels and live call auditing.',
              '内置 Streamable HTTP MCP（/studio/api/mcp）与 stdio 桥接；支持只读/读写权限分级与每次 AI 调用实时审计。'
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => void handleCopyPrompt()}>
            {copiedId === 'prompt' ? <Check className="size-4" /> : <Copy className="size-4" />}
            {copiedId === 'prompt'
              ? t('Prompt Copied', '已复制 AI 提示词')
              : t('Copy AI Prompt', '一键复制 AI 提示词')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void onRefresh()} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />
            {t('Refresh', '刷新')}
          </Button>
        </div>
      </div>

      {/* Quick Starter Prompts once bridged (PA-03) */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-xl border bg-muted/20 px-3.5 py-2.5 text-xs">
        <span className="mr-1 font-medium text-muted-foreground">
          {t('One-click AI prompts:', '复制实战指令直接发给 AI：')}
        </span>
        {AI_WORKFLOW_PROMPTS.map((item) => (
          <Button
            key={item.id}
            type="button"
            size="xs"
            variant="outline"
            onClick={() =>
              flashCopy(
                `starter-${item.id}`,
                lang === 'en' ? item.promptEn : item.promptZh,
                t(`Copied: ${item.titleEn}`, `已复制指令「${item.titleZh}」`)
              )
            }
          >
            {copiedId === `starter-${item.id}` ? (
              <Check className="size-3 text-emerald-600" />
            ) : (
              <Copy className="size-3" />
            )}
            {lang === 'en' ? item.titleEn : item.titleZh}
          </Button>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        {/* Credentials, Scope Calibration (Parasuraman LOA) & Ready-to-Paste Snippets */}
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <KeyRound className="size-4" />
              {t('Connection Key & Permission Level', '专属密钥与权限分级')}
            </CardTitle>
            <CardDescription>
              {t(
                'Start with Read-Only (16 safe query tools) or switch to Read+Write (all 28 tools) when you want AI to update BOMs and orders.',
                '默认推荐「只读安全」（仅放行 16 个查询与算料工具）；需要让 AI 帮你入库、写 BOM 或导采购单时再切「读写协作」。'
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Permission Scope Selector */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2 text-xs">
              <div className="flex items-center gap-1.5">
                <Shield className="size-3.5 text-muted-foreground" />
                <span className="font-medium">{t('Key Scope', '密钥权限级别')}</span>
                {mcpStatus?.hasApiKey && (
                  <Badge variant={currentScope === 'read_only' ? 'secondary' : 'outline'} className="text-[10px]">
                    {currentScope === 'read_only'
                      ? t('Active: Read-Only', '当前：只读安全')
                      : t('Active: Read+Write', '当前：读写协作')}
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant={desiredScope === 'read_only' ? 'default' : 'outline'}
                  disabled={keyBusy}
                  onClick={() => void handleRotateKey('read_only')}
                >
                  {t('Read-Only (16)', '只读安全 (16)')}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={desiredScope === 'read_write' ? 'default' : 'outline'}
                  disabled={keyBusy}
                  onClick={() => void handleRotateKey('read_write')}
                >
                  {t('Read+Write (28)', '读写协作 (28)')}
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/25 px-3 py-2 text-xs">
              <div className="min-w-0 space-y-0.5">
                <div className="text-[11px] text-muted-foreground">
                  {t('Personal MCP Key', '个人 MCP 密钥')}
                </div>
                <div className="truncate font-mono">
                  {cachedApiKey
                    ? cachedApiKey
                    : mcpStatus?.hasApiKey
                      ? `${mcpStatus.apiKeyPrefix} (${t('Rotate to reveal', '点击轮换可查看完整明文')})`
                      : t('Not generated yet (auto-created on copy)', '尚未生成（点击复制提示词时自动生成）')}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {cachedApiKey && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      flashCopy('raw-key', cachedApiKey, t('MCP key copied.', '已复制 MCP 密钥。'))
                    }
                  >
                    {copiedId === 'raw-key' ? <Check className="size-3" /> : <Copy className="size-3" />}
                    {t('Copy Key', '复制密钥')}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={keyBusy}
                  onClick={() => void handleRotateKey(desiredScope)}
                >
                  <RefreshCw className={keyBusy ? 'size-3 animate-spin' : 'size-3'} />
                  {mcpStatus?.hasApiKey ? t('Rotate', '轮换密钥') : t('Generate', '生成密钥')}
                </Button>
                {mcpStatus?.hasApiKey && (
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={keyBusy}
                    onClick={() => setConfirmRevokeOpen(true)}
                  >
                    <Ban className="size-3" />
                    {t('Revoke', '吊销')}
                  </Button>
                )}
              </div>
            </div>

            <Tabs defaultValue="prompt">
              <TabsList>
                <TabsTrigger value="prompt">{t('AI Prompt', 'AI 提示词')}</TabsTrigger>
                <TabsTrigger value="http">HTTP MCP JSON</TabsTrigger>
                <TabsTrigger value="stdio">stdio JSON</TabsTrigger>
              </TabsList>

              <TabsContent value="prompt" className="space-y-2 pt-2">
                <div className="flex justify-end">
                  <Button size="xs" variant="outline" onClick={() => void handleCopyPrompt()}>
                    {copiedId === 'prompt' ? <Check className="size-3" /> : <Copy className="size-3" />}
                    {copiedId === 'prompt' ? t('Copied', '已复制') : t('Copy Prompt', '复制提示词')}
                  </Button>
                </div>
                <pre className="max-h-60 overflow-auto rounded-lg border bg-muted/35 p-3 font-mono text-[11px] whitespace-pre-wrap">
                  {promptText}
                </pre>
              </TabsContent>

              <TabsContent value="http" className="space-y-2 pt-2">
                <div className="flex justify-end">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      flashCopy('http-json', httpJson, t('HTTP MCP JSON copied.', '已复制 HTTP MCP 配置。'))
                    }
                  >
                    {copiedId === 'http-json' ? <Check className="size-3" /> : <Copy className="size-3" />}
                    {copiedId === 'http-json' ? t('Copied', '已复制') : t('Copy JSON', '复制 JSON')}
                  </Button>
                </div>
                <pre className="max-h-60 overflow-auto rounded-lg border bg-muted/35 p-3 font-mono text-[11px] whitespace-pre-wrap">
                  {httpJson}
                </pre>
              </TabsContent>

              <TabsContent value="stdio" className="space-y-2 pt-2">
                <div className="flex justify-end">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      flashCopy('stdio-json', stdioJson, t('stdio MCP JSON copied.', '已复制 stdio MCP 配置。'))
                    }
                  >
                    {copiedId === 'stdio-json' ? <Check className="size-3" /> : <Copy className="size-3" />}
                    {copiedId === 'stdio-json' ? t('Copied', '已复制') : t('Copy JSON', '复制 JSON')}
                  </Button>
                </div>
                <pre className="max-h-60 overflow-auto rounded-lg border bg-muted/35 p-3 font-mono text-[11px] whitespace-pre-wrap">
                  {stdioJson}
                </pre>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>

        {/* Active Bridged AI Clients, Audit Log Timeline & Live Probe Output */}
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Plug className="size-4" />
                {t('Bridged Clients & Audit', '已桥接客户端与审计')}
              </CardTitle>
              <CardDescription>
                {t(
                  `${mcpStatus?.totalCalls ?? 0} total tool calls`,
                  `累计工具调用 ${mcpStatus?.totalCalls ?? 0} 次`
                )}
              </CardDescription>
            </div>
            {mcpStatus?.connected && (
              <Button size="xs" variant="ghost" onClick={() => void onDisconnectClients()}>
                <Unplug className="size-3.5" />
                {t('Reset', '清空记录')}
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {mcpStatus && mcpStatus.activeClients.length > 0 ? (
              <div className="space-y-2">
                {mcpStatus.activeClients.map((client) => (
                  <div key={client.id} className="rounded-lg border px-3 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">
                        {client.clientName}
                        {client.clientVersion ? ` ${client.clientVersion}` : ''}
                      </span>
                      <Badge variant="outline" className="font-mono text-[10px] uppercase">
                        {client.transport}
                      </Badge>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
                      <span>
                        {client.lastTool
                          ? `${t('Last', '最近')}: ${client.lastTool}`
                          : t('Initialized', '已握手')}
                      </span>
                      <span className="tabular-nums">
                        {client.callCount} {t('calls', '次')} · {client.lastSeenAt}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                {t(
                  'No external AI client has connected yet. Copy the AI prompt and paste it into your AI assistant.',
                  '还没有外部 AI 接入。点击「一键复制 AI 提示词」粘贴给你的 AI，调用一次即可自动点亮。'
                )}
              </div>
            )}

            {/* Parasuraman LOA 7: AI Call Audit Timeline */}
            <div className="space-y-1.5 border-t pt-3">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-medium">
                  <History className="size-3.5" />
                  {t(`AI Call Audit (${auditLogs.length})`, `AI 调用审计流（${auditLogs.length}）`)}
                </span>
              </div>
              {auditLogs.length === 0 ? (
                <div className="rounded-lg border border-dashed px-3 py-3 text-center text-[11px] text-muted-foreground">
                  {t('External AI tool calls will be logged here with arguments and outcome.', '外部 AI 每次调用工具的时间、参数与结果都会记录在这里。')}
                </div>
              ) : (
                <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                  {auditLogs.slice(0, 12).map((log) => (
                    <div
                      key={log.id}
                      className={`rounded-md border px-2.5 py-1.5 text-[11px] ${
                        log.isError ? 'border-destructive/40 bg-destructive/5' : 'bg-muted/20'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold">{log.toolName}</span>
                        <span className="text-[10px] text-muted-foreground">{log.createdAt.slice(5)}</span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                        <span className="truncate font-mono">{log.clientName} · {log.argsSummary}</span>
                        <Badge variant={log.isError ? 'destructive' : 'secondary'} className="shrink-0 text-[9px]">
                          {log.isError ? t('Blocked/Err', '拦截/报错') : 'OK'}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-1.5 border-t pt-3">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-medium">
                  <Terminal className="size-3.5" />
                  {t('Online Probe Result', '在线工具试跑结果')}
                </span>
                {probeLabel && (
                  <span className="truncate font-mono text-[11px] text-muted-foreground">
                    {probeLabel}
                  </span>
                )}
              </div>
              <pre className="max-h-44 overflow-auto rounded-lg border bg-muted/35 p-2.5 font-mono text-[11px] whitespace-pre-wrap">
                {probeOutput ||
                  t(
                    'Click "Test" on any read-only tool below to inspect live JSON output.',
                    '点击下方任意只读工具的「试跑」，可直接在页面查看实时返回数据（不触发外部 AI 桥接状态）。'
                  )}
              </pre>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Full Tool Catalog (Localized zh/en descriptions + destructive hint) */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-base">
              {t(`MCP Capabilities (${filteredTools.length})`, `MCP 全部能力清单（${filteredTools.length}）`)}
            </CardTitle>
            <CardDescription>
              {t(
                'Covers inventory, LCSC catalog, board BOMs & kit planning, procurement, market, PCB Plaza, federation, and invites.',
                '覆盖库存目录、炒料齐套、采购入库、料场与联邦节点、PCB 广场、封装库及邀请码管理。'
              )}
            </CardDescription>
          </div>
          <Input
            value={toolFilter}
            onChange={(e) => setToolFilter(e.target.value)}
            placeholder={t('Filter tools…', '搜索工具名或功能…')}
            className="h-8 w-full sm:w-56"
          />
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs"
              variant={selectedCategory === 'all' ? 'default' : 'outline'}
              onClick={() => setSelectedCategory('all')}
            >
              {t('All', '全部')} ({mcpStatus?.tools.length ?? 0})
            </Button>
            {(mcpStatus?.categories ?? []).map((cat) => {
              const cnt = (mcpStatus?.tools ?? []).filter((tl) => tl.category === cat.id).length
              return (
                <Button
                  key={cat.id}
                  size="xs"
                  variant={selectedCategory === cat.id ? 'default' : 'outline'}
                  onClick={() => setSelectedCategory(cat.id)}
                >
                  {lang === 'en' ? cat.titleEn : cat.titleZh} ({cnt})
                </Button>
              )
            })}
          </div>

          <div className="grid gap-2.5 md:grid-cols-2">
            {filteredTools.map((tool) => (
              <div
                key={tool.name}
                className="flex items-start justify-between gap-3 rounded-lg border p-3 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-semibold">{tool.name}</span>
                    <Badge variant={tool.readOnly ? 'secondary' : 'outline'} className="text-[10px]">
                      {tool.readOnly ? t('Read', '只读') : t('Write', '写入')}
                    </Badge>
                    {tool.destructive && (
                      <Badge variant="outline" className="border-amber-500/40 text-[10px] text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="mr-0.5 size-2.5" />
                        {t('High-Impact', '高危需确认')}
                      </Badge>
                    )}
                  </div>
                  <div className="font-medium text-foreground/90">
                    {lang === 'en' ? tool.titleEn : tool.titleZh}
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {lang === 'en' ? tool.description : tool.descriptionZh || tool.description}
                  </p>
                </div>
                {tool.readOnly && (
                  <Button
                    size="xs"
                    variant="outline"
                    className="shrink-0"
                    disabled={probeBusy === tool.name}
                    onClick={() => void runReadOnlyProbe(tool)}
                  >
                    <Play className="size-3" />
                    {probeBusy === tool.name ? '…' : t('Test', '试跑')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmRevokeOpen}
        onOpenChange={setConfirmRevokeOpen}
        title={t('Revoke personal MCP key?', '确认吊销个人 MCP 密钥？')}
        description={t(
          'All connected AI clients using this key will immediately receive 401 Unauthorized until you issue and configure a new key.',
          '吊销后，所有正在使用该密钥的外部 AI 客户端将立即断开（返回 401），需重新签发并配置新密钥。'
        )}
        confirmLabel={t('Revoke Now', '确认吊销')}
        busy={keyBusy}
        onConfirm={() => void handleRevokeKeyConfirmed()}
      />
    </div>
  )
}
