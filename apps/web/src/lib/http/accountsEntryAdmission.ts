import {accountsEntryEnabled, accountsEnvironment, isAccountsEntryOrigin} from "@zoeskoul/app-config/accounts-entry";

/** A navigation-only, POST-only exception. Never add Accounts to the general
 * browser API allow-list or grant credentialed CORS to this endpoint. */
export {ACCOUNTS_ENTRY_PATH} from "@zoeskoul/app-config/accounts";
export function accountsEntryPostAllowed(request: Request): boolean {
  const environment = accountsEnvironment();
  const mode = request.headers.get("sec-fetch-mode");
  const destination = request.headers.get("sec-fetch-dest");
  return request.method === "POST" && (!mode || mode === "navigate") && (!destination || destination === "document") && accountsEntryEnabled(environment) &&
    isAccountsEntryOrigin(request.headers.get("origin"), environment, process.env.ZOESKOUL_ACCOUNTS_ORIGIN);
}
