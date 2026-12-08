<template>
  <section class="page route-detail">
    <header class="page-head">
      <div>
        <h2>路线签到详情 · {{ ledger?.routeName ?? '加载中' }}</h2>
        <p class="page-desc">签到台账与补巡清单按站次对齐；共享点位的一次到场只抵本线缺口</p>
      </div>
      <div class="page-actions">
        <RouterLink class="btn" to="/dashboard">返回路线看板</RouterLink>
      </div>
    </header>

    <div v-if="errorMessage" class="error-banner">{{ errorMessage }}</div>

    <template v-if="ledger">
      <!-- 站次台账 -->
      <h3>站次台账（已到 {{ ledger.completedCheckpoints }} / {{ ledger.totalCheckpoints }}）</h3>
      <div class="table-scroll"><table class="data-table">
        <thead>
          <tr>
            <th>站次</th>
            <th>点位</th>
            <th>状态</th>
            <th>到场凭据</th>
            <th>覆盖来源</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="stop in ledger.stops" :key="stop.order" :class="{ 'stop-missing': isMissing(stop.order) }">
            <td>第{{ stop.order }}站</td>
            <td>{{ stop.point }}</td>
            <td>
              <span class="badge" :class="isMissing(stop.order) ? 'badge-warning' : 'badge-ok'">
                {{ isMissing(stop.order) ? '缺口待补' : '已到' }}
              </span>
            </td>
            <td>{{ stopEvidence(stop.order) || '—' }}</td>
            <td>{{ coverSource(stop.order) }}</td>
          </tr>
        </tbody>
      </table></div>

      <!-- 本路线签到名单 -->
      <h3 style="margin-top:24px">本路线签到名单</h3>
      <div class="table-scroll"><table class="data-table">
        <thead>
          <tr>
            <th>编号</th>
            <th>签到时间</th>
            <th>点位</th>
            <th>巡检人员</th>
            <th>核定站次</th>
            <th>凭据</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="checkin in ledger.confirmedCheckins.concat(ledger.pendingCheckins)" :key="String(checkin.id)">
            <td>#{{ checkin.id }}</td>
            <td>{{ checkin['签到时间'] }}</td>
            <td>{{ checkin['签到位点'] }}</td>
            <td>{{ checkin['巡检人员'] }}</td>
            <td>{{ checkin['核定站次'] ?? '—' }}</td>
            <td>{{ evidenceCodes(checkin) || '—' }}</td>
            <td>{{ checkin.status }}</td>
          </tr>
          <tr v-if="!ledger.confirmedCheckins.length && !ledger.pendingCheckins.length">
            <td colspan="7" class="empty-state">本路线暂无签到记录</td>
          </tr>
        </tbody>
      </table></div>

      <!-- 暂待核定（历史只写点位名的共享点位记录） -->
      <template v-if="ledger.unverifiedCheckins.length">
        <h3 style="margin-top:24px">暂待核定的共享点位记录</h3>
        <div class="table-scroll"><table class="data-table">
          <thead>
            <tr><th>编号</th><th>点位</th><th>巡检人员</th><th>时间</th><th>操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="checkin in ledger.unverifiedCheckins" :key="String(checkin.id)">
              <td>#{{ checkin.id }}</td>
              <td>{{ checkin['签到位点'] }}</td>
              <td>{{ checkin['巡检人员'] }}</td>
              <td>{{ checkin['签到时间'] }}</td>
              <td>
                <button class="btn small primary" type="button" @click="verify(checkin.id)">
                  核定到{{ ledger.routeName }}
                </button>
              </td>
            </tr>
          </tbody>
        </table></div>
      </template>

      <!-- 补巡清单 -->
      <h3 style="margin-top:24px">补巡清单</h3>
      <div class="table-scroll"><table class="data-table">
        <thead>
          <tr>
            <th>补巡单号</th><th>站次</th><th>点位</th><th>派出人员</th><th>凭据编号</th><th>状态</th><th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="makeup in routeMakeups" :key="String(makeup.id)">
            <td>{{ makeup['补巡单号'] }}</td>
            <td>第{{ makeup['核定站次'] }}站</td>
            <td>{{ makeup['补巡点位'] }}</td>
            <td>{{ makeup['派出人员'] }}</td>
            <td>{{ makeup['凭据编号'] || '—' }}</td>
            <td>{{ makeup.status }}</td>
            <td>
              <button
                v-if="makeup.status !== '已确认' && makeup.status !== '已撤回'"
                class="btn small primary"
                type="button"
                @click="complete(makeup.id)"
              >完工登记</button>
            </td>
          </tr>
          <tr v-if="!routeMakeups.length">
            <td colspan="7" class="empty-state">暂无补巡单</td>
          </tr>
        </tbody>
      </table></div>

      <!-- 派单入口 -->
      <div class="claim-box">
        <h4>按缺口派补巡</h4>
        <p class="page-desc" v-if="!ledger.missingStops.length">本路线站次已全部覆盖。</p>
        <div v-for="stop in ledger.missingStops" :key="stop.order" class="claim-row">
          <span>第{{ stop.order }}站 · {{ stop.point }}</span>
          <button class="btn small" type="button" @click="claim(stop.point)">派出补巡</button>
        </div>
      </div>
    </template>

    <footer class="page-foot">
      <span>路线 #{{ routeId }} · 缺口 {{ ledger?.missingStops.length ?? 0 }} 站 · 暂待核定 {{ ledger?.unverifiedCheckins.length ?? 0 }} 笔</span>
      <span v-if="actionMessage" :class="actionOk ? 'success-text' : 'error-text'">{{ actionMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted, onServerPrefetch } from 'vue'
import { useRoute } from 'vue-router'
import { listRows } from '@/data/local-store'
import {
  claimMakeup,
  completeMakeup,
  getRouteLedger,
  verifyCheckin,
} from '@/api/local-service'
import { evidencesOfCheckin, lineNameOf } from '@/domain/patrol-attribution'
import type { EntryRow, RouteLedger } from '@/data/types'

const route = useRoute()
const routeId = Number(route.params.routeId)
const ledger = ref<RouteLedger | null>(null)
const allMakeups = ref<EntryRow[]>([])
const errorMessage = ref('')
const actionMessage = ref('')
const actionOk = ref(true)

const routeMakeups = computed(() => {
  const name = ledger.value?.routeName ?? ''
  return allMakeups.value.filter((item) => lineNameOf(item['所属路线']) === name)
})

async function load() {
  errorMessage.value = ''
  try {
    ledger.value = await getRouteLedger(routeId)
    allMakeups.value = await listRows('makeup')
    if (!ledger.value) errorMessage.value = '路线不存在'
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '台账加载失败'
  }
}

function isMissing(order: number): boolean {
  return !ledger.value?.coveredStopOrders.includes(order)
}

function evidenceCodes(checkin: EntryRow): string {
  return evidencesOfCheckin(checkin).map((e) => e.evidenceCode).join('、')
}

function stopEvidence(order: number): string {
  const rows = ledger.value?.confirmedCheckins ?? []
  const hit = rows.find((row) => Number(row['核定站次']) === order)
  return hit ? evidenceCodes(hit) : ''
}

function coverSource(order: number): string {
  const rows = ledger.value?.confirmedCheckins ?? []
  if (rows.some((row) => Number(row['核定站次']) === order)) return '签到确认'
  const makeup = routeMakeups.value.find(
    (item) => Number(item['核定站次']) === order && item.status === '已确认',
  )
  return makeup ? `补巡完工 ${makeup['补巡单号']}` : '—'
}

async function verify(checkinId: number) {
  if (!ledger.value) return
  const result = await verifyCheckin(checkinId, ledger.value.routeName)
  actionOk.value = result.ok
  actionMessage.value = result.message
  await load()
}

async function complete(makeupId: number) {
  const result = await completeMakeup(makeupId)
  actionOk.value = result.ok
  actionMessage.value = result.message
  await load()
}

async function claim(point: string) {
  if (!ledger.value) return
  const inspector = window.prompt('派出哪位巡检员？')?.trim()
  if (!inspector) return
  const result = await claimMakeup(ledger.value.routeName, point, inspector)
  actionOk.value = result.ok
  actionMessage.value = result.message
  await load()
}

onMounted(load)
watch(() => route.fullPath, load)
// SSR 下没有 mounted 后的副作用刷新周期，需显式等待首次加载完成。
onServerPrefetch(load)
</script>

<style scoped>
.route-detail { padding: 24px; }
.page-actions { display: flex; gap: 8px; }
.error-banner { background: #fef2f2; color: #991b1b; padding: 10px 14px; border-radius: 8px; margin-bottom: 16px; }
.stop-missing { background: #fffbeb; }
.badge { padding: 2px 8px; border-radius: 12px; font-size: 12px; font-weight: 500; }
.badge-ok { background: #bbf7d0; color: #166534; }
.badge-warning { background: #fed7aa; color: #9a3412; }
.btn.small { padding: 4px 10px; font-size: 12px; }
.btn.primary { background: #2563eb; color: #fff; border-color: #2563eb; }
.claim-box { margin-top: 24px; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; }
.claim-row { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px solid #f3f4f6; }
.claim-row:last-child { border-bottom: none; }
.page-foot { margin-top: 24px; padding-top: 16px; border-top: 1px solid #e5e7eb; display: flex; justify-content: space-between; color: #6b7280; font-size: 13px; }
.success-text { color: #16a34a; }
.error-text { color: #dc2626; }
</style>
