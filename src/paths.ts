import { readdir, lstat, mkdir, rmdir, unlink, copyFile, rename, constants, chmod,open } from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {checkCancelled,changed,jsonBytes,jsonMode,jsonBudget} from './request.ts';
import { pagination, reply, problem, type Page } from './result.ts';
import path from 'node:path';
import picomatch from 'picomatch';
import ignore, {type Ignore} from 'ignore';
import { chunks, resolve, rel, root, textPath, privateName, missing, stamp, verify } from './filesystem.ts';
import { budget } from './hashline.ts';

const skipped = new Set(['node_modules','target','dist','build','.next','coverage','.cache']);
type Rule = {base:string, rule:Ignore};
async function rulesFor(dir:string, inherited:Rule[]) {
  const file = path.join(dir,'.gitignore');
  const st = await lstat(file).catch(e=>{if(!missing(e)) throw e;});
  if (!st?.isFile() || st.size>1024*1024) return inherited;
  let data = '';
  for await (const s of chunks(file)) data += s;
  return [...inherited,{base:dir,rule:ignore().add(data)}];
}
function hidden(file:string, directory:boolean, rules:Rule[]) {
  for (let i=rules.length-1;i>=0;i--) {
    const {base,rule} = rules[i];
    const test = rule.test(path.relative(base,file).split(path.sep).join('/')+(directory?'/':''));
    if (test.ignored || test.unignored) return test.ignored;
  }
  return false;
}
export function glob(patterns?:string[],nocase=false) {
  return patterns ? picomatch(patterns,{dot:true,noext:true,nonegate:true,nocase}) : ()=>true;
}
type Entry = {file:string,dir:boolean,level:number};
export async function* walk(input='.', depth=256, exclude?:(path:string)=>boolean, startAt?:string):AsyncGenerator<Entry> {
  const base = await resolve(input);
  if (exclude?.(rel(base))) return;
  if ((await lstat(base)).isFile()) { yield {file:base,dir:false,level:1}; return; }
  async function* descend(dir:string,level:number,inherited:Rule[]):AsyncGenerator<Entry> {
    checkCancelled();
    if (level>1) await resolve(dir);
    const rules = await rulesFor(dir,inherited);
    const resume=startAt?.startsWith(dir+path.sep)?path.relative(dir,startAt).split(path.sep)[0]:undefined;
    const entries = await readdir(dir,{withFileTypes:true});
    entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    for (const item of entries) {
      checkCancelled();
      const folder = item.isDirectory();
      if (resume && item.name<resume) continue;
      if (privateName(item.name) || (folder ? skipped.has(item.name) : !item.isFile())) continue;
      const file = path.join(dir,item.name);
      if (exclude?.(rel(file)) || hidden(file,folder,rules)) continue;
      yield {file,dir:folder,level};
      if (folder && level<depth) yield* descend(file,level+1,rules);
    }
  }
  let rules:Rule[] = [];
  for (let dir=root;dir!==base;) {
    rules = await rulesFor(dir,rules);
    dir = path.join(dir,path.relative(dir,base).split(path.sep)[0]);
  }
  yield* descend(base,1,rules);
}
type Item={path:string,dir:boolean,level:number,size?:number,mtime?:number};
type Listing=Page & {path?:string,depth?:number,pattern?:string[],exclude?:string[],ignoreCase?:boolean,
  type?:'file'|'directory'|'all',minSize?:number,maxSize?:number,sort?:'path'|'size'|'mtime',order?:'asc'|'desc',
  dirsOnly?:boolean,maxDepth?:number,modifiedAfter?:string,modifiedBefore?:string};
async function* items(q:Listing) {
  const matches=glob(q.pattern,q.ignoreCase), exclude=q.exclude?glob(q.exclude,q.ignoreCase):undefined;
  const sorted:Item[]=[];
  const by=q.sort??'path';
  const after=q.modifiedAfter?Date.parse(q.modifiedAfter):-Infinity;
  const before=q.modifiedBefore?Date.parse(q.modifiedBefore):Infinity;
  if (after>before) throw Error('modifiedAfter exceeds modifiedBefore');
  const metadata=by!=='path' || q.minSize!==undefined || q.maxSize!==undefined || !!q.modifiedAfter || !!q.modifiedBefore;
  const compare=(a:Item,b:Item)=>{
    const diff=by==='path'?0:a[by]!-b[by]!;
    const name=a.path<b.path?-1:a.path>b.path?1:0;
    return (q.order==='desc'?-1:1)*(by==='path'?name:diff) || name;
  };
  // Keep the best K and a lookahead for offset pages. A live cursor needs the full order.
  const keep=q.useCursor || q.cursor?Infinity:(q.offset??0)+(q.limit??200)+1;
  for await (const {file,dir,level} of walk(q.path,q.maxDepth??q.depth,exclude)) {
    if(q.dirsOnly && !dir) continue;
    const name=rel(file);
    if (q.pattern && (!matches(name) || (dir ? !q.type || q.type==='file' : q.type==='directory'))) continue;
    const item:Item={path:name,dir,level};
    if (metadata) {
      const st=await lstat(file);
      if (st.size<(q.minSize??0) || st.size>(q.maxSize??Infinity)) continue;
      if (st.mtime.getTime()<after || st.mtime.getTime()>before) continue;
      item.size=st.size;
      item.mtime=st.mtimeMs;
    }
    if (q.sort || q.order) {
      sorted.push(item);
      if(sorted.length>=keep*2) {sorted.sort(compare);sorted.length=keep;}
    } else yield item;
  }
  yield* sorted.sort(compare);
}

type ListingState={iterator:AsyncGenerator<Item>,pending:Item};
async function list(q:Listing,treeMode:boolean) {
  if ((q.minSize??0)>(q.maxSize??Infinity)) throw Error('minSize exceeds maxSize');
  const page=pagination<ListingState>(treeMode?'tree':'find',q);
  const iterator=page.state?.iterator??items(q);
  const limit=q.limit??(treeMode?300:200), entries:Item[]=[];
  let bytes=jsonMode()?jsonBudget-1024:Infinity;
  let out=treeMode?(q.path??'.')+'\n':'';
  let skip=page.state?0:page.start;
  let pending=page.state?.pending;
  while (true) {
    const item:Item|undefined=pending??(await iterator.next()).value;
    pending=undefined;
    if (!item) break;
    if (skip) { skip--; continue; }
    const parent=treeMode && !entries.length && item.level>1 ? '[parent] '+path.posix.dirname(item.path)+'/\n':'';
    const line=parent+(treeMode?'  '.repeat(item.level)+path.posix.basename(item.path):item.path)+(item.dir?'/':'');
    if(Number.isFinite(bytes)) bytes-=jsonBytes(item)+1;
    if (entries.length>=limit || out.length+line.length+128>budget || bytes<0) {
      const {notice,...more}=page.next(entries.length,{iterator,pending:item});
      return reply(out+notice,{entries,...more});
    }
    entries.push(item);
    out+=line+'\n';
  }
  return reply(out || 'No files found',{entries});
}
export function tree(q:Listing) { return list({...q,depth:q.depth??2},true); }
export function find(q:Listing) { return list(q,false); }

type Stats={path?:string,paths?:string[],details?:boolean,digest?:boolean,summary?:boolean};
async function attributes(input:string,{details,digest,summary}:Stats) {
  const file=await resolve(input), info=await lstat(file);
  const data={path:rel(file),type:info.isDirectory()?'directory':'file',size:info.size,
    mtime:info.mtime.toISOString(),mode:(info.mode & 0o7777).toString(8).padStart(4,'0')};
  if (info.isDirectory()) {
    if (!summary) return data;
    const totals={files:0,directories:0,bytes:0};
    for await (const item of walk(input)) {
      if(item.dir) totals.directories++;
      else {totals.files++;totals.bytes+=(await lstat(item.file)).size;}
    }
    return {...data,summary:totals};
  }
  const version=await stamp(file);
  let checksum:string|undefined;
  if(digest) {
    const hash=createHash('sha256');
    const handle=await open(file,constants.O_RDONLY | (constants.O_NOFOLLOW??0));
    try {
      for await(const block of handle.createReadStream({autoClose:false})) {checkCancelled();hash.update(block);}
    } finally {await handle.close();}
    await verify(file,version);
    checksum=hash.digest('hex');
  }
  const fileData={...data,version,digest:checksum};
  if (!details) return fileData;
  let lines=0, lf=0, crlf=0, last='',encoding='utf-8',bom=false;
  for await (const chunk of chunks(file,undefined,(enc,mark)=>{encoding=enc;bom=mark>0;})) {
    if (!chunk) continue;
    for (let i=chunk.indexOf('\n');i!==-1;i=chunk.indexOf('\n',i+1)) {
      lines++;
      if ((i?chunk[i-1]:last)==='\r') crlf++; else lf++;
    }
    last=chunk.at(-1)!;
  }
  await verify(file,version);
  if (last && last!=='\n') lines++;
  return {...fileData,lines,encoding,bom,eol:lf && crlf?'mixed':lf?'LF':crlf?'CRLF':'none',finalNewline:last==='\n'};
}
export async function stat(options:Stats) {
  const {path:input,paths}=options;
  if (!!input===!!paths) throw Error('Supply path or paths');
  if (input) {
    const data=await attributes(input,options);
    return reply(JSON.stringify(data),data);
  }
  const results=await Promise.all(paths!.map(async name=>{
    try {return {ok:true,...await attributes(name,options)};}
    catch(err){return {path:name,ok:false,error:problem(err)};}
  }));
  return reply(JSON.stringify(results),{results},results.some(r=>!r.ok));
}

type Action={action:'mkdir'|'delete'|'move'|'copy'|'chmod',path:string,to?:string,version?:string,
  recursive?:boolean,createParents?:boolean,executable?:boolean};
function validate(a:Partial<Action>):asserts a is Action {
  if (!a.path || !a.action) throw Error('Require action and path');
  if(a.version && a.action==='mkdir') throw Error('mkdir cannot use a source version');
  const transfer=a.action==='copy'||a.action==='move';
  if (transfer!==!!a.to || (!transfer && a.createParents!==undefined)) throw Error('Only move and copy require to and accept createParents');
  if ((a.action==='chmod')!==(a.executable!==undefined)) throw Error('Only chmod requires executable');
  if (a.recursive!==undefined && a.action!=='delete') throw Error('Only delete accepts recursive');
}
// Validate the entire tree before deleting anything. Never remove newly discovered entries.
async function checkTextTree(file:string,plan?:{file:string,dir:boolean,version?:string}[]):Promise<void> {
  checkCancelled();
  const st=await lstat(file);
  if (st.isDirectory()) {
    for (const name of await readdir(file)) {
      if (privateName(name)) throw Error('Reserved path');
      await checkTextTree(path.join(file,name),plan);
    }
    plan?.push({file,dir:true});
  } else if (st.isFile()) {
    const version=plan?await stamp(file):undefined;
    for await (const _ of chunks(file)) { /* validate complete text */ }
    plan?.push({file,dir:false,version});
  } else throw Error('Links and special files are not supported');
}
async function copyTextTree(source:string,target:string):Promise<void> {
  checkCancelled();
  if ((await lstat(source)).isDirectory()) {
    await mkdir(target);changed();
    for (const name of await readdir(source)) await copyTextTree(path.join(source,name),path.join(target,name));
  } else {await copyFile(source,target,constants.COPYFILE_EXCL);changed();}
}
async function applyAction(input:Action) {
  const {action}=input;
  const file=await resolve(input.path,action==='mkdir');
  if (file===root) throw Error('Cannot modify workspace root');
  if (action==='mkdir') {await mkdir(file);changed();return;}
  const st=await lstat(file);
  if(input.version && st.isDirectory()) throw Error('[VERSION_CONFLICT] Version requires a source file');
  if (input.version) await verify(file,input.version);
  if (action==='delete') {
    if (st.isDirectory() && !input.recursive) {await rmdir(file);changed();return;}
    const plan:{file:string,dir:boolean,version?:string}[]=[];
    await checkTextTree(file,plan);
    if(input.version) await verify(file,input.version);
    checkCancelled();
    for (const item of plan) {
      await resolve(item.file);
      if (item.dir) await rmdir(item.file);
      else { await verify(item.file,item.version!); await unlink(item.file); }
      changed();
    }
    return;
  }
  if (action==='chmod') {
    if (!st.isFile() || st.nlink!==1) throw Error('chmod requires a regular unshared text file');
    const version=input.version??await stamp(file);
    await checkTextTree(file);
    await verify(file,version);
    const mode=st.mode & 0o777;
    const next=input.executable?mode | ((mode & 0o444)>>2):mode & ~0o111;
    if(next!==mode) {await chmod(file,next);changed();}
    return;
  }
  const to=await resolve(input.to!);
  if (!st.isDirectory()) textPath(to);
  if (to===file || to.startsWith(file+path.sep)) throw Error('Destination is inside source');
  if (await lstat(to).catch(e=>{if(!missing(e))throw e;})) throw Error('Destination exists');
  await checkTextTree(file);
  if (input.version) await verify(file,input.version);
  if (input.createParents) await resolve(to,true);
  if (action==='move') {await rename(file,to);changed();}
  else await copyTextTree(file,to);
}
// Dry runs keep an overlay of touched paths. A null entry hides a moved or
// deleted source. Directory transfers validate every child, including ignored ones.
function previewBatch() {
  type Node={dir:boolean,source?:string,fresh?:boolean};
  const overlay=new Map<string,Node|null>();
  async function lookup(file:string):Promise<Node|undefined> {
    if(overlay.has(file)) return overlay.get(file)??undefined;
    for(let dir=path.dirname(file);dir!==root && dir!==path.dirname(dir);dir=path.dirname(dir)) {
      if(overlay.has(dir)) return;
    }
    const info=await lstat(file).catch(e=>{if(!missing(e)) throw e;});
    if(!info) return;
    if(!info.isDirectory() && !info.isFile()) throw Error('Links and special files are not supported');
    return {dir:info.isDirectory(),source:file};
  }
  async function parents(file:string,create=false) {
    const dir=path.dirname(file);
    if(dir===root) return;
    const node=await lookup(dir);
    if(node?.dir) return;
    if(node) throw Error('Expected a directory');
    if(!create) throw Error('[ENOENT] Missing parent '+rel(dir));
    await parents(dir,true);
    overlay.set(dir,{dir:true,fresh:true});
  }
  async function children(file:string,node:Node) {
    const names=new Set(node.source && !node.fresh?await readdir(node.source):[]);
    for(const [item,entry] of overlay) if(path.dirname(item)===file) {
      if(entry) names.add(path.basename(item));else names.delete(path.basename(item));
    }
    return names;
  }
  return async (a:Action)=>{
    const file=await resolve(a.path);
    if(file===root) throw Error('Cannot modify workspace root');
    const node=await lookup(file);
    if(a.action==='mkdir') {
      if(node) throw Error('Destination exists');
      await parents(file,true);overlay.set(file,{dir:true,fresh:true});return {};
    }
    if(!node) throw Error('[ENOENT] Missing source '+a.path);
    if(a.version && (node.fresh || node.dir)) throw Error('[VERSION_CONFLICT] Source changed');
    const version=!node.dir && !node.fresh?await stamp(node.source!):undefined;
    if(a.version && a.version!==version) throw Error('[VERSION_CONFLICT] Source changed');
    if(a.action==='chmod' && (node.dir || (!node.fresh && (await lstat(node.source!)).nlink!==1)))
      throw Error('chmod requires a regular unshared text file');
    if(a.action==='delete' && node.dir && !a.recursive && (await children(file,node)).size)
      throw Error('[ENOTEMPTY] Directory not empty');
    const to=a.to?await resolve(a.to):undefined;
    if(to) {
      if(!node.dir) textPath(to);
      if(to===file || to.startsWith(file+path.sep)) throw Error('Destination is inside source');
      if(await lookup(to)) throw Error('Destination exists');
      await parents(to,a.createParents);
    }
    let files=0,directories=0;
    async function visit(item:string,entry:Node) {
      checkCancelled();
      if(entry.dir) {
        directories++;
        for(const name of await children(item,entry)) {
          if(privateName(name)) throw Error('Reserved path');
          const child=path.join(item,name);
          const next=await lookup(child);
          if(!next) throw Error('[ENOENT] Missing source '+rel(child));
          await visit(child,next);
        }
      } else {
        textPath(item);
        files++;
        await checkTextTree(entry.source!);
      }
      if(to) overlay.set(path.join(to,path.relative(file,item)),{...entry,fresh:true});
      if(a.action==='move' || a.action==='delete') overlay.set(item,null);
      if(a.action==='chmod') overlay.set(item,{...entry,fresh:true});
    }
    await visit(file,node);
    if(version) await verify(node.source!,version);
    return {version,files,directories};
  };
}
export async function manage(args:Partial<Action> & {actions?:Action[],compact?:boolean,dryRun?:boolean}) {
  const {actions,compact,dryRun=false,...single}=args;
  const simulate=dryRun?previewBatch():undefined;
  if (actions && Object.keys(single).length) throw Error('Supply one action or actions');
  const batch=actions??[single];
  for (const item of batch) validate(item);
  const results:(Partial<Action>&{status:string,error?:ReturnType<typeof problem>})[]=[];
  let failed=false;
  for (const item of batch) {
    if (failed) { results.push({...item,status:'skipped'}); continue; }
    try {
      checkCancelled();
      if(simulate) results.push({...item,...await simulate(item as Action),status:'preview'});
      else {await applyAction(item as Action);results.push({...item,status:'done'});}
    }
    catch(err) { failed=true; results.push({...item,status:'failed',error:problem(err)}); }
  }
  const text=compact && !failed?'OK '+results.length:results.map(r=>
    (actions?r.status+' ':'')+r.action+' '+r.path+(r.to?' -> '+r.to:'')+
    (r.error?' ['+r.error.code+'] '+r.error.message+' '+r.error.hint:'')).join('\n');
  return reply((dryRun?'[DRY_RUN] No changes\n':'')+text,{dryRun,results},failed);
}
