import en from "./messages/en.json";
import es from "./messages/es.json";
import fr from "./messages/fr.json";
import ht from "./messages/ht.json";

type Messages = {[key: string]: string | Messages};
const localized: Record<string, Messages> = {en, es, fr, ht};

function merge(base: Messages, override: Messages): Messages {
  const out = {...base};
  for (const [key, value] of Object.entries(override)) {
    const previous = out[key];
    out[key] = typeof previous === "object" && typeof value === "object"
      ? merge(previous, value) : value;
  }
  return out;
}

/** The original Web auth namespace, including invitation and consent strings.
 * Keep the established English fallback for incomplete locale catalogs. */
export function loadAuthenticateMessages(locale: string): Messages {
  return merge(en, Object.hasOwn(localized, locale) ? localized[locale] : {});
}
