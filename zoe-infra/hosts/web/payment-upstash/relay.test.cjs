const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const net = require("node:net");
const tls = require("node:tls");
const { endpoint, publicAddress, internal, relay } = require("./relay.cjs");
const host = "lab-22d.upstash.io";
const pin = h => createHash("sha256").update("https://" + h).digest("hex");
test("both approved origin and canonical hostname are required", () => {
  assert.equal(endpoint(host,pin(host)),host);
  assert.throws(()=>endpoint(host,pin("other.upstash.io")));
  for(const h of ["127.0.0.1","example.org","a.upstash.io.example.org","a.upstash.io:443",
    "token@a.upstash.io","a.upstash.io/x","*.upstash.io","a.upstash.io.","a.upstash.io\n"])
    assert.throws(()=>endpoint(h,pin(h)));
});
test("only globally routable IPv4 upstreams and private listener addresses",()=>{
  for(const ip of ["10.0.0.1","172.16.1.7","192.168.1.2"]) {
    assert.equal(internal(ip),true); assert.equal(publicAddress(ip),false);
  }
  for(const ip of ["127.0.0.1","169.254.169.254","::1","::ffff:192.168.1.1","198.18.0.1",
    "100.64.0.1","224.1.2.3","255.255.255.255","192.0.2.1","0.0.0.0"]) {
    assert.equal(publicAddress(ip),false); assert.equal(internal(ip),false);
  }
  assert.equal(publicAddress("1.1.1.1"),true);
});
test("rejects foreign SNI, missing SNI, cleartext and malformed records before dialing",async t=>{
  const attempts=[];
  const listener=relay(host,async destination=>{attempts.push(destination);throw Error("stop before egress")});
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  t.after(()=>listener.close());
  const options={host:"127.0.0.1",port:listener.address().port};
  async function closed(s){
    await new Promise(resolve=>s.on("error",()=>{}).once("close",resolve));
  }
  for(const servername of ["other.upstash.io","api.stripe.com",undefined])
    await closed(tls.connect({...options,servername}));
  await closed(net.connect(options).end("CONNECT example.org:443 HTTP/1.1\r\n\r\n"));
  await closed(net.connect(options).end(Buffer.from([22,3,1,0,2,1,0])));
  assert.deepEqual(attempts,[]);
  await closed(tls.connect({...options,servername:host}));
  assert.deepEqual(attempts,[host]);
});
