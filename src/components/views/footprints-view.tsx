import { useState } from 'react'
import { Plus, Search } from 'lucide-react'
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
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useI18n } from '@/lib/i18n'
import type { FootprintCategory, FootprintItem } from '@/types/studio'

interface FootprintsViewProps {
  footprints: FootprintItem[]
  onAddFootprint: (fp: FootprintItem) => void
}

const CATEGORIES: ('全部' | FootprintCategory)[] = [
  '全部',
  '阻容感',
  'IC 芯片',
  '接插件',
  '功率/分立',
  '晶振/传感器',
]

const CATEGORY_EN: Record<'全部' | FootprintCategory, string> = {
  全部: 'All',
  阻容感: 'Passives (R/C/L)',
  'IC 芯片': 'ICs',
  接插件: 'Connectors',
  '功率/分立': 'Power / Discrete',
  '晶振/传感器': 'Crystals / Sensors',
}

export function FootprintsView({ footprints, onAddFootprint }: FootprintsViewProps) {
  const { t } = useI18n()
  const [categoryFilter, setCategoryFilter] = useState<'全部' | FootprintCategory>('全部')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)

  const [name, setName] = useState('QFN-48')
  const [category, setCategory] = useState<FootprintCategory>('IC 芯片')
  const [pinCount, setPinCount] = useState('48')
  const [dimensions, setDimensions] = useState('7.0 × 7.0 mm')
  const [pitch, setPitch] = useState('0.50 mm')
  const [edaLibrary, setEdaLibrary] = useState<FootprintItem['edaLibrary']>('两者均有')

  const filtered = footprints.filter((fp) => {
    const matchCat = categoryFilter === '全部' || fp.category === categoryFilter
    const q = query.trim().toLowerCase()
    const matchQ = !q || fp.name.toLowerCase().includes(q) || fp.dimensions.toLowerCase().includes(q)
    return matchCat && matchQ
  })

  function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    onAddFootprint({
      id: `fp-${Date.now()}`,
      name: name.trim() || 'NEW-FP',
      category,
      pinCount: Math.max(1, Number.parseInt(pinCount, 10) || 2),
      dimensions: dimensions.trim() || '-',
      pitch: pitch.trim() || '-',
      edaLibrary,
      has3dModel: true,
      linkedPartsCount: 0,
      updatedAt: new Date().toISOString().slice(0, 10),
    })
    setOpen(false)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t('Footprints', '封装库管理')}</h1>
          <p className="text-sm text-muted-foreground">
            {t(
              'Standard pad footprints, dimensions, pitch, 3D STEP status, and EDA libraries.',
              '管理常用焊盘封装、尺寸间距、3D 模型与 KiCad / 立创 EDA 库对应状态。'
            )}
          </p>
        </div>

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger render={<Button size="sm" />}>
            <Plus />
            {t('Add Footprint', '新增封装')}
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('New Footprint', '登记新封装')}</DialogTitle>
              <DialogDescription>
                {t('Add a standard footprint entry to your library.', '向封装库添加标准封装记录。')}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleCreate} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="fp-name">{t('Name', '封装名称')}</Label>
                  <Input id="fp-name" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t('Category', '封装分类')}</Label>
                  <Select
                    value={category}
                    onValueChange={(v) => {
                      if (v) setCategory(v as FootprintCategory)
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CATEGORIES.filter((c) => c !== '全部').map((c) => (
                        <SelectItem key={c} value={c}>
                          {t(CATEGORY_EN[c], c)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="fp-pins">{t('Pins', '引脚数')}</Label>
                  <Input
                    id="fp-pins"
                    type="number"
                    min={1}
                    value={pinCount}
                    onChange={(e) => setPinCount(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="fp-dim">{t('Body Size', '本体尺寸')}</Label>
                  <Input
                    id="fp-dim"
                    value={dimensions}
                    onChange={(e) => setDimensions(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="fp-pitch">{t('Pitch', '引脚间距')}</Label>
                  <Input id="fp-pitch" value={pitch} onChange={(e) => setPitch(e.target.value)} />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>{t('EDA Library', 'EDA 库归属')}</Label>
                <Select
                  value={edaLibrary}
                  onValueChange={(v) => {
                    if (v) setEdaLibrary(v as FootprintItem['edaLibrary'])
                  }}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="两者均有">{t('KiCad + EasyEDA', 'KiCad + 立创 EDA 均有')}</SelectItem>
                    <SelectItem value="立创EDA">{t('EasyEDA Only', '仅立创 EDA')}</SelectItem>
                    <SelectItem value="KiCad">{t('KiCad Only', '仅 KiCad')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <DialogFooter>
                <Button type="submit">{t('Save Footprint', '保存封装')}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="text-base">{t('Footprint Library', '标准封装清单')}</CardTitle>
              <CardDescription>{t(`${filtered.length} footprints`, `共 ${filtered.length} 个封装`)}</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-56">
                <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('Filter name / size…', '搜封装名称 / 尺寸…')}
                  className="pl-8"
                />
              </div>
              <Select
                value={categoryFilter}
                onValueChange={(v) => setCategoryFilter((v ?? '全部') as '全部' | FootprintCategory)}
              >
                <SelectTrigger className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {t(CATEGORY_EN[c], c)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('Name', '封装名')}</TableHead>
                <TableHead>{t('Category', '分类')}</TableHead>
                <TableHead className="text-right">{t('Pins', '引脚数')}</TableHead>
                <TableHead>{t('Size', '尺寸')}</TableHead>
                <TableHead>{t('Pitch', '间距')}</TableHead>
                <TableHead>{t('EDA', 'EDA 库')}</TableHead>
                <TableHead>{t('3D Model', '3D 模型')}</TableHead>
                <TableHead className="text-right">{t('Linked', '关联物料')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((fp) => (
                <TableRow key={fp.id}>
                  <TableCell className="font-mono text-xs font-semibold">{fp.name}</TableCell>
                  <TableCell>{t(CATEGORY_EN[fp.category] ?? fp.category, fp.category)}</TableCell>
                  <TableCell className="text-right tabular-nums">{fp.pinCount}</TableCell>
                  <TableCell className="tabular-nums">{fp.dimensions}</TableCell>
                  <TableCell className="tabular-nums">{fp.pitch}</TableCell>
                  <TableCell>
                    <Badge variant="outline">
                      {fp.edaLibrary === '两者均有'
                        ? t('KiCad + EasyEDA', '两者均有')
                        : fp.edaLibrary === '立创EDA'
                          ? t('EasyEDA', '立创EDA')
                          : fp.edaLibrary}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={fp.has3dModel ? 'secondary' : 'outline'}>
                      {fp.has3dModel ? t('STEP Ready', '已绑定 STEP') : t('Missing', '缺失')}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{fp.linkedPartsCount}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
