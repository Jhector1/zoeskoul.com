// Only inside the isolated billing harness. Preserve the real hostname and SNI.
// The earlier no-network preload still refuses every non-loopback socket.
const net = require("node:net");
if (!net.Socket.prototype[Symbol.for("zoe.payment.simulator.offline")] ||
    process.env.PAYMENT_TEST_DATABASE !== "isolated22" ||
    (process.env.V22D_CLIENT !== "1" && process.env.LEARNOIR_STRIPE_SECRET_KEY !== "sk_live_platform_simulator_only")) throw Error("LAB_ONLY");
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function(...args) {
  const op = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (Number(op?.port) === 443 && ["zoeskoul.com","lab-22d.upstash.io"].includes(op.host)) {
    op.port = op.host === "zoeskoul.com" ? 19724 : 19725;
    op.host = "127.0.0.1";
  }
  if(Number(op?.port)===8443 && op.host==="payment-internal.zoeskoul.com"){
    op.port=19722;
    op.host="127.0.0.1";
  }
  return connect.apply(this,args);
};
