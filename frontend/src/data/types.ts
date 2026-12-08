/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}

/** 离线队列条目 */
export type OfflineQueueItem = {
  id: string
  action: 'create' | 'update' | 'action'
  moduleKey: string
  payload: Record<string, unknown>
  createdAt: number
  retryCount: number
  lastError?: string
  /** 客户端生成的幂等键（如凭据编号），重放时同一键只生效一次 */
  idempotencyKey?: string
}

/** 跨模块关联 */
export type CrossModuleLink = {
  id: string
  sourceModule: string
  sourceId: number
  targetModule: string
  targetId: number
  linkType: string
  createdAt: number
}

/** 路线上的一个站次（按顺序解析自路线起止点位描述）。 */
export type PatrolStop = {
  /** 站次序号，从 1 开始 */
  order: number
  /** 规范化后的点位名称（如「东门」） */
  point: string
  /** 路线文本中的原始写法 */
  raw: string
}

/** 一条路线的签到台账：签到记录与补巡清单都按站次对齐到这里。 */
export type RouteLedger = {
  routeId: number
  routeName: string
  stops: PatrolStop[]
  /** 归属本路线、且状态为已确认的签到记录（同一站次只计一次） */
  confirmedCheckins: EntryRow[]
  /** 归属本路线、尚未确认的签到记录（迟到/待确认等） */
  pendingCheckins: EntryRow[]
  /** 归属判定不明、暂待核定的签到记录（如历史数据只写了共享点位名） */
  unverifiedCheckins: EntryRow[]
  /** 已覆盖站次序号（已确认签到或已完工补巡，按站次去重） */
  coveredStopOrders: number[]
  /** 仍缺口、需要派人补巡的站次 */
  missingStops: PatrolStop[]
  /** 路线站次总数 */
  totalCheckpoints: number
  /** 已确认覆盖的站次数（按站次去重，一次到场不抵两线） */
  completedCheckpoints: number
  completionPercent: number
}

/** 巡检进度摘要 */
export type PatrolProgress = {
  routeKey: string
  routeName: string
  totalCheckpoints: number
  completedCheckpoints: number
  totalReadings: number
  abnormalReadings: number
  defectsFound: number
  photosTaken: number
  completionPercent: number
}

/** 到场凭据：一次现场到场的实际观察，可被多份上报副本引用，本身不重复授予巡次完成量。 */
export type CheckinEvidence = {
  /** 凭据业务编号（扫码得到，重试时保持不变以做幂等） */
  evidenceCode: string
  checkinId: number
  routeName: string
  point: string
  /** 核定后的站次序号；暂待核定的凭据为 null */
  stopOrder: number | null
  inspector: string
  observedAt: string
  note: string
  /** 是否为补巡完工凭据（普通签到为 false） */
  makeup: boolean
}

/** 网络状态 */
export type NetworkStatus = 'online' | 'offline' | 'reconnecting'