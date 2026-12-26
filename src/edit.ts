import { lstat } from 'node:fs/promises';
import { document, commit, rel, textPath, validText, resolve, missing, stamp, verify, message } from './filesystem.ts';
import { anchor, requireAnchor, render, budget, type Row } from './hashline.ts';

type ColumnChange = {op:'replace_columns',start:string,column:number,length:number,content:string};
type Change = ColumnChange | {op:'replace'|'insert_before'|'insert_after',start:string,end?:string,content:string};
type Target = {path:string,edits:Change[]};

export async function write({files}:{files:{path:string,content:string}[]}) {
  // No directories are created until all paths and contents have been checked.
  const plans = await Promise.all(files.map(async ({path, content}) => {
    const file = await resolve(path);
    textPath(file);
    validText(content);
    const exists = await lstat(file).catch(e => { if (!missing(e)) throw e; });
    const prior = exists ? await document(file) : undefined;
    if (prior?.text) throw Error(rel(file) + ' is not empty. Use read and edit.');
    const data = prior ? prior.encode(content) : Buffer.from(content);
    if (data.length > 32*1024*1024) throw Error('File exceeds 32 MiB');
    return {file, data, prior};
  }));
  if (plans.reduce((n,p)=>n+p.data.length,0)>64*1024*1024) throw Error('Batch exceeds 64 MiB');
  const paths = plans.map(p=>rel(p.file));
  for (const [i,path] of paths.entries()) {
    if (paths.some((p,j)=>i!==j && (p===path || p.startsWith(path+'/'))))
      throw Error('Conflicting targets: ' + path);
  }
  const done:string[] = [];
  for (const p of plans) {
    try {
      await resolve(p.file, true);
      await commit(p.file, p.data, p.prior);
      done.push(rel(p.file));
    } catch(err) {
      throw Error(message(err)+'\nAlready written: '+(done.join(', ')||'none'));
    }
  }
  return done.map(path=>'Wrote '+path).join('\n');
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
async function prepare({path,edits}:Target) {
  const file = await resolve(path);
  const doc = await document(file);
  const eol = doc.text.match(/\r?\n/)?.[0] ?? '\n';
  const finalNewline = doc.text.endsWith('\n');
  const original = doc.text.split(/(?<=\n)/);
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
  const rows:Row[] = [];
  let cursor = 0, added = 0, removed = 0;
  for (const {from,to,content,partial} of ops) {
    if (from<cursor) throw Error('Overlapping edit ranges in ' + rel(file));
    while (cursor<from) output.push(original[cursor++]);
    removed += to-from;
    cursor = to;
    if (partial) {
      if (rows.length<30) rows.push([output.length+1,content]);
      output.push(content+(original[from].match(/\r?\n$/)?.[0]??''));
      added++;
      continue;
    }
    if (!content) continue;
    const lines = content.replace(/\r?\n$/, '').split(/\r?\n/);
    added += lines.length;
    for (const line of lines) {
      if (rows.length<30) rows.push([output.length+1,line]);
      output.push(line+eol);
    }
  }
  while (cursor<original.length) output.push(original[cursor++]);
  const joined = output.map((s,i)=> i===output.length-1 && !finalNewline ? s.replace(/\r?\n$/, '') : s.endsWith('\n') ? s : s+eol).join('');
  return {file,doc,data:doc.encode(joined),rows,added,removed};
}

export async function edit({files}:{files:Target[]}) {
  const plans:Awaited<ReturnType<typeof prepare>>[] = [];
  let bytes = 0;
  for (const target of files) {
    const plan = await prepare(target);
    if (plans.some(p=>p.file===plan.file)) throw Error('Combine edits for the same file');
    if (plan.data.length > 32*1024*1024) throw Error('Edited file exceeds 32 MiB');
    bytes += plan.data.length;
    if (bytes>64*1024*1024) throw Error('Batch edit exceeds 64 MiB');
    plans.push(plan);
  }
  for (const p of plans) await verify(p.file,p.doc.version);
  const done:string[] = [];
  let out = '';
  for (const {file,doc,data,rows,added,removed} of plans) {
    try {
      await commit(file,data,doc);
      done.push(rel(file));
      const version = await stamp(file);
      out += '+' + added + ' -' + removed + ' ';
      if (out.length<budget-256) out += render({file,version,rows,note:added>rows.length?'[Preview limited to 30 lines]':''},budget-out.length);
      else out += rel(file) + '\n';
    } catch (err) {
      throw Error(message(err) + '\nAlready written: ' + (done.join(', ') || 'none'));
    }
  }
  return out;
}
