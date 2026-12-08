import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'
import { buildRouteLedger, lineNameOf, normalizePointName } from './patrol-attribution'

export const MODULE = 'makeup'
export const ENTITY = '补巡清单'
export const NAME = '补巡清单'
export const OPERATION_TERM = '派出补巡'
export const FIELDS = [
  '补巡单号',
  '所属路线',
  '补巡点位',
  '核定站次',
  '派出人员',
  '派出时间',
  '关联签到',
  '凭据编号',
  '核定结果',
  '登记编号',
  '负责人',
  '生效版本',
  '附注',
]
export const REQUIRED_FIELDS = ['所属路线', '补巡点位', '派出人员']
export const STATUS_ORDER = ['待出发', '执行中', '已确认', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  派出补巡: '执行中',
  完工登记: '已确认',
  撤回补巡: '已撤回',
}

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

/**
 * 某条路线当前仍可领取的补巡缺口（按站次）。
 * 已确认签到、已完工补巡覆盖过的站次不再出现在缺口里；
 * 只给甲线签到时，乙线东门站次仍是缺口、补巡单仍可领。
 */
export async function getClaimableStops(routeId: number): Promise<{
  route: EntryRow | null
  ledger: ReturnType<typeof buildRouteLedger> | null
}> {
  const routes = await listRows('route')
  const route = routes.find((item) => Number(item.id) === routeId) ?? null
  if (!route) return { route: null, ledger: null }
  const [checkins, makeups] = await Promise.all([listRows('checkin'), listRows(MODULE)])
  return { route, ledger: buildRouteLedger(route, checkins, makeups, routes) }
}

/** 补巡单是否仍可领取：站次还在缺口里、且没有别的未撤回补巡单占用同一站次。 */
export async function isStopClaimable(routeName: string, point: string): Promise<boolean> {
  const [routes, makeups] = await Promise.all([listRows('route'), listRows(MODULE)])
  const route = routes.find((item) => lineNameOf(item['路线名称']) === lineNameOf(routeName))
  if (!route) return false
  const { ledger } = await getClaimableStops(Number(route.id))
  if (!ledger) return false
  const normalized = normalizePointName(point)
  const stop = ledger.stops.find((item) => item.point === normalized)
  if (!stop || ledger.coveredStopOrders.includes(stop.order)) return false
  const occupied = makeups.some((item) => {
    if (String(item.status) === '已撤回') return false
    return (
      lineNameOf(item['所属路线']) === ledger.routeName &&
      normalizePointName(item['补巡点位']) === normalized
    )
  })
  return !occupied
}
