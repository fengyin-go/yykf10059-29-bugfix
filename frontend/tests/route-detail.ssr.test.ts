// 组件级冒烟测试：用 @vue/server-renderer 把路线详情页 SSR 渲染出来，
// 跑通 setup 里的台账加载、站次表格、补巡清单、暂待核定区块。
import assert from 'node:assert/strict'
import { createSSRApp, h } from 'vue'
import { renderToString } from '@vue/server-renderer'

// 最小路由桩：组件用到 useRoute()/RouterLink。
const RouteDetailView = (await import('../src/views/RouteDetailView.vue')).default

const routeParam = { routeId: '2' } // 东区乙线
const fakeRouter = {
  install(app) {
    app.config.globalProperties.$route = { params: routeParam, fullPath: '/dashboard/routes/2' }
    app.provide('router', {})
    app.component('RouterLink', {
      props: ['to'],
      setup(props, { slots }) {
        return () => h('a', { 'data-to': props.to }, slots.default?.())
      },
    })
  },
}

// useRoute 依赖 inject 的 route location key，直接给组件包一层 provider。
import { routerKey, routeLocationKey } from 'vue-router'

const app = createSSRApp({
  setup() {
    return () => h(RouteDetailView)
  },
})
app.use(fakeRouter)
app.provide(routeLocationKey, { params: routeParam, fullPath: '/dashboard/routes/2' })
app.provide(routerKey, { currentRoute: { value: { params: routeParam } } })

const html = await renderToString(app)

function mustContain(text, label) {
  assert.ok(html.includes(text), `渲染结果应包含「${label}」，实际片段缺失`)
  console.log(`  ✓ 页面包含：${label}`)
}

console.log('路线详情页 SSR 冒烟（东区乙线 #2）')
mustContain('东区乙线', '路线名称')
mustContain('东门', '东门站次')
mustContain('变电所', '变电所站次')
mustContain('仓库', '仓库站次')
mustContain('缺口待补', '东门缺口标记')
mustContain('MKUP-20261208-01', '乙线补巡单（陈伟）')
mustContain('暂待核定', '共享点位核定区块')
mustContain('#6', '待核定签到编号')
assert.ok(!html.includes('#7'), '乙线详情不应残留甲线 #7 签到')
console.log('  ✓ 乙线名单不残留甲线 #7')

console.log('\n路线详情页 SSR 冒烟通过。')
