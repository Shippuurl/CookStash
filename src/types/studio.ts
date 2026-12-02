export type NavSection =
  | 'overview'
  | 'bom'
  | 'catalog'
  | 'footprints'
  | 'boards'
  | 'plaza'
  | 'procurement'
  | 'market'
  | 'vault'
  | 'friends'
  | 'mcp'
  | 'settings'

export interface SocialLinkItem {
  platform: string
  label: string
  url: string
}

export interface PublicProfile {
  memberId: string
  username: string
  name: string
  department: string
  initials: string
  avatarUrl: string
  bio: string
  tags: string[]
  socialLinks: SocialLinkItem[]
  stats: {
    originalPcbCount: number
    curatedPcbCount: number
    fulfilledDealsCount: number
    stashPartCount?: number
  }
  friendshipStatus:
    | 'self'
    | 'none'
    | 'pending_sent'
    | 'pending_received'
    | 'accepted'
    | 'blocked_by_me'
    | 'blocked_by_them'
  canViewTradeProfile: boolean
  updatedAt: string
}

export interface TradeProfileDetail {
  memberId: string
  wechatOrIm: string
  tradePlatform: string
  tradeHandle: string
  tradeUrl: string
  shippingRegion: string
  tradeNotes: string
  visibilityMode: 'friends_only' | 'friends_or_deal'
  updatedAt: string
}

export interface FriendshipEntry {
  id: string
  memberId: string
  status: 'accepted' | 'pending' | 'blocked'
  note: string
  updatedAt: string
  profile: PublicProfile
}

export interface SocialNoticeItem {
  id: string
  kind: 'incoming_request' | 'request_accepted'
  memberId: string
  name: string
  username: string
  initials: string
  avatarUrl: string
  note?: string
  timestamp: string
}

export interface PcbListingBomItem {
  id: string
  lcscCode: string
  partName: string
  specFootprint: string
  qtyPerBoard: number
  designators: string
  catalogMatched: boolean
  remark: string
}

export interface PcbListingLink {
  id: string
  platform: string
  label: string
  url: string
}

export interface PcbListingSummary {
  id: string
  slug: string
  authorId: string
  authorName: string
  authorProfile: PublicProfile
  sourceType: 'original' | 'curated'
  title: string
  summary: string
  generalInfoMd: string
  coverImageId: string
  coverImageUrl: string
  licenseSpdx: string
  originalAuthorName: string
  originalSourceUrl: string
  originalLicenseNote: string
  versionLabel: string
  status: string
  totalBomLines: number
  catalogMatchedLines: number
  nonCatalogLines: number
  links: PcbListingLink[]
  createdAt: string
  updatedAt: string
}

export interface PcbListingDetail extends PcbListingSummary {
  bomItems: PcbListingBomItem[]
}

export interface PcbDemandPreviewLine {
  lcscCode: string
  partName: string
  specFootprint: string
  requiredQty: number
  designators?: string
  myAvailableQty?: number
  shortageQty?: number
  remark?: string
}

export interface PcbDemandPreview {
  listingId: string
  listingTitle: string
  boardSets: number
  mode: 'full' | 'deduct_stock'
  readyToPublish: PcbDemandPreviewLine[]
  coveredByMyStock: PcbDemandPreviewLine[]
  nonCatalogItems: PcbDemandPreviewLine[]
  summary: {
    totalCatalogCodes: number
    readyCount: number
    coveredCount: number
    nonCatalogCount: number
  }
}

export interface MarketDemandItem {
  id: string
  lcscCode: string
  mpn: string
  name: string
  footprintName: string
  needQty: number
}

export interface MarketEvaluatedItem extends MarketDemandItem {
  myAvailableQty: number
  myBomItemId: string | null
  matchState: 'full' | 'partial' | 'none'
}

export interface MarketOfferSuppliedItem {
  bomItemId: string
  lcscCode: string
  mpn: string
  name: string
  footprintName: string
  needQty: number
  supplyQty: number
}

export interface MarketOffer {
  id: string
  demandId: string
  chefId: string
  chefName: string
  matchedCount: number
  totalItems: number
  matchRate: number
  suppliedItems: MarketOfferSuppliedItem[]
  quotedPriceCny: number | null
  tradePlatform: string
  message: string
  status: 'offered' | 'accepted' | 'rejected'
  materialRequestId: string
  createdAt: string
}

export interface MatchedChefSummary {
  chefId: string
  chefName: string
  department: string
  fullMatchedCount: number
  partialMatchedCount: number
  totalItems: number
  matchScorePct: number
}

export interface RecommendedDemand {
  id: string
  requesterId: string
  requesterName: string
  title: string
  tradePlatform: string
  note: string
  status: 'open' | 'matched' | 'closed'
  createdAt: string
  offerCount: number
  totalItems: number
  fullMatchedCount: number
  partialMatchedCount: number
  matchScorePct: number
  items: MarketEvaluatedItem[]
  myOffer: MarketOffer | null
}

export interface MyMarketDemand {
  id: string
  title: string
  tradePlatform: string
  note: string
  status: 'open' | 'matched' | 'closed'
  createdAt: string
  updatedAt: string
  items: MarketDemandItem[]
  offers: MarketOffer[]
  autoMatchedChefs: MatchedChefSummary[]
}

export interface PublishDemandResult {
  ok: boolean
  id: string
  title: string
  itemCount: number
  skippedInvalidCodes?: string[]
  matchedChefsCount: number
  matchedChefs: MatchedChefSummary[]
}

export interface CatalogMatchItem {
  lcsc: string
  model?: string
  manufacturer?: string
  package?: string
  category?: string
  subcategory?: string
  description?: string
}

export interface VaultInviteItem {
  token: string
  ownerId: string
  label: string
  hidePrice: boolean
  maxUses: number
  usedCount: number
  revoked: boolean
  createdAt: string
}

export interface VaultMembershipIncoming {
  id: string
  vaultOwnerId: string
  guestId: string
  guestUsername: string
  guestName: string
  guestDepartment: string
  status: 'pending' | 'approved' | 'rejected' | 'revoked'
  applyNote: string
  canViewPrice: boolean
  createdAt: string
  updatedAt: string
}

export interface VaultMembershipJoined {
  id: string
  vaultOwnerId: string
  ownerUsername: string
  ownerName: string
  ownerDepartment: string
  partCount: number
  status: 'pending' | 'approved' | 'rejected' | 'revoked'
  applyNote: string
  canViewPrice: boolean
  createdAt: string
  updatedAt: string
}

export interface SharedVaultBomItem {
  id: string
  lcscCode: string
  mpn: string
  name: string
  category: string
  footprintName: string
  quantity: number
  reservedQty: number
  availableQty: number
  location: string
  unitPrice: number | null
  currency: string | null
}

export interface MaterialRequestItemLine {
  id: string
  bomItemId: string
  lcscCode: string
  mpn: string
  name: string
  footprintName: string
  requestedQty: number
  approvedQty: number
}

export interface TradeProfile {
  tradePlatform: string
  tradeHandle: string
  tradeUrl: string
  tradeNote: string
}

export interface UnlockedAccountInfo {
  username: string
  name: string
  department: string
  avatarUrl: string
  contactInfo: string
  tradePlatform: string
  tradeHandle: string
  tradeUrl: string
  tradeNote: string
}

export interface MaterialRequestRecord {
  id: string
  vaultOwnerId: string
  ownerName: string
  requesterId: string
  requesterName: string
  boardName: string
  note: string
  status: 'pending' | 'approved' | 'fulfilled' | 'rejected' | 'cancelled'
  ownerReply: string
  tradePlatform: string
  tradeLink: string
  tradeOrderNo: string
  contactUnlocked?: boolean
  ownerAccount?: UnlockedAccountInfo | null
  requesterAccount?: UnlockedAccountInfo | null
  transferToRequester: boolean
  createdAt: string
  updatedAt: string
  items: MaterialRequestItemLine[]
}

export interface BoardMarketInsight {
  boardId: string
  localBuildable: number
  shortageCount: number
  marketOosCount: number
  marketUnknownCount: number
  marketQuotes: Record<string, { jlcStock: number; priceCny: number }>
  marketCanBuild: boolean
  singleBoardCostCny: number | null
  replenishCostCny: number | null
  baselineCostCny: number
  priceDeltaPct: number
  recommendScore: number
  alertText: string
}

export interface PriceHistoryPoint {
  id: string
  lcscCode: string
  mpn: string
  unitPrice: number
  currency: string
  priceCny: number
  jlcStock: number
  source: string
  recordedAt: string
}

export interface PurchaseRequestItem {
  id: string
  boardId: string
  boardName: string
  plannedQty: number
  lcscCode: string
  name: string
  footprint: string
  qtyPerBoard: number
  currentStock: number
  shortageQty: number
  receivedQty: number
  orderQty: number
  status: '待确认' | '已确认采购' | '已到货'
  operatorName: string
  note: string
  createdAt: string
  updatedAt: string
}

export interface StudioMember {
  id: string
  username: string
  name: string
  role: string
  initials: string
  department: string
  isAdmin: boolean
  avatarUrl?: string
  contactInfo?: string
  tradePlatform?: string
  tradeHandle?: string
  tradeUrl?: string
  tradeNote?: string
}

export interface PriceTier {
  qty: number
  price: number
}

export interface JlcQuote {
  lcscCode: string
  jlcStock: number
  unitPrice: number
  currency?: 'USD' | 'CNY'
  priceTiers: PriceTier[]
  moq: number
  minIncrement: number
  updatedAt: string
  syncStatus: 'synced' | 'stale' | 'pending'
}

export interface BomInventoryItem {
  imageUrl?: string | null
  id: string
  ownerId: string
  ownerName: string
  lcscCode: string
  mpn: string
  name: string
  category: string
  footprintName: string
  quantity: number
  safeMin: number
  location: string
  jlc: JlcQuote
  updatedAt: string
}

export interface StockAdjustment {
  reason: '遗失' | '损坏' | '盘点'
  quantity: number
  expectedQuantity: number
  note: string
}

export interface StockAdjustmentRecord {
  reason: StockAdjustment['reason']
  beforeQty: number
  afterQty: number
  note: string
  createdAt: string
}

export interface BomUploadBatch {
  id: string
  ownerId: string
  ownerName: string
  fileName: string
  boardName: string
  itemCount: number
  matchedCount: number
  uploadedAt: string
  status: '已入库' | '待校对'
}

export type FootprintCategory = '阻容感' | 'IC 芯片' | '接插件' | '功率/分立' | '晶振/传感器'

export interface FootprintItem {
  id: string
  name: string
  category: FootprintCategory
  pinCount: number
  dimensions: string
  pitch: string
  edaLibrary: 'KiCad' | '立创EDA' | '两者均有'
  has3dModel: boolean
  linkedPartsCount: number
  updatedAt: string
}

export interface BoardBomLine {
  designator: string
  lcscCode: string
  name: string
  footprint: string
  qtyPerBoard: number
}

export interface BoardBuildRecord {
  id: string
  boardId: string
  boardName: string
  qty: number
  operatorName: string
  note: string
  bomVersionId?: number | null
  bomVersion?: string | null
  deductedSummary: string
  createdAt: string
}

export interface BoardDesignItem {
  id: string
  name: string
  revision: string
  productModel: string
  mcu: string
  layers: number
  dimensions: string
  ownerId: string
  ownerName: string
  bomVersion: string
  bomVersionId: number | null
  totalLines: number
  totalCostPerBoard: number
  status: string
  updatedAt: string
  notes: string
  materialLines?: BoardBomLine[]
  bomPreview: BoardBomLine[]
  builtCount?: number
  recentBuilds?: BoardBuildRecord[]
}

export interface EdaProjectSummary {
  id: string
  name: string
  created?: string
  uploads?: unknown[]
}

export interface McpServerItem {
  id: string
  title?: string
  transport?: string
  endpoint?: string
  command?: string
  status: string
  detail?: string
  hint?: string
  clients?: { name: string }[]
  tools?: string[]
}

export interface McpSourceCount {
  client: string
  count: number
}

export interface MaterialPlanLine extends BoardBomLine {
  stock: number
  need: number
  short: number
}

export interface BomVersion {
  id: number
  label: string
  createdAt: string
  lines: BoardBomLine[]
}

export interface PurchaseReceipt {
  batchRef: string
  quantity: number
  location: string
}

export interface GatewayStatus {
  port: number | null
  windowId: string | null
  syncing: boolean
  orderNos: string[]
  lastSync: { checked: number; liveUpdated: number; syncedAt: string } | null
}
