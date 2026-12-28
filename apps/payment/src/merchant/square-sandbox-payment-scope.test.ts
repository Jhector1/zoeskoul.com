import {
  assertSquareSandboxPaymentReadScopes, requiredSquareSandboxScopes,
} from "./square-sandbox-payment-scope";

const expected = {merchantId: "MERCHANT_12345", clientId: "sandbox-id_123"};
const valid = () => ({merchant_id: expected.merchantId, client_id: expected.clientId,
  scopes: [...requiredSquareSandboxScopes]});
function rejectsScope(status: unknown, code: string) {
  try { assertSquareSandboxPaymentReadScopes(status, expected); }
  catch (error) { expect(error).toMatchObject({code}); return; }
  throw new Error("Expected Square payment scope rejection");
}

test("accepts an introspected Sandbox seller, application and full authorized scope set", () => {
  expect(() => assertSquareSandboxPaymentReadScopes(valid(), expected)).not.toThrow();
});

test("rejects old OAuth tokens without PAYMENTS_READ even if PAYMENTS_WRITE was granted", () => {
  rejectsScope({...valid(),scopes: valid().scopes.filter(scope => scope !== "PAYMENTS_READ")},
    "SQUARE_PAYMENT_READ_RECONSENT_REQUIRED");
});

test("rejects a different Square merchant", () => {
  rejectsScope({...valid(), merchant_id: "DIFFERENT"}, "SQUARE_TOKEN_SELLER_MISMATCH");
});

test("rejects a different Square application", () => {
  rejectsScope({...valid(), client_id: "sandbox-wrong"}, "SQUARE_TOKEN_APPLICATION_MISMATCH");
});

test("rejects malformed or missing scope lists", () => {
  for (const scopes of [null, ["PAYMENTS_READ", 42], "PAYMENTS_READ", []]) {
    const code = scopes === null || typeof scopes === "string" ||
      (Array.isArray(scopes) && scopes.some(scope => typeof scope !== "string"))
      ? "SQUARE_TOKEN_SCOPES_INVALID" : "SQUARE_PAYMENT_READ_RECONSENT_REQUIRED";
    rejectsScope({...valid(), scopes}, code);
  }
});

test("rejects malformed introspection and provider errors without leaking payload", () => {
  for (const status of [null, false, [], {...valid(), errors: [{detail:"token_secret"}]}]) {
    rejectsScope(status,"SQUARE_TOKEN_STATUS_INVALID");
  }
});

test("does not treat a partial permission set as full authorization", () => {
  for (const missing of requiredSquareSandboxScopes) {
    const scopes = valid().scopes.filter(scope => scope !== missing);
    rejectsScope({...valid(), scopes},"SQUARE_PAYMENT_READ_RECONSENT_REQUIRED");
  }
});
