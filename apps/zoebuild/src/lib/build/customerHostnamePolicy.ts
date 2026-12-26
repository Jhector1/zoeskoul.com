/** Browser-safe canonical customer hostname policy. The API still accepts only bare ASCII names. */
const LABEL=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const RESERVED_SUFFIXES=["zoebuild.site","zoeskoul.com","sites.zoebuild.test"];
const RESERVED_TLDS=new Set(["example","invalid","localhost","local","internal","test"]);
export type CustomerHostnameValidation = {ok:true;hostname:string}|{ok:false;code:"CUSTOM_DOMAIN_INVALID"|"CUSTOM_DOMAIN_RESERVED"};
export function validateCustomerHostname(input:string):CustomerHostnameValidation {
 const value=input.trim().toLowerCase(),labels=value.split(".");
 const invalid={ok:false,code:"CUSTOM_DOMAIN_INVALID"} as const;
 if(value.length<4||value.length>253||labels.length<2||labels.some(label=>!LABEL.test(label)||label.startsWith("xn--"))||/^\d+$/.test(labels.at(-1)!))return invalid;
 // The WHATWG host parser rejects non-canonical numeric host spellings and malformed names.
 try{if(new URL("https://"+value).hostname!==value)return invalid;}catch{return invalid;}
 if(RESERVED_SUFFIXES.some(suffix=>value===suffix||value.endsWith("."+suffix))||RESERVED_TLDS.has(labels.at(-1)!))return {ok:false,code:"CUSTOM_DOMAIN_RESERVED"};
 return {ok:true,hostname:value};
}
