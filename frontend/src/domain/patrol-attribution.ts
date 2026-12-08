import type { EntryRow, PatrolStop, RouteLedger, CheckinEvidence } from '@/data/types'

// ── 点位名称规范化：兼容存量点位写法 ──
// 历史签到可能只写「东门」，也可能写成「东大门」「东门岗」「东门门岗」等。
// 归并到统一点位名后再按站次对齐；归并不了的写法保留原文，交给人工核定。
const POINT_ALIASES: Record<string, string> = {
  东大门: '东门',
  东门岗: '东门',
  东门门岗: '东门',
  东门岗亭: '东门',
}

const POINT_SUFFIXES = ['门岗', '岗亭', '点位', '签到点']

export function normalizePointName(raw: unknown): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  if (POINT_ALIASES[text]) return POINT_ALIASES[text]
  for (const suffix of POINT_SUFFIXES) {
    if (text.endsWith(suffix) && text.length > suffix.length) {
      const stem = text.slice(0, -suffix.length)
      return POINT_ALIASES[stem] ?? stem
    }
  }
  return text
}

/** 取路线的线别名称（去掉「巡检路线」之类后缀），用于签到「所属路线」字段的包含匹配。 */
export function lineNameOf(routeName: unknown): string {
  return String(routeName ?? '').trim()
}

/**
 * 解析一条路线的站次序列。
 * 支持「东门 → 锅炉房 → 泵房」「东门、锅炉房、泵房」「东门-锅炉房」等分隔写法，
 * 起始点位与终点点位合并去重，保持路线文本中的先后顺序。
 */
export function parseRouteStops(route: EntryRow): PatrolStop[] {
  const segments = [route['起始点位'], route['终点点位']]
    .flatMap((value) => String(value ?? '').split(/→|->|—|–|-|、|，|,|\s+/))
    .map((segment) => segment.trim())
    .filter(Boolean)

  const stops: PatrolStop[] = []
  const seen = new Set<string>()
  for (const raw of segments) {
    const point = normalizePointName(raw)
    if (!point || seen.has(point)) continue
    seen.add(point)
    stops.push({ order: stops.length + 1, point, raw })
  }
  return stops
}

export function pointMatchesStop(pointName: unknown, stop: PatrolStop): boolean {
  return normalizePointName(pointName) === stop.point
}

/** 在路线站次中定位某个点位，找不到返回 null（共享点位但不属于本路线的情况）。 */
export function findStopOrder(route: EntryRow, pointName: unknown): number | null {
  const target = normalizePointName(pointName)
  const stop = parseRouteStops(route).find((item) => item.point === target)
  return stop ? stop.order : null
}

/**
 * 判定一条签到是否归属某条路线。这是修复「甲线签到残留在乙线名单」的唯一入口，
 * 看板、签到详情页、补巡清单都必须走这里，不能再各自做子串包含判断。
 *
 * 判定优先级：
 * 1. 签到显式填写「所属路线」且与本路线同名 → 归属（以签到自报路线为准）；
 * 2. 显式填写了别的路线 → 绝不归属（共享点位也不串线）；
 * 3. 历史签到没有路线字段时，只有点位落在本路线站次内才归属；
 *    若该点位同时落在多条路线上（东门分属甲乙两线），归属不明，交由人工核定，
 *    本函数返回 false 且由 isUnverifiedCheckin 标记为「暂待核定」。
 */
export function isCheckinForRoute(checkin: EntryRow, route: EntryRow, allRoutes: EntryRow[] = []): boolean {
  const declared = String(checkin['所属路线'] ?? '').trim()
  const routeName = lineNameOf(route['路线名称'])
  if (declared) {
    return declared === routeName || declared.includes(routeName) || routeName.includes(declared)
  }

  const point = normalizePointName(checkin['签到位点'])
  const ownStop = parseRouteStops(route).some((stop) => stop.point === point)
  if (!ownStop) return false

  // 存量记录只写了点位：若同一规范化点位被多条路线收录，则归属不明，不能默认计入任何一线。
  const sharedBy = allRoutes.filter((candidate) =>
    parseRouteStops(candidate).some((stop) => stop.point === point),
  )
  return sharedBy.length <= 1
}

/** 历史签到没有显式路线、且点位被多条路线共用（如东门）→ 暂待核定，不计任何一线的已确认点。 */
export function isUnverifiedCheckin(checkin: EntryRow, allRoutes: EntryRow[]): boolean {
  if (String(checkin['所属路线'] ?? '').trim()) return false
  const point = normalizePointName(checkin['签到位点'])
  if (!point) return false
  const sharedBy = allRoutes.filter((route) =>
    parseRouteStops(route).some((stop) => stop.point === point),
  )
  return sharedBy.length > 1
}

export function isConfirmedCheckin(checkin: EntryRow): boolean {
  return String(checkin.status ?? '') === '已确认'
}

/** 从签到记录里取核定站次：优先用记录上的「核定站次」，其次按点位在路线上现算。 */
export function resolvedStopOrder(checkin: EntryRow, route: EntryRow): number | null {
  const explicit = Number(checkin['核定站次'])
  if (Number.isInteger(explicit) && explicit > 0) return explicit
  return findStopOrder(route, checkin['签到位点'])
}

function makeupCoversStop(makeup: EntryRow, route: EntryRow): number | null {
  const order = Number(makeup['核定站次'])
  if (Number.isInteger(order) && order > 0) return order
  return findStopOrder(route, makeup['补巡点位'])
}

/**
 * 生成一条路线的签到台账：签到记录与补巡清单统一按站次对齐。
 * 覆盖量一律按「站次」去重——同站次的普通签到与补巡完工只算一次，
 * 一次到场只能抵本线缺口，不会因为东门是共享点位就同时抵掉乙线。
 */
export function buildRouteLedger(
  route: EntryRow,
  checkins: EntryRow[],
  makeups: EntryRow[] = [],
  allRoutes: EntryRow[] = [],
): RouteLedger {
  const routeId = Number(route.id)
  const routeName = lineNameOf(route['路线名称'])
  const stops = parseRouteStops(route)

  const routeCheckins = checkins.filter((checkin) => isCheckinForRoute(checkin, route, allRoutes))
  const confirmedCheckins = routeCheckins.filter(isConfirmedCheckin)
  const pendingCheckins = routeCheckins.filter((checkin) => !isConfirmedCheckin(checkin))
  const unverifiedCheckins = checkins.filter((checkin) => isUnverifiedCheckin(checkin, allRoutes))

  const coveredOrders = new Set<number>()
  for (const checkin of confirmedCheckins) {
    const order = resolvedStopOrder(checkin, route)
    if (order !== null) coveredOrders.add(order)
  }

  const routeMakeups = makeups.filter((item) => {
    const name = String(item['所属路线'] ?? '').trim()
    return name === routeName || name.includes(routeName) || routeName.includes(name)
  })
  for (const makeup of routeMakeups) {
    if (String(makeup.status) !== '已确认') continue
    const order = makeupCoversStop(makeup, route)
    if (order !== null) coveredOrders.add(order)
  }

  const totalCheckpoints = stops.length
  const completedCheckpoints = coveredOrders.size
  const missingStops = stops.filter((stop) => !coveredOrders.has(stop.order))

  return {
    routeId,
    routeName,
    stops,
    confirmedCheckins,
    pendingCheckins,
    unverifiedCheckins,
    coveredStopOrders: [...coveredOrders].sort((a, b) => a - b),
    missingStops,
    totalCheckpoints,
    completedCheckpoints,
    completionPercent:
      totalCheckpoints === 0 ? 0 : Math.round((completedCheckpoints / totalCheckpoints) * 100),
  }
}

/** 汇总一条签到上挂接的全部到场凭据（含同凭据编号的上报副本）。 */
export function evidencesOfCheckin(checkin: EntryRow): CheckinEvidence[] {
  const raw = checkin['到场凭据']
  if (!raw) return []
  try {
    const parsed = JSON.parse(String(raw))
    const list = Array.isArray(parsed) ? parsed : [parsed]
    return list.filter((item): item is CheckinEvidence => !!item && typeof item.evidenceCode === 'string')
  } catch {
    return []
  }
}

/** 同凭据编号的任何一份副本都视为同一次到场（扫码中断重试时取回的是原班证据，不另算一次）。 */
export function findEvidence(checkins: EntryRow[], evidenceCode: string): CheckinEvidence | null {
  for (const checkin of checkins) {
    const hit = evidencesOfCheckin(checkin).find((evidence) => evidence.evidenceCode === evidenceCode)
    if (hit) return hit
  }
  return null
}
