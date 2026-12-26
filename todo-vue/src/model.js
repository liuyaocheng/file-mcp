export const pad = n => String(n).padStart(2, '0')
export const dayKey = d => [d.getFullYear(), pad(d.getMonth()+1), pad(d.getDate())].join('-')
export const fromKey = key => new Date(key + 'T12:00:00')
export function offset(key, n) {
  const d = fromKey(key)
  d.setDate(d.getDate() + n)
  return dayKey(d)
}
export const uid = () => crypto.randomUUID()
export const colors = ['#5087ed','#f09a45','#9470e7','#18a889','#eb6f84','#429cb9']
export const projects = ['工作事务','个人生活','学习成长','健康运动'].map((name,i) => ({id:String(i+1),name,color:colors[i]}))
export const priorities = ['无优先级', '低优先级', '中优先级', '高优先级']
export const makeTask = (date='', project='') => ({
  id: uid(), title: '', date, time: '', project, priority: 0, tags: [], starred: false,
  completed: '', note: '', steps: []
})
export function seed(today) {
  const data = [
    ['整理产品迭代需求文档',1,'09:30',3,'产品',true,['梳理用户反馈','确认需求优先级','补充交互说明','同步给研发团队'],2],
    ['参加设计评审会',1,'11:00',2,'会议',true],
    ['阅读《原子习惯》30 分钟',3,'13:30',1,'阅读'],
    ['完成首页视觉方案',1,'15:00',3,'设计',false,['确定配色方案','制作高保真稿','整理交付文件'],1],
    ['下班后跑步 5 公里',4,'18:30',2,'健身'],
    ['整理周末出游计划',2,'20:00',0,'旅行'],
    ['晨间拉伸 10 分钟',4,'07:00',1,'健身'],
    ['准备一份健康早餐',2,'07:30',0,''],
    ['查看并回复工作邮件',1,'09:00',2,''],
    ['预约牙齿检查',2,'10:00',1,''],
    ['提交本周工作总结',1,'17:30',3,'产品',true],
    ['学习 Vue 组件设计',3,'19:00',1,'学习'],
    ['整理相册',2,'',0,''],
    ['整理书单',3,'',0,'阅读'],
    ['更新个人作品集',1,'',2,'设计'],
    ['给绿植浇水',2,'',1,'']
  ]
  return data.map(([title,project,time,priority,tag,starred=false,steps=[],done=0],i)=>({
    ...makeTask(i<9 ? today : i<13 ? offset(today,[1,1,3,5][i-9]) : '',String(project)),
    title, time, priority, tags:tag?[tag]:[], starred, sample:true,
    completed:i>=6 && i<9 ? today : '', steps:steps.map((text,j)=>({text,done:j<done}))
  }))
}
export function belongs(task, mode, value, today) {
  switch (mode) {
    case 'day': return task.date === value
    case 'inbox': return !task.date
    case 'week': return task.date >= today && task.date <= offset(today,6)
    case 'star': return task.starred
    case 'project': return task.project === value
    case 'tag': return task.tags.includes(value)
    case 'done': return !!task.completed
    case 'all': return true
    default: return false
  }
}
export function matches(task, query) {
  const haystack = [task.title,task.note,...task.tags,...task.steps.map(s=>s.text)].join(' ').toLowerCase()
  return query.trim().toLowerCase().split(/\s+/).every(word=>haystack.includes(word))
}
export function sortTasks(items, sort) {
  if (sort === 'manual') return items
  return [...items].sort((a,b) => {
    if (sort === 'priority' && a.priority !== b.priority) return b.priority-a.priority
    return ((a.date || 'z')+(a.time || 'z')).localeCompare((b.date || 'z')+(b.time || 'z'))
  })
}
export function monthGrid(month) {
  const start = month.slice(0,7)+'-01'
  const first = offset(start,-((fromKey(start).getDay()+6)%7))
  return Array.from({length:42},(_,i)=>offset(first,i))
}
