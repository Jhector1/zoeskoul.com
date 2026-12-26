import type {ComponentProps} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {describe, expect, it} from "vitest";
import {loadAuthenticateMessages} from "@zoeskoul/auth-client/authenticate-messages";
import AccountsAuthenticateClient from "./AccountsAuthenticateClient";

type Input = Omit<ComponentProps<typeof AccountsAuthenticateClient>, "messages">;
const props: Input = {locale: "en", website: "https://zoeskoul.com", callbackUrl: "https://build.zoeskoul.com/en/projects/a", appName: "ZoeSkoul", error: null, reason: null, resource: "", enabled: true};
function render(overrides: Partial<Input> = {}) {
  const input = {...props, ...overrides};
  return renderToStaticMarkup(<AccountsAuthenticateClient {...input} messages={loadAuthenticateMessages(input.locale)}/>);
}

describe("Accounts renders the canonical Web authentication card", () => {
  it("renders both original provider buttons, card and support/legal links", () => {
    const html = render();
    for (const value of ["Continue with SSO", "Continue with Google", "ui-page-surface", "ui-btn-primary", "ui-btn-secondary", "https://zoeskoul.com/en/legal/terms", "https://zoeskoul.com/en/legal/privacy", "https://zoeskoul.com/en/contact"]) expect(html).toContain(value);
    expect(html.match(/<button/g)).toHaveLength(2);
  });
  it("retains the French original and locale-aware links", () => {
    const html = render({locale: "fr"});
    expect(html).toContain("Continuer avec Google");
    expect(html).toContain("https://zoeskoul.com/fr/legal/terms");
  });
  it("uses established English fallback for partial Spanish catalog", () => expect(render({locale: "es"})).toContain("Continue with Google"));
  it("retains invitation and friendly error states, and escapes resource text", () => {
    const html = render({error: "OAuthCallback", reason: "class_invite", resource: "<script>bad</script>"});
    expect(html).toContain("ui-surface-warn");
    expect(html).toContain("ui-surface-danger");
    expect(html).not.toContain("<script>bad</script>");
  });
  it("disables both providers when the deployed bridge is not enabled", () => {
    const html = render({enabled: false});
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(2);
    expect(html).toContain("ui-surface-danger");
  });
});
