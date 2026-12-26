import { Worker, parentPort, workerData } from 'node:worker_threads';
import { blocks, stamp, verify, message, rel, root } from './filesystem.ts';
import { budget, render, type Row, type View } from './hashline.ts';
import { walk, glob } from './paths.ts';

type Query = {filesOnly?:boolean,offset?:number,queries:string[],path?:string,include?:string[],exclude?:string[],regex?:boolean,ignoreCase?:boolean,context?:number,limit?:number};
type Match = (line:string)=>boolean;
function matcher(q:Query): Match {
  if (q.regex) {
    const patterns = q.queries.map(s=>new RegExp(s,q.ignoreCase?'iu':'u'));
    return s=>patterns.some(p=>p.test(s));
  }
  const needles = q.ignoreCase?q.queries.map(s=>s.toLowerCase()):q.queries;
  return text=>{
    const s = q.ignoreCase?text.toLowerCase():text;
    return needles.some(k=>s.includes(k));
  };
}
async function scan(file:string, test:Match, q:Query, skip:number, limit:number, needles?:Buffer[]) {
  const version=await stamp(file);
  const rows:Row[]=[], prev:Row[]=[], matches:number[]=[];
  const context=q.context??0;
  let n=0, last=0, length=0, truncated=false;
  function add(row:Row) { rows.push(row); length+=row[1].length+24; }
  scan: for await (const lines of blocks(file,needles)) {
    for (const raw of lines) {
      const line=raw.endsWith('\r')?raw.slice(0,-1):raw;
      n++;
      if (test(line)) {
        if (skip>0) {
          skip--;
          if (q.filesOnly) break scan;
          prev.length=0;
          continue;
        }
        // A full page still needs one more match to confirm a continuation.
        if (matches.length>=limit || length>=budget) {truncated=true;break scan;}
        matches.push(n);
        if (q.filesOnly) break scan;
        for (const row of prev) add(row);
        prev.length=0;
        last=n;
        add([n,line.slice(0,4097)]);
      } else if (context && length<budget) {
        if (last && n<=last+context) add([n,line.slice(0,4097)]);
        else if (matches.length<limit) {
          prev.push([n,line.slice(0,4097)]);
          if (prev.length>context) prev.shift();
        }
      }
    }
  }
  await verify(file,version);
  return {file,version,rows,matches,skip,truncated};
}
async function run(q:Query) {
  const test=matcher(q), matchPath=glob(q.include);
  const needles=!q.regex && !q.ignoreCase ? q.queries.map(word=>Buffer.from(word)) : undefined;
  const views:View[]=[], errors:string[]=[];
  const limit=q.limit??100;
  let hits=0, remaining=budget-512, skipped=0, skip=q.offset??0, truncated=false;
  const group:string[]=[];
  async function flush() {
    const files=group.splice(0);
    const results=await Promise.allSettled(files.map(file=>scan(file,test,q,skip,limit-hits,needles)));
    for (const [idx,r] of results.entries()) {
      if (r.status==='rejected') {
        const reason=message(r.reason);
        if (reason.startsWith('[BINARY_FILE]')) continue;
        if (errors.length<3) errors.push(rel(files[idx])+': '+reason);
        skipped++;
        continue;
      }
      const {file,version,matches,rows}=r.value;
      skip=r.value.skip;
      // With zero slots left, scan reports the first match without storing it.
      if (!matches.length && !r.value.truncated) continue;
      if (hits>=limit) {truncated=true;return;}
      remaining-=rel(file).length+1;
      if (remaining<0) {truncated=true;return;}
      if (q.filesOnly) {
        views.push({file,version,rows:[]});
        hits++;
      } else {
        // Reserve space for each visible match before its optional context. Never
        // advance the next offset past a match that was cut by the response budget.
        const shown:Row[]=[];
        const matchSet=new Set(matches);
        const context:Row[]=[];
        for (const row of rows) {
          if (!matchSet.has(row[0])) { context.push(row); continue; }
          if (hits>=limit || remaining<row[1].length+64) {truncated=true;break;}
          remaining-=row[1].length+64;
          shown.push(row);
          hits++;
        }
        if (shown.length) {
          const last=shown.at(-1)![0]+(q.context??0);
          for (const row of context) {
            if (row[0]>last || remaining<row[1].length+64) break;
            remaining-=row[1].length+64;
            shown.push(row);
          }
          if (context.length) shown.sort((a,b)=>a[0]-b[0]);
          views.push({file,version,rows:shown});
        }
      }
      if (truncated || r.value.truncated) {truncated=true;return;}
    }
  }
  const exclude=q.exclude ? glob(q.exclude) : undefined;
  for await (const {dir,file} of walk(q.path,undefined,exclude)) {
    if (!dir && matchPath(rel(file))) group.push(file);
    // Only the first file can consume the leading offset. Resume parallelism afterwards.
    if (group.length===(skip?1:8)) await flush();
    if (truncated) break;
  }
  if (group.length) await flush();
  return {views,hits,skipped,errors,truncated};
}

// User-supplied regular expressions must never block the MCP event loop.
if (parentPort && workerData?.regexSearch) {
  run(workerData.regexSearch).then(result=>parentPort!.postMessage(result),err=>parentPort!.postMessage({error:message(err)}));
}
function isolated(q:Query) {
  return new Promise<Awaited<ReturnType<typeof run>>>((ok,fail)=>{
    const worker = new Worker(new URL(import.meta.url),{argv:[root],workerData:{regexSearch:q}});
    const timer = setTimeout(()=>{void worker.terminate();fail(Error('REGEX_TIMEOUT: narrow the path or simplify the pattern'));},10000);
    worker.once('message',data=>data.error?fail(Error(data.error)):ok(data));
    worker.once('error',fail);
    worker.once('exit',()=>{clearTimeout(timer);fail(Error('Search worker exited'));});
  });
}
export async function search(q:Query) {
  const result = await (q.regex?isolated(q):run(q));
  let out='';
  for (const view of result.views) out+=q.filesOnly?rel(view.file)+'\n':render(view,budget-out.length);
  out+=q.filesOnly ? result.hits+' matching files' : result.hits+' matching lines in '+result.views.length+' files';
  if (result.truncated) out+='\n[LIMIT] continue with offset='+((q.offset??0)+result.hits);
  if (result.skipped) out+='\nSkipped '+result.skipped+' unreadable files:\n'+result.errors.join('\n');
  return out;
}
