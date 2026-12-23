/** Passive native website assets, not gallery uploads or executable source.
 * All transports use the same extension/MIME registry and project byte policy.
 * Decoders and storage authorization remain separate from MIME classification. */
export const WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION = Object.freeze({
  ".woff":"font/woff", ".woff2":"font/woff2", ".ttf":"font/ttf", ".otf":"font/otf",
  ".ico":"image/x-icon", ".gif":"image/gif", ".pdf":"application/pdf",
} as const);
export type WebsitePassiveAssetMime = (typeof WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION)[keyof typeof WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION];
export function isWebsitePassiveAssetMime(mime:string):mime is WebsitePassiveAssetMime {
  return (Object.values(WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION) as readonly string[]).includes(mime);
}
export function websitePassiveAssetMime(path:string):WebsitePassiveAssetMime|undefined {
  const ext=/\.[^./]+$/.exec(path)?.[0]?.toLowerCase();
  if(!ext||path.split("/").some(part=>!part||part.startsWith(".")))return undefined;
  return Object.hasOwn(WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION,ext)
    ? WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION[ext as keyof typeof WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION]:undefined;
}

/** Opaque PDF admission is shared by private document storage and source assets.
 * This checks the file signature, not the safety of document contents. */
export function hasPdfHeader(bytes:Uint8Array):boolean {
  return bytes.length>=5 && bytes[0]===37 && bytes[1]===80 && bytes[2]===68 && bytes[3]===70 && bytes[4]===45;
}

/** Native audio/video assets. Shared by save, decoding, detached transport and storage. */
export const NATIVE_AV_MIME_BY_EXTENSION = Object.freeze({
  ".mp4":"video/mp4", ".webm":"video/webm", ".mp3":"audio/mpeg",
  ".m4a":"audio/mp4", ".wav":"audio/wav", ".ogg":"audio/ogg", ".oga":"audio/ogg",
  ".aac":"audio/aac", ".flac":"audio/flac",
} as const);
export type NativeAvMime = (typeof NATIVE_AV_MIME_BY_EXTENSION)[keyof typeof NATIVE_AV_MIME_BY_EXTENSION];
export function isNativeAvMime(mime:string):mime is NativeAvMime {
  return (Object.values(NATIVE_AV_MIME_BY_EXTENSION) as readonly string[]).includes(mime);
}
/** Native AV is served only as non-hidden public assets, never executable source. */
export function detachedNativeAvMime(path:string):NativeAvMime|undefined {
  const ext=/\.[^./]+$/.exec(path)?.[0]?.toLowerCase();
  if(!ext||!path.startsWith("public/")||path.split("/").some(part=>part.startsWith(".")))return undefined;
  return nativeAvMimeForExtension(ext);
}
/** Extension lookup for verified compiled output as well as public source paths. */
export function nativeAvMimeForExtension(extension:string):NativeAvMime|undefined {
  const ext=extension.toLowerCase();
  return Object.hasOwn(NATIVE_AV_MIME_BY_EXTENSION,ext)?NATIVE_AV_MIME_BY_EXTENSION[ext as keyof typeof NATIVE_AV_MIME_BY_EXTENSION]:undefined;
}

/** Native source decode profiles. Provider generation and gallery upload retain
 * their own narrower operation budgets, not independent native format lists. */
export type NativeAvDecodeProfile = Readonly<{ext:string;demux:string;audio:readonly string[];video?:readonly string[]}>;
export const NATIVE_AV_DECODE_PROFILES:Readonly<Record<NativeAvMime,NativeAvDecodeProfile>>=Object.freeze({
 "video/mp4":{ext:"mp4",demux:"mov",audio:["aac","mp3"],video:["h264","av1","hevc"]},
 "video/webm":{ext:"webm",demux:"matroska",audio:["opus","vorbis"],video:["vp8","vp9","av1"]},
 "audio/mpeg":{ext:"mp3",demux:"mp3",audio:["mp3"]},
 "audio/mp4":{ext:"m4a",demux:"mov",audio:["aac","alac"]},
 "audio/wav":{ext:"wav",demux:"wav",audio:["pcm_s16le","pcm_s24le","pcm_s32le","pcm_u8","pcm_f32le","pcm_f64le"]},
 "audio/ogg":{ext:"ogg",demux:"ogg",audio:["opus","vorbis","flac"]},
 "audio/aac":{ext:"aac",demux:"aac",audio:["aac"]},
 "audio/flac":{ext:"flac",demux:"flac",audio:["flac"]},
});

/** Existing source decoder budgets, independent of commercial storage capacity. */
export const ZOEBUILD_NATIVE_AV_DECODE_LIMITS=Object.freeze({
  maxAudioSeconds:600, maxVideoSeconds:120, maxStreams:4, maxAudioStreams:1,
  minChannels:1, maxChannels:8, minSampleRate:8000, maxSampleRate:192000,
  maxVideoPixels:8_294_400,
  maxAllocationBytes:134217728, timeoutMs:20_000, maxOutputBytes:256*1024,
  threads:2,
} as const);

/** Same native MIME projection for trusted Runner and isolated hosting. */
export const WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION=Object.freeze({...WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION,...NATIVE_AV_MIME_BY_EXTENSION});
