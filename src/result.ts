import { randomUUID } from 'node:crypto';
import { message } from './filesystem.ts';

export type Data = Record<string,unknown>;
export type Reply = {text:string,data:Data,failed?:boolean};
export function reply(text:string,data:Data,failed=false):Reply { return {text,data,failed}; }
export class BatchError extends Error {
  readonly code:string;
  readonly completed:number;
  constructor(err:unknown,done:string[]) {
    super(message(err)+'\nAlready written: '+(done.join(', ')||'none'));
    this.code=problem(err).code;
    this.completed=done.length;
  }
}
export function problem(err:unknown) {
  const reason=message(err);
  const native=(err as NodeJS.ErrnoException)?.code;
  const code=reason.match(/^\[([A-Z_]+)\]/)?.[1] ?? native ?? (
    /VERSION_CONFLICT/.test(reason)?'VERSION_CONFLICT':
    /REGEX_TIMEOUT/.test(reason)?'REGEX_TIMEOUT':
    /Outside workspace|Reserved path|Links and special|workspace root/.test(reason)?'PATH_DENIED':
    /Overlapping|Conflicting/.test(reason)?'OVERLAP':
    /file exceeds|batch.*exceeds|limit is|input exceeds|line exceeds/i.test(reason)?'TOO_LARGE':
    /not empty|already exists|Destination exists/.test(reason)?'EXISTS':'INVALID_REQUEST');
  const hints:Record<string,string>={
    CANCELLED:'Retry only if the request is still needed.',
    ENOTEMPTY:'Review directory contents before requesting recursive deletion.',
    UNSUPPORTED_ENCODING:'Use UTF-8 or BOM-marked UTF-16 text.',
    REGEX_TIMEOUT:'Narrow the search or simplify the expression.',
    VERSION_CONFLICT:'Read the current version and review before retrying.',
    COUNT_MISMATCH:'Check oldText and expectedCount against current content.',
    INVALID_CURSOR:'Restart pagination or resume using offset.',
    BINARY_FILE:'Use a native tool for non-text content.',
    PATH_DENIED:'Choose a regular path inside the workspace.',
    OVERLAP:'Combine or separate overlapping changes.',
    ENOENT:'Check path and parent directory.', EXISTS:'Use edit or choose a new path.',
    TOO_LARGE:'Reduce the file, batch or query size.'
  };
  return {code,message:reason.replace(/^\[[A-Z_]+\]\s*/,''),hint:hints[code]??'Check arguments and file state before retrying.'};
}
export function describe(err:unknown) {
  const p=problem(err);
  return '['+p.code+'] '+p.message.trimEnd()+'\n'+p.hint;
}
export type Page = {limit?:number,offset?:number,useCursor?:boolean,cursor?:string};
type Marker = {query:string,expires:number,offset:number,state:unknown,timer:NodeJS.Timeout};
const cursors=new Map<string,Marker>();
let generation=0;
function discard(token:string) {
  clearTimeout(cursors.get(token)?.timer);
  cursors.delete(token);
}
export function invalidatePages() {
  generation++;
  for (const token of cursors.keys()) discard(token);
}
export function pagination<T>(tool:string,args:Page) {
  const {limit,offset=0,useCursor,cursor,...filters}=args;
  const query=tool+JSON.stringify(Object.entries(filters).sort(([a],[b])=>a.localeCompare(b)));
  const prior=cursor?cursors.get(cursor):undefined;
  const epoch=generation;
  if (cursor) {
    if (!prior || prior.expires<Date.now() || prior.query!==query || args.offset!==undefined)
      throw Error('[INVALID_CURSOR] Expired or mismatched cursor. Repeat filters and omit offset.');
    discard(cursor);
  }
  const start=prior?.offset??offset;
  function next(count:number,state:T) {
    const nextOffset=start+count;
    let nextCursor:string|undefined;
    if ((useCursor || cursor) && epoch===generation) {
      while (cursors.size>=16) discard(cursors.keys().next().value!);
      const token=randomUUID();
      nextCursor=token;
      const timer=setTimeout(()=>discard(token),120000).unref();
      cursors.set(token,{query,offset:nextOffset,state,expires:Date.now()+120000,timer});
    }
    const notice='[LIMIT] continue with offset='+nextOffset+(nextCursor?' cursor='+nextCursor:'');
    return {notice,nextOffset,nextCursor};
  }
  return {start,state:prior?.state as T|undefined,next};
}
