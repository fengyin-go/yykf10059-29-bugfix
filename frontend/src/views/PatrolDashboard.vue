<template>
  <section class="page">
    <header class="page-head">
      <div>
        <h2>巡检进度看板</h2>
        <p class="page-desc">跨模块巡检进度概览、路线完成率、告警与缺陷实时监控</p>
      </div>
    </header>

    <!-- 总体进度卡片 -->
    <div class="stat-row">
      <article class="stat-card" v-for="card in overviewCards" :key="card.label">
        <span class="stat-label">{{ card.label }}</span>
        <strong class="stat-value">{{ card.value }}</strong>
      </article>
    </div>

    <!-- 路线进度列表 -->
    <h3 style="margin-top: 24px">路线巡检进度</h3>
    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th>路线名称</th>
          <th>签到点(已完成/总)</th>
          <th>读数记录</th>
          <th>异常读数</th>
          <th>缺陷数</th>
          <th>照片数</th>
          <th>完成率</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in progressList" :key="item.routeKey">
          <td>
            <RouterLink class="route-link" :to="`/dashboard/routes/${item.routeKey}`">
              {{ item.routeName }}
            </RouterLink>
          </td>
          <td>{{ item.completedCheckpoints }} / {{ item.totalCheckpoints }}</td>
          <td>{{ item.totalReadings }}</td>
          <td :class="{ 'abnormal-cell': item.abnormalReadings > 0 }">{{ item.abnormalReadings }}</td>
          <td>{{ item.defectsFound }}</td>
          <td>{{ item.photosTaken }}</td>
          <td>
            <div class="progress-bar">
              <div class="progress-fill" :style="{ width: item.completionPercent + '%' }" :class="{ 'progress-low': item.completionPercent < 30, 'progress-mid': item.completionPercent >= 30 && item.completionPercent < 70, 'progress-high': item.completionPercent >= 70 }"></div>
            </div>
            <span style="font-size: 12px">{{ item.completionPercent }}%</span>
          </td>
        </tr>
        <tr v-if="!progressList.length">
          <td colspan="7" class="empty-state">暂无路线数据，请先登记巡检路线和签到记录</td>
        </tr>
      </tbody>
    </table></div>

    <!-- 活跃告警 -->
    <h3 style="margin-top: 24px">活跃告警</h3>
    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th>告警级别</th>
          <th>告警内容</th>
          <th>涉及设备</th>
          <th>推送人员</th>
          <th>状态</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="alert in activeAlerts" :key="String(alert.id)">
          <td>
            <span class="badge" :class="{
              'badge-danger': String(alert['告警级别'] ?? '').includes('严重'),
              'badge-warning': String(alert['告警级别'] ?? '').includes('重要'),
              'badge-info': String(alert['告警级别'] ?? '').includes('一般')
            }">{{ alert['告警级别'] }}</span>
          </td>
          <td>{{ alert['告警内容'] }}</td>
          <td>{{ alert['涉及设备'] }}</td>
          <td>{{ alert['推送人员'] }}</td>
          <td>{{ alert.status }}</td>
        </tr>
        <tr v-if="!activeAlerts.length">
          <td colspan="5" class="empty-state">暂无活跃告警</td>
        </tr>
      </tbody>
    </table></div>

    <!-- 最近缺陷 -->
    <h3 style="margin-top: 24px">最近缺陷</h3>
    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th>发现时间</th>
          <th>缺陷部位</th>
          <th>严重等级</th>
          <th>负责人</th>
          <th>状态</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="defect in recentDefects" :key="String(defect.id)">
          <td>{{ defect['发现时间'] }}</td>
          <td>{{ defect['缺陷部位'] }}</td>
          <td>
            <span class="badge" :class="{ 'badge-danger': String(defect['严重等级'] ?? '').includes('严重'), 'badge-warning': !String(defect['严重等级'] ?? '').includes('严重') }">{{ defect['严重等级'] }}</span>
          </td>
          <td>{{ defect['负责人'] }}</td>
          <td>{{ defect.status }}</td>
        </tr>
        <tr v-if="!recentDefects.length">
          <td colspan="5" class="empty-state">暂无缺陷记录</td>
        </tr>
      </tbody>
    </table></div>

    <footer class="page-foot">
      <span>数据实时刷新 | 共 {{ progressList.length }} 条路线 | {{ activeAlerts.length }} 条活跃告警 | {{ recentDefects.length }} 项缺陷</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { ref, onMounted, computed } from 'vue'
import { getDashboardData, loadOverview } from '@/api/local-service'
import type { PatrolProgress, EntryRow } from '@/data/types'

const progressList = ref<PatrolProgress[]>([])
const activeAlerts = ref<EntryRow[]>([])
const recentDefects = ref<EntryRow[]>([])
const errorMessage = ref('')

const overview = ref({ cards: [] as { label: string; value: number }[], modules: [] as { name: string; created: number; pending: number; abnormal: number }[] })
const overviewCards = computed(() => {
  const cards = overview.value.cards
  if (progressList.value.length) {
    const totalProgress = progressList.value.reduce((s, p) => s + p.completionPercent, 0) / Math.max(progressList.value.length, 1)
    return [...cards, { label: '巡检完成率', value: Math.round(totalProgress) }]
  }
  return cards
})

async function loadData() {
  errorMessage.value = ''
  try {
    overview.value = loadOverview()
    const data = await getDashboardData()
    progressList.value = data.progressList
    activeAlerts.value = data.alerts
    recentDefects.value = data.recentDefects.reverse()
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '数据加载失败'
  }
}

onMounted(loadData)
</script>

<style scoped>
.progress-bar {
  width: 100px;
  height: 8px;
  background: #e5e7eb;
  border-radius: 4px;
  overflow: hidden;
  display: inline-block;
  margin-right: 8px;
  vertical-align: middle;
}
.progress-fill {
  height: 100%;
  border-radius: 4px;
  transition: width 0.3s ease;
}
.progress-low { background: #ef4444; }
.progress-mid { background: #f59e0b; }
.progress-high { background: #22c55e; }
.abnormal-cell { color: #ef4444; font-weight: bold; }
.badge {
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 500;
}
.badge-danger { background: #fecaca; color: #991b1b; }
.badge-warning { background: #fed7aa; color: #9a3412; }
.badge-info { background: #dbeafe; color: #1e40af; }
.page { padding: 24px; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 20px; }
.page-desc { color: #6b7280; font-size: 14px; }
.stat-row { display: flex; gap: 16px; flex-wrap: wrap; }
.stat-card { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px 20px; min-width: 140px; }
.stat-label { font-size: 13px; color: #6b7280; display: block; }
.stat-value { font-size: 28px; font-weight: 700; color: #1f2937; margin-top: 4px; display: block; }
.table-scroll { overflow-x: auto; margin-top: 12px; }
.route-link { color: #2563eb; text-decoration: none; font-weight: 600; }
.route-link:hover { text-decoration: underline; }
.data-table { width: 100%; border-collapse: collapse; font-size: 14px; }
.data-table th { background: #f3f4f6; padding: 10px 12px; text-align: left; font-weight: 600; border-bottom: 2px solid #e5e7eb; white-space: nowrap; }
.data-table td { padding: 8px 12px; border-bottom: 1px solid #f3f4f6; }
.empty-state { text-align: center; color: #9ca3af; padding: 32px; }
.page-foot { margin-top: 24px; padding-top: 16px; border-top: 1px solid #e5e7eb; display: flex; justify-content: space-between; color: #9ca3af; font-size: 13px; }
.error-text { color: #ef4444; }
</style>