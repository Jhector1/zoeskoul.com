import {describe,it,expect} from "vitest";
import {validateCustomerHostname} from "./customerHostnamePolicy";
describe("canonical customer hostname policy",()=>{
 it("API hostnames stay bare and reserved suffixes remain denied",()=>{
  expect(validateCustomerHostname(" WWW.Customer.COM ")).toEqual({ok:true,hostname:"www.customer.com"});
  for(const name of ["https://customer.com","customer.com/","customer.com:443","127.0.0.1","0x7f.1","customer.123","customer..com","éxample.com"]){expect(validateCustomerHostname(name).ok).toBe(false);}
  for(const name of ["zoebuild.site","build.zoeskoul.com","x.sites.zoebuild.test","customer.local"]){expect(validateCustomerHostname(name)).toEqual({ok:false,code:"CUSTOM_DOMAIN_RESERVED"});}
 });
});
