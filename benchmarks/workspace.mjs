import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const dir = await mkdtemp(join(tmpdir(), 'file-mcp-bench-'));
const client = new Client({name:'benchmark',version:'1'});
const samples = Number(process.argv[2] ?? 20);
const count = Number(process.argv[3] ?? 512);
if (!Number.isSafeInteger(count) || count<1 || !Number.isSafeInteger(samples) || samples<1) throw Error('Expected positive sample and file counts');
const matches=Math.ceil(count/32);
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const transport = new StdioClientTransport({command:process.execPath, args:[entry,dir],
  env:{FILE_MCP_DEBUG:'1'},stderr:'pipe'});
const timings = [];
let rest = '';
transport.stderr.on('data', chunk => {
  const lines = (rest+chunk).split('\n');
  rest = lines.pop();
  for (const line of lines) {
    if (line.startsWith('{')) timings.push(JSON.parse(line));
    else console.error(line);
  }
});
async function call(name, args) {
  const r = await client.callTool({name,arguments:args});
  if (r.isError) throw Error(r.content[0].text);
  return r.content[0].text;
}
const percentile = (values,p) => values.length ? values.sort((a,b)=>a-b)[Math.ceil(values.length*p)-1].toFixed(2) : '-';
async function run(name, fn) {
  for(let i=0;i<3;i++) await fn();
  const times = [];
  const start = timings.length;
  for(let i=0;i<samples;i++) {
    const t=performance.now();
    await fn();
    times.push(performance.now()-t);
  }
  await new Promise(resolve=>setImmediate(resolve));
  const server = timings.slice(start).map(t=>t.ms);
  console.log(name, 'rtt p50/p95',percentile(times,.5),percentile(times,.95),
    'server p50',server.length===samples?percentile(server,.5):'-');
}
try {
  const body = 'const item = { title: "测试项目", completed: false, id: 1000 };\n'.repeat(240);
  await mkdir(join(dir,'src'));
  for(let i=0;i<count;i+=16) await Promise.all(Array.from({length:Math.min(16,count-i)},(_,j)=>
    writeFile(join(dir,'src',String(i+j)+'.js'), body+((i+j)%32===0?'// needle 目标\n':''))));
  await writeFile(join(dir,'edit.txt'),'first\n');
  await client.connect(transport);
  const {tools}=await client.listTools();
  if (tools.length!==8) throw Error('Expected exactly eight tools');
  console.log(process.version, {samples,files:count,bytes:Buffer.byteLength(body)*count+matches*Buffer.byteLength('// needle 目标\n')});
  const file={path:'src/0.js'};
  const ranges=Array.from({length:10},(_,i)=>({...file,start:1+i*20,end:5+i*20}));
  await run('read 10 ranges',()=>call('read',{files:ranges}));
  await writeFile(join(dir,'wide.txt'),'🙂'.repeat(500000)+'end');
  await run('read indexed column',async()=>{
    const result=await call('read',{files:[{path:'wide.txt',start:1,end:1,column:500000,length:3}]});
    if (!result.includes('|end\n')) throw Error('Incorrect segment');
  });
  const big='jump.txt';
  await writeFile(join(dir,big),'文字🙂 row\n'.repeat(200000)+'last row\n');
  await run('read indexed line 200001',async()=>{
    const s=await call('read',{files:[{path:big,start:200001,end:200001}]});
    if(!s.includes('|last row')) throw Error('Wrong line after seek');
  });
  await run('search next page near EOF',async()=>{
    const q={path:big,queries:['row'],startLine:199995,limit:3,format:'json'};
    const page=JSON.parse(await call('search',{...q,useCursor:true}));
    const next=JSON.parse(await call('search',{...q,cursor:page.nextCursor}));
    if(next.results[0].matchLines.join()!=='199998,199999,200000') throw Error('Incomplete search page');
  });
  await run('find top 10',async()=>{
    const page=JSON.parse(await call('find',{path:'src',pattern:['**/*.js'],sort:'path',order:'desc',limit:10,format:'json'}));
    if(page.entries.length!==Math.min(10,count)) throw Error('Incomplete sorted page');
  });
  await run('find all via cursor',async()=>{
    let cursor,seen=0;
    do {
      const page=JSON.parse(await call('find',{path:'src',pattern:['**/*.js'],limit:600,useCursor:true,cursor,format:'json'}));
      seen+=page.entries.length;
      cursor=page.nextCursor;
    } while (cursor);
    if (seen!==count) throw Error('Incomplete listing: '+seen);
  });
  for(const [name,queries] of [['miss',['absent']],['multi',['needle','未命中','pending']]]) {
    await run(name,async()=>{
      const result=await call('search',{path:'src',queries,countOnly:true});
      if(!result.startsWith((name==='miss'?0:matches)+' matching lines'))throw Error(result.slice(-200));
    });
  }
  await run('filesOnly total',async()=>{
    const result=await call('search',{path:'src',queries:['item'],filesOnly:true,countOnly:true});
    if(result!==count+' matching files') throw Error(result);
  });
  let serial=0;
  await run('create 6',async()=>{
    const files=Array.from({length:6},()=>({path:'new'+serial++,content:'ok'}));
    await call('write',{files});
  });
  let anchor=(await call('read',{files:[{path:'edit.txt'}]})).match(/1#\w+/)[0];
  await run('edit',async()=>{
    const op={start:anchor,content:'v'+serial++};
    const edits=[{op:'replace',...op}];
    anchor=(await call('edit',{files:[{path:'edit.txt',edits}]})).match(/1#\w+/)[0];
  });
  console.log('server peak RSS MiB', (Math.max(...timings.map(t=>t.maxRSS))/1024).toFixed(1));
} finally {
  await client.close();
  await rm(dir,{recursive:true,force:true});
}
