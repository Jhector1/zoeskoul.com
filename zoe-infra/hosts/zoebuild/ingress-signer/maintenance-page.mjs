import { randomInt } from "node:crypto";

// Presentation only. No upstream request, mutation, credentials or external assets.
export const MAINTENANCE_HTML = "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>ZoeBuild is updating</title><style>\n:root{color-scheme:light dark;--bg:#fafbf9;--text:#202820;--muted:#5e6960;--green:#15803d;--line:#dce3dc}\n@media(prefers-color-scheme:dark){:root{--bg:#151a17;--text:#edf3ed;--muted:#a6b4a8;--green:#4ade80;--line:#3a463d}}\n*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:15px/1.55 system-ui,-apple-system,BlinkMacSystemFont,sans-serif;padding:24px;text-align:center}main{width:min(100%,360px)}svg{width:88px;height:66px;color:var(--green);stroke:currentColor;stroke-width:1.6;stroke-linejoin:round;margin-bottom:18px}.zb-gear-large{animation:zb-maintenance-turn 12s linear infinite}.zb-gear-small{animation:zb-maintenance-turn 8s linear infinite reverse}@keyframes zb-maintenance-turn{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.zb-gear-large,.zb-gear-small{animation:none}}h1{font-size:clamp(22px,5vw,27px);font-weight:600;letter-spacing:-.025em;line-height:1.2;margin:0 0 12px}p{margin:0;color:var(--muted)}a{display:inline-block;margin-top:22px;padding:8px 15px;color:var(--text);text-decoration:none;border:1px solid var(--line);border-radius:6px;font-size:13px;font-weight:500}a:focus-visible{outline:2px solid var(--green);outline-offset:4px}a:hover{border-color:var(--green)}\n</style></head><body><main><svg viewBox=\"0 0 72 54\" fill=\"none\" aria-hidden=\"true\" focusable=\"false\"><g transform=\"translate(25 27)\"><g class=\"zb-gear-large\"><polygon points=\"13.735,-3.680 14.056,-2.151 17.881,-2.069 17.881,2.069 14.056,2.151 13.735,3.680 13.249,5.165 16.520,7.149 14.451,10.732 11.098,8.891 10.055,10.055 8.891,11.098 10.732,14.451 7.149,16.520 5.165,13.249 3.680,13.735 2.151,14.056 2.069,17.881 -2.069,17.881 -2.151,14.056 -3.680,13.735 -5.165,13.249 -7.149,16.520 -10.732,14.451 -8.891,11.098 -10.055,10.055 -11.098,8.891 -14.451,10.732 -16.520,7.149 -13.249,5.165 -13.735,3.680 -14.056,2.151 -17.881,2.069 -17.881,-2.069 -14.056,-2.151 -13.735,-3.680 -13.249,-5.165 -16.520,-7.149 -14.451,-10.732 -11.098,-8.891 -10.055,-10.055 -8.891,-11.098 -10.732,-14.451 -7.149,-16.520 -5.165,-13.249 -3.680,-13.735 -2.151,-14.056 -2.069,-17.881 2.069,-17.881 2.151,-14.056 3.680,-13.735 5.165,-13.249 7.149,-16.520 10.732,-14.451 8.891,-11.098 10.055,-10.055 11.098,-8.891 14.451,-10.732 16.520,-7.149 13.249,-5.165\"/><circle r=\"7.2\"/></g></g><g transform=\"translate(52 16)\"><g class=\"zb-gear-small\"><polygon points=\"8.758,-3.628 9.235,-2.141 11.821,-2.063 11.821,2.063 9.235,2.141 8.758,3.628 8.044,5.017 9.818,6.900 6.900,9.818 5.017,8.044 3.628,8.758 2.141,9.235 2.063,11.821 -2.063,11.821 -2.141,9.235 -3.628,8.758 -5.017,8.044 -6.900,9.818 -9.818,6.900 -8.044,5.017 -8.758,3.628 -9.235,2.141 -11.821,2.063 -11.821,-2.063 -9.235,-2.141 -8.758,-3.628 -8.044,-5.017 -9.818,-6.900 -6.900,-9.818 -5.017,-8.044 -3.628,-8.758 -2.141,-9.235 -2.063,-11.821 2.063,-11.821 2.141,-9.235 3.628,-8.758 5.017,-8.044 6.900,-9.818 9.818,-6.900 8.044,-5.017\"/><circle r=\"4.8\"/></g></g></svg><h1>ZoeBuild is updating</h1><p>Keep this tab open.<br>We’ll reconnect automatically when the update is ready.</p><a href=\"\">Try again</a></main></body></html>";

export function isMaintenanceDocument(req, pathname) {
  if (req.method !== "GET" || /^\/(?:api|_next|_zoebuild_internal|sites|health)(?:\/|$)/i.test(pathname)) return false;
  if (req.headers.rsc !== undefined || req.headers["next-router-state-tree"] !== undefined) return false;
  return req.headers["sec-fetch-dest"] === "document" &&
    typeof req.headers.accept === "string" && /(?:^|,)\s*text\/html(?:\s*[;,]|\s*$)/i.test(req.headers.accept);
}

export function sendMaintenanceDocument(res) {
  // Only the authenticated top-level GET document path calls this function.
  // Refresh the same document without JavaScript or a redirect target; never
  // replay a POST/API/preview request. Jitter spreads reconnecting browsers.
  res.writeHead(503, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "retry-after": "10",
    refresh: String(randomInt(10, 21)),
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    connection: "close",
  });
  res.end(MAINTENANCE_HTML);
}
