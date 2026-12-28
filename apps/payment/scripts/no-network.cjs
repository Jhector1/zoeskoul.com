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
    if (!local(host)) throw Error("SIMULATOR_NETWORK_DENIED");
    return original.apply(this, args);
  };
  Object.defineProperty(Socket.prototype, installed, { value: true });
  syncBuiltinESMExports();
}
