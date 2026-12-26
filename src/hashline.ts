import { createHash } from 'node:crypto';
import { blocks, chunks, rel, resolve, stamp, verify,nearest } from './filesystem.ts';
import {checkCancelled,jsonBudget,jsonBytes,jsonMode} from './request.ts';
import { open, constants } from 'node:fs/promises';
import { describe, problem, reply, type Data } from './result.ts';

export const budget = 48 * 1024;
export function anchor(n: number, text: string) {
  return n + '#' + createHash('sha256').update(text).digest('hex').slice(0, 4);
}
export type Row = [number,string,{segment?:Segment,match?:{column:number,length:number}}?];
type Span = [number,number];
type Segment = {key:string,from:number,to:number,total:number};
export type View = {file:string, version:string, rows:Row[], note?:string, wide?:Set<number>,tailEnd?:number};
// A fully displayed line grants a whole-line anchor. A segment grants only its visible columns.
type Anchors = Map<string,true|Span[]>;
const seen = new Map<string, {version:string, keys:Anchors}>();
function rememberSegment(keys:Anchors,{key,from,to}:Segment) {
  const prior=keys.get(key);
  if (prior===true) return;
  const spans:Span[]=[];
  for (const [a,b] of prior??[]) {
    if (b<from || a>to) spans.push([a,b]);
    else { from=Math.min(a,from); to=Math.max(b,to); }
  }
  spans.push([from,to]);
  keys.set(key,spans);
}
export function requireAnchor(file:string, key:string, version:string) {
  const obs = seen.get(file);
  const visible=obs?.keys.get(key);
  if (!visible || obs?.version !== version)
    throw Error('VERSION_CONFLICT or unknown anchor ' + key + ': read ' + rel(file) + ' again.');
  return visible;
}
export function requireVersion(file:string,version:string) {
  if (seen.get(file)?.version!==version) throw Error('[VERSION_CONFLICT] Read '+rel(file)+' before replacing text');
}
export function render(view: View, max = budget, records?:Data[], jsonLeft=Infinity) {
  let nextLine:number|undefined,nextColumn:number|undefined;
  const {file, version, rows, note} = view;
  const displayed:Data[]=[];
  const old = seen.get(file);
  const keys:Anchors = old?.version === version ? old.keys : new Map();
  let clipped = false;
  let out = rel(file) + '\n';
  for (const [n, text, meta] of rows) {
    const {segment,match}=meta??{};
    const wide = view.wide?.has(n);
    const long = !segment && (text.length > (wide ? budget - rel(file).length - 150 : 4096)
      || (wide && jsonMode() && jsonBytes(text)>jsonBudget-4096));
    const key = segment?.key ?? (long ? '' : anchor(n,text));
    const line = long ? n + '|' + text.slice(0,4096).replace(/[\uD800-\uDBFF]$/, '') + '… [TRUNCATED, not editable; read start=end='+n+' column=0]' : key + '|' + text;
    const record={line:n,text:long?text.slice(0,4096).toWellFormed():text,anchor:key||undefined,truncated:long,...(long?{nextColumn:0}:{}),...meta};
    if(Number.isFinite(jsonLeft)) jsonLeft-=jsonBytes(record)+1;
    if (out.length + line.length + (segment?220:match?150:100) > max || jsonLeft<0) {
      clipped = true;nextLine=n;nextColumn=segment?.from;
      out += '[TRUNCATED] read from line ' + n + (segment?' column='+segment.from:'') + '\n';
      break;
    }
    out += line + '\n';
    if (records) displayed.push(record);
    if (match) out+='[MATCH] column='+match.column+' length='+match.length+'\n';
    if (segment) {
      rememberSegment(keys,segment);
      const {from,to,total}=segment;
      out+='[SEGMENT] column='+from+' length='+(to-from)+' total='+total+'\n';
      if (to<total && !match) {nextColumn=to;out+='[LIMIT] continue with column='+to+'\n';}
    } else if (!long) keys.set(key,true);
  }
  while (keys.size > 10000) keys.delete(keys.keys().next().value!);
  seen.delete(file);
  seen.set(file, {version,keys});
  if (seen.size > 256) seen.delete(seen.keys().next().value!);
  if (!clipped && note?.startsWith('[TRUNCATED] read from line ')) nextLine=Number(note.split(' ').at(-1));
  records?.push({path:rel(file),version,rows:displayed,note,clipped:clipped || !!nextLine,nextLine,nextColumn});
  return out + (!clipped && note ? note + '\n' : '');
}

type Range = {path:string,start?:number,end?:number,column?:number,length?:number};

// Cache only byte positions and the hash for the observed version, never text.
type Index={version:string,key:string,total:number,encoding:string,offsets:number[],end:number};
const indexes=new Map<string,Index>();
const stride=4096;
const pendingIndexes=new Map<string,Promise<Index|number>>();
async function indexLine(file:string,n:number,version:string):Promise<Index|number> {
  const id=file+'\0'+n;
  const cached=indexes.get(id);
  if (cached?.version===version) return cached;
  const seek=nearest(file,version,n);
  let encoding=seek?.encoding??'utf-8',offset=seek?.offset??0,number=seek?.line??1,part='',total=0;
  const bytes=(text:string)=>encoding==='utf-8'?Buffer.byteLength(text):text.length*2;
  const offsets:number[]=[];
  const hash=createHash('sha256');
  const finish=()=>{
    const key=n+'#'+hash.digest('hex').slice(0,4);
    const info={version,key,total,encoding,offsets,end:offset};
    if (indexes.size>=32) indexes.delete(indexes.keys().next().value!);
    indexes.set(id,info);
    return info;
  };
  for await (const chunk of chunks(file,undefined,(enc,bom)=>{encoding=enc;offset=bom;},seek)) {
    if (!chunk) continue;
    let at=0;
    while (number<n) {
      const i=chunk.indexOf('\n',at);
      if (i<0) break;
      at=i+1;
      number++;
    }
    if (number<n) {offset+=bytes(chunk);part=chunk.endsWith('\n')?'':'x';continue;}
    if (at) {offset+=bytes(chunk.slice(0,at));part='';}
    const eol=chunk.indexOf('\n',at);
    let text=part+chunk.slice(at,eol<0?undefined:eol);
    part='';
    if (text.endsWith('\r')) {text=text.slice(0,-1);part='\r';}
    hash.update(text);
    let begin=0;
    for (let i=0;i<text.length;total++) {
      if (total%stride===0) {
        offset+=bytes(text.slice(begin,i));
        offsets.push(offset);
        begin=i;
      }
      i+=text.codePointAt(i)!>0xffff?2:1;
    }
    offset+=bytes(text.slice(begin));
    if (eol>=0) return finish();
  }
  if (number===n && (total || part)) return finish();
  return number-1+(part?1:0);
}
async function readSegment(file:string,version:string,n:number,column:number,length=4096):Promise<View> {
  const id=file+'\0'+version+'\0'+n;
  let pending=pendingIndexes.get(id);
  if (!pending) {
    pending=indexLine(file,n,version).finally(()=>pendingIndexes.delete(id));
    pendingIndexes.set(id,pending);
  }
  const info=await pending;
  if (typeof info==='number') return {file,version,rows:[],note:info?'[EOF] '+info+' lines':'[EMPTY] use write'};
  const {total,key,encoding,offsets,end}=info;
  if (column>total) throw Error('Column outside line '+n+' (length='+total+')');
  const from=Math.floor(column/stride),to=Math.min(column+length,total);
  const offset=offsets[from]??end;
  const stop=offsets[Math.ceil(to/stride)]??end;
  const buf=Buffer.alloc(stop-offset);
  const handle=await open(file,constants.O_RDONLY | (constants.O_NOFOLLOW??0));
  try {
    for (let i=0;i<buf.length;) {
      const {bytesRead}=await handle.read(buf,i,buf.length-i,offset+i);
      if (!bytesRead) throw Error('[VERSION_CONFLICT] File changed during read');
      i+=bytesRead;
    }
  } finally { await handle.close(); }
  await verify(file,version);
  const decoded=new TextDecoder(encoding,{fatal:true,ignoreBOM:true}).decode(buf);
  const value=Array.from(decoded).slice(column%stride,column%stride+length).join('');
  return {file,version,rows:[[n,value,{segment:{key,from:column,to,total}}]]};
}
export function pointCount(line:string,end=line.length) {
  let count=0;
  for (let i=0;i<end;count++) i+=line.codePointAt(i)!>0xffff?2:1;
  return count;
}
export function locatedRow(n:number,line:string,column:number,length:number,show=true):Row {
  const match=show?{column,length}:undefined;
  if (line.length<=4096) return [n,line,{match}];
  const from=Math.max(0,column-96);
  const size=Math.min(8192,Math.max(256,length+192));
  let total=0,start=line.length,end=line.length;
  for (let i=0;i<line.length;total++) {
    if (total===from) start=i;
    if (total===from+size) end=i;
    i+=line.codePointAt(i)!>0xffff?2:1;
  }
  return [n,line.slice(start,end),{match,segment:{key:anchor(n,line),from,to:Math.min(total,from+size),total}}];
}

async function readRanges(file:string, ranges:Range[]):Promise<View> {
  const version = await stamp(file);
  const first=ranges[0];
  if (first.column!==undefined) return readSegment(file,version,first.start!,first.column,first.length);
  const tailSize = Math.max(0,...ranges.map(r=>-(r.start??1)));
  const tail:Row[] = [];
  const wide = new Set(ranges.flatMap(r=>r.start && r.start===r.end?[r.start]:[]));
  const spans = ranges.filter(r=>(r.start??1)>0)
    .map(r=>({start:r.start??1,end:r.end??Infinity})).sort((a,b)=>a.start-b.start);
  const rows:Row[] = [];
  const seek=tailSize?undefined:nearest(file,version,spans[0].start);
  let n=(seek?.line??1)-1,index=0,length=0,note='';
  scan: for await (const lines of blocks(file,undefined,version,seek)) {
    for (const raw of lines) {
      n++;
      while (index<spans.length && spans[index].end<n) index++;
      const requested = index<spans.length && spans[index].start<=n;
      if (requested || tailSize) {
        const line=raw.replace(/\r$/, '');
        const text = line.slice(0,wide.has(n)?budget:4097);
        if (tailSize) tail[(n-1)%tailSize]=[n,text];
        if (requested && !note) {
          if (rows.length>=2000 || length>=budget) {
            note='[TRUNCATED] read from line '+n;
            if (tailSize) continue;
            break scan;
          }
          rows.push([n,text]);
          length+=text.length+9;
        }
      }
      if (!tailSize && index===spans.length-1 && n>=spans[index].end) break scan;
    }
  }
  await verify(file,version);
  const tailEnd=tailSize?n:undefined;
  if (tailSize && !note) {
    const selected = new Set(rows.map(([n])=>n));
    for (const row of tail) if (!selected.has(row[0])) rows.push(row);
    rows.sort((a,b)=>a[0]-b[0]);
    if (rows.length>2000) {
      note='[TRUNCATED] read from line '+rows[2000][0];
      rows.length=2000;
    }
  }
  if (!rows.length) note=n?'[EOF] '+n+' lines':'[EMPTY] use write';
  return {file,version,rows,note,wide,tailEnd};
}
export async function read({files}:{files:Range[]}) {
  const grouped = new Map<string,Range[]>();
  const entries:[string,Range[]][]=[];
  for (const r of files) {
    if (r.column!==undefined || r.length!==undefined) {
      if (r.column===undefined || !r.start || r.start<1 || r.start!==r.end)
        throw Error('Segments require start=end and column: '+r.path);
      entries.push([r.path,[r]]);
      continue;
    }
    if (r.end!==undefined && ((r.start??1)<0 || r.end<(r.start??1))) throw Error('Invalid range: '+r.path);
    let list=grouped.get(r.path);
    if (!list) {
      list=[];
      grouped.set(r.path,list);
      entries.push([r.path,list]);
    }
    list.push(r);
  }
  const results:Data[]=[];
  let out = '',jsonLeft=jsonMode()?jsonBudget-jsonBytes(files)-2048:Infinity;
  function resume(i:number,nextLine?:number,tailEnd?:number) {
    const [path,current]=entries[i];
    const pending:Range[]=[];
    for (const r of current) {
      if(!nextLine || r.column!==undefined) pending.push(r);
      else if((r.start??1)<0) {
        // Keep an unresolved tail until EOF is known. Do not fill gaps between ranges.
        if(tailEnd===undefined) pending.push(r);
        else pending.push({path,start:Math.max(nextLine,tailEnd+r.start!+1),end:tailEnd});
      }
      else if((r.end??Infinity)>=nextLine) pending.push({...r,start:Math.max(r.start??1,nextLine)});
    }
    const remaining=pending.concat(entries.slice(i+1).flatMap(([,ranges])=>ranges));
    const nextColumn=remaining[0]?.column;
    if (!nextLine) out+='[TRUNCATED] continue with '+path;
    return reply(out,{results,continueWith:path,nextLine:nextLine??remaining[0]?.start,nextColumn,remaining});
  }
  for (let i=0;i<entries.length;i+=6) {
    checkCancelled();
    const group=entries.slice(i,i+6);
    const settled=await Promise.allSettled(group.map(async ([path,ranges])=>readRanges(await resolve(path),ranges)));
    checkCancelled();
    for (const [idx,r] of settled.entries()) {
      const path=group[idx][0];
      if (out.length>=budget-256 || jsonLeft<jsonBytes(path)+512) return resume(i+idx);
      if (r.status==='fulfilled') {
        out+=render(r.value,budget-out.length,results,jsonLeft-jsonBytes(path)-512);
        const record=results.at(-1)!;
        record.ok=true;
        if(record.nextLine) return resume(i+idx,record.nextLine as number,r.value.tailEnd);
      } else {
        results.push({path,ok:false,error:problem(r.reason)});
        out+=path+' '+describe(r.reason)+'\n';
      }
      if (Number.isFinite(jsonLeft)) jsonLeft-=jsonBytes(results.at(-1))+1;
    }
  }
  return reply(out,{results});
}
