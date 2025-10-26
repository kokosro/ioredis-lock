import Redis from "ioredis";
import { CreateLockServiceOptions, LockService } from "./types";
import { v4 as uuidv4 } from "uuid";
export * from "./types";
const defineFunction_acquireLock = async (redis: Redis): Promise<Redis> => {
  redis.defineCommand("acquireLock", {
    numberOfKeys: 1,
    lua: `
-- acquireLock
-- ARGV[1] - lock value
-- ARGV[2] - ttl
-- KEYS[1] - lock key
local lockValue = ARGV[1]
local ttl = tonumber(ARGV[2])
if redis.call('EXISTS', KEYS[1]) == 0 then
  redis.call('SET', KEYS[1], lockValue, 'EX', ttl)
  return 1
end
return 0
    `
  });
  return redis;
}

const defineFunction_releaseLock = async (redis: Redis): Promise<Redis> => {
  redis.defineCommand("releaseLock", {
    numberOfKeys: 1,
    lua: `
    -- releaseLock
    -- ARGV[1] - lock value
    -- KEYS[1] - lock key
    local lockValue = ARGV[1]
    if redis.call('GET', KEYS[1]) == lockValue then
      redis.call('DEL', KEYS[1])
      return 1
    end
    return 0
    `
  });
  return redis;
}

const defineLockFunctions = async (redis: Redis): Promise<Redis> => {
  return await ([
    defineFunction_acquireLock,
    defineFunction_releaseLock,
  ].reduce(async (redis, defineFunction) => {
    return await defineFunction(await redis);
  }, Promise.resolve(redis)));
}

export const createLockService = async (options: CreateLockServiceOptions): Promise<LockService> => {
  let redis: Redis;
  if (options.connection) {
    if ((options.connection instanceof Redis)) {
      redis = options.connection;
    } else {
      // options.connection is RedisOptions
      redis = new Redis(options.connection);
    }
  } else {
    redis = new Redis();
  }
  redis = await defineLockFunctions(redis);
  const frequencyMilliseconds = options.frequencyMilliseconds ?? 1000;
  const ttl = options.ttlSeconds ?? 10;
  const maxWaitMilliseconds = options.maxWaitMilliseconds ?? 10000;
  const namespacePrefix = options.namespacePrefix ?? 'lock';
  const keySeparator = options.keySeparator ?? ':'
  const getKey = (key: string) => {
    if (key.startsWith(`${namespacePrefix}${keySeparator}`)) {
      return key;
    }
    return `${namespacePrefix}${keySeparator}${key}`;
  }
  const sleep = (milliseconds: number) => {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }
  const acquireLock = (key: string): Promise<() => Promise<number>> => {

    const lockId = uuidv4();
    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      if (options.verbose) {
        console.log(`Acquiring lock for key ${getKey(key)} with lock id ${lockId}`);
      }
      const releaseLock = async () => {
        if (options.verbose) {
          console.log(`Releasing lock for key ${getKey(key)} with lock id ${lockId}`);
        }
        const result = await redis.releaseLock(getKey(key), lockId);
        if (options.verbose) {
          console.log(`Released lock for key ${getKey(key)} with lock id ${lockId} with result ${result}`);
        }
        return parseInt(`${result}`);
      }

      const acquire = async () => {
        if (options.verbose) {
          console.log(`Acquiring lock for key ${getKey(key)} with lock id ${lockId}`);
        }
        let acq = await redis.acquireLock(getKey(key), lockId, ttl);
        if (options.verbose) {
          console.log(`Checked lock for key ${getKey(key)} with lock id ${lockId} with result ${acq}`);
        }
        while (parseInt(`${acq}`) !== 1) {
          await sleep(frequencyMilliseconds);
          if (Date.now() - startTime > maxWaitMilliseconds) {
            if (options.verbose) {
              console.log(`Timeout waiting for lock for key ${getKey(key)} with lock id ${lockId} after ${Date.now() - startTime} milliseconds`);
            }
            throw new Error("Timeout waiting for lock");
          }
          acq = await redis.acquireLock(getKey(key), lockId, ttl);
          if (options.verbose) {
            console.log(`Checked lock for key ${getKey(key)} with lock id ${lockId} with result ${acq} after ${Date.now() - startTime} milliseconds`);
          }
        }
        if (options.verbose) {
          console.log(`Acquired lock for key ${getKey(key)} with lock id ${lockId} after ${Date.now() - startTime} milliseconds`);
        }
        return Date.now() - startTime;
      }
      acquire().then((elapsedMilliseconds) => {
        if (options.verbose) {
          console.log(`Acquired lock for key ${getKey(key)} in ${elapsedMilliseconds} milliseconds`);
        }
        resolve(releaseLock);
      }).catch((error) => {
        if (options.verbose) {
          console.error(`Error acquiring lock for key ${getKey(key)}: ${error}`);
        }
        reject(error);
      });
    });
  }

  return {
    acquireLock,
    exclusiveSet: async <T extends any = any>(key: string, fn: (value: T) => Promise<any>) => {
      if (options.verbose) {
        console.log(`Excludesive set for key ${getKey(key)}`);
      }
      const release = await acquireLock(getKey(key));
      let wasError: Error | undefined;
      let value: any;
      try {
        value = await redis.get(key);
        value = await fn(value as T);
        await redis.set(key, value);

      } catch (error) {
        wasError = error as Error;
      } finally {
        await release();
      }
      if (wasError) {
        throw wasError;
      }
      return value;
    },
    exclusiveRun: async <T extends any = any>(key: string, fn: () => Promise<T | undefined>) => {
      const release = await acquireLock(getKey(key));
      let wasError: Error | undefined;
      let value: T | undefined;
      try {
        value = await fn();
      } catch (error) {
        wasError = error as Error;
      } finally {
        await release();
      }
      if (wasError) {
        throw wasError;
      }
      return value;
    }
  }
}
