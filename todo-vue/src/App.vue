<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Inbox, Sun, CalendarDays, Star, CheckCircle2, Plus, Search, ChevronRight,
  ChevronLeft, ChevronDown, Folder, Hash, Settings2, Bell, PanelLeft, ArrowDownUp,
  ListFilter, MoreHorizontal, Clock3, ListChecks, Check, X, Trash2, Pencil, Copy,
  Play, Pause, RotateCcw, Timer, Menu, FileText, Flag, Layers, CheckCheck, CalendarPlus,
  SlidersHorizontal, Leaf, GripVertical, CircleHelp, FolderPlus, CornerDownLeft } from 'lucide-vue-next'
import { dayKey, fromKey, offset, monthGrid, colors, uid, seed, makeTask, belongs, matches, sortTasks,
  projects as defaults, priorities, pad } from './model.js'
import Landscape from './Landscape.vue'

const key = 'qingzhou:tasks:1'
const today = ref(dayKey(new Date()))
const warning = ref('')
let stored
try { stored = JSON.parse(localStorage.getItem(key)) } catch { warning.value = '无法访问本地存储，当前改动可能无法保存' }
const state = ref(stored || { tasks:seed(today.value), projects:defaults, name:'小舟', minutes:25, sessions:{}, timer:null })
function persist() {
  try { localStorage.setItem(key,JSON.stringify(state.value)) }
  catch { warning.value='本地存储不可用，请先备份数据' }
}
watch(state,persist,{deep:true,immediate:true})
const mode = ref('day'), value = ref(today.value), month = ref(today.value)
const expanded = ref([]), completedOpen = ref(false), projectsOpen = ref(true), tagsOpen = ref(true)
const sort = ref('manual'), filter = ref(-1), popup = ref(''), modal = ref(''), narrow = ref(false), drawer = ref(false)
const draft = ref(makeTask()), editing = ref(false), tagText = ref(''), stepText = ref(''), search = ref('')
const projectDraft = ref({}), prefs = ref({}), drag = ref(''), over = ref(''), toast = ref(''), undo = ref(null)
const input = ref(null), dialog = ref(null)
const tasks = computed(()=>state.value.tasks)
const projects = computed(()=>state.value.projects)
const project = id=>projects.value.find(p=>p.id===id)
const tags = computed(()=>[...new Set(tasks.value.flatMap(t=>t.tags))])
const nav = computed(()=>[
  ['inbox','收集箱',Inbox],['day','今天',Sun,today.value],['week','最近 7 天',CalendarDays],
  ['star','星标任务',Star],['done','已完成',CheckCircle2],['all','全部任务',Layers]
])
const count = (m,v)=>tasks.value.filter(t=>belongs(t,m,v,today.value) && (m==='done'||!t.completed)).length
const heading = computed(()=>{
  if(mode.value==='project') return project(value.value)?.name
  if(mode.value==='tag') return '# '+value.value
  if(mode.value==='day' && value.value!==today.value) return pretty(value.value)
  return nav.value.find(n=>n[0]===mode.value)?.[1]
})
function pretty(date) {
  if(!date) return '无日期'
  const d=fromKey(date)
  return (d.getMonth()+1)+'月'+d.getDate()+'日'
}
function choose(m,v='') {
  mode.value=m; value.value=v; filter.value=-1; drawer.value=false; popup.value=''; completedOpen.value=false
  if(m==='day') month.value=v
  if(m==='week') sort.value='date'
  window.scrollTo({top:0})
}
const activeDate = computed(()=>mode.value==='day'?value.value:today.value)
const dateCaption = computed(()=>pretty(activeDate.value)+'  星期'+'日一二三四五六'[fromKey(activeDate.value).getDay()])
const calendar = computed(()=>monthGrid(month.value))
const moveMonth = n=>{const d=fromKey(month.value.slice(0,7)+'-01');d.setMonth(d.getMonth()+n);month.value=dayKey(d)}
const marks = computed(()=>new Set(tasks.value.filter(t=>!t.completed).map(t=>t.date)))
const subset = computed(()=>tasks.value.filter(t=>belongs(t,mode.value,value.value,today.value)))
const completed = computed(()=>subset.value.filter(t=>t.completed).sort((a,b)=>b.completed.localeCompare(a.completed)))
const open = computed(()=>sortTasks(subset.value.filter(t=>!t.completed && (filter.value===-1||t.priority===filter.value)),sort.value))
const pct = computed(()=>subset.value.length?Math.round(completed.value.length*100/subset.value.length):0)
const alerts = computed(()=>sortTasks(tasks.value.filter(t=>!t.completed && t.date && t.date<=today.value),'date'))
const results = computed(()=>tasks.value.filter(t=>matches(t,search.value)))
const groups = computed(()=>mode.value==='done'?[{title:'已完成',items:completed.value}]:[
  {title:'待办任务',items:open.value},...(completed.value.length?[{title:'已完成',items:completed.value,fold:true}]:[])
])
const sorts = {manual:'手动排序',date:'日期和时间',priority:'优先级'}
let toastId
function notify(text,reverse=null) {
  toast.value=text; undo.value=reverse; clearTimeout(toastId)
  toastId=setTimeout(()=>{toast.value='';undo.value=null},5000)
}
function toggle(key) { popup.value = popup.value===key?'':key }
function launch(name) {
  popup.value=''; modal.value=name; drawer.value=false
  nextTick(()=>{if(!dialog.value.open)dialog.value.showModal();input.value?.focus()})
}
function close() { dialog.value?.close();modal.value='' }
function openSearch() {search.value='';launch('search')}
function editor(task) {
  editing.value=!!task
  const newDate = mode.value==='inbox'?'':activeDate.value
  draft.value=task?JSON.parse(JSON.stringify(task)):makeTask(newDate,mode.value==='project'?value.value:'')
  if(!task && mode.value==='tag')draft.value.tags=[value.value]
  if(!task && mode.value==='star')draft.value.starred=true
  if(!task && filter.value>=0)draft.value.priority=filter.value
  tagText.value=draft.value.tags.join(' ');stepText.value='';launch('editor')
}
function addStep() {
  if(stepText.value.trim()) draft.value.steps.push({text:stepText.value.trim(),done:false})
  stepText.value=''
}
function saveTask() {
  const t=draft.value
  if(!t.title.trim())return
  addStep(); t.title=t.title.trim();t.tags=[...new Set(tagText.value.split(/[\s,，#]+/).filter(Boolean))]
  t.steps=t.steps.filter(s=>s.text.trim());t.sample=false
  if(!t.date)t.time=''
  if(editing.value) tasks.value.splice(tasks.value.findIndex(x=>x.id===t.id),1,t)
  else tasks.value.unshift(t)
  if(!belongs(t,mode.value,value.value,today.value))choose(t.date?'day':'inbox',t.date)
  if(filter.value!==-1 && t.priority!==filter.value)filter.value=-1
  close();notify(editing.value?'任务已更新':'已添加任务')
}
function done(t) {
  const old=t.completed
  t.completed=old?'':today.value
  notify(old?'任务已恢复':'已完成「'+t.title+'」',()=>{t.completed=old})
}
function remove(t) {
  const i=tasks.value.indexOf(t); if(i<0)return
  tasks.value.splice(i,1);popup.value='';close()
  notify('已删除「'+t.title+'」',()=>tasks.value.splice(i,0,t))
}
function duplicate(t) {
  const copy={...JSON.parse(JSON.stringify(t)),id:uid(),completed:'',sample:false,title:t.title+'（副本）'}
  tasks.value.unshift(copy);popup.value='';notify('已复制任务',()=>{state.value.tasks=tasks.value.filter(x=>x.id!==copy.id)})
}
function reorder(id) {
  if(drag.value && id!==drag.value){
    const list=tasks.value, from=list.findIndex(t=>t.id===drag.value), to=list.findIndex(t=>t.id===id)
    if(from>=0 && to>=0)list.splice(to,0,...list.splice(from,1))
  }
  drag.value='';over.value=''
}
function newProject(p) {
  projectDraft.value=p?{...p}:{id:'',name:'',color:colors[projects.value.length%colors.length]}
  launch('project')
}
function saveProject() {
  const p=projectDraft.value; p.name=p.name.trim();if(!p.name)return
  if(p.id)Object.assign(project(p.id),p)
  else {p.id=uid();projects.value.push(p);choose('project',p.id)}
  close()
}
function dropProject() {
  const id=projectDraft.value.id
  state.value.projects=projects.value.filter(p=>p.id!==id)
  tasks.value.forEach(t=>{if(t.project===id)t.project=''})
  if(mode.value==='project' && value.value===id)choose('all')
  close();notify('已删除清单，任务已保留')
}
function settings() {prefs.value={name:state.value.name,minutes:state.value.minutes};launch('prefs')}
function savePrefs() {
  state.value.name=prefs.value.name.trim()||'小舟'
  if(state.value.minutes!==prefs.value.minutes)state.value.timer=null
  state.value.minutes=prefs.value.minutes;close();notify('设置已保存')
}
function clearSamples() {
  const old=tasks.value;state.value.tasks=old.filter(t=>!t.sample);choose('day',today.value);close()
  notify('示例任务已清除',()=>state.value.tasks.push(...old.filter(t=>t.sample)))
}
const now=ref(Date.now())
const running=computed(()=>!!state.value.timer?.end)
const remaining=computed(()=>running.value?Math.max(0,Math.ceil((state.value.timer.end-now.value)/1000)):(state.value.timer?.left??state.value.minutes*60))
function startPause() {
  now.value=Date.now();state.value.timer=running.value?{left:remaining.value}:{end:now.value+remaining.value*1000}
}
function tick() {
  now.value=Date.now()
  const d=dayKey(new Date());if(d!==today.value){if(mode.value==='day'&&value.value===today.value)choose('day',d);today.value=d}
  if(running.value && remaining.value===0){
    const date=dayKey(new Date(state.value.timer.end));state.value.sessions[date]=(state.value.sessions[date]||0)+1
    state.value.timer=null;notify('专注完成，休息一下吧！')
  }
}
function keys(e) {
  if(e.key==='Escape'){popup.value='';drawer.value=false;return}
  if(modal.value || e.target.closest('input,textarea,select,[contenteditable]'))return
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();openSearch()}
  if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key.toLowerCase()==='n'){e.preventDefault();editor()}
}
let timerId
onMounted(()=>{tick();timerId=setInterval(tick,500);window.addEventListener('keydown',keys)})
onUnmounted(()=>{clearInterval(timerId);clearTimeout(toastId);window.removeEventListener('keydown',keys)})
watch(heading,h=>document.title='轻舟清单 · '+h,{immediate:true})
</script>
<template>
  <div class="shell" :class="{narrow,drawer}" @click="popup=''">
    <div v-if="drawer" class="scrim" @click="drawer=false"></div>
    <aside class="sidebar">
      <div class="brand"><img src="/boat.svg" alt=""/>轻舟清单<button class="icon mobile" aria-label="关闭侧栏" @click="drawer=false"><X/></button></div>
      <button class="primary create" @click="editor()"><Plus :size="20"/>添加任务<kbd>N</kbd></button>
      <nav aria-label="任务视图">
        <button v-for="[id,title,icon,v] in nav" :key="id" :class="{active:mode===id && (id!=='day'||value===today)}" @click="choose(id,v)">
          <component :is="icon"/>{{title}}<span class="count">{{ count(id,v) }}</span>
        </button>
      </nav>
      <section class="nav-section">
        <div class="section-title"><button @click="projectsOpen=!projectsOpen"><ChevronDown :class="{closed:!projectsOpen}"/>我的清单</button><button class="icon" aria-label="新建清单" title="新建清单" @click="newProject()"><Plus/></button></div>
        <nav v-if="projectsOpen" aria-label="我的清单">
          <div v-for="p in projects" :key="p.id" class="project-line">
            <button :class="{active:mode==='project'&&value===p.id}" @click="choose('project',p.id)"><Folder :style="{color:p.color,fill:p.color+'19'}"/><span class="clip">{{p.name}}</span><span class="count">{{count('project',p.id)}}</span></button>
            <button class="project-edit icon" :aria-label="'编辑清单 '+p.name" @click="newProject(p)"><Pencil/></button>
          </div>
        </nav>
      </section>
      <section v-if="tags.length" class="nav-section">
        <div class="section-title"><button @click="tagsOpen=!tagsOpen"><ChevronDown :class="{closed:!tagsOpen}"/>标签</button></div>
        <div class="tags" v-if="tagsOpen"><button v-for="tag in tags" :key="tag" :class="{active:mode==='tag'&&tag===value}" @click="choose('tag',tag)"><Hash/>{{tag}}</button></div>
      </section>
      <div class="side-bottom"><button @click="settings"><Settings2/>偏好设置</button></div>
    </aside>
    <main>
      <header>
        <button class="icon desktop" title="收起或展开侧栏" @click="narrow=!narrow"><PanelLeft/></button>
        <button class="icon mobile" aria-label="打开侧栏" @click="drawer=true"><Menu/></button>
        <div class="breadcrumbs"><span>我的空间</span><ChevronRight/><b class="clip">{{heading}}</b></div>
        <button class="search" aria-label="搜索任务" @click="openSearch"><Search/><span>搜索任务</span><kbd>⌘ K</kbd></button>
        <button class="icon bell" aria-label="待办提醒" @click="launch('alerts')"><Bell/><i v-if="alerts.length"></i></button>
        <button class="profile" @click="settings" title="个人设置"><img src="/avatar.svg" alt="头像"/><span class="clip">{{state.name}}</span><ChevronDown/></button>
      </header>
      <div class="page">
        <div class="hero">
          <Landscape/>
          <div class="hero-text">
            <div class="hero-heading"><h1 class="clip">{{heading}}</h1><span>{{dateCaption}}</span></div>
            <div class="progress-caption"><span>已完成 <strong>{{completed.length}}</strong> / {{subset.length}} 项任务</span><b>{{pct}}%</b></div>
            <div class="progress"><div :style="{width:pct+'%'}"></div></div>
          </div>
        </div>
        <p v-if="warning" class="danger">{{warning}}</p>
        <div class="columns">
          <section class="tasks">
            <section v-for="g in groups" :key="g.title" class="group">
              <div class="group-head">
                <button v-if="g.fold" class="fold-title" @click="completedOpen=!completedOpen"><ChevronDown :class="{closed:!completedOpen}"/>{{g.title}}<small>{{g.items.length}}</small></button>
                <template v-else>
                  <h2>{{g.title}}<small>{{g.items.length}}</small></h2>
                  <div v-if="mode!=='done'" class="tools">
                    <div class="relative">
                      <button :class="{on:filter!==-1}" @click.stop="toggle('filter')"><ListFilter/>筛选</button>
                      <div v-if="popup==='filter'" class="popover">
                        <button v-for="(p,i) in ['全部优先级',...priorities]" :key="p" @click="filter=i-1"><i :class="'dot p'+(i-1)"></i>{{p}}<Check v-if="filter===i-1"/></button>
                      </div>
                    </div>
                    <div class="relative">
                      <button :class="{on:sort!=='manual'}" @click.stop="toggle('sort')"><ArrowDownUp/>排序</button>
                      <div v-if="popup==='sort'" class="popover"><button v-for="(s,k) in sorts" :key="k" @click="sort=k">{{s}}<Check v-if="k===sort"/></button></div>
                    </div>
                    <button class="square" title="添加任务" aria-label="新建待办" @click="editor()"><Plus/></button>
                  </div>
                </template>
              </div>
              <div v-if="!g.fold||completedOpen" class="task-list">
                <article v-for="t in g.items" :key="t.id" :class="{finished:t.completed,dragover:over===t.id}" @dragover.prevent="drag && !t.completed && (over=t.id)" @drop.prevent="!t.completed && reorder(t.id)" @dragleave="over=''">
                  <div class="task-row">
                    <span v-if="sort==='manual'&&!t.completed" class="grip" draggable="true" title="拖动排序" @dragstart="drag=t.id;$event.dataTransfer.setData('text/plain',t.id)" @dragend="drag='';over='' "><GripVertical/></span>
                    <button :class="['check','p'+t.priority]" :aria-label="(t.completed?'恢复 ':'完成 ')+t.title" :title="t.completed?'恢复任务':priorities[t.priority]" @click="done(t)"><Check/></button>
                    <div class="task-info">
                      <button class="task-title" @click="editor(t)">{{t.title}}</button>
                      <div class="meta">
                        <span v-if="(mode!=='day'&&t.date)||t.time" :class="{late:!t.completed&&t.date&&t.date<today}"><Clock3/>{{mode!=='day'&&t.date ? (t.date===today?'今天':pretty(t.date))+' ' : ''}}{{t.time}}</span>
                        <button v-if="project(t.project)" class="pill" :style="{'--tone':project(t.project).color}" @click="choose('project',t.project)">{{project(t.project).name}}</button>
                        <button v-if="t.steps.length" class="step-count" :aria-label="'子任务 '+t.title" @click="expanded=expanded.includes(t.id)?expanded.filter(id=>id!==t.id):[...expanded,t.id]"><ListChecks/>{{t.steps.filter(s=>s.done).length}}/{{t.steps.length}}<ChevronDown :class="{up:expanded.includes(t.id)}"/></button>
                        <button v-for="tag in t.tags" :key="tag" class="task-tag" @click="choose('tag',tag)"># {{tag}}</button>
                        <FileText v-if="t.note"/>
                      </div>
                    </div>
                    <button class="icon star" :class="{lit:t.starred}" :aria-label="t.starred?'取消星标':'标为星标'" @click="t.starred=!t.starred"><Star/></button>
                    <div class="relative"><button class="icon more" aria-label="更多操作" @click.stop="toggle(t.id)"><MoreHorizontal/></button>
                      <div v-if="popup===t.id" class="popover">
                        <button @click="editor(t)"><Pencil/>编辑任务</button><button @click="duplicate(t)"><Copy/>复制任务</button>
                        <button v-if="!t.completed" @click="t.date=offset(today,1);notify('已移至明天')"><CalendarPlus/>移至明天</button>
                        <button class="danger" @click="remove(t)"><Trash2/>删除任务</button>
                      </div>
                    </div>
                  </div>
                  <div v-if="expanded.includes(t.id)&&t.steps.length" class="sublist"><label v-for="(s,i) in t.steps" :key="i" :class="{struck:s.done}"><input type="checkbox" v-model="s.done"/>{{s.text}}</label></div>
                </article>
                <div class="empty" v-if="!g.items.length"><CheckCheck/>{{filter!==-1?'没有符合筛选条件的任务':mode==='done'?'还没有已完成的任务':'暂无待办任务'}}<button v-if="filter!==-1" @click="filter=-1">重置筛选</button><button v-else-if="mode!=='done'" @click="editor()">添加任务</button></div>
              </div>
            </section>
          </section>
          <div class="widgets">
            <section class="card calendar">
              <div class="widget-heading"><h3>{{month.slice(0,4)}}年{{Number(month.slice(5,7))}}月</h3><button class="today-link" @click="choose('day',today)">今天</button><button class="icon" aria-label="上个月" @click="moveMonth(-1)"><ChevronLeft/></button><button class="icon" aria-label="下个月" @click="moveMonth(1)"><ChevronRight/></button></div>
              <div class="grid"><span v-for="w in '一二三四五六日'" :key="w">{{w}}</span>
                <button v-for="date in calendar" :key="date" :aria-label="date" :class="{outside:date.slice(0,7)!==month.slice(0,7),selected:mode==='day'&&date===value,current:date===today,marked:marks.has(date)}" @click="choose('day',date)">{{Number(date.slice(-2))}}</button>
              </div>
            </section>
            <section class="card focus">
              <div class="widget-heading"><Timer/><h3>专注时钟</h3><button class="icon" title="设置时长" @click="settings"><SlidersHorizontal/></button></div>
              <div class="timer">{{pad(Math.floor(remaining/60))}}<span>:</span>{{pad(remaining%60)}}</div>
              <div class="timer-controls"><button class="primary" @click="startPause"><Pause v-if="running"/><Play v-else/>{{running?'暂停专注':state.timer?'继续专注':'开始专注'}}</button><button class="icon reset" aria-label="重置时钟" @click="state.timer=null"><RotateCcw/></button></div>
              <div class="session-count"><Leaf/>今天已专注 {{state.sessions[today]||0}} 次</div>
            </section>
          </div>
        </div>
      </div>
    </main>
    <dialog ref="dialog" @cancel="modal=''" @click.self="close()">
      <div class="dialog-body">
        <div class="dialog-title"><h2>{{({editor:editing?'编辑任务':'添加任务',search:'搜索任务',alerts:'待办提醒',project:projectDraft.id?'编辑清单':'新建清单',prefs:'偏好设置',clear:'清除示例任务'})[modal]}}</h2><button class="icon" aria-label="关闭" @click="close"><X/></button></div>
        <form v-if="modal==='editor'" @submit.prevent="saveTask">
          <div class="title-edit"><input ref="input" required maxlength="180" v-model="draft.title" placeholder="准备做什么？" aria-label="任务名称"/><button type="button" :class="['icon','star',{lit:draft.starred}]" @click="draft.starred=!draft.starred" aria-label="星标"><Star/></button></div>
          <textarea rows="2" v-model="draft.note" placeholder="添加任务描述…" aria-label="任务描述"></textarea>
          <div class="fields">
            <label>日期<input type="date" v-model="draft.date"/></label><label>时间<input type="time" :disabled="!draft.date" v-model="draft.time"/></label>
            <label>清单<select v-model="draft.project"><option value="">不指定清单</option><option v-for="p in projects" :key="p.id" :value="p.id">{{p.name}}</option></select></label>
            <label>优先级<select v-model="draft.priority"><option v-for="(p,i) in priorities" :key="p" :value="i">{{p}}</option></select></label>
          </div>
          <label>标签<input v-model="tagText" placeholder="用空格分隔多个标签"/></label>
          <div class="step-edit"><span>子任务</span>
            <div v-for="(step,i) in draft.steps" :key="i"><input type="checkbox" v-model="step.done"/><input v-model="step.text" aria-label="子任务名称"/><button type="button" class="icon" aria-label="移除子任务" @click="draft.steps.splice(i,1)"><X/></button></div>
            <div><input v-model="stepText" @keydown.enter.prevent="addStep" placeholder="添加子任务，回车确认"/><button type="button" class="icon" aria-label="添加子任务" @click="addStep"><Plus/></button></div>
          </div>
          <footer><button v-if="editing" type="button" class="danger" @click="remove(tasks.find(t=>t.id===draft.id))"><Trash2/>删除</button><button type="button" @click="close">取消</button><button class="primary" :disabled="!draft.title.trim()">{{editing?'保存修改':'添加任务'}}</button></footer>
        </form>
        <div v-if="modal==='search'||modal==='alerts'" class="result-list">
          <input v-if="modal==='search'" ref="input" type="search" placeholder="搜索标题、描述、标签或子任务" v-model="search"/>
          <p v-else>已逾期和今天待完成的任务</p>
          <button v-for="t in (modal==='search'?results:alerts)" :key="t.id" @click="editor(t)"><CheckCircle2 v-if="t.completed"/><Clock3 v-else/><span class="clip">{{t.title}}</span><small>{{pretty(t.date)}} {{t.time}}</small></button>
          <p v-if="!(modal==='search'?results:alerts).length">暂无匹配的任务</p>
        </div>
        <form v-if="modal==='project'" @submit.prevent="saveProject">
          <label>清单名称<input ref="input" v-model="projectDraft.name" required maxlength="30" placeholder="输入清单名称"/></label>
          <div class="palette"><button v-for="c in colors" :key="c" type="button" :aria-label="c" :style="{background:c}" @click="projectDraft.color=c"><Check v-if="c===projectDraft.color"/></button></div>
          <footer><button v-if="projectDraft.id" class="danger" type="button" @click="dropProject">删除清单并保留任务</button><button type="button" @click="close">取消</button><button class="primary" :disabled="!projectDraft.name.trim()">保存</button></footer>
        </form>
        <form v-if="modal==='prefs'" @submit.prevent="savePrefs">
          <label>我的昵称<input v-model="prefs.name" maxlength="16"/></label>
          <label>每轮专注时长（分钟）<input type="number" min="1" max="120" required v-model.number="prefs.minutes"/></label>
          <p>修改时长会重置当前计时。任务与设置仅保存在本浏览器。</p>
          <button v-if="tasks.some(t=>t.sample)" type="button" class="danger" @click="launch('clear')">清除示例任务</button>
          <footer><button type="button" @click="close">取消</button><button class="primary">保存设置</button></footer>
        </form>
        <div v-if="modal==='clear'"><p>清除尚未在编辑器中保存过的示例任务？你创建的任务和清单会保留。</p><footer><button @click="settings">取消</button><button class="primary" @click="clearSamples">确认清除</button></footer></div>
      </div>
    </dialog>
    <div class="toast" role="status" v-if="toast"><CheckCircle2/><span class="clip">{{toast}}</span><button v-if="undo" @click="undo();toast=''">撤销</button><button class="icon" aria-label="关闭提示" @click="toast=''"><X/></button></div>
  </div>
</template>
