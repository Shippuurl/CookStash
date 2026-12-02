export interface McpCategoryMeta {
  id: string
  titleEn: string
  titleZh: string
  descEn: string
  descZh: string
}

export interface McpToolMeta {
  name: string
  category: string
  readOnly: boolean
  destructive?: boolean
  titleEn: string
  titleZh: string
  description: string
  descriptionZh?: string
  inputSchema: Record<string, unknown>
}

export interface McpAuditLogItem {
  id: string
  clientName: string
  transport: string
  toolName: string
  argsSummary: string
  isError: boolean
  resultSummary: string
  createdAt: string
}

export interface McpActiveClient {
  id: string
  clientName: string
  clientVersion: string
  transport: 'http' | 'stdio' | string
  lastTool: string
  callCount: number
  connectedAt: string
  lastSeenAt: string
}

export interface McpBridgeStatus {
  connected: boolean
  endpoint: string
  protocolVersion: string
  serverName: string
  serverVersion: string
  toolCount: number
  categories: McpCategoryMeta[]
  tools: McpToolMeta[]
  hasApiKey: boolean
  apiKeyPrefix: string
  apiKeyScope?: 'read_only' | 'read_write'
  apiKeyCreatedAt: string
  apiKeyLastUsedAt: string
  activeClients: McpActiveClient[]
  recentAuditLogs?: McpAuditLogItem[]
  totalCalls: number
  lastSeenAt: string
}

export const AI_WORKFLOW_PROMPTS: { id: string; titleEn: string; titleZh: string; promptEn: string; promptZh: string }[] = [
  {
    id: 'which-board',
    titleEn: 'Which board can I cook now?',
    titleZh: '哪块板子现在就能炒？',
    promptEn: 'Call `bom_list_boards` and tell me which board I can build right now with my current stock, plus the cheapest board to top up.',
    promptZh: '请调用 `bom_list_boards`，告诉我现在手头库存可以直接打样哪块板子，以及补齐 1 套成本最低的是哪块。',
  },
  {
    id: 'low-stock-plan',
    titleEn: 'Summarize low-stock alerts',
    titleZh: '梳理预警缺货与补货清单',
    promptEn: 'Call `bom_list_inventory` with `low_stock_only=true`, group the low/zero stock parts by package, and suggest an order checklist.',
    promptZh: '请调用 `bom_list_inventory`（`low_stock_only=true`），按封装分类汇总低于安全库存或零库存的料号并给出一份补货建议。',
  },
  {
    id: 'plaza-compare',
    titleEn: 'Compare PCB Plaza vs. my stash',
    titleZh: '对比 PCB 广场配方算缺料',
    promptEn: 'Call `plaza_list_pcbs`, pick the latest recipe, run `plaza_preview_shortage` against my stock, and tell me what parts I still need.',
    promptZh: '请调用 `plaza_list_pcbs` 查看最新开源配方，再用 `plaza_preview_shortage` 对比我当前库存，列出还缺哪些元器件。',
  },
  {
    id: 'peer-markets',
    titleEn: 'Browse shared peer markets',
    titleZh: '巡检跨节点共享料场',
    promptEn: 'Call `federation_browse_feed` and summarize any open shortage demands or public PCB recipes from connected peer nodes.',
    promptZh: '请调用 `federation_browse_feed`，帮我汇总已接入的外部共享料场里有哪些求料需求与公开 PCB 配方。',
  },
]

const KEY_STORAGE_PREFIX = 'cookstash_mcp_api_key:'

export function getCachedMcpKey(memberId: string): string {
  try {
    return localStorage.getItem(`${KEY_STORAGE_PREFIX}${memberId}`) || ''
  } catch {
    return ''
  }
}

export function setCachedMcpKey(memberId: string, apiKey: string): void {
  try {
    localStorage.setItem(`${KEY_STORAGE_PREFIX}${memberId}`, apiKey)
  } catch {
    // ignore storage quota errors
  }
}

export function clearCachedMcpKey(memberId: string): void {
  try {
    localStorage.removeItem(`${KEY_STORAGE_PREFIX}${memberId}`)
  } catch {
    // ignore
  }
}

export function getMcpEndpointUrl(): string {
  return `${window.location.origin}/studio/api/mcp`
}

export function buildMcpHttpConfig(endpoint: string, apiKey?: string): string {
  const tokenValue = apiKey || '<YOUR_COOKSTASH_MCP_KEY>'
  return JSON.stringify(
    {
      mcpServers: {
        cookstash: {
          url: endpoint,
          headers: {
            Authorization: `Bearer ${tokenValue}`,
          },
        },
      },
    },
    null,
    2
  )
}

export function buildMcpStdioConfig(origin: string, apiKey?: string): string {
  const tokenValue = apiKey || '<YOUR_COOKSTASH_MCP_KEY>'
  return JSON.stringify(
    {
      mcpServers: {
        cookstash: {
          command: 'python3',
          args: ['/path/to/CookStash/backend/mcp_stdio.py'],
          env: {
            STUDIO_API_URL: origin,
            STUDIO_API_TOKEN: tokenValue,
          },
        },
      },
    },
    null,
    2
  )
}

export function buildAiBridgePrompt(
  lang: 'en' | 'zh',
  endpoint: string,
  apiKey: string,
  toolCount: number
): string {
  const cfg = buildMcpHttpConfig(endpoint, apiKey)
  if (lang === 'en') {
    return [
      `Connect my CookStash hardware workbench MCP server (${toolCount} tools covering BOM inventory, LCSC catalog, board kit readiness, procurement, Stash Market, PCB Plaza, and peer federation).`,
      '',
      'Streamable HTTP MCP endpoint (JSON-RPC 2.0):',
      `- URL: ${endpoint}`,
      `- Header: Authorization: Bearer ${apiKey || '<YOUR_COOKSTASH_MCP_KEY>'}`,
      '',
      'MCP client config snippet (Claude Code / Cursor / Antigravity / Windsurf / Cline):',
      '```json',
      cfg,
      '```',
      '',
      'Once connected, call `bom_health` to confirm the bridge is active and summarize my current part count and board count in one sentence.',
    ].join('\n')
  }
  return [
    `请把我的「电子料理 CookStash」硬件工作台接入你的 MCP 服务（共 ${toolCount} 个工具，覆盖库存与立创目录、板卡炒料齐套、采购单闭环、料场与跨节点联邦、PCB 广场及邀请码管理）。`,
    '',
    '连接参数（Streamable HTTP MCP，JSON-RPC 2.0）：',
    `- MCP 端点：${endpoint}`,
    `- 认证请求头：Authorization: Bearer ${apiKey || '<你的_COOKSTASH_MCP_KEY>'}`,
    '',
    '通用 mcpServers 配置片段（适用于 Claude Code / Cursor / Antigravity / Windsurf / Cline 等）：',
    '```json',
    cfg,
    '```',
    '',
    '接入完成后，请立即调用一次 `bom_health` 工具确认桥接成功，并用一句话汇报我当前的库存料号数与板卡数量。',
  ].join('\n')
}

export const PCB_MEMES_ZH: string[] = [
  '飞线不丢人，能跑通的就是好板子。',
  '0402 弹飞掉地上那一刻，它就正式归地板所有了。',
  '上电前先拿万用表滴一下 VCC 和 GND，省一颗 MCU 的钱。',
  'TX 接 TX，RX 接 RX——每位硬件人必经的成人礼。',
  'Type-C 的 CC1/CC2 忘接 5.1k？经典复刻，下次一定。',
  '丝印又被过孔打穿了，这次一定改（下次还忘）。',
  '先别怪固件，上示波器看看晶振起振了没。',
  '这颗芯片冒白烟了，说明里面封印的魔法跑出来了。',
  '板子回来了！好消息：通电了；坏消息：LDO 可以煎蛋。',
  '原理图画得像艺术品，Layout 连得像盘丝洞。',
  '一键铺铜下去，DRC 报错从 3 个涨到了 300 个。',
  '差分线等长绕得像贪吃蛇，波形居然真挺好看。',
  '每次说“这版肯定是终版”，文件夹里已经排到 V4_final_2。',
  'BOM 里最贵的不是主控，是漏买一颗 2 毛钱的电阻还要付运费。',
]

export const PCB_MEMES_EN: string[] = [
  'Bodge wires are not shame—working hardware is working hardware.',
  'The instant a 0402 resistor flicks off the tweezers, it belongs to the floor.',
  'Always beep VCC-to-GND before power-on. Saves an MCU every time.',
  'TX to TX, RX to RX—the universal hardware rite of passage.',
  'Forgot the 5.1k pull-downs on USB-C CC1/CC2? Classic.',
  'Before blaming firmware, probe the crystal with a scope.',
  'Never let the magic smoke out—it is impossible to put back in.',
  'Boards arrived! Good news: powers on. Bad news: LDO doubles as a skillet.',
  'Schematic looks like a museum piece; layout looks like spaghetti.',
  'Hit copper pour and watched DRC jump from 3 errors to 300.',
  'Meandered the diff pair like Snake, and the eye diagram actually passed.',
  'The priciest BOM line is the $0.02 resistor you forgot and paid $15 shipping for.',
]

export function pickNextPcbMeme(lang: 'en' | 'zh', prevIndex: number): { text: string; index: number } {
  const list = lang === 'en' ? PCB_MEMES_EN : PCB_MEMES_ZH
  if (list.length <= 1) return { text: list[0] ?? '', index: 0 }
  let idx = Math.floor(Math.random() * list.length)
  if (idx === prevIndex) {
    idx = (idx + 1) % list.length
  }
  return { text: list[idx], index: idx }
}
