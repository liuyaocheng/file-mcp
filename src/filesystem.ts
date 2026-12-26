import * as fs from 'node:fs/promises';
import path from 'node:path';
import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';

export const root = await fs.realpath(process.argv[2] ?? process.cwd());
if (!(await fs.stat(root)).isDirectory()) throw Error('Expected a workspace directory');
export const rel = (file: string) => path.relative(root, file).split(path.sep).join('/') || '.';
export const message = (err: unknown) => err instanceof Error ? err.message : String(err);
export const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';
export const privateName = (name: string) => /^\.git$|^\.file-mcp-tmp-/i.test(name);

// Check each existing component, including parents of a new file. Never resolve links.
export async function resolve(input: string, createParents = false) {
  if (!input || /[\x00-\x1f]/.test(input)) throw Error('Invalid path');
  const target = path.resolve(root, input);
  const local = path.relative(root, target);
  if (!local) return root;
  if (local === '..' || local.startsWith('..' + path.sep) || path.isAbsolute(local)) throw Error('Outside workspace');
  let current = root;
  for (const part of local.split(path.sep)) {
    if (privateName(part) || (process.platform === 'win32' && /:|[. ]$/.test(part))) throw Error('Reserved path');
    current = path.join(current, part);
    let st = await fs.lstat(current).catch(e => { if (!missing(e)) throw e; });
    if (!st && current !== target && createParents) {
      await fs.mkdir(current);
      st = await fs.lstat(current);
    }
    if (!st) continue;
    if (!st.isDirectory() && !st.isFile()) throw Error('Links and special files are not supported');
    if (current !== target && !st.isDirectory()) throw Error('Expected a directory');
  }
  return target;
}

export function textPath(file: string) {
  if (/\.(png|jpe?g|webp|avif|gif|ico|bmp|tiff?|heic|pdf|docx?|pptx?|xlsx?|zip|gz|bz2|xz|7z|rar|jar|class|exe|dll|dylib|so|wasm|mp[34]|wav|flac|mov|woff2?|ttf|otf)$/i.test(file)) binary();
}
function binary(): never {
  throw Error('[BINARY_FILE] Use a native tool for this non-text file. Do not retry with file-mcp.');
}
export function validText(text: string) {
  if (/[\u0000-\u0008\u000e-\u001a\u001c-\u001f]/.test(text) || !text.isWellFormed()) binary();
}
function encoding(buf: Buffer) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return 'utf-16le';
  if (buf[0] === 0xfe && buf[1] === 0xff) return 'utf-16be';
  return 'utf-8';
}
function decode(decoder: TextDecoder, buf: Buffer, stream = false) {
  let value: string;
  try { value = decoder.decode(buf, {stream}); }
  catch { throw Error('[UNSUPPORTED_ENCODING] Expected UTF-8 or UTF-16 with BOM.'); }
  validText(value);
  return value;
}
export async function stamp(file: string) {
  const s = await fs.lstat(file, {bigint:true});
  if (!s.isFile()) throw Error('Expected a regular file');
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
}
export async function verify(file: string, expected: string) {
  if (await stamp(file) !== expected) throw Error('VERSION_CONFLICT: re-read ' + rel(file) + ' before editing.');
}

// Stream large files. Small files take one read and a single decode.
export async function* chunks(file: string, needles?: Buffer[]) {
  textPath(file);
  const handle = await fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const size = (await handle.stat()).size;
    if (size <= 256 * 1024) {
      const buf = await handle.readFile();
      const enc = encoding(buf);
      // A missing UTF-8 literal can be rejected without building any strings or line arrays.
      if (needles && enc === 'utf-8' && !needles.some(needle=>buf.includes(needle))) {
        if (!isUtf8(buf)) throw Error('[UNSUPPORTED_ENCODING] Expected UTF-8 or UTF-16 with BOM.');
        return;
      }
      yield decode(new TextDecoder(enc, {fatal:true}), buf);
      return;
    }
    let decoder: TextDecoder | undefined;
    for await (const buf of handle.createReadStream({autoClose:false, highWaterMark:128 * 1024})) {
      decoder ??= new TextDecoder(encoding(buf), {fatal:true});
      yield decode(decoder, buf, true);
    }
    if (decoder) yield decode(decoder, Buffer.alloc(0));
  } finally { await handle.close(); }
}
export async function* blocks(file: string, needles?: Buffer[]) {
  let rest = '';
  for await (const chunk of chunks(file,needles)) {
    const lines = chunk.split('\n');
    if (rest) lines[0]=rest+lines[0];
    rest = lines.pop()!;
    if (rest.length > 32 * 1024 * 1024) throw Error('Line exceeds 32 Mi UTF-16 code units');
    yield lines;
  }
  if (rest) yield [rest];
}
export async function document(file: string) {
  textPath(file);
  const version = await stamp(file);
  const stat = await fs.lstat(file);
  if (stat.nlink !== 1) throw Error('Cannot edit a multiply linked file');
  if (stat.size > 32 * 1024 * 1024) throw Error('Edit limit is 32 MiB');
  const raw = await fs.readFile(file);
  const enc = encoding(raw);
  const text = decode(new TextDecoder(enc, {fatal:true}), raw);
  const bom = raw.subarray(0, enc !== 'utf-8' ? 2 : raw.subarray(0,3).equals(Buffer.from([239,187,191])) ? 3 : 0);
  const encode = (next: string) => {
    validText(next);
    const bytes = Buffer.from(next, enc === 'utf-8' ? 'utf8' : 'utf16le');
    return Buffer.concat([bom, enc === 'utf-16be' ? bytes.swap16() : bytes]);
  };
  return {file, version, text, encode, mode:stat.mode & 0o777};
}
export async function commit(file: string, data: Buffer, prior?: {version:string,mode:number}) {
  const tmp = path.join(path.dirname(file), '.file-mcp-tmp-' + randomUUID());
  const handle = await fs.open(tmp, 'wx', prior?.mode ?? 0o666);
  try {
    try {
      await handle.writeFile(data);
      if (prior) await handle.chmod(prior.mode);
    } finally { await handle.close(); }
    await resolve(file);
    if (prior) {
      await verify(file, prior.version);
      await fs.rename(tmp, file);
    } else await fs.link(tmp, file); // publish only if the destination is still absent
  } finally { await fs.unlink(tmp).catch(() => {}); }
}
