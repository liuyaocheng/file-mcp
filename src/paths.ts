import { readdir, lstat, mkdir, rmdir, unlink, copyFile, rename, constants } from 'node:fs/promises';
import path from 'node:path';
import picomatch from 'picomatch';
import ignore, {type Ignore} from 'ignore';
import { chunks, resolve, rel, root, textPath, privateName, missing } from './filesystem.ts';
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
export function glob(patterns?:string[]) {
  return patterns ? picomatch(patterns,{dot:true,noext:true,nonegate:true}) : ()=>true;
}
type Entry = {file:string,dir:boolean,level:number};
export async function* walk(input='.', depth=256, exclude?:(path:string)=>boolean):AsyncGenerator<Entry> {
  const base = await resolve(input);
  if (exclude?.(rel(base))) return;
  if ((await lstat(base)).isFile()) { yield {file:base,dir:false,level:1}; return; }
  async function* descend(dir:string,level:number,inherited:Rule[]):AsyncGenerator<Entry> {
    const rules = await rulesFor(dir,inherited);
    const entries = await readdir(dir,{withFileTypes:true});
    entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    for (const item of entries) {
      const folder = item.isDirectory();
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
type Page = {path?:string,offset?:number,limit?:number};
async function list(entries:AsyncIterable<Entry>, offset:number, limit:number, header:string, format:(entry:Entry)=>string|undefined) {
  let out=header, skipped=0, shown=0;
  for await (const entry of entries) {
    const line=format(entry);
    if (line===undefined) continue;
    if (skipped<offset) { skipped++; continue; }
    if (shown>=limit || out.length+line.length+64>budget)
      return out+'[LIMIT] continue with offset='+(offset+shown);
    out+=line+'\n';
    shown++;
  }
  return out || 'No files found';
}
export function tree({path:base='.',depth=2,offset=0,limit=300}:Page & {depth?:number}) {
  return list(walk(base,depth),offset,limit,base+'\n',({dir,file,level})=>
    '  '.repeat(level)+path.basename(file)+(dir?'/':''));
}
export function find({pattern,path:base,offset=0,limit=200}:Page & {pattern:string[]}) {
  const matches=glob(pattern);
  return list(walk(base),offset,limit,'',({dir,file})=>{
    if (dir) return;
    const name=rel(file);
    if (matches(name)) return name;
  });
}
export async function stat({path:input}:{path:string}) {
  const file=await resolve(input);
  const info=await lstat(file);
  return JSON.stringify({path:rel(file),type:info.isDirectory()?'directory':'file',size:info.size,
    mtime:info.mtime.toISOString(),mode:(info.mode & 0o7777).toString(8).padStart(4,'0')});
}

type Action = {action:'mkdir'|'delete',path:string}|{action:'move'|'copy',path:string,to:string};
// Examine every child for directory operations, even when search would ignore it.
async function checkTextTree(file:string):Promise<void> {
  const st = await lstat(file);
  if (st.isDirectory()) {
    for (const name of await readdir(file)) {
      if (privateName(name)) throw Error('Reserved path');
      await checkTextTree(path.join(file,name));
    }
  } else if (st.isFile()) {
    for await (const _ of chunks(file)) { /* validate complete text */ }
  } else throw Error('Links and special files are not supported');
}
async function copyTextTree(source:string,target:string):Promise<void> {
  if ((await lstat(source)).isDirectory()) {
    await mkdir(target);
    for (const name of await readdir(source)) await copyTextTree(path.join(source,name),path.join(target,name));
  } else await copyFile(source,target,constants.COPYFILE_EXCL);
}
export async function manage(input:Action) {
  const file = await resolve(input.path, input.action==='mkdir');
  if (file===root) throw Error('Cannot modify workspace root');
  if (input.action==='mkdir') await mkdir(file);
  else {
    const dir = (await lstat(file)).isDirectory();
    if (input.action==='delete' && dir) await rmdir(file);
    else {
      await checkTextTree(file);
      if ('to' in input) {
        const to = await resolve(input.to);
        if (!dir) textPath(to);
        if (to===file || to.startsWith(file+path.sep)) throw Error('Destination is inside source');
        if (await lstat(to).catch(e=>{if(!missing(e))throw e;})) throw Error('Destination exists');
        if (input.action==='move') await rename(file,to);
        else await copyTextTree(file,to);
      } else await unlink(file);
    }
  }
  return input.action + ' ' + rel(file) + ('to' in input ? ' -> ' + input.to : '');
}
