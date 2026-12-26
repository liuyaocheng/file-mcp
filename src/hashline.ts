import { createHash } from 'node:crypto';
import { blocks, rel, resolve, stamp, verify, message } from './filesystem.ts';

export const budget = 48 * 1024;
export function anchor(n: number, text: string) {
  return n + '#' + createHash('sha256').update(text).digest('hex').slice(0, 4);
}
export type Row = [number, string];
export type View = {file:string, version:string, rows:Row[], note?:string, wide?:Set<number>};
// Keep only the last observed file identity and exposed anchors, never file contents.
const seen = new Map<string, {version:string, keys:Set<string>}>();
export function requireAnchor(file:string, key:string, version:string) {
  const obs = seen.get(file);
  if (!obs || obs.version !== version || !obs.keys.has(key))
    throw Error('VERSION_CONFLICT or unknown anchor ' + key + ': read ' + rel(file) + ' again.');
}
export function render(view: View, max = budget) {
  const {file, version, rows, note} = view;
  const old = seen.get(file);
  const keys = old?.version === version ? old.keys : new Set<string>();
  let clipped = false;
  let out = rel(file) + '\n';
  for (const [n, text] of rows) {
    const wide = view.wide?.has(n);
    const long = text.length > (wide ? budget - rel(file).length - 150 : 4096);
    const key = long ? '' : anchor(n, text);
    const line = long ? n + '|' + text.slice(0,4096) + (wide ? '… [exceeds output budget, not editable]' : '… [TRUNCATED, not editable]') : key + '|' + text;
    if (out.length + line.length > max - 100) {
      clipped = true;
      out += '[TRUNCATED] read from line ' + n + '\n';
      break;
    }
    out += line + '\n';
    if (!long) keys.add(key);
  }
  while (keys.size > 10000) keys.delete(keys.values().next().value!);
  seen.delete(file);
  seen.set(file, {version,keys});
  if (seen.size > 256) seen.delete(seen.keys().next().value!);
  return out + (!clipped && note ? note + '\n' : '');
}

type Range = {path:string,start?:number,end?:number};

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
        const text = raw.replace(/\r$/, '').slice(0,wide.has(n)?budget:4097);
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
  for (const r of files) {
    if (r.end!==undefined && ((r.start??1)<0 || r.end<(r.start??1))) throw Error('Invalid range: '+r.path);
    const list = grouped.get(r.path)??[];
    list.push(r);
    grouped.set(r.path,list);
  }
  const entries = [...grouped.entries()];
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
