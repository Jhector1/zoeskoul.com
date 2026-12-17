import {describe,expect,it} from "vitest";
import {databaseBrowserConfiguration,parseDatabaseBrowserConfiguration,databaseBrowserTlsOptions} from "./projectDatabaseBrowserConfiguration";
const secret="a".repeat(64),url="https://10.1.2.3:33004/api/internal/build/preview-source-authority";
const caB64="LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSURPVENDQWlHZ0F3SUJBZ0lVVGY1V0hVOVNvNHdOM1ZtemFCRjhhQUlHam8wd0RRWUpLb1pJaHZjTkFRRUwKQlFBd0xERXFNQ2dHQTFVRUF3d2hXbTlsUW5WcGJHUWdaR0YwWVdKaGMyVWdZbkp2ZDNObGNpQjBaWE4wSUVOQgpNQjRYRFRJMk1USXhOakUyTkRRd09Gb1hEVE0yTVRJeE16RTJORFF3T0Zvd0xERXFNQ2dHQTFVRUF3d2hXbTlsClFuVnBiR1FnWkdGMFlXSmhjMlVnWW5KdmQzTmxjaUIwWlhOMElFTkJNSUlCSWpBTkJna3Foa2lHOXcwQkFRRUYKQUFPQ0FROEFNSUlCQ2dLQ0FRRUF6QTJ0dVV3aXNUTDZXekZ3bThnVVhxdkRQcTR4T1dJcnU4bUlON1dZYzQvZAozRGNiTG5FbElTNDVock5jekhjK3ovMzBNQnVOSkh6SzNVdTZhUTMzQ3RTbHJ2MXJTU2V1Vlp3UUE4WnR1RGVMCjBZM1lVRGlKL2ZFalVJVWQrZHMyTjVicnBTSXUzcDVxdGk1NG9ZM0UvVUFFR1c0UWNSc3dmN2ZwNFNzWTdOakEKYkYvNlFHeEJiUlNBaE1ON3JPNStJOFJtR2ZWamV1WEYwZ2VzekZsNEJURDkvMzE3MXpUSVJYZWxMZVkyRUNrZQpsTVlzMEIrdWdsUS9zUFcyaVJ6ck1JVHJnQW5adzRDWkFzOUVnMjByNjdOaVY3YkRBMnk3Qi94c1JBNGdLZ0hSCnRIVEhJWXl1VXJrRmwwVDQxbWpqRzhjNk9SaDkxNkZIRU1vUm1YMW1NUUlEQVFBQm8xTXdVVEFkQmdOVkhRNEUKRmdRVWtTQmhJRXBLelc0YXgvM1FpTllkOCtmaTFPSXdId1lEVlIwakJCZ3dGb0FVa1NCaElFcEt6VzRheC8zUQppTllkOCtmaTFPSXdEd1lEVlIwVEFRSC9CQVV3QXdFQi96QU5CZ2txaGtpRzl3MEJBUXNGQUFPQ0FRRUFFWDlMCklkamFwSG90bG5QK2wwRldaSmVKb2taY3VaNDBHS3R3b0N5M0VVUk95a2YxVXBEejl4M0tiQ3dpTVptV21ZZ2cKNHh0Rlh1YUFVTmxvQWloOFAydGZOd3hWeGdUd0xiUzdXaVJEa3doN1pka2ExczNtRE1zOHFIdlR1bDdEWXhtWQoxS1NqaUhrbXROb29WZ1BQUkV4MGphbzBzMFlScTlSZWtRaURpbTM1UmtmclhrZkJldWhWRjlWZDBKb0J1N3dyCkdlcjBNaDVLb1k5RDBUY01xR1U2dUJNMHI5aVBWWklmVEVMTVBEZDZSRjRLYytzU3hSRXRiV2h4VmJmNWtUYTQKenRpOG0wN0dWS2ovWGpPV0kzM0lPMjVKOVpaSXQ2djN4MUxraloybU0rd0lhU1dRWXdUOWM0VmVYR09PM0wxMwpKRVd0UFhidEpyMTBPTXRzRnc9PQotLS0tLUVORCBDRVJUSUZJQ0FURS0tLS0tCg==";
describe("protected database browser enrollment configuration",()=>{
 it("accepts the exact private endpoint and CA",()=>expect(parseDatabaseBrowserConfiguration({secret,url,caB64})).toEqual({secret,url,caB64}));
 it("rejects other addresses, query strings and malformed credential data",()=>{for(const value of [{secret,url:url.replace("10.1.2.3","8.8.8.8"),caB64},{secret,url:url+"?extra=1",caB64},{secret,url,caB64:"YQ=="},{secret:"short",url,caB64},{secret,url,caB64,extra:1}])expect(parseDatabaseBrowserConfiguration(value)).toBeNull();});
 it("does not permit environment credential overrides in production",()=>expect(databaseBrowserConfiguration({NODE_ENV:"production",ZOEBUILD_DATABASE_BROWSER_SECRET:secret,ZOEBUILD_DATABASE_BROWSER_URL:url,ZOEBUILD_DATABASE_BROWSER_CA_B64:caB64})).toBeNull());
 it("keeps explicit development and test configuration",()=>expect(databaseBrowserConfiguration({NODE_ENV:"test",ZOEBUILD_DATABASE_BROWSER_SECRET:secret,ZOEBUILD_DATABASE_BROWSER_URL:url,ZOEBUILD_DATABASE_BROWSER_CA_B64:caB64})).toEqual({secret,url,caB64}));
});

describe("private Compose transport",()=>{
 it("connects only to the authority service alias while checking the enrolled certificate IP and Host",()=>{
  const options=databaseBrowserTlsOptions(new URL(url),Buffer.from(caB64,"base64"));
  expect(options).toMatchObject({hostname:"zoebuild-private-authority",family:4,port:33004,path:"/api/internal/build/preview-source-authority",rejectUnauthorized:true,minVersion:"TLSv1.2",agent:false,headers:{host:"10.1.2.3:33004"}});
  const check=options.checkServerIdentity!;
  const certificate={subjectaltname:"IP Address:10.1.2.3",subject:{CN:"10.1.2.3"}} as Parameters<typeof check>[1];
  expect(check("zoebuild-private-authority",certificate)).toBeUndefined();
  expect(check("zoebuild-private-authority",{...certificate,subjectaltname:"IP Address:10.1.2.4"})).toBeInstanceOf(Error);
 });
 it("rejects public endpoints and unexpected private paths",()=>{
  for(const target of [url.replace("10.1.2.3","8.8.8.8"),url+"?other=1",url.replace("33004","443"),url.replace("10.1.2.3","zoebuild-private-authority")])expect(()=>databaseBrowserTlsOptions(new URL(target),Buffer.from(caB64,"base64"))).toThrow("DATABASE_BROWSER_NOT_CONFIGURED");
 });
});
