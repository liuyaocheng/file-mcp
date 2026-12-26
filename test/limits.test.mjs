import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('parallel search respects the global limit and read returns one continuation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'file-mcp-limits-'));
  const client = new Client({ name: 'limits', version: '1' });
  t.after(async () => {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });
  const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry, dir] }));
  async function call(name, args) {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, r.content[0].text);
    return r.content[0].text;
  }
  await call('write', { files:[{ path: 'a', content: 'hit' }] });
  await call('write', { files:[{ path: 'b', content: 'hit\nhit\nhit' }] });
  const search = await call('search', { queries: ['hit'], limit: 2 });
  assert.equal(search.match(/[|]hit/g).length, 2);
  assert.match(search, /2 matching lines in 2 files/);
  const path = 'wide';
  await call('write', { files:[{ path, content: ('a'.repeat(1024) + '\n').repeat(100) }] });
  const page = await call('read', { files: [{ path }] });
  const markers = [...page.matchAll(/read from line (\d+)/g)];
  assert.equal(markers.length, 1);
  const start = Number(markers[0][1]);
  assert.equal(start, page.match(/^\d+#/gm).length + 1);
  const next = await call('read', { files: [{ path, start }] });
  assert.ok(next.includes('\n' + start + '#'));
});
