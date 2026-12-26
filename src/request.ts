import { AsyncLocalStorage } from 'node:async_hooks';

// The request follows asynchronous scans without becoming part of a cursor.
const requests=new AsyncLocalStorage<{signal:AbortSignal,json:boolean,changed:boolean}>();
export const withinRequest=requests.run.bind(requests);
export function signal() {return requests.getStore()?.signal;}
export function checkCancelled() {if(signal()?.aborted) throw Error('[CANCELLED] Request cancelled');}
export function changed() {const req=requests.getStore();if(req) req.changed=true;}
export function jsonMode() {return requests.getStore()?.json===true;}
export const jsonBudget=256*1024;
export function jsonBytes(value:unknown) {return Buffer.byteLength(JSON.stringify(value));}
