import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'
import { buildRouteLedger, isCheckinForRoute, normalizePointName } from './patrol-attribution'

export const MODULE = 'route'
export const ENTITY = '巡检路线'
export const NAME = '巡检路线'
export const OPERATION_TERM = "确认路线"
export const FIELDS = ["路线名称", "起始点位", "终点点位", "预计耗时", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["路线名称", "起始点位", "终点点位"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认路线": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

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

// ── 跨模块：路线签到点（按显式路线归属 + 站次匹配，东门共享点位不会再串到另一线） ──
export async function getRouteCheckpoints(routeId: number): Promise<{ route: EntryRow | null; checkpoints: EntryRow[] }> {
  const [routes, checkins] = await Promise.all([listRows(MODULE), listRows('checkin')])
  const route = routes.find(r => Number(r.id) === routeId)
  if (!route) return { route: null, checkpoints: [] }
  return {
    route,
    checkpoints: checkins.filter((checkin) => isCheckinForRoute(checkin, route, routes)),
  }
}

// ── 跨模块：路线关联设备 ──
export async function getRouteEquipment(routeId: number): Promise<EntryRow[]> {
  const routes = await listRows(MODULE)
  const route = routes.find(r => Number(r.id) === routeId)
  if (!route) return []
  const startPoint = normalizePointName(route['起始点位'])
  const equipments = await listRows('equipment')
  return equipments.filter(e => normalizePointName(e['所属区域']) === startPoint)
}

// ── 路线进度详情：签到与补巡按站次对齐后的真实缺口 ──
export async function getRouteProgressDetail(routeId: number): Promise<{
  total: number
  completed: number
  percent: number
  ledger: ReturnType<typeof buildRouteLedger> | null
}> {
  const [routes, checkins, makeups] = await Promise.all([
    listRows(MODULE),
    listRows('checkin'),
    listRows('makeup'),
  ])
  const route = routes.find((item) => Number(item.id) === routeId)
  if (!route) return { total: 0, completed: 0, percent: 0, ledger: null }
  const ledger = buildRouteLedger(route, checkins, makeups, routes)
  return {
    total: ledger.totalCheckpoints,
    completed: ledger.completedCheckpoints,
    percent: ledger.completionPercent,
    ledger,
  }
}
