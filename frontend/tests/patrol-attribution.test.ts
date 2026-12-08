// 场景验证：东区甲线 7 号签到错位修复 + 东门甲乙两线按站次对齐。
// 用 node --experimental-strip-types 直接运行，不经过打包器；数据取自真实 seed.ts。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import {
  normalizePointName,
  parseRouteStops,
  isCheckinForRoute,
  isUnverifiedCheckin,
  buildRouteLedger,
  findEvidence,
  evidencesOfCheckin,
  findStopOrder,
  lineNameOf,
} from '../src/domain/patrol-attribution.ts'

const here = dirname(fileURLToPath(import.meta.url))
const seedSource = readFileSync(join(here, '../src/data/seed.ts'), 'utf8')
// 只取数据、不执行 seed.ts 里的类型导入：用正则抠不出可靠对象，改为动态导入。
const seedModule = await import('../src/data/seed.ts')
const SEED = seedModule.SEED_ROWS

const routes = SEED.route
const checkins = SEED.checkin
const makeups = SEED.makeup
const jia = routes.find((r) => r['路线名称'] === '东区甲线')
const yi = routes.find((r) => r['路线名称'] === '东区乙线')
let passed = 0
function check(name, fn) {
  fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

console.log('1) 站次解析与点位名称兼容')
check('甲线解析出 3 个站次，东门为第 1 站', () => {
  const stops = parseRouteStops(jia)
  assert.equal(stops.length, 3)
  assert.deepEqual(stops.map((s) => s.point), ['东门', '锅炉房', '泵房'])
  assert.equal(stops[0].order, 1)
})
check('乙线东门同样是第 1 站（东门分属两次巡次）', () => {
  const stops = parseRouteStops(yi)
  assert.deepEqual(stops.map((s) => s.point), ['东门', '变电所', '仓库'])
})
check('存量点位别名归并（东大门/东门岗 → 东门）', () => {
  assert.equal(normalizePointName('东大门'), '东门')
  assert.equal(normalizePointName('东门岗亭'), '东门')
  assert.equal(normalizePointName('东门'), '东门')
  assert.equal(normalizePointName('南门'), '南门')
})

console.log('2) 7 号签到归属修复：只计甲线，不残留在乙线名单')
const c7 = checkins.find((c) => c.id === 7)
check('7 号显式归属甲线 → 命中甲线、不命中乙线', () => {
  assert.equal(isCheckinForRoute(c7, jia, routes), true)
  assert.equal(isCheckinForRoute(c7, yi, routes), false)
})
check('乙线签到名单不含任何甲线签到（#1/#7 都不串线）', () => {
  const yiCheckins = checkins.filter((c) => isCheckinForRoute(c, yi, routes))
  const ids = yiCheckins.map((c) => c.id).sort()
  assert.deepEqual(ids, [4, 5])
})
check('甲线名单包含 #1 #2 #3 #7', () => {
  const jiaCheckins = checkins.filter((c) => isCheckinForRoute(c, jia, routes))
  assert.deepEqual(jiaCheckins.map((c) => c.id).sort(), [1, 2, 3, 7])
})

console.log('3) 只给甲线签到时，乙线已确认点数不增加、东门缺口仍可补')
const ledgerJia = buildRouteLedger(jia, checkins, makeups, routes)
const ledgerYi = buildRouteLedger(yi, checkins, makeups, routes)
check('甲线 3 站全部覆盖（#1 与 #7 同站只计一次）', () => {
  assert.equal(ledgerJia.totalCheckpoints, 3)
  assert.equal(ledgerJia.completedCheckpoints, 3)
  assert.equal(ledgerJia.missingStops.length, 0)
})
check('乙线已确认 2 站（变电所/仓库），东门第 1 站仍是缺口', () => {
  assert.equal(ledgerYi.completedCheckpoints, 2)
  assert.equal(ledgerYi.totalCheckpoints, 3)
  assert.deepEqual(ledgerYi.missingStops.map((s) => s.point), ['东门'])
})
check('乙线补巡单（陈伟）仍在执行中、可领，不会因甲线凭据被跳过', () => {
  const yiMakeup = makeups.filter((m) => lineNameOf(m['所属路线']) === '东区乙线')
  assert.equal(yiMakeup.length, 1)
  assert.equal(yiMakeup[0].status, '执行中')
  assert.equal(ledgerYi.coveredStopOrders.includes(1), false)
})

console.log('4) 历史只写东门的 #6 暂待核定，不拿一次到场抵两线')
const c6 = checkins.find((c) => c.id === 6)
check('#6 无所属路线且东门被甲乙共用 → 判定为暂待核定', () => {
  assert.equal(isUnverifiedCheckin(c6, routes), true)
  assert.equal(c6['核定结果'], '暂待核定')
})
check('#6 不进入任何一线的已确认统计', () => {
  assert.equal(isCheckinForRoute(c6, jia, routes), false)
  assert.equal(isCheckinForRoute(c6, yi, routes), false)
})
check('回填模拟：单线路点位能自动补归属，共享东门保持暂待核定', () => {
  // 锅炉房只属于甲线
  const boiler = { id: 99, 签到位点: '锅炉房', 所属路线: '', status: '已确认' }
  assert.equal(isUnverifiedCheckin(boiler, routes), false)
  assert.equal(isCheckinForRoute(boiler, jia, routes), true)
  assert.equal(isCheckinForRoute(boiler, yi, routes), false)
  assert.equal(findStopOrder(jia, '锅炉房'), 2)
})

console.log('5) 到场凭据：重试取回原班证据，副本沿用核定站次')
check('按凭据编号能在任意签到上取回原证据（扫码中断重试）', () => {
  const ev = findEvidence(checkins, 'EVD-0707')
  assert.ok(ev)
  assert.equal(ev.routeName, '东区甲线')
  assert.equal(ev.stopOrder, 1)
})
check('#7 保留两份实际观察（原报 + 第二份副本），副本沿用站次 1', () => {
  const list = evidencesOfCheckin(c7)
  assert.equal(list.length, 2)
  assert.deepEqual([...new Set(list.map((e) => e.stopOrder))], [1])
  assert.ok(list.some((e) => e.evidenceCode === 'EVD-0707-COPY'))
})

console.log('6) 完成量去重：同站次两份观察不授予两次巡次完成量')
check('甲线东门站有 #1 与 #7 两笔已确认签到，覆盖站次仍只算 1 个', () => {
  assert.deepEqual(ledgerJia.coveredStopOrders, [1, 2, 3])
})
check('乙线补巡完工后只补东门 1 站，完成率 3/3 且不影响甲线', () => {
  const finishedMakeup = makeups.map((m) => ({ ...m, status: '已确认' }))
  const after = buildRouteLedger(yi, checkins, finishedMakeup, routes)
  assert.deepEqual(after.coveredStopOrders, [1, 2, 3])
  assert.equal(after.completionPercent, 100)
  // 甲线台账不受乙线补巡影响
  const jiaAfter = buildRouteLedger(jia, checkins, finishedMakeup, routes)
  assert.equal(jiaAfter.completedCheckpoints, 3)
})

console.log('7) 回归保护：旧的「路线名前两字」子串错位无法复现')
check('甲线东门签到即使点位名包含两线公共字串，也不会落到乙线', () => {
  // 旧实现用 签到位点.includes(路线名.slice(0,2))；甲乙两线都以「东区」开头，
  // 旧逻辑会把任一东门签到同时计入两线。新逻辑以显式归属为准。
  const sharedPrefixCheckin = {
    id: 200,
    status: '已确认',
    签到位点: '东门',
    巡检人员: '回归测试',
    所属路线: '东区甲线',
    核定站次: '1',
  }
  assert.equal(isCheckinForRoute(sharedPrefixCheckin, jia, routes), true)
  assert.equal(isCheckinForRoute(sharedPrefixCheckin, yi, routes), false)
})
check('看板两线已确认点数互不串扰（甲 3、乙 2）', () => {
  assert.equal(ledgerJia.completedCheckpoints, 3)
  assert.equal(ledgerYi.completedCheckpoints, 2)
})

console.log(`\n全部 ${passed} 项场景断言通过。`)
