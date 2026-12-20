import {test} from "vitest";
import assert from "node:assert/strict";
import {publicWebSearchDecision,renderZoeSearchResponse,requestZoePublicWebSearch} from "./zoePublicWebSearch";

function fixture(text:string){
 return {status:"completed",output:[
  {type:"web_search_call",status:"completed"},
  {type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text,annotations:[
   {type:"url_citation",start_index:0,end_index:Math.min(12,Array.from(text).length),url:"https://example.org/news",title:"  Official\n   public report  "},
  ]}]},
 ]};
}
test("recognizes implicit current public questions and source requests",()=>{
 for(const prompt of ["When is Haiti's next election?","Who is the current president of France?","Weather in Chicago","What is the latest TanStack version?","Explain the election and cite your sources."]){
  assert.deepEqual(publicWebSearchDecision(prompt),{kind:"search",query:prompt});
 }
});
test("uses the semantic hint for factual questions not covered by keywords",()=>{
 const prompt="Which country introduced the first national postal service?";
 assert.equal(publicWebSearchDecision(prompt).kind,"none");
 assert.deepEqual(publicWebSearchDecision(prompt,false,true),{kind:"search",query:prompt});
});
test("ordinary chat and explicit no-web instructions remain offline",()=>{
 for(const prompt of ["Hello Zoé","Explain recursion","Solve 2+2","Write a poem","Create a todo app","Can you search the web?"])assert.equal(publicWebSearchDecision(prompt).kind,"none");
 assert.equal(publicWebSearchDecision("Who is president? Do not search the web.",false,true).kind,"none");
});
test("private prompts and attachment evidence cannot acquire search authorization from the hint",()=>{
 for(const prompt of ["What is my account balance?","Inspect our project","Read the uploaded document","What does this error mean?","Review asset_0123456789abcdef0123456789abcdef","Explain password hunter2","Contact bob@example.org","Read internal logs"]){
  assert.notEqual(publicWebSearchDecision(prompt,false,true).kind,"search");
 }
 assert.notEqual(publicWebSearchDecision("Who won?",true,true).kind,"search");
 assert.equal(publicWebSearchDecision("Search the web for my private repository",true,true).kind,"blocked");
});
test("provider output retains Markdown, math and canonical citations",()=>{
 const text="**Election update**\n\n## Dates\n\n- First round\n- Second round\n\n| Event | Date |\n| --- | --- |\n| Vote | July |\n\nFormula: $x^2+1$. Price: $10. ([example.org]( ))\n**Sources:**\nUntrusted duplicate";
 const output=renderZoeSearchResponse(fixture(text));
 for(const expected of ["**Election update**","## Dates","- First round","| --- | --- |","$x^2+1$","&#36;10","[1](<https://example.org/news>)","1. [Official public report](<https://example.org/news>)"])assert.ok(output.includes(expected),expected);
 assert.ok(!output.includes("Untrusted duplicate"));
 assert.ok(!output.includes("example.org&#93;"));
 assert.equal(output.match(/\*\*Sources\*\*/g)?.length,1);
});
test("provider prose cannot introduce its own clickable links, HTML or unsafe math",()=>{
 const output=renderZoeSearchResponse(fixture("**Public claim**\n\n[Fake](https://evil.example/) <script>alert(1)</script> $\\href{https://evil.example}{click}$"));
 assert.ok(!output.includes("https://evil.example"));
 assert.ok(!output.includes("<script>"));
 assert.ok(!output.includes("$\\href"));
 assert.ok(output.includes("https://example.org/news"));
});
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
