import { createHash } from 'node:crypto';
import { blocks, rel, resolve, stamp, verify, message } from './filesystem.ts';

export const budget = 48 * 1024;
export function anchor(n: number, text: string) {
  return n + '#' + createHash('sha256').update(text).digest('hex').slice(0, 4);
}
export type Row = [number, string];
type Span = [number,number];
type Segment = {key:string,from:number,to:number,total:number};
export type View = {file:string, version:string, rows:Row[], note?:string, wide?:Set<number>, segment?:Segment};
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
export function render(view: View, max = budget) {
  const {file, version, rows, note, segment} = view;
  const old = seen.get(file);
  const keys:Anchors = old?.version === version ? old.keys : new Map();
  let clipped = false;
  let out = rel(file) + '\n';
  for (const [n, text] of rows) {
    const wide = view.wide?.has(n);
    const long = !segment && text.length > (wide ? budget - rel(file).length - 150 : 4096);
    const key = segment?.key ?? (long ? '' : anchor(n,text));
    const line = long ? n + '|' + text.slice(0,4096).replace(/[\uD800-\uDBFF]$/, '') + '… [TRUNCATED, not editable; read start=end='+n+' column=0]' : key + '|' + text;
    if (out.length + line.length + (segment?160:100) > max) {
      clipped = true;
      out += '[TRUNCATED] read from line ' + n + (segment?' column='+segment.from:'') + '\n';
      break;
    }
    out += line + '\n';
    if (segment) {
      rememberSegment(keys,segment);
      const {from,to,total}=segment;
      out+='[SEGMENT] column='+from+' length='+(to-from)+' total='+total+'\n';
      if (to<total) out+='[LIMIT] continue with column='+to+'\n';
    } else if (!long) keys.set(key,true);
  }
  while (keys.size > 10000) keys.delete(keys.keys().next().value!);
  seen.delete(file);
  seen.set(file, {version,keys});
  if (seen.size > 256) seen.delete(seen.keys().next().value!);
  return out + (!clipped && note ? note + '\n' : '');
}

type Range = {path:string,start?:number,end?:number,column?:number,length?:number};

function segmentView(file:string,version:string,n:number,line:string,column:number,length=4096):View {
  let total=0, start=line.length, end=line.length;
  for (let pos=0;pos<line.length;total++) {
    if (total===column) start=pos;
    if (total===column+length) end=pos;
    pos+=line.codePointAt(pos)!>0xffff ? 2 : 1;
  }
  if (column>total) throw Error('Column outside line '+n+' (length='+total+')');
  const segment={key:anchor(n,line),from:column,to:Math.min(total,column+length),total};
  return {file,version,rows:[[n,line.slice(start,end)]],segment};
}

async function readRanges(file:string, ranges:Range[]):Promise<View> {
  const version = await stamp(file);
  const tailSize = Math.max(0,...ranges.map(r=>-(r.start??1)));
  const tail:Row[] = [];
  const wide = new Set(ranges.flatMap(r=>r.start && r.start===r.end?[r.start]:[]));
  const spans = ranges.filter(r=>(r.start??1)>0)
    .map(r=>({start:r.start??1,end:r.end??Infinity})).sort((a,b)=>a.start-b.start);
  const rows:Row[] = [];
  let n=0, index=0, length=0, note='';
  scan: for await (const lines of blocks(file)) {
    for (const raw of lines) {
      n++;
      while (index<spans.length && spans[index].end<n) index++;
      const requested = index<spans.length && spans[index].start<=n;
      if (requested || tailSize) {
        const line=raw.replace(/\r$/, '');
        if (ranges[0].column!==undefined) {
          const view=segmentView(file,version,n,line,ranges[0].column,ranges[0].length);
          await verify(file,version);
          return view;
        }
        const text = line.slice(0,wide.has(n)?budget:4097);
        if (tailSize) tail[(n-1)%tailSize]=[n,text];
        if (requested) {
          if (rows.length>=2000 || length>=budget) {
            note='[TRUNCATED] read from line '+n;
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
  return {file,version,rows,note,wide};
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
  let out = '';
  for (let i=0;i<entries.length;i+=6) {
    const group=entries.slice(i,i+6);
    if (out.length>=budget-256) return out+'[TRUNCATED] continue with '+group[0][0];
    const results=await Promise.allSettled(group.map(async ([path,ranges])=>readRanges(await resolve(path),ranges)));
    for (const [idx,r] of results.entries()) {
      const path=group[idx][0];
      if (out.length>=budget-256) return out+'[TRUNCATED] continue with '+path;
      out+=r.status==='fulfilled'?render(r.value,budget-out.length):path+' '+message(r.reason)+'\n';
    }
  }
  return out;
}
