import {accountsEnvironment, resolveAccountsEntry} from "@zoeskoul/app-config/accounts-entry";
import {accountsEntryPostAllowed} from "../http/accountsEntryAdmission";

const maxFormBytes = 16 * 1024;
export async function parseAccountsEntry(request: Request) {
  const environment = accountsEnvironment();
  if (!accountsEntryPostAllowed(request)) return null;
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded" || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", {fatal: true});
  let bytes = 0, text = "";
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxFormBytes) { await reader.cancel().catch(() => undefined); return null; }
      text += decoder.decode(value, {stream: true});
    }
    text += decoder.decode();
  } catch { return null; } finally { reader.releaseLock(); }
  const form = new URLSearchParams(text);
  if ([...form.keys()].some(key => !["provider", "locale", "callbackUrl", "reason", "resource", "switchAccount"].includes(key) || form.getAll(key).length !== 1)) return null;
  const provider = form.get("provider");
  if (provider !== "google" && provider !== "keycloak") return null;
  const locale = form.get("locale");
  const raw = form.get("callbackUrl");
  if (!locale || !raw || raw.length > 4096) return null;
  const entry = resolveAccountsEntry({locale, query: {callbackUrl: raw, reason: form.get("reason") ?? undefined, resource: form.get("resource") ?? undefined}, environment,
    websiteOrigin: process.env.ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN, accountsOrigin: process.env.ZOESKOUL_ACCOUNTS_ORIGIN});
  if (!entry.href) return null;
  const legacyEntry = new URL(entry.href);
  const callbackUrl = legacyEntry.searchParams.get("callbackUrl");
  // The Accounts page sends a previously validated canonical URL. Reject forged
  // destinations rather than silently substituting a different return target.
  if (!callbackUrl || callbackUrl !== raw) return null;
  return {provider, callbackUrl, legacyEntry, locale:entry.locale, ...(form.get("switchAccount")==="1"?{switchAccount:true}:{})} as const;
}
