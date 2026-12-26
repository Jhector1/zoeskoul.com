import {test} from "vitest";
import assert from "node:assert/strict";
import {readZoeSearchSourceCards} from "./zoeSearchSourceCards";
import {openGraphImage,publicPreviewIpv4,publicPreviewUrl,isPreviewRaster} from "./zoeSearchSourceThumbnail";
const url="https://example.org/story";
const body=`A public claim. [1](<${url}>)`;
const message=body+`\n\n**Sources**\n1. [Official &#58; report](<${url}>)`;
test("keeps the existing inline citation and replaces only the source suffix",()=>{
 assert.deepEqual(readZoeSearchSourceCards(message),{body,sources:[{number:1,title:"Official : report",url,hostname:"example.org"}]});
});
test("does not convert ordinary links, incomplete lists, wrong numbering or unsafe links",()=>{
 for(const text of [body,message.replace("1. [","2. ["),message.replace(body,"Ordinary prose"),message+"\nUntrusted",message.replaceAll(url,"https://user:secret@example.org/story"),message+`\n2. [duplicate](<${url}>)`])assert.equal(readZoeSearchSourceCards(text),null);
});
test("public thumbnail IPv4 policy rejects private, loopback, special and mapped addresses",()=>{
 for(const ip of ["127.0.0.1","10.1.1.1","172.16.0.1","192.168.0.1","169.254.169.254","100.64.0.1","192.0.2.1","198.18.0.1","198.51.100.1","203.0.113.1","0.0.0.0","224.0.0.1","255.255.255.255","::ffff:8.8.8.8"])assert.equal(publicPreviewIpv4(ip),false,ip);
 assert.equal(publicPreviewIpv4("8.8.8.8"),true);
});
test("rejects credentials, IP literals, private namespaces, platform hosts and non-HTTPS",()=>{
 for(const target of ["http://example.org","https://127.0.0.1","https://0x7f000001","https://[::1]","https://user@example.org","https://example.org:444","https://local.test","https://foo.zoebuild.site","https://build.zoeskoul.com","https://internal.example.org\\@example.net"])assert.equal(publicPreviewUrl(target),null,target);
 assert.equal(publicPreviewUrl("https://example.org/path#hash")?.href,"https://example.org/path");
});
test("reads secure, relative and encoded image metadata without executing HTML",()=>{
 assert.equal(openGraphImage(`<head><meta content='/cover.jpg?a=1&amp;b=2' property='og:image'></head>`,url)?.href,"https://example.org/cover.jpg?a=1&b=2");
 assert.equal(openGraphImage(`<meta property="og:image" content="http://example.org/x"><meta name="twitter:image" content="https://cdn.example.org/photo.png">`,url)?.href,"https://cdn.example.org/photo.png");
 assert.equal(openGraphImage(`<meta property='og:image' content='https://example.org/ordinary.jpg'><meta property='og:image:secure_url' content='https://example.org/secure.jpg'>`,url)?.href,"https://example.org/secure.jpg");
});
test("ignores commented, scripted, body and private image URLs",()=>{
 for(const html of ["<!--<meta property='og:image' content='/x.jpg'>-->","<script>var x=\"<meta property='og:image' content='/x.jpg'>\"</script>","<body><meta property='og:image' content='/x.jpg'>","<meta property='og:image' content='https://127.0.0.1/x.jpg'>"])assert.equal(openGraphImage(html,url),null,html);
});
test("rejects SVG and non-raster payloads before native decoding",()=>{
 assert.equal(isPreviewRaster(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">')),false);
 assert.equal(isPreviewRaster(Buffer.from([255,216,255,0,0,0,0,0,0,0,0,0])),true);
 assert.equal(isPreviewRaster(Buffer.from("RIFF1234WEBP")),true);
});
