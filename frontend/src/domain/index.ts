import * as area from './area'
import * as route from './route'
import * as equipment from './equipment'
import * as checkin from './checkin'
import * as makeup from './makeup'
import * as reading from './reading'
import * as defect from './defect'
import * as photo from './photo'
import * as temp from './temp'
import * as vibration from './vibration'
import * as lubrication from './lubrication'
import * as clean from './clean'
import * as spare from './spare'
import * as tool from './tool'
import * as note from './note'
import * as draft from './draft'
import * as review from './review'
import * as report from './report'
import * as handover from './handover'
import * as alert from './alert'
import * as bundle from './bundle'

const DOMAINS = {
  area,
  route,
  equipment,
  checkin,
  makeup,
  reading,
  defect,
  photo,
  temp,
  vibration,
  lubrication,
  clean,
  spare,
  tool,
  note,
  draft,
  review,
  report,
  handover,
  alert,
  bundle,
}

export function domainFor(key: string) {
  const domain = DOMAINS[key as keyof typeof DOMAINS]
  if (!domain) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  return domain
}
