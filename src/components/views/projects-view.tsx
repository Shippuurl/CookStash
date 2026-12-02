import { useState } from 'react'
import { Download, Plus, RefreshCw, Upload } from 'lucide-react'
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
import { Separator } from '@/components/ui/separator'
import type { EdaProjectSummary } from '@/types/studio'

interface EdaProjectFile {
  path: string
  category: string
  size: number
}

interface EdaProjectDetail {
  project: {
    id: string
    name: string
    source?: string
  }
  files: EdaProjectFile[]
}

interface ProjectsViewProps {
  projects: EdaProjectSummary[]
  projectsError: string
  onRefreshProjects: () => Promise<void>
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

export function ProjectsView({
  projects,
  projectsError,
  onRefreshProjects,
}: ProjectsViewProps) {
  const [newProjectName, setNewProjectName] = useState('')
  const [detail, setDetail] = useState<EdaProjectDetail | null>(null)
  const [detailStatus, setDetailStatus] = useState('')
  const [uploadFile, setUploadFile] = useState<File | null>(null)

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault()
    const name = newProjectName.trim()
    if (!name) return
    try {
      await apiJson('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      setNewProjectName('')
      await onRefreshProjects()
    } catch (err) {
      setDetailStatus(`新建失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function handleLoadDetail(id: string) {
    setDetailStatus('读取工程…')
    try {
      const data = await apiJson<EdaProjectDetail>(`/api/project/${id}/files`)
      setDetail(data)
      setDetailStatus('')
    } catch (err) {
      setDetailStatus(`失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function handleUploadToProject(e: React.FormEvent) {
    e.preventDefault()
    if (!uploadFile || !detail) return
    setDetailStatus(`上传 ${uploadFile.name} …`)
    const batch = crypto
      .getRandomValues(new Uint32Array(4))
      .reduce((s, n) => s + n.toString(16).padStart(8, '0'), '')
    try {
      await apiJson(
        `/api/project/${detail.project.id}/upload?path=${encodeURIComponent(uploadFile.name)}&batch=${batch}`,
        { method: 'POST', body: uploadFile }
      )
      setUploadFile(null)
      await handleLoadDetail(detail.project.id)
      setDetailStatus('上传完成')
    } catch (err) {
      setDetailStatus(`失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">中转工程</h1>
          <p className="text-sm text-muted-foreground">
            容器卷 `/work/resource-hub` 工程清单，支持新建、查看文件、单文件/整包下载与上传。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form onSubmit={handleCreateProject} className="flex items-center gap-2">
            <Input
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              placeholder="新建工程名称"
              className="w-52"
            />
            <Button type="submit" size="sm">
              <Plus />
              新建
            </Button>
          </form>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void onRefreshProjects()}
          >
            <RefreshCw />
            刷新
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base">工程列表</CardTitle>
            <Badge variant="secondary">共 {projects.length} 个</Badge>
          </div>
          <CardDescription>点击任意工程在下方展开文件列表与上传</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {projectsError ? (
            <p className="text-sm text-destructive">加载失败：{projectsError}</p>
          ) : (
            <div className="divide-y rounded-lg border">
              {projects.map((p) => {
                const isActive = detail?.project.id === p.id
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void handleLoadDetail(p.id)}
                    className={`flex w-full items-center justify-between gap-4 px-3 py-2.5 text-left transition-colors hover:bg-muted/50 ${
                      isActive ? 'bg-muted/60' : ''
                    }`}
                  >
                    <span className="text-sm font-medium">{p.name}</span>
                    <span className="shrink-0 text-right font-mono text-xs text-muted-foreground">
                      {p.id} · {String(p.created ?? '').slice(0, 10)} ·{' '}
                      {(p.uploads ?? []).length} 个上传
                    </span>
                  </button>
                )
              })}
              {projects.length === 0 && (
                <div className="p-6 text-center text-sm text-muted-foreground">
                  还没有工程
                </div>
              )}
            </div>
          )}

          {detail && (
            <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold">{detail.project.name}</h3>
                  <p className="text-xs text-muted-foreground">
                    编号 {detail.project.id} · 来源 {detail.project.source ?? '-'} · 文件{' '}
                    {detail.files.length}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  nativeButton={false}
                  render={
                    <a
                      href={`/api/project/${encodeURIComponent(detail.project.id)}/bundle`}
                    />
                  }
                >
                  <Download />
                  整包下载
                </Button>
              </div>

              <Separator />

              <div className="divide-y rounded-md border bg-background">
                {detail.files.map((f) => (
                  <a
                    key={f.path}
                    href={`/api/project/${encodeURIComponent(detail.project.id)}/download?path=${encodeURIComponent(f.path)}`}
                    className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/50"
                  >
                    <span className="font-mono font-medium">{f.path}</span>
                    <span className="text-muted-foreground">
                      {f.category} · {(f.size / 1024).toFixed(1)} KB
                    </span>
                  </a>
                ))}
              </div>

              <form
                onSubmit={handleUploadToProject}
                className="flex flex-wrap items-center gap-2"
              >
                <Input
                  type="file"
                  className="max-w-xs"
                  onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                />
                <Button type="submit" size="sm" disabled={!uploadFile}>
                  <Upload />
                  上传到当前工程
                </Button>
                {detailStatus && (
                  <span className="text-xs text-muted-foreground">{detailStatus}</span>
                )}
              </form>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
