import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seed, makeTask, belongs, matches, offset, monthGrid, sortTasks } from '../src/model.js'

const today='2026-12-26'

test('示例数据在今天、无日期和最近七天视图中分组，任务 ID 唯一',()=>{
  const tasks=seed(today)
  const list=mode=>tasks.filter(t=>!t.completed && belongs(t,mode,today,today))
  assert.equal(new Set(tasks.map(t=>t.id)).size,tasks.length)
  assert.equal(list('day').length,6)
  assert.equal(list('week').length,10)
  assert.equal(list('inbox').length,3)
  assert.equal(tasks.filter(t=>belongs(t,'done','',today)).length,3)
})

test('七天范围含今天及之后六天，跨年不漏任务',()=>{
  assert.equal(offset(today,6),'2027-01-01')
  assert.equal(belongs(makeTask('2027-01-01'),'week','',today),true)
  assert.equal(belongs(makeTask('2027-01-02'),'week','',today),false)
  assert.equal(belongs(makeTask('2026-12-25'),'week','',today),false)
})

test('月视图从周一开始并包含闰日',()=>{
  const days=monthGrid('2024-02-29')
  assert.equal(days[0],'2024-01-29')
  assert.equal(days.length,42)
  assert.ok(days.includes('2024-02-29'))
  assert.equal(offset('2024-02-29',1),'2024-03-01')
})

test('搜索匹配标题、标签、子任务和说明，忽略大小写和多余空格',()=>{
  const task={...makeTask(),title:'Vue App',note:'上线',tags:['前端'],steps:[{text:'跑测试',done:false}]}
  assert.ok(matches(task,'  vue  上线 前端 测试 '))
  assert.equal(matches(task,'Vue Java'),false)
  assert.ok(matches(task,''))
})

test('时间和优先级排序保留手动顺序，无日期任务排在最后',()=>{
  const a=makeTask(), b={...makeTask(today),time:'10:00',priority:3}, c={...makeTask(today),time:'09:00',priority:1}
  const tasks=[a,b,c]
  assert.deepEqual(sortTasks(tasks,'date'),[c,b,a])
  assert.deepEqual(sortTasks(tasks,'priority'),[b,c,a])
  assert.deepEqual(sortTasks(tasks,'manual'),[a,b,c])
})

test('标签、星标和清单均指向同一任务',()=>{
  const task={...makeTask(today,'1'),tags:['设计'],starred:true}
  assert.ok(belongs(task,'tag','设计',today))
  assert.ok(belongs(task,'star','',today))
  assert.ok(belongs(task,'project','1',today))
  assert.equal(belongs(task,'project','2',today),false)
})
