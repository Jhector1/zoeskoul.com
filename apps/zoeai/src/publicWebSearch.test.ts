import {test} from "vitest";
import assert from "node:assert/strict";
import {requestZoePublicWebSearch} from "./publicWebSearch";

function fixture(text:string){
 return {status:"completed",output:[
  {type:"web_search_call",status:"completed"},
  {type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text,annotations:[
   {type:"url_citation",start_index:0,end_index:Math.min(12,Array.from(text).length),url:"https://example.org/news",title:"  Official\n   public report  "},
  ]}]},
 ]};
}
test("second authorization boundary accepts only approved standalone queries and sends only that query",async()=>{
 let calls=0;
 const fetchMock:typeof fetch=async(_url,init)=>{
  calls++;
  const body=JSON.parse(String(init?.body));
  assert.equal(body.input,"Which country introduced the first national postal service?");
  assert.equal(body.store,false);
  assert.equal(body.max_tool_calls,1);
  assert.equal(body.tool_choice,"required");
  return Response.json(fixture("**Public answer**"));
 };
 await assert.rejects(requestZoePublicWebSearch("Inspect my account", "gpt-6-luna","test",fetchMock,true));
 await assert.rejects(requestZoePublicWebSearch("Which country introduced the first national postal service?","gpt-6-luna","test",fetchMock));
 assert.equal(calls,0);
 await requestZoePublicWebSearch("Which country introduced the first national postal service?","gpt-6-luna","test",fetchMock,true);
 assert.equal(calls,1);
});
