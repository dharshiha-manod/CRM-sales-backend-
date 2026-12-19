import { AsyncLocalStorage } from 'node:async_hooks';

/** One small store per HTTP request. `logged` flips to true when a module writes its own Activity Log entry. */
export interface ActivityContext { logged: boolean }

const storage = new AsyncLocalStorage<ActivityContext>();
export const runWithActivityContext = <T>(ctx: ActivityContext, fn: () => T): T => storage.run(ctx, fn);
export const getActivityContext = (): ActivityContext | undefined => storage.getStore();