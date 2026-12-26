import { Worker, parentPort, workerData } from 'node:worker_threads';
import { blocks, chunks, stamp, verify, message, resolve, rel, root, nearest, type Checkpoint } from './filesystem.ts';
import {signal,checkCancelled,jsonBudget,jsonBytes,jsonMode} from './request.ts';
import { budget, render, locatedRow, pointCount, type Row, type View } from './hashline.ts';
import { pagination, reply, type Page, type Data } from './result.ts';
import { walk, glob } from './paths.ts';

type Query = Page & {filesOnly?:boolean,queries:string[],path?:string,include?:string[],exclude?:string[],
  beforeContext?:number,afterContext?:number,startLine?:number,endLine?:number,occurrences?:boolean,
  regex?:boolean,ignoreCase?:boolean,context?:number,wholeWord?:boolean,column?:boolean,
  countOnly?:boolean,matchAll?:boolean,maxPerFile?:number,multiline?:boolean,compact?:boolean};
type Hit={index:number,length:number,extra?:number};
type Resume={file:string,skip:number,version:string,line?:number,seek?:Checkpoint};
type SearchView=View & {matchLines?:number[],occurrences?:number};
function patterns(q:Query) {
  const flags='u'+(q.ignoreCase?'i':'')+(q.multiline?'gms':'');
  return q.queries.map(s=>{
    const pattern=q.regex?s:s.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&');
    const word='[\\p{L}\\p{M}\\p{N}_$]';
    return new RegExp(q.wholeWord?'(?<!'+word+')(?:'+pattern+')(?!'+word+')':pattern,flags);
  });
}
function matcher(q:Query,tests:RegExp[]) {
  const literal=!q.regex&&!q.ignoreCase&&!q.wholeWord;
  return (line:string)=>{
    let best:Hit|undefined;
    for (let i=0;i<tests.length;i++) {
      const m=literal?undefined:tests[i].exec(line);
      const index=literal?line.indexOf(q.queries[i]):m?.index??-1;
      if (index<0) {if(q.matchAll) return; continue;}
      if (!best || index<best.index) best={index,length:m?.[0].length??q.queries[i].length};
    }
    return best;
  };
}
// One result per starting line, with continuation lines as context. No cross-file matches.
async function multiline(file:string,q:Query,tests:RegExp[]) {
  let text='';
  for await (const chunk of chunks(file)) {
    text+=chunk;
    if (text.length>8*1024*1024) throw Error('Multiline input exceeds 8 Mi UTF-16 units');
  }
  text=text.replace(/\r\n/g,'\n');
  let from=0;
  for(let n=1;n<(q.startLine??1);n++) {
    const br=text.indexOf('\n',from);
    if(br<0) return [];
    from=br+1;
  }
  text=text.slice(from);
  if (q.endLine!==undefined) {
    let at=-1;
    for(let i=q.startLine??1;i<=q.endLine;i++) {at=text.indexOf('\n',at+1);if(at<0) break;}
    if(at>=0) text=text.slice(0,at);
  }
  // Keep only the next match of each pattern, even for millions of short lines.
  const streams=tests.map(re=>{
    const iterator=text.matchAll(re);
    return {iterator,next:iterator.next().value};
  });
  function* lines() {
    for (let start=0;start<text.length;) {
      const eol=text.indexOf('\n',start);
      const end=eol<0?text.length:eol;
      const line=text.slice(start,end);
      let best:Hit|undefined, count=0;
      for (const stream of streams) {
        while (stream.next && stream.next.index<start) stream.next=stream.iterator.next().value;
        const match=stream.next;
        if (!match || match.index>end) continue;
        count++;
        if (best && best.index<=match.index-start) continue;
        let extra=0;
        for (let at=match[0].indexOf('\n');at>=0 && extra<20;at=match[0].indexOf('\n',at+1)) extra++;
        best={index:match.index-start,length:Math.min(match[0].length,end-match.index),extra};
      }
      yield {line,hit:q.matchAll && count!==tests.length?undefined:best};
      start=end+1;
    }
  }
  return lines();
}
async function scan(file:string,test:ReturnType<typeof matcher>,tests:RegExp[],q:Query,skip:number,limit:number,needles?:Buffer[],resume?:Resume) {
  const version=await stamp(file);
  if(resume && resume.version!==version) throw Error('[VERSION_CONFLICT] Search input changed');
  const rows:Row[]=[], prev:Row[]=[], matches:number[]=[];
  const before=q.beforeContext??q.context??0,after=q.afterContext??q.context??0;
  const first=q.startLine??1, restart=resume?.line??first;
  const seek=q.multiline?undefined:resume?.seek??nearest(file,version,Math.max(first,restart-before));
  let n=(q.multiline?first:seek?.line??1)-1,last=0,length=0,omitted=0,found=resume?.line?resume.skip:0,count=0,total=0;
  const occurrences=q.occurrences?new RegExp(tests[0].source,tests[0].flags+'g'):undefined;
  function rememberContext(line:string) {
    if(!before || q.filesOnly || q.countOnly) return;
    prev.push([n,line.slice(0,4097)]);
    if(prev.length>before) prev.shift();
  }
  function add(row:Row) {rows.push(row);length+=row[1].length+24;}
  const multi=q.multiline?await multiline(file,q,tests):undefined;
  scan: for await (const lines of multi?[multi]:blocks(file,needles,version,seek)) {
    for (const raw of lines) {
      n++;
      if (q.endLine && n>q.endLine) break scan;
      if (n<first || n<restart-before) continue;
      const line=typeof raw==='string'?(raw.endsWith('\r')?raw.slice(0,-1):raw):raw.line;
      const capped=!!omitted || found===q.maxPerFile;
      if(capped && n>last) break scan;
      const hit=capped?undefined:typeof raw==='string'?test(line):raw.hit;
      if (hit && n<restart) {rememberContext(line);continue;}
      if (hit) {
        found++;
        if (skip>0) {
          skip--;
          if (q.filesOnly) break scan;
          rememberContext(line);
          continue;
        }
        if (occurrences) {
          if(!q.countOnly && !limit) {omitted=n;break scan;}
          for(const _ of line.matchAll(occurrences)) total++;
          if(!matches.length) matches.push(n);
          continue;
        }
        if (q.countOnly) {count++;if(q.filesOnly) break scan;continue;}
        if (matches.length>=limit || length>=budget) {
          omitted=n;
          if(n>last) break scan;
          add([n,line.slice(0,4097)]);
          continue;
        }
        matches.push(n);
        if (q.filesOnly) break scan;
        for (const row of prev) add(row);
        prev.length=0;
        last=Math.max(last,n+Math.max(after,hit.extra??0));
        if (q.column || line.length>4096) {
          const column=pointCount(line,hit.index);
          const size=pointCount(line.slice(hit.index,hit.index+hit.length));
          add(locatedRow(n,line,column,size));
        } else add([n,line]);
      } else if (!q.countOnly && !q.filesOnly && length<budget) {
        if (n<=last) add([n,line.slice(0,4097)]);
        else if (matches.length<limit) rememberContext(line);
      }
    }
  }
  await verify(file,version);
  return {file,version,rows,matches,skip,truncated:!!omitted,omitted,count:occurrences?total:count,total};
}
async function run(q:Query,resume?:Resume,json=false) {
  const tests=patterns(q),test=matcher(q,tests),matchPath=glob(q.include);
  if (resume) await verify(await resolve(resume.file),resume.version);
  const needles=!q.regex && !q.ignoreCase ? q.queries.map(word=>Buffer.from(word)) : undefined;
  const views:SearchView[]=[],errors:string[]=[];
  let bytes=json?jsonBudget-8192:Infinity,occurrences=0;
  const limit=q.limit??100;
  let hits=0, remaining=budget-512, skipped=0, skip=resume?.line?0:resume?.skip??q.offset??0, truncated=false,filesFound=0;
  let next:Resume|undefined;
  const group:string[]=[];
  async function flush() {
    const files=group.splice(0);
    const slots=q.countOnly?Infinity:limit-hits;
    const results=await Promise.allSettled(files.map(file=>scan(file,test,tests,q,skip,slots,needles,resume?.file===file?resume:undefined)));
    checkCancelled();
    for (const [idx,r] of results.entries()) {
      if (r.status==='rejected') {
        const reason=message(r.reason);
        if (reason.startsWith('[BINARY_FILE]')) continue;
        if (errors.length<3) errors.push((rel(files[idx])+': '+reason).slice(0,640).toWellFormed());
        skipped++;
        continue;
      }
      const {file,version,matches,rows,omitted}=r.value;
      if (q.countOnly) {
        hits+=r.value.count;
        occurrences+=r.value.total;
        if (r.value.count) filesFound++;
        continue;
      }
      const prior=resume?.line && resume.file===file?resume.skip:skip-r.value.skip,before=hits;
      skip=r.value.skip;
      function stop() {
        const consumed=prior+hits-before;
        const line=q.filesOnly || q.multiline?undefined:matches[hits-before] || omitted;
        const seek=line?nearest(file,version,Math.max(1,line-(q.beforeContext??q.context??0))):undefined;
        next={file,version,skip:consumed,line,seek};
        truncated=true;
      }
      // With zero slots left, scan reports the first match without storing it.
      if (!matches.length && !r.value.truncated) continue;
      if (hits>=limit) return stop();
      remaining-=rel(file).length+(q.occurrences?32:1);
      if (json) bytes-=jsonBytes(rel(file))+320;
      if (remaining<0 || bytes<0) return stop();
      if (q.filesOnly) {
        occurrences+=r.value.total;
        views.push({file,version,rows:[],occurrences:q.occurrences?r.value.total:undefined});
        hits++;
      } else {
        // Reserve space for each visible match before its optional context. Never
        // advance the next offset past a match that was cut by the response budget.
        const shown:Row[]=[];
        const matchSet=new Set(matches);
        const context:Row[]=[];
        for (const row of rows) {
          if (!matchSet.has(row[0])) { context.push(row); continue; }
          const cost=row[1].length+(row[2]?300:128);
          if(json) bytes-=jsonBytes(row)+160;
          if (hits>=limit || remaining<cost || bytes<0) {truncated=true;break;}
          remaining-=cost;
          shown.push(row);
          hits++;
        }
        if (shown.length) {
          const last=shown.at(-1)![0]+(q.multiline?20:q.afterContext??q.context??0);
          const matchLines=shown.map(row=>row[0]);
          for (const row of context) {
            if (json) bytes-=jsonBytes(row)+160;
            if (row[0]>last || remaining<row[1].length+180 || bytes<0) break;
            remaining-=row[1].length+180;
            shown.push(row);
          }
          if (context.length) shown.sort((a,b)=>a[0]-b[0]);
          views.push({file,version,rows:shown,matchLines});
        }
      }
      if (truncated || r.value.truncated) return stop();
    }
  }
  const exclude=q.exclude ? glob(q.exclude) : undefined;
  for await (const {dir,file} of walk(q.path,undefined,exclude,resume?.file)) {
    if (!dir && matchPath(rel(file))) group.push(file);
    // Only the first file can consume the leading offset. Resume parallelism afterwards.
    if (group.length===(skip || q.multiline?1:8)) await flush();
    if (truncated) break;
  }
  if (group.length) await flush();
  return {views,hits,skipped,errors,next,occurrences,filesFound:q.countOnly?filesFound:views.length};
}

// User-supplied regular expressions must never block the MCP event loop.
if (parentPort && workerData?.regexSearch) {
  run(workerData.regexSearch,workerData.resume,workerData.json).then(result=>parentPort!.postMessage(result),err=>parentPort!.postMessage({error:message(err)}));
}
function isolated(q:Query,resume?:Resume) {
  return new Promise<Awaited<ReturnType<typeof run>>>((ok,fail)=>{
    const worker = new Worker(new URL(import.meta.url),{argv:[root],workerData:{regexSearch:q,resume,json:jsonMode()}});
    const abort=()=>{void worker.terminate();fail(Error('[CANCELLED] Search cancelled'));};
    const request=signal();
    request?.addEventListener('abort',abort,{once:true});
    worker.once('exit',()=>request?.removeEventListener('abort',abort));
    const timer = setTimeout(()=>{void worker.terminate();fail(Error('REGEX_TIMEOUT: narrow the path or simplify the pattern'));},10000);
    worker.once('message',data=>data.error?fail(Error(data.error)):ok(data));
    worker.once('error',fail);
    worker.once('exit',()=>{clearTimeout(timer);fail(Error('Search worker exited'));});
  });
}
export async function search(q:Query) {
  if ((q.startLine??1)>(q.endLine??Infinity)) throw Error('startLine exceeds endLine');
  if(q.occurrences) {
    if(q.multiline || q.queries.length!==1 || /[\r\n]/.test(q.queries[0])) throw Error('occurrences requires one single-line query');
    q={...q,filesOnly:true};
  }
  if (q.countOnly && (q.cursor || q.useCursor || q.offset!==undefined || q.limit)) throw Error('countOnly returns a total. Omit pagination.');
  const page=pagination<Resume>('search',q);
  const result=await (q.regex || q.multiline?isolated(q,page.state):run(q,page.state,jsonMode()));
  let out='';
  const results:Data[]=[];
  for (const view of result.views) {
    if (q.filesOnly) {
      out+=rel(view.file)+(q.occurrences?' '+view.occurrences:'')+'\n';
      results.push({path:rel(view.file),occurrences:view.occurrences,version:q.occurrences?view.version:undefined});
    } else {
      out+=render(view,budget-out.length,results);
      results.at(-1)!.matchLines=view.matchLines;
    }
  }
  if (!q.compact || !out) out+=q.occurrences?result.occurrences+' occurrences in '+result.filesFound+' files':q.filesOnly ? result.hits+' matching files' : result.hits+' matching lines in '+result.filesFound+' files';
  const more=result.next?page.next(result.hits,result.next):undefined;
  if (more) out+='\n'+more.notice;
  if (result.skipped) out+='\nSkipped '+result.skipped+' unreadable files:\n'+result.errors.join('\n');
  return reply(out,{results,hits:result.hits,occurrences:q.occurrences?result.occurrences:undefined,files:result.filesFound,skipped:result.skipped,errors:result.errors,
    nextOffset:more?.nextOffset,nextCursor:more?.nextCursor});
}
