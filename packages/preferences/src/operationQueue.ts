/** Serialize network operations and invalidate stale results as soon as local intent changes. */
export function createPreferenceOperationQueue(){
 let revision=0;
 let tail:Promise<void>=Promise.resolve();
 let pending=0;
 return {
  version:()=>revision,
  invalidate:()=>++revision,
  isCurrent:(version:number)=>version===revision,
  busy:()=>pending>0,
  enqueue<T>(operation:()=>Promise<T>):Promise<T>{
    pending++;
    const result=tail.then(operation);
    tail=result.then(()=>{pending--;},()=>{pending--;});
    return result;
  },
 };
}
