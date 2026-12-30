// Preload in each Node process running simulator suites. No provider DNS or sockets.
const { Socket } = globalThis.process.getBuiltinModule("node:net");
const { syncBuiltinESMExports } = globalThis.process.getBuiltinModule("node:module");
const installed = Symbol.for("zoe.payment.simulator.offline");
if (!Socket.prototype[installed]) {
  const original = Socket.prototype.connect;
  const local = (host) => ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
  Socket.prototype.connect = function (...args) {
    const a = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof a === "object" && a !== null ? a.host : args[1];
    const options = typeof a === "object";
    const port = Number(options ? a.port : a);
    if (host === "zoeskoul-postgres17" && port === 5432 && process.env.PAYMENT_TEST_DATABASE === "isolated22") {
      if (options) a.host = "127.0.0.2";
      else args[1] = "127.0.0.2";
    } else if (host === "127.0.0.2" && port === 5432) {
      // Dedicated loopback interface for the PG17 production-port fixture.
    } else if (!local(host)) throw Error("SIMULATOR_NETWORK_DENIED");
    return original.apply(this, args);
  };
  Object.defineProperty(Socket.prototype, installed, { value: true });
  syncBuiltinESMExports();
}
