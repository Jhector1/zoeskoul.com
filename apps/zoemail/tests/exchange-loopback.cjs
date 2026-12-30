// Only loaded by the disposable PostgreSQL/Redis harness. Resolve the two
// container names locally so all production origin and DSN checks stay enabled.
const dns = require("node:dns");
const host = process.env.ZOEMAIL_TEST_PG_ADDRESS;
if (!/^127\.0\.0\.[12]$/.test(host) || !/^\/tmp\/zoemail\.[a-zA-Z0-9]{8}$/.test(process.env.ZOEMAIL_TEST_SOCKET))
  throw Error("Missing local exchange fixture");
const lookup = dns.lookup;
dns.lookup = function(name,...args) {
  const ip = name === "zoeskoul-postgres17" ? host :
    name === "zoebuild-handoff-redis" || name === "localhost" ? "127.0.0.1" : name;
  if (!["127.0.0.1",host,"::1"].includes(ip)) throw Error("External DNS disabled in fixture");
  return lookup(ip,...args);
};
