/** Server-owned operator pilot policy; no browser-supplied limits. */
export const MEDIA_PILOT_DEFAULT_LIMIT=3;
export const VIDEO_PILOT_DEFAULT_LIMIT=1;
export const MEDIA_PILOT_MAX_LIMIT=20;
export const VIDEO_PILOT_MAX_LIMIT=10;
type Env=Readonly<Record<string,string|undefined>>;
export type MediaPilotLimits=Readonly<{media:number;video:number}>;
function limit(value:string|undefined,fallback:number,max:number):number {
  if(value===undefined)return fallback;
  if(!/^[1-9][0-9]*$/.test(value))throw Error("MEDIA_PILOT_QUOTA_CONFIG_INVALID");
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n>max)throw Error("MEDIA_PILOT_QUOTA_CONFIG_INVALID");
  return n;
}
export function readMediaPilotLimits(env:Env):MediaPilotLimits {
  const media=limit(env.ZOEBUILD_MEDIA_PILOT_DAILY_LIMIT,MEDIA_PILOT_DEFAULT_LIMIT,MEDIA_PILOT_MAX_LIMIT);
  const video=limit(env.ZOEBUILD_VIDEO_PILOT_DAILY_LIMIT,VIDEO_PILOT_DEFAULT_LIMIT,VIDEO_PILOT_MAX_LIMIT);
  if(video>media)throw Error("MEDIA_PILOT_QUOTA_CONFIG_INVALID");
  return {media,video};
}
type Slot=Readonly<{dailySlot:number;kind:string}>;
export type MediaPilotQuotaDecision=Readonly<{dailySlot:number}>|Readonly<{code:"MEDIA_VIDEO_DAILY_LIMIT"|"MEDIA_PILOT_DAILY_LIMIT"}>;
/** Count every durable claim, even terminal failures. Slot allocation stays
 * inside the caller's serializable transaction and unique DB constraint. */
export function chooseMediaPilotSlot(slots:readonly Slot[],kind:"image"|"video",limits:MediaPilotLimits):MediaPilotQuotaDecision {
  if(kind==="video"&&slots.filter(row=>row.kind==="video").length>=limits.video)return {code:"MEDIA_VIDEO_DAILY_LIMIT"};
  // Count claims even if a previous configuration allowed higher slot numbers.
  if(slots.length>=limits.media)return {code:"MEDIA_PILOT_DAILY_LIMIT"};
  const used=new Set(slots.map(row=>row.dailySlot));
  for(let slot=1;slot<=limits.media;slot++)if(!used.has(slot))return {dailySlot:slot};
  return {code:"MEDIA_PILOT_DAILY_LIMIT"};
}
