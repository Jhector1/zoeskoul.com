import { connect } from "node:net";
import { request } from "node:https";
test("simulators refuse outbound TCP before DNS", () => {
  expect(() => connect({ host: "invalid.example", port: 443 })).toThrow("SIMULATOR_NETWORK_DENIED");
  expect(() => request("https://invalid.example/")).toThrow("SIMULATOR_NETWORK_DENIED");
});
test("unmocked fetch cannot escape the simulator", async () => {
  await expect(fetch("https://invalid.example/")).rejects.toMatchObject({
    cause: expect.objectContaining({ message: "SIMULATOR_NETWORK_DENIED" }),
  });
});
