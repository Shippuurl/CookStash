import { useState } from 'react'
import { Copy, RefreshCw, Terminal } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import type { McpServerItem } from '@/types/studio'

interface McpViewProps {
  servers: McpServerItem[]
  mcpStatus: string
  mcpSources: string
  mcpLoading: boolean
  onRescan: () => Promise<void>
}

const MCP_STATUS_TEXT: Record<string, string> = {
  online: '在线',
  ready: '就绪',
  'addon-offline': '待启动',
  missing: '缺 addon',
  unprobed: '未探测',
  offline: '离线',
}

async function apiJson<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, options)
  const text = await res.text()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(text.slice(0, 200) || `HTTP ${res.status}`)
  }
}

export function McpView({
  servers,
  mcpStatus,
  mcpSources,
  mcpLoading,
  onRescan,
}: McpViewProps) {
  const [copyNotice, setCopyNotice] = useState('')
  const [mcpTestStatus, setMcpTestStatus] = useState('端点 /mcp（JSON-RPC 2.0）')
  const [mcpOutput, setMcpOutput] = useState('')
  const [mcpTools, setMcpTools] = useState<string[]>([])

  async function handleMcpTest(method: 'tools/list' | 'kb_stats' | 'eda_projects') {
    setMcpTestStatus(`${method} …`)
    try {
      if (method === 'tools/list') {
        const res = await apiJson<{
          result?: { tools?: { name: string; description: string }[] }
          error?: { message: string }
        }>('/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/list' }),
        })
        if (res.error) throw new Error(res.error.message)
        const tools = res.result?.tools ?? []
        setMcpTools(tools.map((t) => t.name))
        setMcpOutput(tools.map((t) => `${t.name} — ${t.description}`).join('\n'))
        setMcpTestStatus(`tools/list OK：${tools.length} 个工具`)
        return
      }
      const res = await apiJson<{
        result?: { content?: { text?: string }[]; isError?: boolean }
        error?: { message: string }
      }>('/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name: method, arguments: {} },
        }),
      })
      if (res.error) throw new Error(res.error.message)
      const text = res.result?.content?.[0]?.text ?? '（空）'
      setMcpOutput(text.length > 4000 ? `${text.slice(0, 4000)}\n…(截断)` : text)
      setMcpTestStatus(`${method} OK${res.result?.isError ? '（工具报错）' : ''}`)
    } catch (err) {
      setMcpTestStatus(`失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopyNotice(`已复制：${text}`)
    } catch {
      setCopyNotice(`复制失败，请手动复制：${text}`)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">MCP 入口与测试</h1>
          <p className="text-sm text-muted-foreground">
            {copyNotice || mcpStatus}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void onRescan()}
          disabled={mcpLoading}
        >
          <RefreshCw className={mcpLoading ? 'animate-spin' : ''} />
          重新扫描
        </Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">已注册 MCP Server ({servers.length})</CardTitle>
            <CardDescription>{mcpSources || '扫描客户端配置与端口状态'}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="divide-y rounded-lg border">
              {servers.map((s) => {
                const target = s.transport === 'http' ? s.endpoint : s.command
                const isReady = ['online', 'ready'].includes(s.status)
                return (
                  <div key={s.id} className="space-y-1.5 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="text-sm font-medium">{s.title || s.id}</span>
                        {target && (
                          <span className="truncate font-mono text-xs text-muted-foreground">
                            {target}
                          </span>
                        )}
                      </div>
                      <Badge variant={isReady ? 'secondary' : 'outline'}>
                        {MCP_STATUS_TEXT[s.status] || s.status}
                      </Badge>
                    </div>
                    {s.detail && (
                      <p className="text-xs text-muted-foreground">{s.detail}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {(s.clients ?? []).map((c) => (
                        <Badge key={c.name} variant="outline" className="text-[11px]">
                          {c.name}
                        </Badge>
                      ))}
                      {target && (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => void copyText(target)}
                        >
                          <Copy />
                          复制{s.transport === 'http' ? '端点' : '命令'}
                        </Button>
                      )}
                      {s.tools && s.tools.length > 0 && (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => {
                            setMcpTools(s.tools ?? [])
                            setMcpOutput(
                              `${s.title || s.id} 工具清单（${s.tools?.length ?? 0}）：\n${(s.tools ?? []).join('\n')}`
                            )
                          }}
                        >
                          看工具 ({s.tools.length})
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">MCP 测试（JSON-RPC 2.0）</CardTitle>
            <CardDescription>{mcpTestStatus}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleMcpTest('tools/list')}
              >
                <Terminal />
                tools/list
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleMcpTest('kb_stats')}
              >
                kb_stats
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleMcpTest('eda_projects')}
              >
                eda_projects
              </Button>
            </div>

            {mcpTools.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {mcpTools.map((t) => (
                  <Badge key={t} variant="secondary" className="font-mono text-[11px]">
                    {t}
                  </Badge>
                ))}
              </div>
            )}

            <pre className="max-h-96 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap">
              {mcpOutput || '点击上方按钮测试 /mcp JSON-RPC 2.0 调用'}
            </pre>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
