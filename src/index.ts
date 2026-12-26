#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { message, root } from './filesystem.ts';
import { read } from './hashline.ts';
import { write, edit } from './edit.ts';
import { tree, find, manage } from './paths.ts';
import { search } from './search.ts';

const server = new McpServer({ name: 'file-mcp', version: '0.2.0' }, {
  instructions: 'Workspace ' + root + '. Use these tools for text files. Use native tools only for non-text files. Copy N#hash anchors from read or search into edit. Never copy prefixes into content.'
});
const path = z.string().min(1).max(4096).describe('Workspace-relative path');
const patterns = z.array(z.string().min(1).max(512)).min(1).max(32)
  .describe('Workspace-relative globs, e.g. **/*.vue');
const key = z.string().regex(/^[1-9]\d*#[0-9a-f]{4}$/);
const content = z.string();
const change = z.strictObject({
  op: z.enum(['replace','insert_before','insert_after']), start: key, end: key.optional(), content
});
const debug = process.env.FILE_MCP_DEBUG === '1';

// Serialize mutations in this process. Readers validate metadata across each read.
let queue = Promise.resolve();
function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  fn: (args: z.output<z.ZodObject<S>>) => Promise<string>,
  mutating = false
) {
  const inputSchema = z.strictObject(shape);
  const annotations = { readOnlyHint: !mutating, destructiveHint: mutating, openWorldHint: false };
  server.registerTool<{}, z.ZodObject<z.ZodRawShape>>(
    name, { description, inputSchema, annotations }, async args => {
      const execute = () => fn(args as z.output<z.ZodObject<S>>);
      const started = performance.now();
      let success = false, bytes = 0;
      try {
        const task = mutating ? queue.then(execute) : execute();
        if (mutating) queue = task.then(() => {}, () => {});
        const text = await task;
        success = true;
        if (debug) bytes = Buffer.byteLength(text);
        return { content: [{ type: 'text' as const, text }] };
      } catch (err) {
        return { isError: true, content: [{ type: 'text' as const, text: message(err) }] };
      } finally {
        if (debug) {
          const input = args as {files?: unknown[], queries?: unknown[]};
          console.error(JSON.stringify({tool:name,success,ms:+(performance.now()-started).toFixed(3),
            bytes,files:input.files?.length,queries:input.queries?.length}));
        }
      }
    }
  );
}

tool('read', 'Read text files as N#hash|line. Inclusive 1-based ranges, merged per file. Set start=end for long lines. Negative start reads the last N lines. For binary files use native tools.', {
  files: z.array(z.strictObject({
    path,
    start: z.int().min(-2000).refine(n => n !== 0).optional(),
    end: z.int().positive().optional()
  })).min(1).max(32)
}, read);

tool('tree', 'Show directory structure. Depth 1 lists one level. Default depth 2.', {
  path: path.optional(), depth: z.int().min(1).max(64).optional()
}, tree);

tool('find', 'Find file paths by glob. For contents use search.', {
  pattern: patterns, path: path.optional(), limit: z.int().positive().max(2000).optional()
}, find);

tool('search', 'Find text lines matching ANY query, literal by default. Results include anchors usable by edit. filesOnly lists paths. offset skips matching lines or files.', {
  queries: z.array(z.string().min(1).max(4096)).min(1).max(64),
  path: path.optional(),
  include: patterns.optional(),
  filesOnly: z.boolean().optional(),
  offset: z.int().nonnegative().optional(),
  regex: z.boolean().optional(),
  ignoreCase: z.boolean().optional(),
  context: z.int().min(0).max(20).optional(),
  limit: z.int().min(1).max(2000).optional()
}, search);

tool('edit', 'Edit text by exact N#hash anchors from read/search. Replace start through optional end (inclusive), empty content deletes. Group edits per file using original anchors. Review conflict context before retrying. Omit prefixes from content.', {
  files: z.array(z.strictObject({ path, edits: z.array(change).min(1).max(500) })).min(1).max(32)
}, edit, true);

tool('write', 'Create text files and missing parents in a single batch, or fill empty files. Use edit for non-empty files.', {
  files: z.array(z.strictObject({ path, content })).min(1).max(32)
}, write, true);

tool('manage', 'Create directories, move or copy text files or text-only directories, delete text files or empty directories. Supply to only for move/copy.', {
  action: z.enum(['mkdir', 'delete', 'move', 'copy']), path, to: path.optional()
}, async ({ action, path, to }) => {
  if (action === 'move' || action === 'copy') {
    if (!to) throw Error('Destination to is required');
    return manage({ action, path, to });
  }
  if (to) throw Error('Unexpected destination');
  return manage({ action, path });
}, true);

await server.connect(new StdioServerTransport());
