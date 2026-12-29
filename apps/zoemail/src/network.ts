import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

export function hostname(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 253 ||
    !/^[a-z0-9.-]+$/i.test(value) ||
    isIP(value) ||
    !value.split(".").every((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s)) ||
    !/\.[a-z]{2,63}$/i.test(value) ||
    /\.(?:local|internal|localhost|test|invalid|example|onion|home|arpa)$/i.test(value)
  )
    throw Error("HOST_DENIED");
  return value.toLowerCase();
}

export function publicIP(value: string) {
  if (!isIP(value) || value.includes("%")) return false;
  const address = ipaddr.parse(value);
  if (address.range() !== "unicast") return false;
  if (address.kind() === "ipv6")
    return (
      ipaddr.IPv6.parse(value).match(ipaddr.IPv6.parse("2000::"), 3) &&
      !/^2001:(?:[0-9a-f]{1,2}|1[0-9a-f]{2}|db8):|^3fff:/i.test(address.toString())
    );
  return !/^(?:192\.0\.0\.|192\.88\.99\.|198\.1[89]\.)/.test(value);
}

// Resolve once per connection, reject mixed answers and pass only a numeric
// address to the transport. Keep the original name for SNI and certificate checks.
export async function endpoint(name: string, port: 993 | 465 | 587 | 443) {
  const servername = hostname(name);
  const addresses = await lookup(servername, { all: true });
  if (!addresses.length || addresses.some((a) => !publicIP(a.address))) throw Error("HOST_DENIED");
  return {
    host: addresses[0].address,
    port,
    servername,
    tls: { servername, minVersion: "TLSv1.2" as const, rejectUnauthorized: true },
  };
}
