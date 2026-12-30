"use strict";
// Fixed TLS pass-through. No Redis token, TLS key, proxy protocol or client-selected destination.
const net = require("node:net");
const dns = require("node:dns/promises");
const { createHash } = require("node:crypto");

function requireValid(test) {
  if (!test) throw Error("RELAY_POLICY");
}
function endpoint(host, pin) {
  requireValid(typeof host === "string" &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.upstash\.io$/.test(host) &&
    createHash("sha256").update("https://" + host).digest("hex") === pin);
  return host;
}
function internal(ip) {
  return net.isIPv4(ip) && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
}
function publicAddress(ip) {
  if (!net.isIPv4(ip) || internal(ip)) return false;
  const [a,b,c] = ip.split(".").map(Number);
  return a !== 0 && a !== 127 && a < 224 &&
    !(a === 100 && b >= 64 && b < 128) && !(a === 169 && b === 254) &&
    !(a === 192 && (b === 0 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113);
}
// Accept one TLS ClientHello record, including a single exact ASCII SNI.
// TCP fragmentation is buffered. Unknown or fragmented TLS handshakes fail closed.
function hello(record, host) {
  let at = 0;
  const take = n => {
    requireValid(at + n <= record.length);
    at += n;
    return record.subarray(at - n, at);
  };
  const word = () => take(2).readUInt16BE();
  requireValid(take(1)[0] === 22 && [769,770,771].includes(word()) && word() === record.length - 5);
  requireValid(take(1)[0] === 1 && take(3).readUIntBE(0,3) === record.length - 9);
  take(34);
  take(take(1)[0]);
  take(word());
  take(take(1)[0]);
  requireValid(word() === record.length - at);
  let found = false;
  while (at < record.length) {
    const type = word(), data = take(word());
    if (type !== 0) continue;
    requireValid(!found && data.readUInt16BE() === data.length - 2 && data[2] === 0 &&
      data.readUInt16BE(3) === data.length - 5 && data.subarray(5).equals(Buffer.from(host)));
    found = true;
  }
  requireValid(found);
}
async function upstream(host) {
  const ips = await dns.resolve4(host);
  requireValid(ips.length && ips.every(publicAddress));
  // Dial the checked address without another resolver lookup.
  return net.connect({ host: ips[0], port: 443, family: 4 });
}
function relay(host, dial = upstream) {
  const server = net.createServer(client => {
    let remote, buf = Buffer.alloc(0);
    function close() { client.destroy(); remote?.destroy(); }
    client.on("error", close).on("close", close).setTimeout(5000, close);
    async function start(chunk) {
      try {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length < 5) return;
        const length = 5 + buf.readUInt16BE(3);
        requireValid(length <= 16389 && buf[0] === 22);
        if (buf.length < length) return;
        client.pause();
        client.off("data", start);
        hello(buf.subarray(0, length), host);
        remote = await dial(host);
        remote.on("error", close).on("close", close).setTimeout(30000, close);
        if (client.destroyed) return close();
        client.setTimeout(30000);
        remote.write(buf);
        buf = Buffer.alloc(0);
        client.pipe(remote).pipe(client);
      } catch { close(); }
    }
    client.on("data", start);
  });
  server.maxConnections = 128;
  return server;
}
module.exports = { endpoint, internal, publicAddress, relay };
if (require.main === module) {
  const host = endpoint(process.env.PAYMENT_UPSTASH_HOST, process.env.PAYMENT_UPSTASH_ORIGIN_SHA256);
  const address = process.env.PAYMENT_UPSTASH_RELAY_IP;
  requireValid(internal(address) && !Object.keys(process.env).some(k =>
    /^UPSTASH_|^PAYMENT_KEY_|^DATABASE_URL$|STRIPE|^AUTH_SECRET$/.test(k)));
  relay(host).listen(443, address);
}
