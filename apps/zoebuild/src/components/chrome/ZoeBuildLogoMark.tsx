import {ZOE_BUILD_LOGO_PATH} from "./zoeBuildBrand";

/** Product-specific mark; shared ZoéSkoul branding remains unchanged. */
export function ZoeBuildLogoMark({size=36}:{size?:28|36}={}) {
  return <span className={`flex shrink-0 items-center justify-center ${size===28?"h-7 w-7":"h-9 w-9"}`} aria-hidden="true">
    <img src={ZOE_BUILD_LOGO_PATH} alt="" width={size} height={size} className="h-full w-full object-contain" decoding="async"/>
  </span>;
}
