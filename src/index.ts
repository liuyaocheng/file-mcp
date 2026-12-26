#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { root } from './filesystem.ts';
import { BatchError, problem, describe, invalidatePages, type Reply } from './result.ts';
import { read } from './hashline.ts';
import { write, edit } from './edit.ts';
import { tree, find, manage, stat } from './paths.ts';
import { search } from './search.ts';
import { withinRequest, checkCancelled } from './request.ts';

const server = new McpServer({ name: 'file-mcp', version: '0.2.0' }, {
  instructions: 'Workspace ' + root + '. Use these tools for text files. Use native tools for non-text content. Copy N#hash anchors from read, search or edit. Never copy prefixes into content.'
});
const path = z.string().min(1).max(4096).describe('Workspace-relative path');
const patterns = z.array(z.string().min(1).max(512)).min(1).max(32)
  .describe('Workspace-relative globs, e.g. **/*.vue');
const key = z.string().regex(/^[1-9]\d*#[0-9a-f]{4}$/);
const content = z.string();
const page = {offset:z.int().nonnegative().optional(),limit:z.int().positive().max(2000).optional(),
  useCursor:z.boolean().optional().describe('Request a single-use cursor instead of rescanning prior entries'),
  cursor:z.string().min(1).max(128).optional().describe('Repeat filters, omit offset. Valid for 2 minutes.')};
const compact=z.boolean().optional().describe('Prefer a short success summary');
const column = z.int().nonnegative().describe('Zero-based Unicode code point offset in the original line');
const change = z.union([
  z.strictObject({op:z.literal('replace'),start:key,end:key.optional(),content}),
  z.strictObject({op:z.enum(['insert_before','insert_after']),start:key,content:content.min(1)}),
  z.strictObject({op:z.literal('replace_columns'),start:key,column,length:z.int().nonnegative(),content:content.regex(/^[^\r\n]*$/)}),
  z.strictObject({op:z.literal('replace_range'),start:key,end:key,startColumn:column,endColumn:column,content}),
  z.strictObject({op:z.enum(['append','prepend']),content:content.min(1)}),
  z.strictObject({op:z.literal('replace_text'),oldText:z.string().min(1),newText:content,expectedCount:z.int().positive()})
]);
const debug = process.env.FILE_MCP_DEBUG === '1';

// Serialize mutations in this process. Readers validate metadata across each read.
let queue = Promise.resolve();
function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  fn: (args: z.output<z.ZodObject<S>>) => Promise<Reply>,
  mutating = false
) {
  const inputSchema = z.strictObject({...shape,format:z.enum(['text','json']).optional().describe('JSON also returns structuredContent')});
  const annotations = { readOnlyHint: !mutating, destructiveHint: mutating, openWorldHint: false };
  server.registerTool<{}, z.ZodObject<z.ZodRawShape>>(
    name, { description, inputSchema, annotations }, async (args,extra) => {
      const {format,...input}=args as Record<string,unknown>;
      const state={signal:extra.signal,json:format==='json',changed:false};
      const execute = () => withinRequest(state,async()=>{
        checkCancelled();
        try {return await fn(input as z.output<z.ZodObject<S>>);}
        finally {if (state.changed) invalidatePages();}
      });
      const started = performance.now();
      let success = false, bytes = 0;
      try {
        const task = mutating ? queue.then(execute) : execute();
        if (mutating) queue = task.then(() => {}, () => {});
        const result = await task;
        success = !result.failed;
        const items=result.data.results as {ok?:boolean,error?:unknown,status?:string}[]|undefined;
        for (const item of items??[]) {
          item.ok??=!item.error && item.status!=='skipped';
          item.status??=item.ok?'done':'failed';
        }
        const partial=items?.some(r=>!r.ok) && items.some(r=>r.ok);
        const structuredContent={ok:success,...result.data,...(partial?{partial:true}:{})};
        const text=format==='json'?JSON.stringify(structuredContent):result.text;
        if (debug) bytes = Buffer.byteLength(text);
        return {content:[{type:'text' as const,text}],isError:!success,
          ...(format==='json'?{structuredContent}:{})};
      } catch (err) {
        const error=problem(err);
        const completed=err instanceof BatchError?err.completed:0;
        const files=input.files as {path:string}[]|undefined;
        const results=mutating && files?.map(({path},i)=>({path,ok:i<completed,status:i<completed?'written':'not_written'}));
        const structuredContent={ok:false,error,...(results?{results}:{}),...(completed?{partial:true}:{})};
        const text=format==='json'?JSON.stringify(structuredContent):describe(err);
        return {isError:true,content:[{type:'text' as const,text}],...(format==='json'?{structuredContent}:{})};
      } finally {
        if (debug) {
          const input = args as {files?: unknown[], queries?: unknown[]};
          console.error(JSON.stringify({tool:name,success,ms:+(performance.now()-started).toFixed(3),
            rss:process.memoryUsage.rss(),maxRSS:process.resourceUsage().maxRSS,bytes,files:input.files?.length,queries:input.queries?.length}));
        }
      }
    }
  );
}

tool('read', 'Read inclusive 1-based ranges with N#hash anchors. Negative start reads tail. Segments require start=end and zero-based code point column. JSON remaining resumes clipped ranges, nextColumn continues a segment.', {
  files: z.array(z.strictObject({
    path,
    start: z.int().min(-2000).refine(n => n !== 0).optional(),
    end: z.int().positive().optional(),
    column: column.optional(), length:z.int().positive().max(8192).optional()
  })).min(1).max(32)
}, read);

tool('tree', 'List directory entries depth-first. Default depth 2, limit 300. Filter by exclude globs or dirsOnly before pagination.', {
  path:path.optional(), depth: z.int().min(1).max(64).optional(),exclude:patterns.optional(),dirsOnly:z.boolean().optional(), ...page
}, tree);

tool('find', 'Find paths by workspace globs, maxDepth and inclusive ISO timestamps modifiedAfter/modifiedBefore. Exclude wins. Size in bytes. Default file type, limit 200.', {
  maxDepth:z.int().min(1).max(256).optional(),modifiedAfter:z.iso.datetime({offset:true}).optional(),modifiedBefore:z.iso.datetime({offset:true}).optional(),
  pattern: patterns, path: path.optional(), ...page, exclude:patterns.optional(),ignoreCase:z.boolean().optional(),
  type:z.enum(['file','directory','all']).optional(),minSize:z.int().nonnegative().optional(),maxSize:z.int().nonnegative().optional(),
  sort:z.enum(['path','size','mtime']).optional(),order:z.enum(['asc','desc']).optional()
}, find);

tool('stat', 'Supply path or paths. File version, mode, size, mtime. details inspects text. digest returns SHA-256 of file bytes. summary totals visible directory contents.', {
  digest:z.boolean().optional(),summary:z.boolean().optional(),path:path.optional(), paths:z.array(path).min(1).max(32).optional(),details:z.boolean().optional()
}, stat);

tool('search', 'Match any query, or all on one starting line with matchAll. startLine/endLine inclusive. beforeContext/afterContext override context. occurrences counts non-overlapping matches per file for one single-line query. countOnly omits pagination. column uses Unicode code points. Multiline spans lines in one file.', {
  startLine:z.int().positive().optional(),endLine:z.int().positive().optional(),occurrences:z.boolean().optional(),
  beforeContext:z.int().min(0).max(20).optional(),afterContext:z.int().min(0).max(20).optional(),
  queries: z.array(z.string().min(1).max(4096)).min(1).max(64),
  path: path.optional(),
  include: patterns.optional(), exclude: patterns.optional(),
  filesOnly: z.boolean().optional(),
  regex: z.boolean().optional(),
  ignoreCase: z.boolean().optional(),
  context: z.int().min(0).max(20).optional(),
  wholeWord:z.boolean().optional(), countOnly:z.boolean().optional(), maxPerFile:z.int().positive().optional(),
  matchAll:z.boolean().optional(), multiline:z.boolean().optional(), column:z.boolean().optional(), compact, ...page
}, search);

tool('edit', 'Use original N#hash anchors. replace_range spans full anchors from startColumn inclusive to endColumn exclusive (Unicode code points). replace_columns accepts segments. For append/prepend or replace_text read first or pass version. replace_text requires expectedCount. dryRun previews changes.', {
  files: z.array(z.strictObject({ path,version:z.string().min(1).optional(), edits: z.array(change).min(1).max(500) })).min(1).max(32),
  dryRun:z.boolean().optional(),preview:z.int().min(0).max(2000).optional(),compact
}, edit, true);

tool('write', 'Create new or fill empty text files, optional per-file encoding and eol. dryRun preflights without writing. Use edit for nonempty files.', {
  dryRun:z.boolean().optional(),files: z.array(z.strictObject({path,content,encoding:z.enum(['utf-8','utf-8-bom','utf-16le','utf-16be']).optional(),eol:z.enum(['LF','CRLF']).optional()})).min(1).max(32),compact
}, write, true);

const action=z.enum(['mkdir','delete','move','copy','chmod']);
const options={version:z.string().min(1).optional(),to:path.optional(),createParents:z.boolean().optional(),recursive:z.boolean().optional(),executable:z.boolean().optional()};
tool('manage', 'Single or ordered actions stop on failure. dryRun simulates the batch. Optional version guards source files. Move/copy accept to and createParents. chmod needs executable. Recursive deletion requires a validated text-only tree.', {
  dryRun:z.boolean().optional(),
  action:action.optional(),path:path.optional(),...options,compact,
  actions:z.array(z.strictObject({action,path,...options})).min(1).max(32).optional()
},manage,true);

await server.connect(new StdioServerTransport());
