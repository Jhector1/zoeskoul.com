import "server-only";
import {getBuildHandoffRedisReady} from "./handoffRedis";
import {createAccountsExchangeStore, type AccountsExchangeConfig} from "./accountsExchangeProtocol";
import {assertAccountsStagingDatabase} from "./accountsStagingDatabase";
export async function getAccountsExchangeStore(config:AccountsExchangeConfig) {
  await assertAccountsStagingDatabase();
  const redis=await getBuildHandoffRedisReady();
  return createAccountsExchangeStore({set:(key,value,mode,seconds,condition)=>redis.set(key,value,mode,seconds,condition),get:key=>redis.get(key),getdel:key=>redis.getdel(key)},config);
}
