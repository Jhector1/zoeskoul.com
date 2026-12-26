import {createPlatformIdentityAuth} from "@zoeskoul/platform-server/auth/platformIdentityAuth";
import {accountsExchangeConfig,accountsExchangeRequested,accountsAuthHostConfigured} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {verifyAccountsSessionAuthority} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {verifiedAccountsIdentity} from "./auth/accountsVerifiedIdentity";
const config=accountsExchangeConfig();
const requested=accountsExchangeRequested();
const configured=!!config && accountsAuthHostConfigured(config,"website");
// When central mode is requested but misconfigured, reject both legacy JWTs
// and new exchanges. Never accidentally re-enable the previous OAuth issuer.
export const { handlers, auth, signIn, signOut } = createPlatformIdentityAuth(requested ? {
  verifiedAccountsIdentity,
  accountsSessionAuthority:{audience:"website",verify:async(userId,proof)=>configured && await verifyAccountsSessionAuthority(userId,proof)},
} : {});
