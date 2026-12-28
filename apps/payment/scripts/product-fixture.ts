import { vi, expect } from "vitest";
// Product unit fixtures lack a database. PostgreSQL acceptance exercises the real admission path.
if (
  !expect.getState().testPath?.endsWith("/paymentService.test.ts") &&
  !process.env.BILLING_ACCEPTANCE_RUN &&
  !process.env.AI_SETTLEMENT_ACCEPTANCE_RUN &&
  !process.env.PAYMENT_TEST_DATABASE
) {
  vi.doMock("@zoeskoul/platform-server/payment/admission", () => ({
    generation: (domain: string) => process.env["PAYMENT_" + domain.toUpperCase() + "_GENERATION"] ?? "",
    admitted: () => false,
    withAuthority: async (_domain: string, _side: string, run: (owner: string) => Promise<unknown>) =>
      run("legacy"),
  }));
}
