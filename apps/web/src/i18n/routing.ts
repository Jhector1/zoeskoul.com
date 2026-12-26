import {defineRouting} from "next-intl/routing";
import {websiteRoutingLocales} from "@zoeskoul/app-config";

export const routing = defineRouting({
  locales: websiteRoutingLocales,
  defaultLocale: "en",
});
