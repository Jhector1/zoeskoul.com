import {describe,it,expect} from "vitest";
import {configuredStandaloneDatabaseTransport as read} from "./standaloneDatabaseTransport";
const env={NODE_ENV:"production",ZOEBUILD_APP_DB_ADMIN_HOST:"10.10.0.8",ZOEBUILD_APP_DB_ADMIN_PORT:"55434",ZOEBUILD_APP_DB_ADMIN_CA_B64:Buffer.from("-----BEGIN CERTIFICATE-----").toString("base64")};
describe("canonical independent application database transport",()=>{
 it("uses only the configured private production endpoint",()=>{
  for(const host of ["10.10.0.8","172.16.0.1","172.31.255.254","192.168.1.2"])expect(read({...env,ZOEBUILD_APP_DB_ADMIN_HOST:host})).toEqual({host,port:55434,caPem:"-----BEGIN CERTIFICATE-----"});
 });
 it("rejects public, platform DNS, loopback and ambiguous addresses in production",()=>{
  for(const host of ["127.0.0.1","0.0.0.0","169.254.1.1","172.15.1.1","172.32.1.1","8.8.8.8","10.010.0.1","10.0.0.1,8.8.8.8","zoeskoul-postgres17","https://10.10.0.8","::1"])expect(read({...env,ZOEBUILD_APP_DB_ADMIN_HOST:host})).toBeNull();
 });
 it("preserves the local TLS endpoint only in development and test",()=>{
  for(const NODE_ENV of ["development","test"]){expect(read({...env,NODE_ENV,ZOEBUILD_APP_DB_ADMIN_HOST:"127.0.0.1"})?.host).toBe("127.0.0.1");expect(read({...env,NODE_ENV})).toBeNull();}
  expect(read({...env,NODE_ENV:"preview"})).toBeNull();
 });
 it("rejects noncanonical ports and malformed CA encoding",()=>{
  for(const port of ["","0","65536","1e3","+5432","05432","5432,5433"])expect(read({...env,ZOEBUILD_APP_DB_ADMIN_PORT:port})).toBeNull();
  for(const ca of ["","bad!",env.ZOEBUILD_APP_DB_ADMIN_CA_B64+"=",Buffer.from("not a certificate").toString("base64")])expect(read({...env,ZOEBUILD_APP_DB_ADMIN_CA_B64:ca})).toBeNull();
 });
});
