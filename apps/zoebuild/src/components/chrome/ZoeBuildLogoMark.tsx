import {ZOE_BUILD_LOGO_PATH} from "./zoeBuildBrand";

/** Product-specific mark; shared ZoéSkoul branding remains unchanged. */
export function ZoeBuildLogoMark() {
  return <span className="flex h-9 w-9 shrink-0 items-center justify-center" aria-hidden="true">
    <img src={ZOE_BUILD_LOGO_PATH} alt="" width={36} height={36} className="h-9 w-9 object-contain" decoding="async"/>
  </span>;
}
