import type { EntryRow, CheckinEvidence } from '@/data/types'
import { listRows, saveRows } from '@/data/local-store'
import {
  buildRouteLedger,
  evidencesOfCheckin,
  findEvidence,
  findStopOrder,
  isCheckinForRoute,
  isUnverifiedCheckin,
  lineNameOf,
  normalizePointName,
  parseRouteStops,
} from './patrol-attribution'

export const MODULE = 'checkin'
export const ENTITY = '签到记录'
export const NAME = '签到记录'
export const OPERATION_TERM = "登记签到"
export const FIELDS = [
  "签到时间",
  "签到位点",
  "巡检人员",
  "所属路线",
  "核定站次",
  "凭据编号",
  "设备编号",
  "登记编号",
  "负责人",
  "生效版本",
  "附注",
]
export const REQUIRED_FIELDS = ["签到时间", "签到位点", "巡检人员"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"登记签到": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

// 核定状态写在「核定站次」旁的「核定结果」字段（见 modules.ts 的字段清单）。
export const VERIFY_PENDING = '暂待核定'
export const VERIFY_DONE = '已核定'

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

// ── 存量签到回填：兼容只写点位名的历史记录 ──
// 点位只被一条路线收录的，直接补上路线与站次；东门这类多线共享点位保持「暂待核定」，
// 绝不替它猜测归属，避免拿一次到场抵两线缺口。
export async function backfillCheckinAttribution(): Promise<{ updated: number; pending: number }> {
  const [checkins, routes] = await Promise.all([listRows(MODULE), listRows('route')])
  let updated = 0
  let pending = 0
  const next = checkins.map((checkin) => {
    const row: EntryRow = { ...checkin }
    if (String(row['所属路线'] ?? '').trim()) {
      if (String(row['核定结果'] ?? '') === VERIFY_PENDING) pending += 1
      return row
    }
    const point = normalizePointName(row['签到位点'])
    const owners = routes.filter((route) =>
      parseRouteStops(route).some((stop) => stop.point === point),
    )
    if (owners.length === 1) {
      const route = owners[0]
      row['所属路线'] = lineNameOf(route['路线名称'])
      const order = findStopOrder(route, row['签到位点'])
      if (order !== null) row['核定站次'] = String(order)
      row['核定结果'] = VERIFY_DONE
      updated += 1
    } else if (owners.length > 1) {
      // 东门分属甲乙两次巡次：归属不明，留待人工核定，不计入任何一线的已确认点。
      row['核定结果'] = VERIFY_PENDING
      pending += 1
      updated += 1
    }
    return row
  })
  if (updated > 0) await saveRows(MODULE, next)
  return { updated, pending }
}

// ── 跨模块：签到关联路线（按显式归属 + 站次匹配，不再按路线名前两个字做子串匹配） ──
export async function getCheckinRoute(checkinId: number): Promise<EntryRow | null> {
  const checkins = await listRows(MODULE)
  const checkin = checkins.find((row) => Number(row.id) === checkinId)
  if (!checkin) return null
  const routes = await listRows('route')
  const declared = String(checkin['所属路线'] ?? '').trim()
  if (declared) {
    return routes.find((route) => lineNameOf(route['路线名称']) === declared) ?? null
  }
  return routes.find((route) => isCheckinForRoute(checkin, route, routes)) ?? null
}

// ── 跨模块：签到统计（按路线归属统计，共享点位未核定前不重复计入） ──
export async function getCheckinStats(): Promise<{
  total: number
  today: number
  pending: number
  unverified: number
  byRoute: Record<string, number>
}> {
  const [checkins, routes] = await Promise.all([listRows(MODULE), listRows('route')])
  const today = new Date().toISOString().slice(0, 10)
  const todayCheckins = checkins.filter((c) => String(c['签到时间'] ?? '').startsWith(today))
  const byRoute: Record<string, number> = {}
  for (const checkin of checkins) {
    if (isUnverifiedCheckin(checkin, routes)) {
      byRoute['暂待核定'] = (byRoute['暂待核定'] || 0) + 1
      continue
    }
    const route = routes.find((candidate) => isCheckinForRoute(checkin, candidate, routes))
    const key = route ? lineNameOf(route['路线名称']) : '未归属'
    byRoute[key] = (byRoute[key] || 0) + 1
  }
  return {
    total: checkins.length,
    today: todayCheckins.length,
    pending: checkins.filter((c) => c.pending).length,
    unverified: checkins.filter((c) => isUnverifiedCheckin(c, routes)).length,
    byRoute,
  }
}

// ── 签到记录最近列表 ──
export async function getRecentCheckins(limit: number = 10): Promise<EntryRow[]> {
  const checkins = await listRows(MODULE)
  return checkins
    .sort((a, b) => String(b['签到时间'] ?? '').localeCompare(String(a['签到时间'] ?? '')))
    .slice(0, limit)
}

// ── 到场凭据 ──
export function listEvidences(checkin: EntryRow): CheckinEvidence[] {
  return evidencesOfCheckin(checkin)
}

export async function findEvidenceByCode(evidenceCode: string): Promise<CheckinEvidence | null> {
  const checkins = await listRows(MODULE)
  return findEvidence(checkins, evidenceCode)
}

/**
 * 追加一份到场凭据。同一凭据编号已存在时直接取回原凭据（扫码响应中断后的重试路径），
 * 不新建第二份观察、也不重复授予巡次完成量。
 */
export async function appendEvidence(checkinId: number, evidence: CheckinEvidence): Promise<EntryRow | null> {
  const checkins = await listRows(MODULE)
  const index = checkins.findIndex((row) => Number(row.id) === checkinId)
  if (index < 0) return null
  const existing = evidencesOfCheckin(checkins[index])
  if (existing.some((item) => item.evidenceCode === evidence.evidenceCode)) {
    return checkins[index]
  }
  const next = [...checkins]
  next[index] = {
    ...checkins[index],
    凭据编号: evidence.evidenceCode,
    到场凭据: JSON.stringify([...existing, evidence]),
  }
  await saveRows(MODULE, next)
  return next[index]
}

/** 路线签到台账（签到详情页与看板共用同一份按站次对齐的数据）。 */
export async function getRouteLedger(routeId: number) {
  const [routes, checkins, makeups] = await Promise.all([
    listRows('route'),
    listRows(MODULE),
    listRows('makeup'),
  ])
  const route = routes.find((item) => Number(item.id) === routeId)
  if (!route) return null
  return buildRouteLedger(route, checkins, makeups, routes)
}
