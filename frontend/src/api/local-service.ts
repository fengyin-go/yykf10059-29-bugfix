import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows, enqueueOffline, allRowsSync } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult, PatrolProgress, CheckinEvidence, RouteLedger } from '@/data/types'
import { domainFor } from '@/domain'
import {
  buildRouteLedger,
  evidencesOfCheckin,
  findEvidence,
  findStopOrder,
  isCheckinForRoute,
  isUnverifiedCheckin,
  lineNameOf,
  normalizePointName,
} from '@/domain/patrol-attribution'
import { backfillCheckinAttribution, VERIFY_DONE, VERIFY_PENDING } from '@/domain/checkin'

// 会写进数据的「往回走」动作
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

// ── 基础 CRUD ──

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) throw new Error(`没有登记名为 ${key} 的业务模块`)
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, v]) => v.trim() !== '')
  if (pairs.length === 0) return rows
  return rows.filter(row => pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())))
}

export async function listEntries(key: string, filters: Record<string, string> = {}): Promise<PageResult> {
  const matched = filterRows(await listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export async function createEntry(key: string, values: Record<string, string>): Promise<ActionResult> {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) return { ok: false, message: `缺少必填字段：${missing.join('、')}` }

  const rows = await listRows(key)
  const id = Math.max(0, ...rows.map(r => Number(r.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map(f => [f, values[f]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  await saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export async function runAction(key: string, id: number, action: string): Promise<ActionResult> {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }

  const rows = await listRows(key)
  const index = rows.findIndex(r => Number(r.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }

  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    const srcRows = await listRows(hold.source)
    if (!link || srcRows.some(r => r[hold.match_field] === link && r.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }

  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some(v => action.startsWith(v)),
  }
  const next = [...rows]
  next[index] = updated
  await saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function createEntrySync(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) return { ok: false, message: `缺少必填字段：${missing.join('、')}` }

  const all = allRowsSync()
  const rows = all[key] ?? []
  const id = Math.max(0, ...rows.map(r => Number(r.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map(f => [f, values[f]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }

  all[key] = [...rows, entry]
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem('patrol-notes:entries', JSON.stringify(all))
  }

  return { ok: true, message: `${meta.entity}已登记` }
}

export function runActionSync(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }

  const all = allRowsSync()
  const rows = all[key] ?? []
  const index = rows.findIndex(r => Number(r.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }

  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some(v => action.startsWith(v)),
  }
  const next = [...rows]
  next[index] = updated
  all[key] = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem('patrol-notes:entries', JSON.stringify(all))
  }
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export async function resetModule(key: string): Promise<PageResult> {
  await resetRows(key)
  return listEntries(key)
}

// ── 导出 ──
function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(key: string, filters: Record<string, string> = {}): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const all = allRowsSync()
  const rows = filterRows(all[key] ?? [], filters)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of rows) {
    lines.push([row.id, ...meta.fields.map(f => row[f] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

// ── 概览 ──
export function loadOverview(): OverviewResult {
  const all = allRowsSync()
  const modules = [...MODULE_BY_KEY.values()].map(meta => {
    const entries = all[meta.key] ?? []
    return { name: meta.name, created: entries.length, pending: entries.filter(r => r.pending).length, abnormal: entries.filter(r => r.abnormal).length }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((s, m) => s + m.created, 0) },
    { label: '待处理', value: modules.reduce((s, m) => s + m.pending, 0) },
    { label: '异常量', value: modules.reduce((s, m) => s + m.abnormal, 0) },
  ]
  return { cards, modules }
}

// ── 离线操作（入队 + 本地即时执行） ──
export async function createEntryOffline(key: string, values: Record<string, string>): Promise<ActionResult> {
  const result = createEntrySync(key, values)
  if (result.ok) {
    await enqueueOffline({ action: 'create', moduleKey: key, payload: values })
  }
  return result
}

export async function runActionOffline(key: string, id: number, action: string): Promise<ActionResult> {
  const result = runActionSync(key, id, action)
  if (result.ok) {
    await enqueueOffline({ action: 'action', moduleKey: key, payload: { rowId: id, action } })
  }
  return result
}

// ── 跨模块数据流实现 ──

/** 1. equipment → reading: 根据设备编号查找关联仪表 */
export async function getEquipmentReadings(equipmentId: number): Promise<EntryRow[]> {
  const equipRows = await listRows('equipment')
  const readingRows = await listRows('reading')
  const equip = equipRows.find(r => Number(r.id) === equipmentId)
  if (!equip) return []
  const equipCode = String(equip['设备编号'] ?? '')
  return readingRows.filter(r => {
    const meterCode = String(r['仪表编号'] ?? '')
    return meterCode.startsWith(equipCode.slice(0, 4))
  })
}

/** 2. reading → defect: 读数超阈值自动创建缺陷 */
export async function detectReadingAnomalies(readingId: number): Promise<ActionResult> {
  const readingRows = await listRows('reading')
  const reading = readingRows.find(r => Number(r.id) === readingId)
  if (!reading) return { ok: false, message: '读数记录不存在' }

  const currentReading = parseFloat(String(reading['当前读数'] ?? '0'))
  const thresholdMap: Record<string, number> = { '高温仪表': 85, '压力仪表': 90, '振动仪表': 7.5, '液位仪表': 95 }
  const prefix = String(reading['仪表编号'] ?? '').slice(0, 4)
  const threshold = thresholdMap[prefix] || 80

  if (!isNaN(currentReading) && currentReading > threshold) {
    const result = await createEntry('defect', {
      ['发现时间']: new Date().toISOString().slice(0, 10),
      ['缺陷部位']: `仪表${reading['仪表编号']}`,
      ['严重等级']: currentReading > threshold * 1.5 ? '严重' : '一般',
      ['编号照片']: '',
      ['登记编号']: `DEFE-${Date.now()}`,
      ['负责人']: String(reading['负责人'] ?? '自动检测'),
      ['生效版本']: 'v1.0',
      ['附注']: `读数超阈值自动告警：当前${currentReading}，阈值${threshold}`,
    })
    if (result.ok) {
      const defectRows = await listRows('defect')
      const latest = defectRows[defectRows.length - 1]
      if (latest) {
        await runAction('defect', Number(latest.id), '登记缺陷')
      }
    }
    return result
  }
  return { ok: true, message: '读数正常，无需告警' }
}

/** 3. checkin → route: 签到完成更新路线进度（按站次去重，一次到场不抵两线） */
export async function getRouteProgress(routeId: number): Promise<PatrolProgress> {
  const routes = await listRows('route')
  const route = routes.find(r => Number(r.id) === routeId)
  const empty: PatrolProgress = { routeKey: '', routeName: '', totalCheckpoints: 0, completedCheckpoints: 0, totalReadings: 0, abnormalReadings: 0, defectsFound: 0, photosTaken: 0, completionPercent: 0 }
  if (!route) return empty

  const [checkins, makeups, readings, defects, photos] = await Promise.all([
    listRows('checkin'),
    listRows('makeup'),
    listRows('reading'),
    listRows('defect'),
    listRows('photo'),
  ])
  const ledger = buildRouteLedger(route, checkins, makeups, routes)
  const abnormalReadings = readings.filter(r => r.abnormal).length
  const photosTaken = photos.filter(p => p.status === '已确认').length

  return {
    routeKey: String(routeId),
    routeName: ledger.routeName,
    totalCheckpoints: ledger.totalCheckpoints,
    completedCheckpoints: ledger.completedCheckpoints,
    totalReadings: readings.length,
    abnormalReadings,
    defectsFound: defects.length,
    photosTaken,
    completionPercent: ledger.completionPercent,
  }
}

/** 4. photo → defect: 照片关联缺陷编号 */
export async function linkPhotoToDefect(photoId: number, defectId: number): Promise<ActionResult> {
  const photos = await listRows('photo')
  const defects = await listRows('defect')
  const photo = photos.find(r => Number(r.id) === photoId)
  const defect = defects.find(r => Number(r.id) === defectId)
  if (!photo) return { ok: false, message: '照片不存在' }
  if (!defect) return { ok: false, message: '缺陷记录不存在' }

  const defectCode = String(defect['登记编号'] ?? '')
  const photoRow = { ...photo, ['编号照片']: defectCode, ['附注']: `已关联缺陷:${defectCode}` }
  const idx = photos.findIndex(r => Number(r.id) === photoId)
  const next = [...photos]
  next[idx] = photoRow
  await saveRows('photo', next)
  return { ok: true, message: `照片已关联缺陷 ${defectCode}` }
}

/** 5. draft → all: 离线草稿同步到对应模块 */
export async function syncDraftToModule(draftId: number): Promise<ActionResult> {
  const drafts = await listRows('draft')
  const draft = drafts.find(r => Number(r.id) === draftId)
  if (!draft) return { ok: false, message: '草稿不存在' }

  const targetModule = String(draft['关联区域'] ?? '')
  const moduleKeys = MODULE_BY_KEY.keys()
  let targetKey = ''
  for (const k of moduleKeys) {
    const m = MODULE_BY_KEY.get(k)
    if (m && (targetModule.includes(m.name) || m.name.includes(targetModule.slice(0, 2)))) {
      targetKey = k
      break
    }
  }
  if (!targetKey) return { ok: false, message: '无法识别草稿目标模块' }

  const result = await createEntry(targetKey, {
    [MODULE_BY_KEY.get(targetKey)!.fields[0]]: String(draft['草稿标题'] ?? ''),
    [MODULE_BY_KEY.get(targetKey)!.fields[1]]: String(draft['创建时间'] ?? ''),
    [MODULE_BY_KEY.get(targetKey)!.fields[2]]: '离线同步',
    ['登记编号']: `${targetKey.toUpperCase()}-${Date.now()}`,
    ['负责人']: String(draft['负责人'] ?? ''),
    ['生效版本']: 'v1.0',
    ['附注']: `从离线草稿#${draftId}同步`,
  })

  if (result.ok) {
    await runAction('draft', draftId, '确认草稿')
  }
  return result
}

/** 6. temp/vibration → alert: 温度/振动异常触发告警 */
export async function triggerAlertFromReading(moduleKey: 'temp' | 'vibration', recordId: number): Promise<ActionResult> {
  const records = await listRows(moduleKey)
  const record = records.find(r => Number(r.id) === recordId)
  if (!record) return { ok: false, message: '记录不存在' }

  let alertLevel = '一般'
  let alertContent = ''
  const value = parseFloat(String(moduleKey === 'temp' ? record['温度数值'] : record['振动值'] ?? '0'))
  if (moduleKey === 'temp') {
    const threshold = parseFloat(String(record['报警阈值'] ?? '80'))
    if (value > threshold * 1.5) alertLevel = '严重'
    else if (value > threshold) alertLevel = '重要'
    else return { ok: true, message: '数值正常' }
    alertContent = `温度报警：测点${record['测点位置']}读数${value}，超出阈值${threshold}`
  } else {
    if (value > 10) alertLevel = '严重'
    else if (value > 7) alertLevel = '重要'
    else return { ok: true, message: '振动值正常' }
    alertContent = `振动报警：测点${record['测点编号']}读数${value}mm/s，超出安全范围`
  }

  const result = await createEntry('alert', {
    ['告警级别']: alertLevel,
    ['告警内容']: alertContent,
    ['涉及设备']: String(record['登记编号'] ?? ''),
    ['推送人员']: String(record['负责人'] ?? '系统'),
    ['登记编号']: `ALER-${Date.now()}`,
    ['负责人']: '系统自动',
    ['生效版本']: 'v1.0',
    ['附注']: '自动触发',
  })
  if (result.ok) {
    const alerts = await listRows('alert')
    const latest = alerts[alerts.length - 1]
    if (latest) await runAction('alert', Number(latest.id), '确认告警')
  }
  return result
}

/** 7. reading → report: 读数汇总到日报 */
export async function aggregateReadingsToReport(dateStr: string): Promise<ActionResult> {
  const readings = await listRows('reading')
  const dayReadings = readings.filter(r => String(r['抄表时间'] ?? '').startsWith(dateStr))
  if (dayReadings.length === 0) return { ok: false, message: '当日无读数记录' }

  const abnormalCount = dayReadings.filter(r => r.abnormal).length
  const result = await createEntry('report', {
    ['日报日期']: dateStr,
    ['巡检区域']: '全厂区',
    ['异常项数']: String(abnormalCount),
    ['处理状态']: abnormalCount > 0 ? '待处理' : '正常',
    ['登记编号']: `REPO-${Date.now()}`,
    ['负责人']: '系统汇总',
    ['生效版本']: 'v1.0',
    ['附注']: `当日${dayReadings.length}条读数，异常${abnormalCount}条`,
  })
  return result
}

/** 8. spare → equipment: 备件关联设备 */
export async function linkSpareToEquipment(spareId: number, equipmentId: number): Promise<ActionResult> {
  const spares = await listRows('spare')
  const equipments = await listRows('equipment')
  const spare = spares.find(r => Number(r.id) === spareId)
  const equipment = equipments.find(r => Number(r.id) === equipmentId)
  if (!spare) return { ok: false, message: '备件不存在' }
  if (!equipment) return { ok: false, message: '设备不存在' }

  const equipCode = String(equipment['设备编号'] ?? '')
  const spareRow = { ...spare, ['附注']: `关联设备:${equipCode}` }
  const idx = spares.findIndex(r => Number(r.id) === spareId)
  const next = [...spares]
  next[idx] = spareRow
  await saveRows('spare', next)
  return { ok: true, message: `备件已关联设备 ${equipCode}` }
}

/** 9. route → checkin: 路线签到点列表（按显式归属/站次匹配，不再共享点位串线） */
export async function getRouteCheckpoints(routeId: number): Promise<{ route: EntryRow | null; checkpoints: EntryRow[] }> {
  const [routes, checkins] = await Promise.all([listRows('route'), listRows('checkin')])
  const route = routes.find(r => Number(r.id) === routeId)
  if (!route) return { route: null, checkpoints: [] }
  return {
    route,
    checkpoints: checkins.filter((checkin) => isCheckinForRoute(checkin, route, routes)),
  }
}

/** 10. bundle ← all: 巡检汇总聚合 */
export async function aggregateBundle(dateStr: string): Promise<ActionResult> {
  const all = allRowsSync()
  const modules = [...MODULE_BY_KEY.values()].filter(m => m.key !== 'bundle')
  let totalItems = 0
  let abnormalItems = 0
  let coveredAreas = new Set<string>()

  for (const meta of modules) {
    const entries = all[meta.key] ?? []
    totalItems += entries.length
    abnormalItems += entries.filter(r => r.abnormal).length
    for (const entry of entries) {
      const areaField = meta.fields.find(f => f.includes('区域') || f.includes('地点')) || meta.fields[0]
      if (entry[areaField]) coveredAreas.add(String(entry[areaField]))
    }
  }

  const result = await createEntry('bundle', {
    ['汇总日期']: dateStr,
    ['覆盖区域']: `${coveredAreas.size}个区域`,
    ['完成率']: `${Math.round((totalItems - abnormalItems) / Math.max(totalItems, 1) * 100)}%`,
    ['未检项']: String(abnormalItems),
    ['登记编号']: `BUND-${Date.now()}`,
    ['负责人']: '系统汇总',
    ['生效版本']: 'v1.0',
    ['附注']: `共${totalItems}条记录，异常${abnormalItems}条`,
  })
  return result
}

// ── 巡检进度仪表板数据 ──
export async function getDashboardData(): Promise<{
  progressList: PatrolProgress[]
  alerts: EntryRow[]
  recentDefects: EntryRow[]
}> {
  const routes = await listRows('route')
  const alerts = await listRows('alert')
  const defects = await listRows('defect')

  // 打开看板前先回填存量签到，保证只写点位名的历史记录也能按站次对齐。
  await backfillCheckinAttribution()

  const progressList: PatrolProgress[] = []
  for (const route of routes) {
    const progress = await getRouteProgress(Number(route.id))
    if (progress.routeKey) progressList.push(progress)
  }

  return {
    progressList,
    alerts: alerts.filter(a => a.pending),
    recentDefects: defects.slice(-5),
  }
}

// ── 签到归属修复、到场凭据与核定（东门甲乙两线场景） ──

/** 签到归属台账：看板与签到详情页共用同一份按站次对齐的数据。 */
export async function getRouteLedger(routeId: number): Promise<RouteLedger | null> {
  const [routes, checkins, makeups] = await Promise.all([
    listRows('route'),
    listRows('checkin'),
    listRows('makeup'),
  ])
  const route = routes.find((item) => Number(item.id) === routeId)
  if (!route) return null
  return buildRouteLedger(route, checkins, makeups, routes)
}

/** 列出当前归属不明、暂待核定的签到（历史记录只写了东门这类共享点位名）。 */
export async function getUnverifiedCheckins(): Promise<EntryRow[]> {
  const [checkins, routes] = await Promise.all([listRows('checkin'), listRows('route')])
  return checkins.filter((checkin) => isUnverifiedCheckin(checkin, routes))
}

/**
 * 修复一笔签到的路线归属（7 号签到错位的修复入口）。
 * 只改归属与核定站次，不删除任何到场凭据；改完后甲线台账计入、乙线名单不再残留。
 */
export async function reassignCheckin(
  checkinId: number,
  routeName: string,
): Promise<ActionResult & { checkin?: EntryRow }> {
  const [checkins, routes] = await Promise.all([listRows('checkin'), listRows('route')])
  const index = checkins.findIndex((row) => Number(row.id) === checkinId)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${checkinId} 的签到记录` }

  const route = routes.find((item) => lineNameOf(item['路线名称']) === lineNameOf(routeName))
  if (!route) return { ok: false, message: `没有找到路线「${routeName}」` }

  const checkin = checkins[index]
  const order = findStopOrder(route, checkin['签到位点'])
  if (order === null) {
    return { ok: false, message: `点位「${String(checkin['签到位点'] ?? '')}」不在${routeName}的站次内，不能归属该线` }
  }

  const updated: EntryRow = {
    ...checkin,
    所属路线: lineNameOf(route['路线名称']),
    核定站次: String(order),
    核定结果: VERIFY_DONE,
    // 核定归属即确认到场：暂待核定的记录核定后进入已确认，才能计入对应站次覆盖。
    status: '已确认',
    pending: false,
  }
  const next = [...checkins]
  next[index] = updated
  await saveRows('checkin', next)
  return { ok: true, message: `签到#${checkinId}已归属${routeName}第${order}站`, checkin: updated }
}

/**
 * 提交到场凭据（扫码上报）。
 * - 同一凭据编号重试时直接取回原班证据，不重复落第二份；
 * - 不同凭据编号的两次实际观察都保留（普通签到与补巡完工可能同时提交）；
 * - 是否授予巡次完成量由路线台账按站次去重决定，凭据本身不计数。
 */
export async function submitCheckinEvidence(
  checkinId: number,
  evidence: Omit<CheckinEvidence, 'checkinId'>,
): Promise<ActionResult & { evidence?: CheckinEvidence; reused?: boolean }> {
  const checkins = await listRows('checkin')
  const checkin = checkins.find((row) => Number(row.id) === checkinId)
  if (!checkin) return { ok: false, message: `没有找到编号为 ${checkinId} 的签到记录` }

  // 扫码响应中断后的重试：凭据编号已存在于任何签到上，原样取回。
  const existing = findEvidence(checkins, evidence.evidenceCode)
  if (existing) {
    return { ok: true, message: '凭据已存在，取回原班到场证据', evidence: existing, reused: true }
  }

  const full: CheckinEvidence = { ...evidence, checkinId }
  const current = evidencesOfCheckin(checkin)
  const index = checkins.indexOf(checkin)
  const next = [...checkins]
  next[index] = {
    ...checkin,
    凭据编号: full.evidenceCode,
    到场凭据: JSON.stringify([...current, full]),
  }
  await saveRows('checkin', next)
  return { ok: true, message: '到场凭据已登记', evidence: full, reused: false }
}

/**
 * 核定一笔暂待核定的历史签到，并把核定结果回写到补巡清单。
 * 「7 号上报的第二份副本沿用已有的核定站次」：同凭据编号的副本一并继承站次。
 */
export async function verifyCheckin(
  checkinId: number,
  routeName: string,
): Promise<ActionResult & { checkin?: EntryRow }> {
  const reassigned = await reassignCheckin(checkinId, routeName)
  if (!reassigned.ok || !reassigned.checkin) return reassigned
  const checkin = reassigned.checkin
  const stopOrder = Number(checkin['核定站次'])
  const evidenceCodes = new Set(
    evidencesOfCheckin(checkin).map((evidence) => evidence.evidenceCode),
  )

  // 回写补巡清单：同路线同站次、或引用了同一凭据编号的补巡单沿用核定站次与结果。
  const makeups = await listRows('makeup')
  const targetLine = lineNameOf(routeName)
  const nextMakeups = makeups.map((item) => {
    const sameLine = lineNameOf(item['所属路线']) === targetLine
    const sameStop = sameLine && Number(item['核定站次']) === stopOrder
    const sameEvidence =
      item['凭据编号'] && evidenceCodes.has(String(item['凭据编号']))
    if (!sameStop && !sameEvidence) return item
    return {
      ...item,
      核定站次: String(stopOrder),
      核定结果: VERIFY_DONE,
      关联签到: String(checkin.id),
    }
  })
  await saveRows('makeup', nextMakeups)
  return { ok: true, message: `签到#${checkinId}核定完成，结果已回写补巡清单`, checkin }
}

/**
 * 补巡完工登记的护栏：
 * - 同一站次已有已确认签到或已完工补巡 → 拒绝重复授予完成量（但两份实际观察保留在凭据里）；
 * - 乙线东门站次未被乙线自己的到场覆盖时，补巡仍可领、可完工；
 * - 关联凭据编号已存在时只取回原证据，不另算一次。
 */
export async function completeMakeup(makeupId: number, evidenceCode?: string): Promise<ActionResult> {
  const [makeups, checkins, routes] = await Promise.all([
    listRows('makeup'),
    listRows('checkin'),
    listRows('route'),
  ])
  const index = makeups.findIndex((row) => Number(row.id) === makeupId)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${makeupId} 的补巡单` }
  const makeup = makeups[index]

  if (evidenceCode) {
    const existing = findEvidence(checkins, evidenceCode)
    if (existing) {
      // 凭据是同一次到场：挂到补巡单上备查，但不产生第二次巡次完成量。
      const next = [...makeups]
      next[index] = { ...makeup, 凭据编号: evidenceCode, 附注: `沿用到场凭据 ${evidenceCode}，不重复计完成量` }
      await saveRows('makeup', next)
      return { ok: true, message: '该到场凭据已存在，仅关联备查，未重复计完成量' }
    }
  }

  const route = routes.find((item) => lineNameOf(item['路线名称']) === lineNameOf(makeup['所属路线']))
  if (route) {
    const ledger = buildRouteLedger(route, checkins, makeups, routes)
    const order = Number(makeup['核定站次']) || findStopOrder(route, makeup['补巡点位'])
    if (order !== null && ledger.coveredStopOrders.includes(order)) {
      return { ok: false, message: `第${order}站已有到场记录，不能重复授予巡次完成量；现场观察可作为凭据保留` }
    }
  }

  return runAction('makeup', makeupId, '完工登记')
}

/** 派出补巡前校验站次是否仍可领（甲线签到不影响乙线东门缺口的可领状态）。 */
export async function claimMakeup(routeName: string, point: string, inspector: string): Promise<ActionResult> {
  const routes = await listRows('route')
  const route = routes.find((item) => lineNameOf(item['路线名称']) === lineNameOf(routeName))
  if (!route) return { ok: false, message: `没有找到路线「${routeName}」` }
  const order = findStopOrder(route, point)
  if (order === null) return { ok: false, message: `点位「${point}」不在${routeName}的站次内` }

  const [checkins, makeups] = await Promise.all([listRows('checkin'), listRows('makeup')])
  const ledger = buildRouteLedger(route, checkins, makeups, routes)
  if (ledger.coveredStopOrders.includes(order)) {
    return { ok: false, message: `第${order}站缺口已补齐，无需再派补巡` }
  }
  const duplicated = makeups.some((item) =>
    String(item.status) !== '已撤回' &&
    lineNameOf(item['所属路线']) === ledger.routeName &&
    Number(item['核定站次']) === order,
  )
  if (duplicated) return { ok: false, message: `第${order}站已有补巡单在执行，不能重复派单` }

  const result = await createEntry('makeup', {
    补巡单号: `MKUP-${Date.now()}`,
    所属路线: ledger.routeName,
    补巡点位: normalizePointName(point),
    核定站次: String(order),
    派出人员: inspector,
    派出时间: new Date().toISOString(),
    关联签到: '',
    凭据编号: '',
    核定结果: VERIFY_PENDING,
    登记编号: `MKUP-${Date.now()}`,
    负责人: inspector,
    生效版本: 'v1.0',
    附注: '',
  })
  if (result.ok) {
    const rows = await listRows('makeup')
    const latest = rows[rows.length - 1]
    if (latest) await runAction('makeup', Number(latest.id), '派出补巡')
  }
  return result
}

// ── 离线同步幂等：恢复联网时普通签到与补巡完工可能同时提交 ──

/** 已处理过的幂等键（凭据编号 / 客户端操作号），同步重放时跳过重复项。 */
export async function hasProcessedOperation(idempotencyKey: string): Promise<boolean> {
  if (!idempotencyKey) return false
  const [checkins, makeups] = await Promise.all([listRows('checkin'), listRows('makeup')])
  if (checkins.some((row) => evidencesOfCheckin(row).some((e) => e.evidenceCode === idempotencyKey))) return true
  return makeups.some((row) => String(row['凭据编号'] ?? '') === idempotencyKey)
}

/**
 * 带幂等键的离线登记：同一键重放只返回首次结果。
 * 两份不同的实际观察（不同键）都会保留，但路线完成量仍由台账按站次去重。
 */
export async function createEntryOfflineIdempotent(
  key: string,
  values: Record<string, string>,
  idempotencyKey?: string,
): Promise<ActionResult & { reused?: boolean }> {
  if (idempotencyKey && (await hasProcessedOperation(idempotencyKey))) {
    return { ok: true, message: '该操作已同步过，跳过重复提交', reused: true }
  }
  return createEntryOffline(key, values)
}