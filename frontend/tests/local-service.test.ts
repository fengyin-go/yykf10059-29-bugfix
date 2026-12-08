// 服务层流程验证：归属修复、凭据幂等、补巡护栏、历史回填、同步去重。
// 数据层在 node 下无 IndexedDB/localStorage，自动回退到内存中的 seed 数据。
import assert from 'node:assert/strict'

import {
  reassignCheckin,
  submitCheckinEvidence,
  verifyCheckin,
  completeMakeup,
  claimMakeup,
  getRouteLedger,
  getUnverifiedCheckins,
  hasProcessedOperation,
  getRouteProgress,
} from '../src/api/local-service.ts'
import { backfillCheckinAttribution } from '../src/domain/checkin.ts'
import { listRows, saveRows } from '../src/data/local-store.ts'
import { SEED_ROWS } from '../src/data/seed.ts'
import { findEvidence } from '../src/domain/patrol-attribution.ts'

// 每个用例前重置内存数据，避免相互串扰。
async function reset() {
  for (const key of Object.keys(SEED_ROWS)) {
    await saveRows(key, JSON.parse(JSON.stringify(SEED_ROWS[key])))
  }
}

let passed = 0
async function check(name, fn) {
  await reset()
  await fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

console.log('A) 看板进度按站次统计（修复前的双子串计数已失效）')
await check('甲线 3/3、乙线 2/3，乙线东门不被甲线签到顶掉', async () => {
  const jiaProgress = await getRouteProgress(1)
  const yiProgress = await getRouteProgress(2)
  assert.equal(jiaProgress.completedCheckpoints, 3)
  assert.equal(yiProgress.completedCheckpoints, 2)
  assert.equal(yiProgress.totalCheckpoints, 3)
})

console.log('B) 归属修复 reassignCheckin')
await check('把一笔暂待核定签到判给乙线后，乙线缺口补齐、甲线不增点', async () => {
  const result = await reassignCheckin(6, '东区乙线')
  assert.equal(result.ok, true)
  const yi = await getRouteLedger(2)
  assert.deepEqual(yi.coveredStopOrders, [1, 2, 3])
  const jia = await getRouteLedger(1)
  assert.equal(jia.completedCheckpoints, 3) // 甲线不因为 #6 改判而变化
  const checkins = await listRows('checkin')
  const c6 = checkins.find((c) => c.id === 6)
  assert.equal(c6['所属路线'], '东区乙线')
  assert.equal(c6['核定站次'], '1')
  assert.equal(c6['核定结果'], '已核定')
})
await check('不能把签到判给不包含该点位的路线', async () => {
  const result = await reassignCheckin(6, '巡检路线样例3')
  assert.equal(result.ok, false)
})

console.log('C) 到场凭据幂等（扫码中断重试取回原班证据）')
await check('同凭据编号重试只取回原证据，不产生第二份', async () => {
  const payload = {
    evidenceCode: 'EVD-RETRY-1',
    routeName: '东区乙线',
    point: '东门',
    stopOrder: 1,
    inspector: '陈伟',
    observedAt: '2026-12-08T08:20:00',
    note: '补巡到场',
    makeup: true,
  }
  const first = await submitCheckinEvidence(6, payload)
  assert.equal(first.ok, true)
  assert.equal(first.reused, false)
  const second = await submitCheckinEvidence(6, payload)
  assert.equal(second.ok, true)
  assert.equal(second.reused, true)
  const checkins = await listRows('checkin')
  const c6 = checkins.find((c) => c.id === 6)
  const codes = JSON.parse(c6['到场凭据']).map((e) => e.evidenceCode)
  assert.deepEqual(codes, ['EVD-RETRY-1'])
})
await check('不同凭据编号的两份观察都保留', async () => {
  await submitCheckinEvidence(6, {
    evidenceCode: 'EVD-A', routeName: '东区乙线', point: '东门', stopOrder: 1,
    inspector: '陈伟', observedAt: 't1', note: '观察A', makeup: false,
  })
  await submitCheckinEvidence(6, {
    evidenceCode: 'EVD-B', routeName: '东区乙线', point: '东门', stopOrder: 1,
    inspector: '陈伟', observedAt: 't2', note: '观察B', makeup: true,
  })
  const checkins = await listRows('checkin')
  const ev = findEvidence(checkins, 'EVD-B')
  assert.ok(ev)
  const c6 = checkins.find((c) => c.id === 6)
  assert.equal(JSON.parse(c6['到场凭据']).length, 2)
})

console.log('D) 核定回写补巡清单（第二份副本沿用核定站次）')
await check('核定 #6 到乙线后，同站次补巡单继承站次与核定结果', async () => {
  const result = await verifyCheckin(6, '东区乙线')
  assert.equal(result.ok, true)
  const makeups = await listRows('makeup')
  const mk = makeups.find((m) => m.id === 1)
  assert.equal(mk['核定站次'], '1')
  assert.equal(mk['核定结果'], '已核定')
  assert.equal(mk['关联签到'], '6')
})

console.log('E) 补巡护栏：不重复授予完成量，乙线缺口仍可单独派人')
await check('缺口未覆盖时允许完工，完工后该站计入覆盖', async () => {
  const result = await completeMakeup(1)
  assert.equal(result.ok, true)
  const yi = await getRouteLedger(2)
  assert.deepEqual(yi.coveredStopOrders, [1, 2, 3])
})
await check('已覆盖站次再次完工被拒绝，但观察可保留', async () => {
  await completeMakeup(1)
  const second = await completeMakeup(1)
  assert.equal(second.ok, false)
  assert.match(second.message, /不能重复授予巡次完成量/)
})
await check('对已覆盖站次重复派单被拒绝', async () => {
  await completeMakeup(1)
  const result = await claimMakeup('东区乙线', '东门', '临时工')
  assert.equal(result.ok, false)
})
await check('乙线东门缺口存在时可正常派单（甲线签到不挡乙线）', async () => {
  // 全新种子下乙线东门仍是缺口（甲线 #7 不抵乙线），补巡单 #1 之外允许再领的前置校验：
  // 先撤回已有补巡单，模拟还没人领该站的状态。
  const makeups = await listRows('makeup')
  makeups[0].status = '已撤回'
  await saveRows('makeup', makeups)
  const result = await claimMakeup('东区乙线', '东门', '陈伟')
  assert.equal(result.ok, true)
  const after = await listRows('makeup')
  assert.equal(after.filter((m) => m.status !== '已撤回').length, 1)
})
await check('用已存在凭据完工只关联备查、不重复计完成量', async () => {
  const result = await completeMakeup(1, 'EVD-0707')
  assert.equal(result.ok, true)
  assert.match(result.message, /未重复计完成量/)
})

console.log('F) 历史回填 backfillCheckinAttribution')
await check('只写点位的单线记录自动补路线；共享东门保持暂待核定', async () => {
  // 造一条只写锅炉房（甲线独有）和一条只写东门（共享）的无路线记录
  const checkins = await listRows('checkin')
  checkins.push(
    { id: 101, status: '已确认', pending: false, abnormal: false, 签到位点: '锅炉房', 巡检人员: '测试甲', 所属路线: '' },
    { id: 102, status: '已确认', pending: false, abnormal: false, 签到位点: '东门', 巡检人员: '测试乙', 所属路线: '' },
  )
  await saveRows('checkin', checkins)
  const { updated, pending } = await backfillCheckinAttribution()
  assert.equal(updated >= 2, true)
  assert.equal(pending >= 1, true) // #6 与 #102 两个共享东门
  const after = await listRows('checkin')
  const boiler = after.find((c) => c.id === 101)
  assert.equal(boiler['所属路线'], '东区甲线')
  assert.equal(boiler['核定站次'], '2')
  const gate = after.find((c) => c.id === 102)
  assert.equal(gate['所属路线'], '')
  assert.equal(gate['核定结果'], '暂待核定')
})
await check('暂待核定清单能列出共享点位记录', async () => {
  const unverified = await getUnverifiedCheckins()
  assert.ok(unverified.some((c) => c.id === 6))
})

console.log('G) 离线同步幂等键')
await check('已处理过的凭据编号在重放时被识别为重复', async () => {
  await submitCheckinEvidence(6, {
    evidenceCode: 'EVD-SYNC-1', routeName: '东区乙线', point: '东门', stopOrder: 1,
    inspector: '陈伟', observedAt: 't', note: 'x', makeup: true,
  })
  assert.equal(await hasProcessedOperation('EVD-SYNC-1'), true)
  assert.equal(await hasProcessedOperation('NEVER-SEEN'), false)
})

console.log(`\n全部 ${passed} 项服务层断言通过。`)
