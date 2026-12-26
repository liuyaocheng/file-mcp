import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = await mkdtemp(join(tmpdir(),'file-mcp-'));
const entry = fileURLToPath(new URL('../dist/index.js',import.meta.url));
const client = new Client({name:'integration',version:'1'});
before(async()=>{
  await client.connect(new StdioClientTransport({command:process.execPath,args:[entry,root]}));
});
after(async()=>{await client.close();await rm(root,{recursive:true,force:true});});
async function call(name,args,fail=false) {
  const r = await client.callTool({name,arguments:args});
  const text = r.content.map(c=>c.text).join('\n');
  assert.equal(!!r.isError,fail,text);
  return text;
}
const write = (path,content,fail=false)=>call('write',{files:[{path,content}]},fail);
const read = (path,opts={})=>call('read',{files:[{path,...opts}]});
const edit = (path,edits,fail=false)=>call('edit',{files:[{path,edits}]},fail);
const keys = s=>s.match(/^\d+#[0-9a-f]{4}/gm)??[];
const replace = (start,content,end)=>({op:'replace',start,content,end});
const actual = path=>readFile(join(root,path),'utf8');

test('stdio exposes exactly seven tools',async()=>{
  assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),['edit','find','manage','read','search','tree','write']);
});
test('omitting the workspace argument confines the server to its working directory',async t=>{
  const cwd = await mkdtemp(join(root,'cwd-'));
  const local = new Client({name:'default-workspace',version:'1'});
  t.after(async()=>{
    await local.close();
    await rm(cwd,{recursive:true,force:true});
  });
  await symlink(root,join(cwd,'parent'),'dir');
  await local.connect(new StdioClientTransport({command:process.execPath,args:[entry],cwd}));
  const writeLocal = path=>local.callTool({name:'write',arguments:{files:[{path,content:'local'}]}});
  const result = await writeLocal('inside.txt');
  assert.ok(!result.isError,result.content[0].text);
  assert.equal(await readFile(join(cwd,'inside.txt'),'utf8'),'local');
  for (const path of ['../outside.txt','parent/outside.txt']) {
    const denied = await writeLocal(path);
    assert.equal(denied.isError,true,path);
  }
  await assert.rejects(actual('outside.txt'),{code:'ENOENT'});
});
test('search to edit on Vue and Java, with overlapping contexts',async()=>{
  await write('src/App.vue','<template>\n  你好\n</template>\n');
  await write('src/Main.java','class Main {\r\n  int port = 123;\r\n}');
  const result = await call('search',{queries:['你好','port','123'],path:'src',include:['**/*.vue','**/*.java']});
  const [vue,java] = keys(result);
  assert.match(result,/2 matching lines in 2 files/);
  const changes = await call('edit',{files:[{path:'src/App.vue',edits:[replace(vue,'  欢迎')]},
    {path:'src/Main.java',edits:[replace(java,'  int port = 80;')]}]});
  assert.equal(await actual('src/App.vue'),'<template>\n  欢迎\n</template>\n');
  assert.equal(await actual('src/Main.java'),'class Main {\r\n  int port = 80;\r\n}');
  await edit('src/App.vue',[{op:'insert_after',start:keys(changes)[0],content:'  <span/>'}]);
  const context = await call('search',{queries:['欢迎','span'],context:1});
  assert.equal(keys(context).length,4);
  assert.equal(new Set(keys(context)).size,4);
});
test('multiple ranges, tail, insert, range and deletion on original anchors',async()=>{
  const path='lines.txt';await write(path,'a\nb\nc\nd\ne');
  const views = await call('read',{files:[{path,start:1,end:2},{path,start:-3}]});
  const [a,b,c,d,e]=keys(views);
  await edit(path,[replace(b,'B',c),{op:'insert_before',start:a,content:'start'},replace(d,''),{op:'insert_after',start:e,content:'end'}]);
  assert.equal(await actual(path),'start\na\nB\ne\nend');
  assert.equal(keys(await read(path,{start:-2})).length,2);
});
test('reject stale, unknown and overlapping edits before any file changes',async()=>{
  await write('first','x\ny');await write('second','old\nkeep');
  const [x,y]=keys(await read('first'));
  const [old]=keys(await read('second'));
  await writeFile(join(root,'second'),'old\nexternally changed');
  assert.match(await call('edit',{files:[{path:'first',edits:[replace(x,'new')]},{path:'second',edits:[replace(old,'bad')]}]},true),/VERSION_CONFLICT/);
  assert.match(await edit('first',[replace(x,'a',y),replace(y,'b')],true),/Overlapping/);
  await edit('first',[replace('1#0000','a')],true);
  assert.equal(await actual('first'),'x\ny');
});
test('write fills empty files but never overwrites text',async()=>{
  await write('empty','');await write('empty','ok');
  await write('empty','oops',true);assert.equal(await actual('empty'),'ok');
});
test('UTF-16 BOM, UTF-8 BOM and CRLF survive editing',async()=>{
  for (const enc of ['le','be','utf8']) {
    const bytes = s=>enc==='utf8'?Buffer.from('\ufeff'+s):enc==='be'?Buffer.from('\ufeff'+s,'utf16le').swap16():Buffer.from('\ufeff'+s,'utf16le');
    const file=join(root,enc);await writeFile(file,bytes('中文\r\n2\r\n'));
    const [anchor]=keys(await read(enc));await edit(enc,[replace(anchor,'新')]);
    assert.deepEqual(await readFile(file),bytes('新\r\n2\r\n'));
  }
});
test('binary paths remain discoverable, content and mixed-directory operations refused',async()=>{
  await write('mixed/text','abc');await writeFile(join(root,'mixed/pic.png'),Buffer.from([137,80,78,71]));
  await writeFile(join(root,'mixed/blob'),Buffer.from([65,0,66]));
  assert.match(await read('mixed/pic.png'),/BINARY_FILE.*native/);
  assert.match(await read('mixed/blob'),/BINARY_FILE/);
  assert.match(await call('tree',{path:'mixed'}),/pic.png/);
  assert.match(await call('find',{pattern:['**/*.png']}),/mixed\/pic.png/);
  assert.doesNotMatch(await call('search',{queries:['abc'],path:'mixed'}),/pic.png|blob/);
  await write('image.png','abc',true);
  await call('manage',{action:'delete',path:'mixed/pic.png'},true);
  await call('manage',{action:'copy',path:'mixed',to:'mixed2'},true);
});
test('deny links, traversal and reserved paths',async()=>{
  await symlink(root,join(root,'link'),'dir');
  for(const path of ['link/a','../bad','.git/config']) await write(path,'bad',true);
  await call('manage',{action:'delete',path:'.'},true);
  await call('tree',{path:'..'},true);
});
test('file management, no clobber, no recursive delete',async()=>{
  const manage=(action,path,to,fail=false)=>call('manage',{action,path,to},fail);
  await manage('mkdir','dir/sub');await write('dir/sub/a','1');
  await manage('copy','dir','copy');await manage('move','copy/sub/a','copy/b');
  await manage('copy','dir/sub/a','copy/b',true);
  assert.equal(await actual('copy/b'),'1');await manage('delete','copy',undefined,true);
  await manage('delete','copy/b');await manage('delete','copy/sub');await manage('delete','copy');
});
test('gitignore, globs and regex worker with an explicit workspace root',async()=>{
  await write('src/.gitignore','*.tmp\n');await write('src/a.tmp','PORT');
  assert.doesNotMatch(await call('find',{pattern:['**/*'],path:'src'}),/a.tmp/);
  const r=await call('search',{path:'src',queries:['PORT\\s*='],ignoreCase:true,regex:true});
  assert.match(r,/src\/Main[.]java/);assert.match(r,/port = 80/);assert.equal(keys(r).length,1);
  await call('search',{queries:['['],regex:true},true);
});
test('larger than a stream chunk: split Unicode, bounded output, tail and limited search',async()=>{
  const long='a'.repeat(128*1024-1)+'🙂';
  await write('large.txt',long+'\n'+('large item\n').repeat(20000)+'last\n');
  assert.match(await read('large.txt',{end:1}),/not editable/);
  assert.match(await read('large.txt',{start:-1}),/20002#....[|]last/);
  const result=await call('search',{path:'large.txt',queries:['large item'],limit:2});
  assert.equal(keys(result).length,2);assert.match(result,/LIMIT/);
});

test('batch preflight rejects non-empty files, aliases and nested conflicts before creating parents',async()=>{
  const a={path:'stage/a',content:'a'}, b={path:'stage/b',content:'b'};
  for (const bad of [{path:'first',content:'bad'},{path:'stage/./a',content:'bad'},{path:'stage',content:'bad'},{path:'oops.png',content:'no'}]) {
    await call('write',{files:[a,bad]},true);
    assert.doesNotMatch(await call('tree',{}),/stage/);
  }
  await call('write',{files:[a,b]});
  assert.equal(await actual(a.path),'a');assert.equal(await actual(b.path),'b');
});
test('recover from conflict with fresh context without rereading',async()=>{
  const path='conflict';await write(path,'one\ntwo\nthree');
  const second=keys(await read(path))[1];
  await writeFile(join(root,path),'one\nNEW\nthree');
  const msg=await edit(path,[replace(second,'bad')],true);
  assert.match(msg,/VERSION_CONFLICT/);assert.match(msg,/2#\w+\|NEW/);
  const key=msg.match(/^2#\w+/m)[0];
  await edit(path,[replace(key,'two')]);assert.equal(await actual(path),'one\ntwo\nthree');
});
test('read overlapping ranges once, retain indentation and support explicit wide lines',async()=>{
  const path='long.md';await write(path,'  hello\n\n'+ '🙂'.repeat(4000)+'\nend');
  const s=await call('read',{files:[{path,start:1,end:2},{path,start:2,end:4},{path,start:-1}]});
  assert.match(s,/\|  hello/);assert.equal(keys(s).length,3);assert.match(s,/not editable/);
  const single=await read(path,{start:3,end:3});assert.ok(single.includes('🙂'.repeat(4000)));
  await edit(path,[replace(keys(single)[0],'ok')]);assert.equal(await actual(path),'  hello\n\nok\nend');
});
test('pagination and filesOnly agree across search paths and regex workers',async()=>{
  await call('write',{files:['a','b','c'].map(id=>({path:'pages/'+id,content:'hit1\ngap\nhit2\nhit3'}))});
  for(const args of [{},{regex:true},{ignoreCase:true}]) {
    const q={path:'pages',queries:['hit'],...args};
    const s=await call('search',{...q,limit:3,offset:2,context:1});
    assert.deepEqual(s.match(/hit\d/g),['hit3','hit1','hit2']);assert.match(s,/offset=5/);
    const list=await call('search',{...q,filesOnly:true,limit:1,offset:1});
    assert.match(list,/pages\/b/);assert.doesNotMatch(list,/hit|pages\/[ac]/);assert.match(list,/offset=2/);
    const last=await call('search',{...q,limit:3,offset:6});
    assert.deepEqual(last.match(/hit\d/g),['hit1','hit2','hit3']);
    assert.doesNotMatch(last,/\[LIMIT\]/);
    const lastFile=await call('search',{...q,filesOnly:true,limit:1,offset:2});
    assert.equal(lastFile,'pages/c\n1 matching files');
    assert.doesNotMatch(await call('search',{...q,offset:9}),/LIMIT/);
  }
});
test('search only offers another page for an extra match, even across batches',async()=>{
  const path='full-page';
  await call('write',{files:Array.from({length:9},(_,i)=>({
    path:path+'/'+i,content:i===8?'next':'hit\nafter\ntail'
  }))});
  const single={path:path+'/0',limit:1,context:1};
  const first=await call('search',{...single,queries:['hit']});
  assert.doesNotMatch(first,/\[LIMIT\]|tail/);
  assert.equal(await call('search',{...single,queries:['hit','tail']}),first+'\n[LIMIT] continue with offset=1');
  for(const filesOnly of [false,true]) {
    const q={path,limit:8,context:1,filesOnly};
    const full=await call('search',{...q,queries:['hit']});
    assert.doesNotMatch(full,/\[LIMIT\]|tail/);
    if(!filesOnly) assert.equal(full.match(/\|after/g).length,8);
    const more=await call('search',{...q,queries:['hit','next']});
    assert.equal(more,full+'\n[LIMIT] continue with offset=8');
  }
});
test('literal searches support UTF-16, split UTF-8 and skip binary content',async()=>{
  const path='encodings';await call('manage',{action:'mkdir',path});
  await writeFile(join(root,path,'be'),Buffer.from('\ufeff你好','utf16le').swap16());
  await writeFile(join(root,path,'bin'),Buffer.from('你好\0'));
  await write(path+'/stream','a'.repeat(131069)+'\n你好\n'+'b\n'.repeat(70000));
  const s=await call('search',{path,queries:['你好']});assert.match(s,/2 matching lines in 2 files/);
});
