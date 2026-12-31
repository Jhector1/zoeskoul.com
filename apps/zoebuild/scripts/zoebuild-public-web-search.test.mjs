import test from "node:test";
import assert from "node:assert/strict";
import {publicWebSearchDecision,renderZoeSearchResponse,ZoeWebSearchFailure} from "@zoeskoul/ai-core/zoePublicWebSearch";
import {requestZoePublicWebSearch} from "../../zoeai/src/publicWebSearch.ts";

const question="Search the web for the latest React release";
const url="https://react.dev/blog";
const prose="React has published a release.";
const fixture=()=>({status:"completed",output:[
 {type:"web_search_call",status:"completed"},
 {type:"message",status:"completed",role:"assistant",content:[{type:"output_text",text:prose,annotations:[{type:"url_citation",start_index:0,end_index:prose.length,url,title:"React blog"}]}]}
]});
test("only eligible public questions go to live search",()=>{
 assert.deepEqual(publicWebSearchDecision(question),{kind:"search",query:question});
 for(const query of ["What is the latest React version?","Recherche sur le web les nouvelles"])assert.equal(publicWebSearchDecision(query).kind,"search");
 for(const query of ["Hello Zoé","Can you search the web?","Do not search the web for React","Build a calendar"])assert.equal(publicWebSearchDecision(query).kind,"none");
 for(const query of ["Search the web for my project","Search the web for password abc","Search the web for a@b.com",question+" "+ "a".repeat(1600)])assert.equal(publicWebSearchDecision(query).kind,"blocked");
 assert.equal(publicWebSearchDecision(question,true).kind,"blocked");
});
test("completed tool proof and structured clickable sources",()=>{
 const answer=renderZoeSearchResponse(fixture());
 assert.match(answer,/React has published a release\. \[1\]\(<https:\/\/react.dev\/blog>\)/);
 assert.match(answer,/\*\*Sources\*\*/);
 assert.match(answer,/\[React blog\]\(<https:\/\/react.dev\/blog>\)/);
});
test("no unverified or forged success",()=>{
 for(const mutate of [
  f=>f.status="incomplete", f=>f.output.shift(), f=>f.output.push(f.output[0]),
  f=>f.output[1].content[0].annotations=[],f=>f.output[1].content[0].annotations[0].url="javascript:alert(1)",
  f=>f.output[1].content[0].annotations[0].url="http://127.0.0.1",
  f=>f.output[1].content[0].annotations[0].end_index=999,
 ]){const f=fixture();mutate(f);assert.throws(()=>renderZoeSearchResponse(f),/ZOE_WEB_SEARCH_UNAVAILABLE/);}
});
test("provider prose cannot introduce an extra Markdown URL",()=>{
 const f=fixture(),c=f.output[1].content[0];
 c.text+=" [fake](https://evil.example) <https://bad.example> ![pixel](https://tracking.example)";
 const result=renderZoeSearchResponse(f);
 assert.doesNotMatch(result,/evil\.example|bad\.example|tracking\.example/);
 assert.match(result,/react\.dev/);
});
test("fixed public-only request and economy limits",async()=>{
 let calls=0;
 const answer=await requestZoePublicWebSearch(question,"gpt-6-luna","test-secret",async(target,options)=>{
  calls++;assert.equal(target,"https://api.openai.com/v1/responses");assert.equal(options.redirect,"error");
  const body=JSON.parse(options.body);assert.equal(body.input,question);assert.equal(body.model,"gpt-6-luna");
  assert.equal(body.store,false);assert.equal(body.max_tool_calls,1);assert.equal(body.tool_choice,"required");
  assert.deepEqual(body.tools,[{type:"web_search",search_context_size:"low",external_web_access:true}]);
  assert.equal(body.max_output_tokens,2800);assert.equal(options.headers.Authorization,"Bearer test-secret");
  return Response.json(fixture());
 });
 assert.equal(calls,1);assert.match(answer,/Sources/);
});
test("wrong model, private query, provider errors and oversized bodies fail closed",async()=>{
 const notCalled=()=>{assert.fail("unexpected provider call");};
 await assert.rejects(requestZoePublicWebSearch(question,"other","secret",notCalled),/ZOE_WEB_SEARCH_UNAVAILABLE/);
 await assert.rejects(requestZoePublicWebSearch("Search the web for my password","gpt-6-luna","secret",notCalled),/ZOE_WEB_SEARCH_UNAVAILABLE/);
 await assert.rejects(requestZoePublicWebSearch(question,"gpt-6-luna","secret",async()=>new Response("secret provider message",{status:403})),error=>error instanceof ZoeWebSearchFailure&&error.message==="ZOE_WEB_SEARCH_UNAVAILABLE"&&error.stage==="http"&&error.status===403);
 await assert.rejects(requestZoePublicWebSearch(question,"gpt-6-luna","secret",async()=>new Response("x".repeat(1024*1024+1))),/ZOE_WEB_SEARCH_UNAVAILABLE/);
});

test("public search keeps clean Markdown and canonical sources without duplicate provider links",()=>{
 const f=fixture(),c=f.output[1].content[0];
 const paragraph="As of **December 20, 2026**, the election is pending. ([rm.coe.int](https://unverified.example))";
 c.text="## Election update\n\n"+paragraph+"\n\n- **First round:** July 18, 2027\n- *Second round:* October 4, 2027\n\n| Round | Date |\n| --- | --- |\n| First | July 18 |\n\n**Sources:** a duplicate list ([apnews.com](https://other.example))";
 c.annotations[0].start_index=Array.from("## Election update\n\n").length;
 c.annotations[0].end_index=c.annotations[0].start_index+Array.from(paragraph).length;
 c.annotations[0].title="Report　　on\n  elections";
 const result=renderZoeSearchResponse(f);
 assert.match(result,/## Election update/);
 assert.match(result,/\*\*December 20, 2026\*\*/);
 assert.match(result,/- \*\*First round&#58;\*\* July 18, 2027/);
 assert.match(result,/\| Round \| Date \|\n\| --- \| --- \|/);
 assert.match(result,/pending\. \[1\]\(<https:\/\/react.dev\/blog>\)/);
 assert.doesNotMatch(result,/rm\.coe\.int|unverified\.example|other\.example|duplicate list|\\\*\\\*/);
 assert.equal(result.match(/\*\*Sources\*\*/g)?.length,1);
 assert.match(result,/\[Report on elections\]/);
});

test("ordinary inline and display mathematics survive and citations stay outside math and emphasis",()=>{
 const f=fixture(),c=f.output[1].content[0];
 c.text=String.raw`📐 **The result is \(x^2 + 1\).**

\[
\frac{1}{2} + \sqrt{4} = 2.5
\]

A comparison: $x < y$.`;
 c.annotations[0].end_index=Array.from("📐 **The result is").length;
 const result=renderZoeSearchResponse(f);
 assert.match(result,/\*\*The result is \$x\^2 \+ 1\$\.\*\* \[1\]/);
 assert.ok(result.includes(String.raw`$$
\frac{1}{2} + \sqrt{4} = 2.5
$$`));
 assert.ok(result.includes(String.raw`$x \lt  y$`));
});

test("formatting does not restore provider HTML, reference links, images or unsafe math commands",()=>{
 const f=fixture(),c=f.output[1].content[0];
 c.text+=String.raw`

<script>alert(1)</script>
[click][ref]
[ref]: javascript:alert(1)
![pixel][ref]
&lbrack;fake&rbrack;(javascript:alert(1))
$\href{https://evil.example}{click}$
$\htmlClass{external}{x}$
$\includegraphics{https://evil.example}$
<user@example.com>`;
 const result=renderZoeSearchResponse(f);
 assert.doesNotMatch(result,/<script>|\[click\]\[ref\]|\[ref\]:|!\[pixel\]|https:\/\/evil.example|\$\\(?:href|htmlClass|includegraphics)|<user@example.com>/);
 assert.match(result,/&lt;script&gt;/);
 assert.match(result,/&#91;click&#93;&#91;ref&#93;/);
 assert.match(result,/\[1\]\(<https:\/\/react.dev\/blog>\)/);
});
