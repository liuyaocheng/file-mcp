import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const dir = await mkdtemp(join(tmpdir(), 'file-mcp-bench-'));
const client = new Client({name:'benchmark',version:'1'});
const samples = Number(process.argv[2] ?? 20);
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
  for(let i=0;i<512;i+=16) await Promise.all(Array.from({length:16},(_,j)=>
    writeFile(join(dir,'src',String(i+j)+'.js'), body+((i+j)%32===0?'// needle 目标\n':''))));
  await writeFile(join(dir,'edit.txt'),'first\n');
  await client.connect(transport);
  const {tools}=await client.listTools();
  const modern = !!tools.find(t=>t.name==='write').inputSchema.properties.files;
  console.log(process.version, {modern,samples,files:512,bytes:Buffer.byteLength(body)*512+16*Buffer.byteLength('// needle 目标\n')});
  const file={path:'src/0.js'};
  const ranges=Array.from({length:10},(_,i)=>({...file,start:1+i*20,end:5+i*20}));
  await run('read 10 ranges',()=>call('read',{files:ranges}));
  await run('find',()=>call('find',{path:'src',pattern:['**/*.js'],limit:600}));
  for(const [name,queries] of [['miss',['absent']],['multi',['needle','未命中','pending']]]) {
    await run(name,async()=>{
      const result=await call('search',{path:'src',queries});
      if(!result.includes((name==='miss'?0:16)+' matching lines'))throw Error(result.slice(-200));
    });
  }
  if(modern) await run('filesOnly',()=>call('search',{path:'src',queries:['item'],filesOnly:true,limit:600}));
  let serial=0;
  await run('create 6',async()=>{
    const files=Array.from({length:6},()=>({path:'new'+serial++,content:'ok'}));
    if(modern) await call('write',{files});
    else for(const f of files)await call('write',f);
  });
  let anchor=(await call('read',{files:[{path:'edit.txt'}]})).match(/1#\w+/)[0];
  await run('edit',async()=>{
    const op={start:anchor,content:'v'+serial++};
    const edits=[modern?{op:'replace',...op}:{replace:op}];
    anchor=(await call('edit',{files:[{path:'edit.txt',edits}]})).match(/1#\w+/)[0];
  });
} finally {
  await client.close();
  await rm(dir,{recursive:true,force:true});
}
