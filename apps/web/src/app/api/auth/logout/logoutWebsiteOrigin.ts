import {accountsStagingRequested,accountsStagingOrigins} from "@zoeskoul/app-config/accounts";
import { resolveWebsiteOriginForRuntime } from "@/lib/http/websiteOrigin";

export function resolveLogoutWebsiteOrigin(args: {
  requestOrigin: string;
  nodeEnv?: string;
  vercelEnv?: string;
}): string {
  if(accountsStagingRequested())return accountsStagingOrigins.website;
  return resolveWebsiteOriginForRuntime(args);
}
