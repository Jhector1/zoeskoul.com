import { randomInt } from "node:crypto";
import { lstatSync, openSync, fstatSync, readSync, closeSync, constants } from "node:fs";
import { join } from "node:path";

// Presentation only. No upstream request, mutation, credentials or external assets.
export const MAINTENANCE_HTML = "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>ZoeBuild is updating</title><style>\n:root{color-scheme:light dark;--bg:#fafbf9;--text:#202820;--muted:#5e6960;--green:#15803d;--line:#dce3dc}\n@media(prefers-color-scheme:dark){:root{--bg:#151a17;--text:#edf3ed;--muted:#a6b4a8;--green:#4ade80;--line:#3a463d}}\n*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:15px/1.55 system-ui,-apple-system,BlinkMacSystemFont,sans-serif;padding:24px;text-align:center}main{width:min(100%,360px)}svg{width:88px;height:66px;color:var(--green);stroke:currentColor;stroke-width:1.6;stroke-linejoin:round;margin-bottom:18px}.zb-gear-large{animation:zb-maintenance-turn 12s linear infinite}.zb-gear-small{animation:zb-maintenance-turn 8s linear infinite reverse}@keyframes zb-maintenance-turn{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.zb-gear-large,.zb-gear-small{animation:none}}h1{font-size:clamp(22px,5vw,27px);font-weight:600;letter-spacing:-.025em;line-height:1.2;margin:0 0 12px}p{margin:0;color:var(--muted)}a{display:inline-block;margin-top:22px;padding:8px 15px;color:var(--text);text-decoration:none;border:1px solid var(--line);border-radius:6px;font-size:13px;font-weight:500}a:focus-visible{outline:2px solid var(--green);outline-offset:4px}a:hover{border-color:var(--green)}.zb-progress{margin:22px auto 0;max-width:280px;text-align:left}.zb-progress-label{display:flex;justify-content:space-between;gap:8px;font-size:13px;color:var(--muted)}.zb-progress progress{display:block;width:100%;height:7px;margin-top:8px;appearance:none;border:0;border-radius:999px;overflow:hidden;background:var(--line);accent-color:var(--green)}.zb-progress progress::-webkit-progress-bar{background:var(--line)}.zb-progress progress::-webkit-progress-value{background:var(--green);border-radius:999px}.zb-progress progress::-moz-progress-bar{background:var(--green);border-radius:999px}.zb-progress-note{font-size:12px;margin-top:10px;color:var(--muted);text-align:center}\n</style></head><body><main><svg viewBox=\"0 0 72 54\" fill=\"none\" aria-hidden=\"true\" focusable=\"false\"><g transform=\"translate(25 27)\"><g class=\"zb-gear-large\"><polygon points=\"13.735,-3.680 14.056,-2.151 17.881,-2.069 17.881,2.069 14.056,2.151 13.735,3.680 13.249,5.165 16.520,7.149 14.451,10.732 11.098,8.891 10.055,10.055 8.891,11.098 10.732,14.451 7.149,16.520 5.165,13.249 3.680,13.735 2.151,14.056 2.069,17.881 -2.069,17.881 -2.151,14.056 -3.680,13.735 -5.165,13.249 -7.149,16.520 -10.732,14.451 -8.891,11.098 -10.055,10.055 -11.098,8.891 -14.451,10.732 -16.520,7.149 -13.249,5.165 -13.735,3.680 -14.056,2.151 -17.881,2.069 -17.881,-2.069 -14.056,-2.151 -13.735,-3.680 -13.249,-5.165 -16.520,-7.149 -14.451,-10.732 -11.098,-8.891 -10.055,-10.055 -8.891,-11.098 -10.732,-14.451 -7.149,-16.520 -5.165,-13.249 -3.680,-13.735 -2.151,-14.056 -2.069,-17.881 2.069,-17.881 2.151,-14.056 3.680,-13.735 5.165,-13.249 7.149,-16.520 10.732,-14.451 8.891,-11.098 10.055,-10.055 11.098,-8.891 14.451,-10.732 16.520,-7.149 13.249,-5.165\"/><circle r=\"7.2\"/></g></g><g transform=\"translate(52 16)\"><g class=\"zb-gear-small\"><polygon points=\"8.758,-3.628 9.235,-2.141 11.821,-2.063 11.821,2.063 9.235,2.141 8.758,3.628 8.044,5.017 9.818,6.900 6.900,9.818 5.017,8.044 3.628,8.758 2.141,9.235 2.063,11.821 -2.063,11.821 -2.141,9.235 -3.628,8.758 -5.017,8.044 -6.900,9.818 -9.818,6.900 -8.044,5.017 -8.758,3.628 -9.235,2.141 -11.821,2.063 -11.821,-2.063 -9.235,-2.141 -8.758,-3.628 -8.044,-5.017 -9.818,-6.900 -6.900,-9.818 -5.017,-8.044 -3.628,-8.758 -2.141,-9.235 -2.063,-11.821 2.063,-11.821 2.141,-9.235 3.628,-8.758 5.017,-8.044 6.900,-9.818 9.818,-6.900 8.044,-5.017\"/><circle r=\"4.8\"/></g></g></svg><h1>ZoeBuild is updating</h1><p>Keep this tab open.<br>We’ll reconnect automatically when the update is ready.</p><a href=\"\">Try again</a></main></body></html>";

const PROGRESS_PHASES = Object.freeze({
  preparing:"Preparing the update", draining:"Finishing active requests",
  updating:"Installing the update", verifying:"Verifying services"
});
const TERMINAL_PHASES = Object.freeze({
  attention:"The update needs attention. We are waiting for recovery.",
  recovering:"Restoring service safely.", restored:"Service restoration is being verified.",
  cancelled:"The update was cancelled. Waiting for service."
});

// Only the existing sanitized root-owned projection is read. It conveys
// verified milestones, not operation authority or customer acceptance.
export function readMaintenanceProgress({
  directory="/run/zoebuild-maintenance", admissionDirectory="/run/zoebuild-admission",
  ownerUid=0, now=Date.now
}={}) {
  let fd;
  try {
    for(const dir of [directory,admissionDirectory]){
      const st=lstatSync(dir);
      if(!st.isDirectory()||st.uid!==ownerUid||(st.mode&0o777)!==0o755)return null;
    }
    const marker=lstatSync(join(admissionDirectory,"closed"));
    if(!marker.isFile()||marker.uid!==ownerUid||marker.nlink!==1||(marker.mode&0o777)!==0o644||marker.size!==7)return null;
    fd=openSync(join(admissionDirectory,"closed"),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const opened=fstatSync(fd),markerBytes=Buffer.alloc(8);
    if(opened.dev!==marker.dev||opened.ino!==marker.ino||opened.mtimeMs!==marker.mtimeMs||readSync(fd,markerBytes,0,8,0)!==7||markerBytes.subarray(0,7).toString("utf8")!=="closed\n")return null;
    closeSync(fd);fd=undefined;
    fd=openSync(join(directory,"status.json"),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const file=fstatSync(fd);
    if(!file.isFile()||file.uid!==ownerUid||file.nlink!==1||(file.mode&0o777)!==0o644||file.size<2||file.size>2048)return null;
    const buf=Buffer.alloc(2049),n=readSync(fd,buf,0,buf.length,0);
    if(n!==file.size)return null;
    const v=JSON.parse(buf.subarray(0,n).toString("utf8"));
    if(!v||typeof v!=="object"||Array.isArray(v)||v.schema!==1||
      typeof v.updateId!=="string"||!/^[a-f0-9]{16}$/.test(v.updateId)||
      typeof v.updatedAt!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(v.updatedAt)||
      typeof v.phase!=="string")return null;
    // A prior completed or interrupted deployment must not be shown as the
    // current one. Require publication after this exact maintenance closure.
    const time=Date.parse(v.updatedAt);
    if(!Number.isFinite(time)||time<Math.floor(marker.mtimeMs)||time>now()+1000)return null;
    const active=Object.hasOwn(PROGRESS_PHASES,v.phase);
    const terminal=Object.hasOwn(TERMINAL_PHASES,v.phase);
    const keys=Object.keys(v).sort().join(",");
    if(active&&keys==="phase,progress,schema,updateId,updatedAt"&&
      Number.isInteger(v.progress)&&v.progress>=0&&v.progress<100)
      return {phase:v.phase,progress:v.progress};
    if(terminal&&keys==="phase,schema,updateId,updatedAt")return {phase:v.phase};
    // Completed while the admission gate is still closed is contradictory.
    // Never claim success on the maintenance wall in that situation.
    return null;
  }catch{return null;}finally{if(fd!==undefined)closeSync(fd);}
}

export function renderMaintenanceDocument(status) {
  let panel='<p class="zb-progress-note">Verified progress is not yet available.</p>';
  if(status&&Object.hasOwn(PROGRESS_PHASES,status.phase)&&Number.isInteger(status.progress)&&status.progress>=0&&status.progress<100){
    const p=status.progress;
    panel='<div class="zb-progress"><div class="zb-progress-label"><span>'+PROGRESS_PHASES[status.phase]+'</span><strong>'+p+'%</strong></div><progress aria-label="Verified deployment progress" max="100" value="'+p+'">'+p+'%</progress></div><p class="zb-progress-note">Based on completed update checkpoints.</p>';
  }else if(status&&Object.hasOwn(TERMINAL_PHASES,status.phase)){
    panel='<p class="zb-progress-note">'+TERMINAL_PHASES[status.phase]+'</p>';
  }
  return MAINTENANCE_HTML.replace('<a href="">Try again</a>',panel+'<a href="">Try again</a>');
}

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
  res.end(renderMaintenanceDocument(readMaintenanceProgress()));
}
