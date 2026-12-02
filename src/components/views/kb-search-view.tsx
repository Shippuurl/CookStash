import { useState } from 'react'
import { FileText, Search, Sparkles } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

interface KbHit {
  id: string
  score?: number | null
  channels?: string[]
  lineText?: string
  snippet?: string
}

interface KbDoc {
  ok: boolean
  id: string
  source?: string
  commit?: string
  license?: string
  kind?: string
  text: string
  error?: string
}

const QUICK_QUERIES = ['阻焊桥怎么做', 'thermal via', 'stackup 叠层', '差分线阻抗']

async function apiJson<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, options)
  const text = await res.text()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(text.slice(0, 200) || `HTTP ${res.status}`)
  }
}

export function KbSearchView() {
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<'hybrid' | 'lexical' | 'semantic'>('hybrid')
  const [status, setStatus] = useState(
    '本地 kb-pcb：Zoekt 词法 + LanceDB 语义，Jev 重排；点左侧标题看正文。'
  )
  const [hits, setHits] = useState<KbHit[]>([])
  const [searching, setSearching] = useState(false)
  const [selectedDoc, setSelectedDoc] = useState<KbDoc | null>(null)
  const [docLoading, setDocLoading] = useState(false)
  const [previewMode, setPreviewMode] = useState<'markdown' | 'raw'>('markdown')

  async function runSearch(targetQuery: string) {
    const q = targetQuery.trim()
    if (!q) return
    setSearching(true)
    setStatus('检索中…（首次加载语义模型会慢几秒）')
    setHits([])
    try {
      const data = await apiJson<{
        ok: boolean
        error?: string
        recall: { lexical: number; semantic: number; fused: number }
        provider?: string
        latencyMs?: number
        semanticError?: string
        hits: KbHit[]
      }>('/kb/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: q, topK: 10, mode, rerank: true }),
      })
      if (!data.ok) throw new Error(data.error || '检索失败')
      setHits(data.hits)
      setStatus(
        `词法 ${data.recall.lexical} / 语义 ${data.recall.semantic} → 融合 ${data.recall.fused} · 重排 ${data.provider || '关闭'}${data.latencyMs ? ` ${data.latencyMs}ms` : ''}${data.semanticError ? ` · ${data.semanticError}` : ''}`
      )
    } catch (err) {
      setStatus(`失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSearching(false)
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    void runSearch(query)
  }

  async function handleOpenDoc(id: string) {
    setDocLoading(true)
    setStatus(`读取 ${id} …`)
    try {
      const doc = await apiJson<KbDoc>(
        `/kb/doc?id=${encodeURIComponent(id)}&maxChars=6000`
      )
      if (!doc.ok) throw new Error(doc.error || '读取失败')
      setSelectedDoc(doc)
      setStatus(
        `${doc.id} · ${doc.source ?? ''}@${String(doc.commit ?? '').slice(0, 8)} · ${doc.kind ?? ''}`
      )
    } catch (err) {
      setStatus(`失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setDocLoading(false)
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="text-lg">PCB 知识库检索（kb-pcb）</CardTitle>
              <CardDescription>{status}</CardDescription>
            </div>
            <Badge variant="secondary">核心功能 · Zoekt + LanceDB</Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="例如：阻焊桥怎么做 / thermal via / stackup 叠层"
              className="min-w-64 flex-1"
              autoFocus
            />
            <Select
              value={mode}
              onValueChange={(v) => {
                if (v) setMode(v as 'hybrid' | 'lexical' | 'semantic')
              }}
            >
              <SelectTrigger className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="hybrid">hybrid 词法+语义</SelectItem>
                <SelectItem value="lexical">lexical 只词法</SelectItem>
                <SelectItem value="semantic">semantic 只语义</SelectItem>
              </SelectContent>
            </Select>
            <Button type="submit" disabled={searching}>
              <Search />
              {searching ? '检索中…' : '检索'}
            </Button>
          </form>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Sparkles className="size-3.5" />
              常用检索：
            </span>
            {QUICK_QUERIES.map((q) => (
              <Button
                key={q}
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  setQuery(q)
                  void runSearch(q)
                }}
              >
                {q}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              检索命中 ({hits.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="max-h-[62vh] divide-y overflow-auto rounded-lg border">
              {hits.map((hit) => {
                const first =
                  hit.lineText ||
                  (hit.snippet ?? '').split('\n').find((l) => l.trim()) ||
                  ''
                const isSelected = selectedDoc?.id === hit.id
                return (
                  <button
                    key={hit.id}
                    type="button"
                    onClick={() => void handleOpenDoc(hit.id)}
                    className={`flex w-full items-start justify-between gap-3 p-3 text-left transition-colors hover:bg-muted/50 ${
                      isSelected ? 'bg-muted/70' : ''
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 font-mono text-xs font-medium text-primary">
                        <FileText className="size-3.5 shrink-0" />
                        <span className="truncate">{hit.id}</span>
                      </div>
                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {first.slice(0, 140)}
                      </p>
                    </div>
                    <div className="shrink-0 text-right text-xs">
                      <div className="font-mono tabular-nums">
                        {hit.score == null ? '—' : hit.score.toFixed(3)}
                      </div>
                      <div className="mt-1 flex justify-end gap-1">
                        {(hit.channels ?? []).map((c) => (
                          <Badge key={c} variant="outline" className="text-[10px]">
                            {c === 'lex' ? '词法' : c === 'sem' ? '语义' : c}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  </button>
                )
              })}
              {hits.length === 0 && (
                <div className="p-8 text-center text-sm text-muted-foreground">
                  输入关键词或点击上方常用检索词查看命中文档
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader className="pb-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <CardTitle className="truncate text-sm font-medium">
                  {selectedDoc ? selectedDoc.id : '文档正文预览'}
                </CardTitle>
                {selectedDoc && (
                  <CardDescription>
                    {selectedDoc.source} · {selectedDoc.license} · {selectedDoc.kind}
                  </CardDescription>
                )}
              </div>
              {selectedDoc && (
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant={previewMode === 'markdown' ? 'secondary' : 'ghost'}
                    onClick={() => setPreviewMode('markdown')}
                  >
                    Markdown
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={previewMode === 'raw' ? 'secondary' : 'ghost'}
                    onClick={() => setPreviewMode('raw')}
                  >
                    原文
                  </Button>
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {docLoading ? (
              <div className="p-8 text-center text-sm text-muted-foreground">
                正在读取文档正文…
              </div>
            ) : selectedDoc ? (
              previewMode === 'markdown' ? (
                <div className="max-h-[62vh] overflow-auto rounded-lg border bg-card p-5 text-sm leading-relaxed">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      h1: ({ children }) => (
                        <h1 className="mt-4 mb-2 border-b pb-1.5 text-lg font-semibold first:mt-0">
                          {children}
                        </h1>
                      ),
                      h2: ({ children }) => (
                        <h2 className="mt-5 mb-2 border-b pb-1 text-base font-semibold first:mt-0">
                          {children}
                        </h2>
                      ),
                      h3: ({ children }) => (
                        <h3 className="mt-4 mb-1.5 text-sm font-semibold">
                          {children}
                        </h3>
                      ),
                      p: ({ children }) => (
                        <p className="my-2 text-sm leading-relaxed text-foreground/90">
                          {children}
                        </p>
                      ),
                      ul: ({ children }) => (
                        <ul className="my-2 list-disc space-y-1 pl-5 text-sm">
                          {children}
                        </ul>
                      ),
                      ol: ({ children }) => (
                        <ol className="my-2 list-decimal space-y-1 pl-5 text-sm">
                          {children}
                        </ol>
                      ),
                      blockquote: ({ children }) => (
                        <blockquote className="my-2 border-l-2 border-primary/50 pl-3 text-xs text-muted-foreground italic">
                          {children}
                        </blockquote>
                      ),
                      code: ({ className, children }) => {
                        const isBlock = Boolean(className)
                        return isBlock ? (
                          <code className="block overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
                            {children}
                          </code>
                        ) : (
                          <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
                            {children}
                          </code>
                        )
                      },
                      pre: ({ children }) => <pre className="my-2">{children}</pre>,
                      table: ({ children }) => (
                        <div className="my-3 overflow-x-auto rounded-md border">
                          <table className="w-full border-collapse text-xs">
                            {children}
                          </table>
                        </div>
                      ),
                      thead: ({ children }) => (
                        <thead className="bg-muted/60 text-left font-medium">
                          {children}
                        </thead>
                      ),
                      th: ({ children }) => (
                        <th className="border-b px-2.5 py-1.5 font-medium">
                          {children}
                        </th>
                      ),
                      td: ({ children }) => (
                        <td className="border-b px-2.5 py-1.5 align-top">
                          {children}
                        </td>
                      ),
                      a: ({ href, children }) => (
                        <a
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                          className="text-primary underline underline-offset-4"
                        >
                          {children}
                        </a>
                      ),
                    }}
                  >
                    {selectedDoc.text}
                  </ReactMarkdown>
                </div>
              ) : (
                <pre className="max-h-[62vh] overflow-auto rounded-lg border bg-muted/30 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap">
                  {selectedDoc.text}
                </pre>
              )
            ) : (
              <div className="rounded-lg border border-dashed p-12 text-center text-sm text-muted-foreground">
                点击左侧任意命中标题，在此处直接阅读格式化后的 Markdown 文档正文
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
