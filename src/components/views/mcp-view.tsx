import { useMemo, useState } from 'react'
import {
  Ban,
  Check,
  Copy,
  KeyRound,
  Play,
  Plug,
  RefreshCw,
  Terminal,
  Unplug,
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
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { resolveApiUrl } from '@/lib/api'
import { copyText } from '@/lib/copy-text'
import { useI18n } from '@/lib/i18n'
import {
  buildAiBridgePrompt,
  buildMcpHttpConfig,
  buildMcpStdioConfig,
  getMcpEndpointUrl,
  type McpBridgeStatus,
  type McpToolMeta,
} from '@/lib/mcp'

interface McpViewProps {
  token: string
  mcpStatus: McpBridgeStatus | null
  cachedApiKey: string
  loading: boolean
  onRefresh: () => Promise<void>
  onRotateKey: () => Promise<string>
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
  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [toolFilter, setToolFilter] = useState('')
  const [probeBusy, setProbeBusy] = useState('')
  const [probeOutput, setProbeOutput] = useState('')
  const [probeLabel, setProbeLabel] = useState('')

  const endpoint = getMcpEndpointUrl()
  const origin = window.location.origin
  const toolCount = mcpStatus?.toolCount ?? 28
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
      return `${item.name} ${item.titleZh} ${item.titleEn} ${item.description}`.toLowerCase().includes(q)
    })
  }, [mcpStatus, selectedCategory, toolFilter])

  function flashCopy(id: string, text: string) {
    void copyText(text)
    setCopiedId(id)
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? '' : prev)), 1800)
  }

  async function handleCopyPrompt() {
    const ok = await onCopyMcpPrompt()
    if (ok) {
      setCopiedId('prompt')
      window.setTimeout(() => setCopiedId((prev) => (prev === 'prompt' ? '' : prev)), 1800)
    }
  }

  async function handleRotateKey() {
    setKeyBusy(true)
    try {
      await onRotateKey()
    } finally {
      setKeyBusy(false)
    }
  }

  async function handleRevokeKey() {
    setKeyBusy(true)
    try {
      await onRevokeKey()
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
              'Built-in Streamable HTTP MCP (/studio/api/mcp) and stdio bridge. Once your AI calls any tool, the sidebar mascot unlocks PCB memes.',
              '内置 Streamable HTTP MCP（/studio/api/mcp）与 stdio 桥接；你的 AI 连接调用后，左下角料仔就会解锁 PCB 梗模式。'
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

      <div className="grid gap-4 lg:grid-cols-5">
        {/* Credentials & Ready-to-Paste Snippets */}
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <KeyRound className="size-4" />
              {t('Connection Key & Quick Setup', '专属凭证与一键接入')}
            </CardTitle>
            <CardDescription>
              {t(
                'Generate a personal csk_ key, then paste the prompt directly to your AI client.',
                '生成专属 csk_ 密钥后，把提示词直接发给 AI 即可自动配置接入。'
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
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
                    onClick={() => flashCopy('raw-key', cachedApiKey)}
                  >
                    {copiedId === 'raw-key' ? <Check className="size-3" /> : <Copy className="size-3" />}
                    {t('Copy Key', '复制密钥')}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={keyBusy}
                  onClick={() => void handleRotateKey()}
                >
                  <RefreshCw className={keyBusy ? 'size-3 animate-spin' : 'size-3'} />
                  {mcpStatus?.hasApiKey ? t('Rotate', '轮换密钥') : t('Generate', '生成密钥')}
                </Button>
                {mcpStatus?.hasApiKey && (
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={keyBusy}
                    onClick={() => void handleRevokeKey()}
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
                    onClick={() => flashCopy('http-json', httpJson)}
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
                    onClick={() => flashCopy('stdio-json', stdioJson)}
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

        {/* Active Bridged AI Clients & Live Probe Output */}
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Plug className="size-4" />
                {t('Bridged AI Clients', '已桥接 AI 客户端')}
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
                  <div
                    key={client.id}
                    className="rounded-lg border px-3 py-2 text-xs"
                  >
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
              <pre className="max-h-52 overflow-auto rounded-lg border bg-muted/35 p-2.5 font-mono text-[11px] whitespace-pre-wrap">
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

      {/* Full Tool Catalog */}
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
                  </div>
                  <div className="font-medium text-foreground/90">
                    {lang === 'en' ? tool.titleEn : tool.titleZh}
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {tool.description}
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
    </div>
  )
}
