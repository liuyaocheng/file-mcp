import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,symlink,utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const dir=await mkdtemp(join(tmpdir(),'mcp-advanced-'));
const client=new Client({name:'feature-tests',version:'1'});
before(()=>client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../dist/index.js',import.meta.url)),dir]})));
after(async()=>{await client.close();await rm(dir,{recursive:true,force:true});});
async function call(name,args,fail=false) {
  const r=await client.callTool({name,arguments:{...args,format:'json'}});
  const text=r.content[0].text;
  assert.equal(!!r.isError,fail,text.slice(0,500));
  assert.deepEqual(JSON.parse(text),r.structuredContent);
  return r.structuredContent;
}
const write=(path,content)=>call('write',{files:[{path,content}]});
const actual=path=>readFile(join(dir,path),'utf8');
const read=async(path,opt={})=>(await call('read',{files:[{path,...opt}]})).results[0];
const edit=(path,edits,opt={},fail=false)=>call('edit',{files:[{path,edits}],...opt},fail);

test('tree restores parent, find filters and sorts, cursor is bound and single use',async()=>{
  const path='listing';
  for (const [name,value] of [['sub/A.TS','one'],['sub/b.ts','b'],['sub/c.ts','ccc'],['other.ts','other']]) await write(path+'/'+name,value);
  const r=await client.callTool({name:'tree',arguments:{path,offset:2,limit:1}});
  assert.match(r.content[0].text,/\[parent\] listing\/sub\/\n    A.TS/);
  const a=await call('tree',{path,limit:2,useCursor:true});
  const b=await call('tree',{path,cursor:a.nextCursor,limit:3});
  assert.equal(b.entries[0].path,'listing/sub/A.TS');assert.equal(b.nextCursor,undefined);
  const q={path,pattern:['**/*.ts'],ignoreCase:true,exclude:['**/other.ts'],sort:'size',order:'desc',minSize:1,maxSize:3,limit:1};
  const f=await call('find',{...q,useCursor:true});
  assert.equal(f.entries[0].path,'listing/sub/A.TS');
  assert.equal((await call('find',{...q,order:'asc',cursor:f.nextCursor},true)).error.code,'INVALID_CURSOR');
  const rest=await call('find',{...q,cursor:f.nextCursor,limit:2});
  assert.deepEqual(rest.entries.map(x=>x.size),[3,1]);assert.equal(rest.nextOffset,undefined);
  await call('find',{...q,cursor:f.nextCursor},true);
  const dirs=await call('find',{path,pattern:['**/*'],type:'directory'});
  assert.deepEqual(dirs.entries.map(x=>x.path),['listing/sub']);
  await utimes(join(dir,'listing/sub/c.ts'),1,1);
  assert.equal((await call('find',{...q,sort:'mtime',order:'asc'})).entries[0].path,'listing/sub/c.ts');
  const token=(await call('tree',{path,limit:1,useCursor:true})).nextCursor;
  await write(path+'/new','abc');
  await call('tree',{path,cursor:token},true);
});
test('stat batch details report encoding, mixed endings, final newline and per-path errors',async()=>{
  const path='encoding';await writeFile(join(dir,path),Buffer.from('\ufeff你好\r\nnext\nend','utf16le').swap16());
  const r=await call('stat',{paths:[path,'.','missing'],details:true},true);
  const [a,b,c]=r.results;
  assert.deepEqual([a.lines,a.encoding,a.bom,a.eol,a.finalNewline],[3,'utf-16be',true,'mixed',false]);
  assert.equal(b.type,'directory');assert.equal(c.error.code,'ENOENT');
  await call('stat',{path,paths:[path]},true);
});
test('whole words, AND, counts, multiline, per-file caps and Unicode columns',async()=>{
  const path='words/test';await write(path,'username\r\n🙂user id\r\nuser user\r\n中文 user\r\nuser_x');
  const q={path,queries:['user'],wholeWord:true};
  const count=await call('search',{...q,countOnly:true});
  assert.equal(count.hits,3);assert.deepEqual(count.results,[]);
  assert.equal((await call('search',{...q,maxPerFile:2,countOnly:true})).hits,2);
  assert.equal((await call('search',{...q,filesOnly:true,countOnly:true})).hits,1);
  const r=await call('search',{...q,queries:['id','USER'],ignoreCase:true,matchAll:true,column:true});
  assert.equal(r.hits,1);assert.deepEqual(r.results[0].rows[0].match,{column:1,length:4});
  const multi=await call('search',{path,multiline:true,queries:['id\nuser']});
  assert.equal(multi.hits,1);assert.deepEqual(multi.results[0].rows.map(x=>x.line),[2,3]);
  assert.equal((await call('search',{path,multiline:true,regex:true,queries:['user.*?中文']})).hits,1);
  assert.equal((await call('search',{path,multiline:true,queries:['user'],countOnly:true})).hits,5);
  await call('search',{...q,countOnly:true,limit:1},true);
});
test('search cursor resumes inside a file and across subdirectories with regex and limits',async()=>{
  const path='cursor';
  for (const file of ['a/a','a/b','b/c','d']) await write(path+'/'+file,'hit1\nhit2\nhit3');
  for (const flags of [{},{regex:true},{filesOnly:true}]) {
    const q={path,queries:['hit'],limit:1,maxPerFile:2,...flags};
    let page=await call('search',{...q,useCursor:true});
    const lines=[];
    for(let i=0;i<12;i++) {
      const file=page.results[0];lines.push(file.path+(file.rows?.[0].line??''));
      if(!page.nextCursor) break;
      page=await call('search',{...q,cursor:page.nextCursor});
    }
    const expected=['a/a','a/b','b/c','d'].flatMap(x=>flags.filesOnly?[path+'/'+x]:[path+'/'+x+'1',path+'/'+x+'2']);
    assert.deepEqual(lines,expected);
  }
});
test('long search hit is directly editable with fresh segment anchor and stale version rejection',async()=>{
  const path='bundle',prefix='🙂'.repeat(70000);
  await write(path,prefix+'Needle😀end');
  const row=(await call('search',{path,queries:['Needle']})).results[0].rows[0];
  assert.equal(row.match.column,70000);assert.ok(row.text.includes('Needle'));assert.ok(row.text.length<600);
  const patch={op:'replace_columns',start:row.anchor,column:70000,length:6,content:'更新'};
  await edit(path,[{...patch,column:0}],{},true);
  const next=(await edit(path,[patch])).results[0].rows[0];
  assert.ok(next.anchor && next.text.includes('更新'));
  await edit(path,[{...patch,start:next.anchor,length:2,content:'OK'}]);
  assert.ok(await actual(path)===prefix+'OK😀end');
  assert.equal((await edit(path,[patch],{},true)).error.code,'VERSION_CONFLICT');
});
test('byte checkpoints are Unicode-safe and invalidated across UTF-8 and UTF-16 edits',async()=>{
  for (const enc of ['utf8','utf16le','utf16be']) {
    const path='long-'+enc, file=join(dir,path);
    const encode=value=>enc==='utf16be'?Buffer.from(value,'utf16le').swap16():Buffer.from(value,enc);
    const content='\ufeffhead\r\n'+'🙂中'.repeat(70000)+'\ufeffend\r\n';
    await writeFile(file,encode(content));
    for(const column of [0,4095,4096,8191,131072,139999,140000,140004]) {
      const r=await read(path,{start:2,end:2,column,length:4});
      assert.equal(r.rows[0].text,Array.from(content.split('\r\n')[1]).slice(column,column+4).join(''));
    }
    await writeFile(file,encode('\ufeffa\nnew'));
    assert.equal((await read(path,{start:2,end:2,column:0})).rows[0].text,'new');
  }
});
test('replace_text checks version and count, dryRun previews all edits without writing',async()=>{
  const path='exact',text='alpha alpha\r\nbeta\r\n';await write(path,text);
  const exact={op:'replace_text',oldText:'alpha',newText:'$&beta',expectedCount:2};
  await edit(path,[exact],{},true);
  const {version}=await call('stat',{path});
  const q={files:[{path,version,edits:[exact]}]};
  const preview=await call('edit',{...q,dryRun:true});
  assert.match(preview.results[0].diff,/-alpha alpha\n\+\$&beta \$&beta/);
  assert.equal(await actual(path),text);
  assert.equal((await call('stat',{path})).version,version);
  await read(path);
  assert.equal((await edit(path,[{...exact,expectedCount:1}],{},true)).error.code,'COUNT_MISMATCH');
  await edit(path,[exact,exact],{},true);
  await call('edit',q);assert.equal(await actual(path),'$&beta $&beta\r\nbeta\r\n');
  await call('edit',q,true);
  const first=(await read(path)).rows[0];
  const replacement=[{op:'replace',start:first.anchor,content:'a\nb\nc'}];
  const shown=await edit(path,replacement,{dryRun:true});assert.match(shown.results[0].diff,/\+c/);
  assert.equal((await edit(path,replacement,{preview:1})).results[0].rows.length,1);
  assert.equal((await edit(path,[{...exact,oldText:'beta',expectedCount:1}],{compact:true})).results[0].rows,undefined);
});
test('batch manage reports partial progress, validates recursive deletion and toggles executable',async()=>{
  await write('ops/a','hello');
  const actions=[{action:'copy',path:'ops/a',to:'ops/new/c',createParents:true},
    {action:'move',path:'ops/new/c',to:'ops/sub/script',createParents:true},
    {action:'chmod',path:'ops/sub/script',executable:true}];
  const first=await call('manage',{actions});assert.deepEqual(first.results.map(x=>x.status),['done','done','done']);
  const mode=async()=>parseInt((await call('stat',{path:'ops/sub/script'})).mode,8);
  assert.ok((await mode())&0o100);
  await call('manage',{...actions[2],executable:false});assert.equal((await mode())&0o111,0);
  const failed=await call('manage',{actions},true);
  assert.deepEqual(failed.results.map(x=>x.status),['done','failed','skipped']);
  const remove={action:'delete',path:'ops',recursive:true};
  await writeFile(join(dir,'ops/pic.png'),Buffer.from([0]));await call('manage',remove,true);
  assert.equal(await actual('ops/a'),'hello');await rm(join(dir,'ops/pic.png'));
  await symlink(dir,join(dir,'ops/link'),'dir');await call('manage',remove,true);await rm(join(dir,'ops/link'));
  await call('manage',remove);
  await assert.rejects(actual('ops/a'),{code:'ENOENT'});
  await call('manage',{...remove,path:'.'},true);
});
test('sparse long-line paging keeps every result across response budget boundaries',async()=>{
  const path='budget.txt';
  const block='字'.repeat(5000)+'x'.repeat(3000);
  await write(path,(block+'\n').repeat(44));
  const q={path,queries:['x'.repeat(3000)],limit:100,column:true};
  let page=await call('search',{...q,useCursor:true});
  const lines=[];
  while (true) {
    const rows=page.results[0].rows;
    assert.equal(rows.length,page.hits);
    for(const row of rows) {
      assert.equal(row.match.column,5000);
      assert.ok(row.text.includes(q.queries[0]));
      lines.push(row.line);
    }
    if (!page.nextCursor) break;
    assert.equal(page.nextOffset,lines.length);
    assert.ok(lines.length<44);
    page=await call('search',{...q,cursor:page.nextCursor});
  }
  assert.deepEqual(lines,Array.from({length:44},(_,i)=>i+1));
});
test('structured write and edit failures list each target without any preflight mutations',async()=>{
  const a='batch/a, b',b='batch/b';
  await write(b,'old');
  const r=await call('write',{files:[{path:a,content:'first'},{path:b,content:'another'}]},true);
  assert.deepEqual(r.results.map(x=>x.status),['not_written','not_written']);
  assert.equal(r.error.code,'EXISTS');assert.ok(r.error.hint);
  await assert.rejects(actual(a),{code:'ENOENT'});
  await write(a,'old');
  const [first,second]=await Promise.all([read(a),read(b)]);
  const req={files:[a,b].map((path,i)=>({path,version:[first,second][i].version,
    edits:[{op:'replace_text',oldText:'old',newText:'new',expectedCount:1}]}))};
  assert.equal((await call('edit',{...req,dryRun:true})).results.length,2);
  await writeFile(join(dir,b),'other');
  const err=await call('edit',req,true);
  assert.equal(err.error.code,'VERSION_CONFLICT');
  assert.deepEqual(err.results.map(x=>x.status),['not_written','not_written']);
  assert.equal(await actual(a),'old');assert.equal(await actual(b),'other');
});
test('compact text, whole-word punctuation and dense multiline counts',async()=>{
  const path='dense';
  const plain=async(name,args)=>{
    const response=await client.callTool({name,arguments:args});
    assert.ok(!response.isError,response.content[0].text.slice(0,200));return response.content[0].text;
  };
  assert.equal(await plain('write',{compact:true,files:[{path,content:'{a.b} [v]\n'+'abc abc\n'.repeat(30000)}]}),'OK 1');
  const literal=await plain('search',{path,wholeWord:true,queries:['{a.b} [v]'],column:true,compact:true});
  assert.match(literal,/column=0 length=9/);assert.doesNotMatch(literal,/matching lines/);
  assert.equal((await call('search',{path,multiline:true,countOnly:true,queries:['abc']})).hits,30000);
  const changed=await plain('edit',{compact:true,files:[{path,edits:[{op:'replace_text',oldText:'{a.b}',newText:'ok',expectedCount:1}]}]});
  assert.equal(changed,'+1 -1 dense\n');
  assert.equal(await plain('manage',{action:'delete',path,compact:true}),'OK 1');
});
test('cursor version changes, invalid option combinations and compact previews',async()=>{
  const path='guard.txt';await write(path,'one\ntwo\n');
  const q={path,queries:['o'],limit:1};
  const first=await call('search',{...q,useCursor:true});
  await writeFile(join(dir,path),'one\ntwo\nthree');
  assert.equal((await call('search',{...q,cursor:first.nextCursor},true)).error.code,'VERSION_CONFLICT');
  for(const args of [{action:'delete',path,createParents:true},{action:'move',path},{action:'chmod',path},{action:'copy',path,to:'x',recursive:true}])
    await call('manage',args,true);
  const rows=(await read(path)).rows;
  const ops=[{op:'insert_before',start:rows[0].anchor,content:'a\nb\nc'}];
  const result=await edit(path,ops,{dryRun:true});
  assert.equal(result.results[0].added,3);assert.equal(result.results[0].removed,0);
  assert.equal(await actual(path),'one\ntwo\nthree');
  const applied=await edit(path,ops,{preview:0});
  assert.equal(applied.results[0].rows,undefined);
});
test('deletion returns a usable neighboring anchor and no anchor for an empty file',async()=>{
  const path='neighbor';await write(path,'old\nkeep\n');
  const erase=start=>edit(path,[{op:'replace',start,content:''}]);
  const first=await erase((await read(path)).rows[0].anchor);
  const neighbor=first.results[0].rows[0];
  assert.equal(neighbor.line,1);assert.equal(neighbor.text,'keep');
  const second=await erase(neighbor.anchor);
  assert.deepEqual(second.results[0].rows,[]);assert.equal(await actual(path),'');
});


test('separated insertions preserve unchanged middle and accurate diff totals',async()=>{
  const path='separate';await write(path,'one\ntwo\nthree\nfour\nfive\n');
  const {rows}=await read(path);
  const edits=[0,4].map(i=>({op:'insert_before',start:rows[i].anchor,content:'left\nright'}));
  for(const dryRun of [true,false]) {
    const [r]=(await edit(path,edits,{dryRun})).results;
    assert.deepEqual([r.added,r.removed],[4,0]);
    if(dryRun) assert.doesNotMatch(r.diff,/-three/);
  }
});
test('read resumes clipped file first, then pending files and segments',async()=>{
  const path='longbatch';await write(path,('x'.repeat(2000)+'\n').repeat(40));await write('more','ok');
  const r=await call('read',{files:[{path,start:1,end:38},{path:'more'}]});
  assert.equal(r.continueWith,path);
  assert.equal(r.nextLine,r.results[0].rows.at(-1).line+1);
  assert.deepEqual(r.remaining,[{path,start:r.nextLine,end:38},{path:'more'}]);
  const rest=await call('read',{files:r.remaining});
  assert.equal(rest.results[0].rows.at(-1).line,38);assert.equal(rest.results[1].rows[0].text,'ok');
  assert.equal((await read(path,{start:1,end:1,column:10,length:3})).nextColumn,13);
});
test('adjacent hits remain visible as context beyond per-file and page limits',async()=>{
  const path='adjacent';await write(path,'first\nxx\nx\nx\nlast');
  for(const limit of [{maxPerFile:1},{limit:1}]) {
    const r=await call('search',{path,queries:['x'],context:2,...limit});
    assert.equal(r.hits,1);assert.deepEqual(r.results[0].rows.map(x=>x.line),[1,2,3,4]);
    assert.deepEqual(r.results[0].matchLines,[2]);
    assert.equal(r.nextOffset,limit.limit);
  }
});


test('directory filters, bounded sorting, summary, digest and inclusive modified timestamps',async()=>{
  const path='filters';
  for(let i=1;i<=14;i++)await write(path+'/'+i,'x'.repeat(i));
  await write(path+'/sub/deep/y','abc');await write(path+'/skip/hide','hidden');
  const t=await call('tree',{path,depth:4,dirsOnly:true,exclude:['filters/skip']});
  assert.deepEqual(t.entries.map(x=>x.path),['filters/sub','filters/sub/deep']);
  const q={path,pattern:['**/*'],sort:'size',order:'desc',maxDepth:1,limit:2,offset:1};
  const page=await call('find',q);assert.deepEqual(page.entries.map(x=>x.size),[13,12]);assert.equal(page.nextOffset,3);
  const when='2001-01-01T00:00:00.000Z';await utimes(join(dir,path,'1'),new Date(when),new Date(when));
  const f=await call('find',{...q,offset:0,modifiedAfter:when,modifiedBefore:when});
  assert.deepEqual(f.entries.map(x=>x.path),[path+'/1']);
  const {results:[a,b]}=await call('stat',{paths:[path,path+'/sub/deep/y'],summary:true,digest:true,details:true});
  assert.deepEqual(a.summary,{directories:3,files:16,bytes:114});
  assert.equal(b.digest,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
test('occurrences returns per-file versions usable for exact edits; context is bounded',async()=>{
  const path='count';await write(path+'/a','one\nxx xx\nxx\nx\nxx');await write(path+'/b','xx xx xx');
  const q={path,queries:['xx'],occurrences:true};
  const first=await call('search',{...q,useCursor:true,limit:1});
  assert.equal(first.results[0].occurrences,4);
  const second=await call('search',{...q,limit:1,cursor:first.nextCursor});
  assert.equal(second.occurrences,3);assert.equal(second.nextCursor,undefined);
  assert.equal((await call('search',{...q,countOnly:true})).occurrences,7);
  const window=await call('search',{path:path+'/a',queries:['^xx$'],regex:true,startLine:2,endLine:4,beforeContext:0,afterContext:3});
  assert.deepEqual(window.results[0].rows.map(r=>r.line),[3,4]);
  await call('search',{...q,startLine:4,endLine:1},true);
  const files=[...first.results,...second.results].map(({path,version,occurrences})=>({path,version,
    edits:[{op:'replace_text',oldText:'xx',newText:'Y',expectedCount:occurrences}]}));
  await call('edit',{files});assert.equal(await actual(path+'/a'),'one\nY Y\nY\nx\nY');
});
test('write preflight and custom encodings, range edits and versioned prepend/append',async()=>{
  const files=['utf-8','utf-8-bom','utf-16le','utf-16be'].map(encoding=>({path:'formats/'+encoding,encoding,eol:'CRLF',content:'🙂foo\nbar\nkeep'}));
  const pre=await call('write',{files,dryRun:true});assert.ok(pre.results.every(r=>r.status==='preview'));
  await assert.rejects(actual('formats'),{code:'ENOENT'});
  await call('write',{files});
  for(const {path,encoding} of files) {
    const meta=await call('stat',{path,details:true});
    assert.deepEqual([meta.bom,meta.eol,meta.encoding],[encoding!=='utf-8','CRLF',encoding.replace('-bom','')]);
    const {rows}=await read(path);
    const range={op:'replace_range',start:rows[0].anchor,end:rows[1].anchor,startColumn:1,endColumn:2,content:'A\nB'};
    await edit(path,[{...range,endColumn:9}],{},true);
    const e=await edit(path,[range]);
    const edges=[{op:'prepend',content:'head\n'},{op:'append',content:'!'}];
    await call('edit',{files:[{path,version:meta.version,edits:edges}]},true);
    await call('edit',{files:[{path,version:e.results[0].version,edits:edges}]});
    assert.deepEqual((await read(path)).rows.map(x=>x.text),['head','🙂A','Br','keep!']);
    assert.equal((await call('stat',{path,details:true})).eol,'CRLF');
  }
});
test('ordered manage previews simulate parent creation, transfers and deletion with version checks',async()=>{
  const path='preview/src';await write(path+'/a','abc');
  const version=(await call('stat',{path:path+'/a'})).version;
  const actions=[{action:'copy',path,to:'preview/tmp/c',createParents:true},
    {action:'move',path:'preview/tmp/c/a',to:'preview/out/a',createParents:true},
    {action:'chmod',path:'preview/out/a',executable:true},
    {action:'delete',path:'preview/tmp',recursive:true}];
  const r=await call('manage',{actions,dryRun:true});assert.ok(r.results.every(x=>x.status==='preview'));
  assert.equal(r.results[0].files,1);assert.equal((await call('tree',{path:'preview'})).entries.length,2);
  const failed=await call('manage',{actions:[...actions,actions[1],actions[0]],dryRun:true},true);
  assert.equal(failed.partial,true);assert.equal(failed.results.at(-1).status,'skipped');
  await call('manage',{actions});
  const del={path:path+'/a',action:'delete',version};
  await call('manage',{...del,dryRun:true});await writeFile(join(dir,del.path),'changed');
  for(const dryRun of [true,false]) assert.equal((await call('manage',{...del,dryRun},true)).results[0].error.code,'VERSION_CONFLICT');
  assert.equal(await actual(del.path),'changed');
});
test('unchanged edits, failed preflight and previews preserve live cursors',async()=>{
  const path='stable';await write(path+'/a','old');await write(path+'/b','b');
  const first=await call('tree',{path,limit:1,useCursor:true});
  const {rows}=await read(path+'/a');const version=(await call('stat',{path:path+'/a'})).version;
  await edit(path+'/a',[{op:'replace',start:rows[0].anchor,content:'old'}]);
  await call('write',{files:[{path:path+'/a',content:'bad'}]},true);
  await call('manage',{action:'delete',path,recursive:true,dryRun:true});
  assert.equal((await call('stat',{path:path+'/a'})).version,version);
  assert.equal((await call('tree',{path,cursor:first.nextCursor})).entries[0].path,path+'/b');
});
test('large UTF-16 and UTF-8 reads and cursors use accurate positions after mutations',async()=>{
  const lines=Array.from({length:36000},(_,n)=>'🙂行'+n+(n%5000===0?' HIT':''));
  for (const encoding of ['utf-8-bom','utf-16be']) {
    const path='jumps/'+encoding;
    await call('write',{files:[{path,encoding,content:lines.join('\r\n')}]});
    for (const start of [35000,34000,23567,32001]) assert.equal((await read(path,{start,end:start})).rows[0].text,lines[start-1]);
    for(const regex of [false,true]) {
      const q={path,queries:['HIT'],startLine:4000,endLine:34000,regex,limit:2,beforeContext:1};
      let cursor;const seen=[];
      do {
        const page=await call('search',{...q,cursor,useCursor:true});seen.push(...page.results[0].matchLines);cursor=page.nextCursor;
      } while(cursor);
      assert.deepEqual(seen,[5001,10001,15001,20001,25001,30001]);
    }
    await edit(path,[{op:'prepend',content:'start\n'}]);
    assert.equal((await read(path,{start:34000,end:34000})).rows[0].text,lines[33998]);
  }
});


test('mixed head and tail continuation never fills a private gap',async()=>{
  const path='tailgap';await write(path,('q'.repeat(3000)+'\n').repeat(90));
  const seen=[];
  let files=[{path,start:1,end:30},{path,start:-10}];
  while(files){
    const r=await call('read',{files});
    seen.push(...r.results[0].rows.map(x=>x.line));files=r.remaining;
    assert.ok(seen.length<=40);
  }
  assert.deepEqual(seen,Array.from({length:40},(_,i)=>i<30?i+1:i+51));
});
test('JSON byte budgets keep continuations usable for escaped text',async()=>{
  const path='escaped';await write(path,('\u000b'.repeat(3500)+'!\n').repeat(45));
  let cursor,seen=0;
  do {
    const page=await call('search',{path,queries:['!'],column:true,useCursor:true,cursor});
    assert.ok(Buffer.byteLength(JSON.stringify(page))<=256*1024);
    assert.equal(page.results[0].rows.length,page.hits);
    cursor=page.nextCursor;seen+=page.hits;assert.ok(page.hits>0 && seen<=45);
  }while(cursor);
  assert.equal(seen,45);
  const batch=await call('read',{files:[{path},{path:'missing-input'}]});
  assert.ok(Buffer.byteLength(JSON.stringify(batch))<=256*1024);assert.ok(batch.nextLine>1);
  const mixed=await call('read',{files:[{path,start:1,end:1},{path:'missing-input'}]});
  assert.deepEqual(mixed.results.map(r=>r.ok),[true,false]);assert.equal(mixed.partial,true);
  assert.deepEqual(mixed.results.map(r=>r.status),['done','failed']);
});
test('occurrence totals span all batches and multiline windows exclude outside matches',async()=>{
  for(let j=0;j<3;j++)await call('write',{files:Array.from({length:24},(_,i)=>({path:'totals/'+j+'-'+i,content:'xx\nxx\nxx'}))});
  const totals=await call('search',{path:'totals',queries:['x'],countOnly:true,occurrences:true});
  assert.equal(totals.files,72);assert.equal(totals.occurrences,432);
  const q={path:'totals/0-0',queries:['xx\nxx'],startLine:2,multiline:true};
  const r=await call('search',q);assert.deepEqual(r.results[0].matchLines,[2]);
  assert.equal((await call('search',{...q,endLine:2})).hits,0);
});
test('cancel an MCP worker request and reuse the connection',async()=>{
  const path='cancel';await write(path,'hello world\n'.repeat(100000));
  const controller=new AbortController();
  const pending=client.callTool({name:'search',arguments:{path,queries:['hello'],regex:true,countOnly:true}},undefined,{signal:controller.signal});
  const timer=setTimeout(()=>controller.abort(),2);
  try {await assert.rejects(pending,/abort|cancel/i);} finally {clearTimeout(timer);}
  assert.equal((await read(path,{start:1,end:1})).rows[0].text,'hello world');
});
test('mixed insertions, replacements and deletions produce separate diff hunks',async()=>{
  const path='mixed-diff';await write(path,'1\n2\n3\n4\n5\n6\n7\n8\n9\n');
  const {rows}=await read(path);
  const edits=[{op:'insert_before',start:rows[1].anchor,content:'x\ny'},
    {op:'replace',start:rows[4].anchor,content:'z'},
    {op:'replace',start:rows[7].anchor,content:''}];
  const [r]=(await edit(path,edits,{dryRun:true})).results;
  assert.deepEqual([r.added,r.removed],[3,2]);assert.equal(r.diff.match(/^@@/gm).length,3);
  assert.doesNotMatch(r.diff,/[-+]3\n/);
});


test('overlapping tail and regular ranges resume without repeating earlier lines',async()=>{
  const path='tail-overlap';await write(path,('t'.repeat(3000)+'\n').repeat(34));
  let files=[{path,start:1,end:27},{path,start:-30}];
  const lines=[];
  while(files) {
    const response=await call('read',{files});files=response.remaining;
    lines.push(...response.results[0].rows.map(r=>r.line));assert.ok(lines.length<=34);
  }
  assert.deepEqual(lines,Array.from({length:34},(_,i)=>i+1));
});
test('live tool registry keeps eight tools and advertises new input fields',async()=>{
  const {tools}=await client.listTools();
  const expected={tree:['dirsOnly','exclude'],find:['maxDepth','modifiedAfter','modifiedBefore'],
    stat:['digest','summary'],read:['files'],search:['occurrences','startLine','endLine','beforeContext','afterContext'],
    edit:['replace_range','startColumn','endColumn','prepend','append'],write:['dryRun','encoding','eol'],manage:['dryRun','version']};
  assert.deepEqual(tools.map(t=>t.name).sort(),Object.keys(expected).sort());
  for(const tool of tools) for(const field of expected[tool.name]) {
    assert.ok(JSON.stringify(tool.inputSchema).includes(JSON.stringify(field)),tool.name+' missing '+field);
  }
});
