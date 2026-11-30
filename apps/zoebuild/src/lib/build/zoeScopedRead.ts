/** Component-local read coalescing, not an authorization or persistent cache.
 * Keys include project, scope epoch and source version. Callers release after
 * consuming a result; failures are never retained. Old releases cannot clear
 * a newer read. Activation still requires the caller's exact source fence.
 */
export function createZoeScopedRead<T>() {
  const pending = new Map<string, Promise<T>>();
  function release(key:string,promise:Promise<T>) {
    if (pending.get(key) === promise) pending.delete(key);
  }
  function read(key:string,load:()=>Promise<T>):Promise<T> {
    const prior = pending.get(key);
    if (prior) return prior;
    const promise = Promise.resolve().then(load);
    pending.set(key,promise);
    void promise.catch(() => release(key,promise));
    return promise;
  }
  return {read,release};
}
