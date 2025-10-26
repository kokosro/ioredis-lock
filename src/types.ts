import Redis, { RedisOptions } from "ioredis";

declare module 'ioredis' {
  interface RedisCommander<Context> {
    acquireLock(key: string, lockValue: string, ttl: number): Promise<number>;
    releaseLock(key: string, lockValue: string): Promise<number>;
  }
}

export type CreateLockServiceOptions = {
  connection?: Redis | RedisOptions;
  frequencyMilliseconds?: number;
  ttlSeconds?: number;
  maxWaitMilliseconds?: number;
  verbose?: boolean;
  namespacePrefix?: string;
  keySeparator?: string;
}


export type LockService = {
  acquireLock: (key: string) => Promise<() => Promise<number>>;
  exclusiveSet: <T extends any = any>(key: string, fn: (value: T) => Promise<any>) => Promise<any>;
  exclusiveRun: <T extends any = any>(key: string, fn: () => Promise<T | undefined>) => Promise<T | undefined>;
}