import { lstat } from 'node:fs/promises';
import { document, commit, rel, textPath, validText, resolve, missing, stamp, verify } from './filesystem.ts';
import { anchor, requireAnchor, requireVersion, render, budget, locatedRow, pointCount, type Row } from './hashline.ts';
import { BatchError, reply, type Data } from './result.ts';
import {checkCancelled,jsonMode,jsonBudget,jsonBytes} from './request.ts';

type ColumnChange = {op:'replace_columns',start:string,column:number,length:number,content:string};
type Change = ColumnChange | {op:'replace'|'insert_before'|'insert_after',start:string,end?:string,content:string};
type Exact = {op:'replace_text',oldText:string,newText:string,expectedCount:number};
type RangeChange={op:'replace_range',start:string,end:string,startColumn:number,endColumn:number,content:string};
type Edge={op:'append'|'prepend',content:string};
type Target = {path:string,edits:(Change|Exact|RangeChange|Edge)[],version?:string};
type NewFile={path:string,content:string,encoding?:'utf-8'|'utf-8-bom'|'utf-16le'|'utf-16be',eol?:'LF'|'CRLF'};
function encodeNew(text:string,encoding:NewFile['encoding']) {
  if (!encoding || encoding==='utf-8') return Buffer.from(text);
  if (encoding==='utf-8-bom') return Buffer.from('\ufeff'+text);
  const bytes=Buffer.from('\ufeff'+text,'utf16le');
  return encoding==='utf-16be'?bytes.swap16():bytes;
}

export async function write({files,compact,dryRun=false}:{files:NewFile[],compact?:boolean,dryRun?:boolean}) {
  // No directories are created until all paths and contents have been checked.
  const plans = await Promise.all(files.map(async ({path,content,encoding,eol}) => {
    if(eol) content=content.replace(/\r?\n/g,eol==='LF'?'\n':'\r\n');
    const file = await resolve(path);
    textPath(file);
    validText(content);
    const exists = await lstat(file).catch(e => { if (!missing(e)) throw e; });
    const prior = exists ? await document(file) : undefined;
    if (prior?.text) throw Error(rel(file) + ' is not empty. Use read and edit.');
    const data = prior && !encoding ? prior.encode(content) : encodeNew(content,encoding);
    if (data.length > 32*1024*1024) throw Error('File exceeds 32 MiB');
    return {file, data, prior};
  }));
  if (plans.reduce((n,p)=>n+p.data.length,0)>64*1024*1024) throw Error('Batch exceeds 64 MiB');
  const paths = plans.map(p=>rel(p.file));
  for (const [i,path] of paths.entries()) {
    if (paths.some((p,j)=>i!==j && (p===path || p.startsWith(path+'/'))))
      throw Error('Conflicting targets: ' + path);
  }
  if (dryRun) {
    const results=plans.map(({file,data,prior})=>({path:rel(file),status:'preview',size:data.length,version:prior?.version}));
    return reply('[DRY_RUN] No files written\n'+results.map(r=>r.path+' '+r.size+' bytes').join('\n'),{dryRun,results});
  }
  const done:string[] = [];
  for (const p of plans) {
    try {
      checkCancelled();
      await resolve(p.file, true);
      await commit(p.file, p.data, p.prior);
      done.push(rel(p.file));
    } catch(err) {
      throw new BatchError(err,done);
    }
  }
  return reply(compact?'OK '+done.length:done.map(path=>'Wrote '+path).join('\n'),
    {results:done.map(path=>({path,status:'written'}))});
}

// Walk the original line once, even when several edits target a large string.
function replaceColumns(line:string, changes:ColumnChange[]) {
  let pos=0, column=0, result='';
  function advance(target:number) {
    while (column<target) {
      if (pos>=line.length) throw Error('Column outside line');
      pos+=line.codePointAt(pos)!>0xffff ? 2 : 1;
      column++;
    }
  }
  for (const change of changes.sort((a,b)=>a.column-b.column || a.length-b.length)) {
    if (change.column<column) throw Error('Overlapping column edits');
    const from=pos;
    advance(change.column);
    result+=line.slice(from,pos)+change.content;
    advance(change.column+change.length);
  }
  return result+line.slice(pos);
}
function exact(text:string,edits:Exact[]) {
  const changes:{from:number,to:number,value:string}[]=[];
  let size=text.length;
  for (const {oldText,newText,expectedCount} of edits) {
    let count=0;
    for (let at=text.indexOf(oldText);at>=0;at=text.indexOf(oldText,at+oldText.length)) {
      count++;
      if (count>expectedCount) continue;
      if (changes.length>=100000) throw Error('Batch exceeds 100000 replacements');
      changes.push({from:at,to:at+oldText.length,value:newText});
    }
    if (count!==expectedCount) throw Error('[COUNT_MISMATCH] Expected '+expectedCount+' matches, found '+count);
    size+=count*(newText.length-oldText.length);
  }
  if (size>32*1024*1024) throw Error('Edited file exceeds 32 MiB');
  let pos=0,value='';
  for (const change of changes.sort((a,b)=>a.from-b.from)) {
    if (change.from<pos) throw Error('Overlapping text replacements');
    value+=text.slice(pos,change.from)+change.value;
    pos=change.to;
  }
  return value+text.slice(pos);
}
// Myers shortest edit script. Bound the trace for wholesale rewrites.
function* diffRows(original:string[],updated:string[]) {
  let start=0, end=original.length, nextEnd=updated.length;
  while (start<end && start<nextEnd && original[start]===updated[start]) start++;
  while (end>start && nextEnd>start && original[end-1]===updated[nextEnd-1]) {end--;nextEnd--;}
  const n=end-start,m=nextEnd-start;
  if (!n && !m) return;
  // Pure insertions/deletions can be aligned linearly even for very large hunks.
  function* subsequence() {
    let a=start,b=start;
    while (a<end || b<nextEnd) {
      if (a<end && b<nextEnd && original[a]===updated[b]) {a++;b++;continue;}
      const before=a,after=b;
      if (m>n) while (b<nextEnd && (a===end || original[a]!==updated[b])) b++;
      else while (a<end && (b===nextEnd || original[a]!==updated[b])) a++;
      if (before===a && after===b) return;
      yield {before,after,removed:a-before,added:b-after};
    }
  }
  if (n!==m) {
    let i=start;
    if (n<m) {for(let j=start;j<nextEnd && i<end;j++) if(original[i]===updated[j]) i++;}
    else {for(let j=start;j<end && i<nextEnd;j++) if(updated[i]===original[j]) i++;}
    if (i===Math.min(end,nextEnd)) {yield* subsequence();return;}
  }
  const limit=Math.min(n+m,1024),mid=limit+1;
  const front=new Int32Array(2*limit+3),trace:Int32Array[]=[];
  function previous(v:Int32Array,k:number,d:number) {
    return k===-d || (k!==d && v[mid+k-1]<v[mid+k+1])?k+1:k-1;
  }
  for(let d=0;d<=limit && Math.abs(n-m)<=limit;d++) {
    trace.push(front.slice());
    for(let k=-d;k<=d;k+=2) {
      const prev=previous(front,k,d);
      let x=front[mid+prev]+(prev<k?1:0),y=x-k;
      while(x<n && y<m && original[start+x]===updated[start+y]) {x++;y++;}
      front[mid+k]=x;
      if(x<n || y<m) continue;
      const hunks:{before:number,after:number,removed:number,added:number}[]=[];
      for(let depth=d;depth>0;depth--) {
        const diag=x-y,prior=previous(trace[depth],diag,depth);
        x=trace[depth][mid+prior]; y=x-prior;
        const removed=prior<diag?1:0,added=1-removed;
        const last=hunks.at(-1);
        if(last && last.before===start+x+removed && last.after===start+y+added) {
          last.before-=removed;last.after-=added;last.added+=added;last.removed+=removed;
        } else hunks.push({before:start+x,after:start+y,added,removed});
      }
      yield* hunks.reverse();return;
    }
  }
  yield {before:start,after:start,removed:n,added:m,coarse:true};
}
function summarize(file:string,old:string[],updated:string[],preview:number,dryRun:boolean) {
  const rows:Row[]=[];
  let diff='--- a/'+rel(file)+'\n+++ b/'+rel(file)+'\n',added=0,removed=0;
  let clipped=false;
  const clean=(s:string)=>s.replace(/\r?\n$/,'');
  for (const h of diffRows(old,updated)) {
    if ('coarse' in h) clipped=true;
    added+=h.added; removed+=h.removed;
    if (!dryRun && !h.added && updated.length && rows.length<preview) {
      const n=Math.min(h.after+1,updated.length);
      if (rows.at(-1)?.[0]!==n) rows.push(locatedRow(n,clean(updated[n-1]),0,0,false));
    }
    if (dryRun && diff.length<budget) {
      diff+='@@ -'+(h.before+(h.removed?1:0))+','+h.removed+' +'+(h.after+(h.added?1:0))+','+h.added+' @@\n';
    }
    for (const sign of ['-','+']) {
      const plus=sign==='+';
      const count=plus?h.added:h.removed;
      if (!dryRun && !plus) continue;
      for (let k=0;k<count;k++) {
        if (dryRun?diff.length>=budget:rows.length>=preview) {clipped=true;break;}
        const line=(plus?updated:old)[(plus?h.after:h.before)+k];
        const value=clean(line);
        const other=clean((plus?old[h.before+k]:updated[h.after+k])??'');
        let at=0;
        if (value.length>4096 || other.length>4096) {
          while (at<value.length && value[at]===other[at]) at++;
          if (at && /[\uD800-\uDBFF]/.test(value[at-1])) at--;
        }
        if (dryRun) {
          let start=Math.max(0,at-100);
          if (start && /[\uDC00-\uDFFF]/.test(value[start])) start--;
          if (start || value.length>4096) clipped=true;
          diff+=sign+(start?'…':'')+value.slice(start,start+4096).toWellFormed()+(start+4096<value.length?'…':'')+'\n';
          if (!line.endsWith('\n')) diff+='\\ No newline at end of file\n';
        } else {
          const n=h.after+k+1;
          rows.push(value.length>4096?locatedRow(n,value,pointCount(value,at),0,false):[n,value]);
        }
      }
    }
  }
  if (dryRun && (!added && !removed)) diff+='No changes\n';
  return {rows,added,removed,diff,clipped};
}
async function prepare({path,edits,version}:Target,preview:number,dryRun:boolean) {
  const file = await resolve(path);
  const doc = await document(file);
  const eol = doc.text.match(/\r?\n/)?.[0] ?? '\n';
  const finalNewline = doc.text.endsWith('\n');
  const lines=(text:string)=>text?text.split(/(?<=\n)/):[];
  const original=lines(doc.text);
  if (version && version!==doc.version) throw Error('[VERSION_CONFLICT] '+path+' changed');
  function finish(joined:string) {
    const summary=summarize(file,original,lines(joined),preview,dryRun);
    return {file,doc,data:doc.encode(joined),...summary};
  }
  const edges=edits.filter((e):e is Edge=>e.op==='append'||e.op==='prepend');
  if (edges.length) {
    if (edges.length!==edits.length) throw Error('Use append/prepend separately');
    if (!version) requireVersion(file,doc.version);
    const side=(op:Edge['op'])=>edges.filter(e=>e.op===op).map(e=>e.content.replace(/\r?\n/g,eol)).join('');
    return finish(side('prepend')+doc.text+side('append'));
  }
  const replacements=edits.filter((edit):edit is Exact=>edit.op==='replace_text');
  if (replacements.length) {
    if (replacements.length!==edits.length) throw Error('Use replace_text separately from anchored edits in a file');
    if (!version) requireVersion(file,doc.version);
    return finish(exact(doc.text,replacements));
  }
  function index(key:string, changes?:ColumnChange[]) {
    const n = Number(key.split('#')[0]);
    const line = original[n-1];
    let visible;
    try {
      visible=requireAnchor(file,key,doc.version);
      if (line === undefined || anchor(n,line.replace(/\r?\n$/, '')) !== key) throw Error('Mismatch');
    } catch {
      const center = Math.min(n,original.length);
      const first = Math.max(0,center-3);
      const rows:Row[] = doc.text ? original.slice(first,center+2).map((s,i)=>[i+first+1,s.replace(/\r?\n$/,'')]) : [];
      throw Error('[VERSION_CONFLICT] '+key+' is stale or unknown. Review before retrying.\n'+
        render({file,version:doc.version,rows,note:rows.length?'':'[EMPTY] use write'}));
    }
    if (visible!==true) {
      if (!changes) throw Error('Segment anchor requires replace_columns');
      for (const {column,length} of changes) {
        if (!visible.some(([from,to])=>from<=column && column+length<=to))
          throw Error('Read the requested columns before editing '+key);
      }
    }
    return n-1;
  }
  const ops:{from:number,to:number,content:string,partial?:boolean}[]=[];
  const columns=new Map<string,ColumnChange[]>();
  for (const change of edits) {
    if (!('start' in change)) continue;
    if (change.op==='replace_range') {
      const from=index(change.start),to=index(change.end);
      const {startColumn:a,endColumn:b}=change;
      if (from>to || (from===to && a>b)) throw Error('Reversed edit range');
      const at=(line:string,column:number)=>{
        let pos=0;
        for(let i=0;i<column;i++) {
          if(pos>=line.length) throw Error('Column outside line');
          pos+=line.codePointAt(pos)!>65535?2:1;
        }
        return pos;
      };
      const first=original[from].replace(/\r?\n$/,''),last=original[to].replace(/\r?\n$/,'');
      const content=first.slice(0,at(first,a))+change.content.replace(/\r?\n/g,eol)+last.slice(at(last,b));
      ops.push({from,to:to+1,content,partial:true});
      continue;
    }
    if (change.op==='replace_columns') {
      const group=columns.get(change.start)??[];
      group.push(change);
      columns.set(change.start,group);
      continue;
    }
    const {op,start,end,content}=change;
    const at=index(start);
    if (op==='replace') {
      const to=end ? index(end)+1 : at+1;
      if (to<=at) throw Error('Reversed edit range');
      ops.push({from:at,to,content});
    } else {
      const from=op==='insert_before' ? at : at+1;
      ops.push({from,to:from,content});
    }
  }
  for (const [key,changes] of columns) {
    const from=index(key,changes);
    const line=original[from].replace(/\r?\n$/, '');
    ops.push({from,to:from+1,content:replaceColumns(line,changes),partial:true});
  }
  ops.sort((a,b)=>a.from-b.from || a.to-b.to);
  const output:string[] = [];
  let cursor=0;
  for (const {from,to,content,partial} of ops) {
    if (from<cursor) throw Error('Overlapping edit ranges in ' + rel(file));
    while (cursor<from) output.push(original[cursor++]);
    cursor = to;
    if (partial) {
      output.push(content+(original[to-1].match(/\r?\n$/)?.[0]??''));
      continue;
    }
    if (!content) continue;
    const lines = content.replace(/\r?\n$/, '').split(/\r?\n/);
    for (const line of lines) {
      output.push(line+eol);
    }
  }
  while (cursor<original.length) output.push(original[cursor++]);
  const joined = output.map((s,i)=> i===output.length-1 && !finalNewline ? s.replace(/\r?\n$/, '') : s.endsWith('\n') ? s : s+eol).join('');
  return finish(joined);
}

export async function edit({files,dryRun=false,preview=30,compact=false}:{files:Target[],dryRun?:boolean,preview?:number,compact?:boolean}) {
  const plans:Awaited<ReturnType<typeof prepare>>[] = [];
  let bytes = 0;
  for (const target of files) {
    checkCancelled();
    const plan = await prepare(target,compact?0:preview,dryRun);
    if (plans.some(p=>p.file===plan.file)) throw Error('Combine edits for the same file');
    if (plan.data.length > 32*1024*1024) throw Error('Edited file exceeds 32 MiB');
    bytes += plan.data.length;
    if (bytes>64*1024*1024) throw Error('Batch edit exceeds 64 MiB');
    plans.push(plan);
  }
  for (const p of plans) await verify(p.file,p.doc.version);
  const results:Data[]=[];
  let jsonLeft=jsonMode()?jsonBudget-jsonBytes(files.map(x=>x.path))-16384:Infinity;
  if (dryRun) {
    let out='[DRY_RUN] No files written\n';
    for (const p of plans) {
      let diff=p.diff.slice(0,Math.max(0,budget-out.length-60)).toWellFormed();
      if (Number.isFinite(jsonLeft)) {
        if(jsonBytes(diff)>jsonLeft) diff=diff.slice(0,Math.max(0,Math.floor(jsonLeft/6)-1)).toWellFormed();
        jsonLeft-=jsonBytes(diff);
      }
      const clipped=diff.length!==p.diff.length || p.clipped;
      results.push({path:rel(p.file),status:'preview',version:p.doc.version,added:p.added,removed:p.removed,diff,clipped});
      out+=diff;
      if (clipped && !out.endsWith('[TRUNCATED]\n')) out+='[TRUNCATED]\n';
    }
    return reply(out,{dryRun,results});
  }
  const done:string[] = [];
  let out = '';
  for (const {file,doc,data,rows,added,removed,clipped} of plans) {
    try {
      checkCancelled();
      if (added || removed) await commit(file,data,doc);
      done.push(rel(file));
      const version = await stamp(file);
      const records:Data[]=[];
      out += '+' + added + ' -' + removed + ' ';
      if (!compact && preview && out.length<budget-256 && jsonLeft>256)
        out+=render({file,version,rows,note:clipped?'[Preview limited to '+preview+' lines]':''},budget-out.length,records,jsonLeft);
      else out+=rel(file)+'\n';
      const record=records[0];
      if (record && Number.isFinite(jsonLeft)) jsonLeft-=jsonBytes(record.rows);
      const limited=!!preview && !compact && (clipped || !record || !!record.clipped);
      results.push({path:rel(file),status:added||removed?'written':'unchanged',added,removed,version,...record,clipped:limited});
    } catch (err) {
      throw new BatchError(err,done);
    }
  }
  return reply(out,{dryRun,results});
}
