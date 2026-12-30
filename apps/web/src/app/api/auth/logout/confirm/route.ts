import { normalizeSupportedLocale, websiteRoutingLocale } from "@zoeskoul/app-config";

export const dynamic = "force-dynamic";
const copy = {
  en: ["Sign out", "Sign out of all Zoe applications in this browser?", "Cancel"],
  fr: ["Se déconnecter", "Se déconnecter de toutes les applications Zoe dans ce navigateur ?", "Annuler"],
  ht: ["Dekonekte", "Dekonekte nan tout aplikasyon Zoe nan navigatè sa a?", "Anile"],
  es: ["Cerrar sesión", "¿Cerrar sesión en todas las aplicaciones Zoe de este navegador?", "Cancelar"],
} as const;

/** GET is a pure confirmation document. Only the existing same-origin POST
 * route revokes the current browser authority. No callback is trusted here. */
export function GET(req: Request) {
  if(req.headers.has("authorization")) return new Response(null,{status:403});
  const locale = normalizeSupportedLocale(new URL(req.url).searchParams.get("locale") ?? "en");
  const [title, question, cancel] = copy[locale];
  const home = "/" + websiteRoutingLocale(locale);
  return new Response(`<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><main><h1>${title}</h1><p>${question}</p><form method="post" action="/api/auth/logout?locale=${locale}&amp;postLogoutRedirect=${home}"><button type="submit">${title}</button></form><p><a href="${home}">${cancel}</a></p></main></html>`, {
    headers: {"Content-Type":"text/html; charset=utf-8", "Cache-Control":"private, no-store", "Referrer-Policy":"no-referrer", "X-Frame-Options":"DENY", "X-Content-Type-Options":"nosniff", "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"},
  });
}
