export const ZOE_BUILD_LOGO_PATH = "/zoebuild-logo.png";

/** One platform-owned badge. No customer source changes, cookies, plan claims,
 * project tokens or generated application URLs enter the script. The hosted
 * variant is projected into publication_http.py by policy:check/--write. */
export function zoeBuildSiteBadgeScript(input:Readonly<{mode:"preview";editorOrigin:string;projectId:string}|{mode:"published";editorOrigin:string}>):string {
  const preview=input.mode==="preview";
  const origin=input.editorOrigin;
  const url=new URL(origin);
  if(url.protocol!=="https:"||url.origin!==origin)throw Error("Invalid badge origin");
  if(preview&&!/^[A-Za-z0-9_-]{1,128}$/.test(input.projectId))throw Error("Invalid badge project");
  const href=preview?`${origin}/en/projects/${encodeURIComponent(input.projectId)}`:origin;
  const config=JSON.stringify({preview,href,logo:origin+ZOE_BUILD_LOGO_PATH,label:preview?"Edit with ZoeBuild":"Built with ZoeBuild",id:preview?"zoebuild-preview-branding":"zoebuild-hosted-branding"});
  return `<script data-zoebuild-branding>(function(c){var s=document.currentScript;if(s)s.remove();if(c.preview&&window.top!==window.self)return;function mount(){if(!document.body||document.getElementById(c.id))return;var h=document.createElement("div");h.id=c.id;h.style.cssText="position:fixed!important;bottom:max(12px,env(safe-area-inset-bottom))!important;right:max(12px,env(safe-area-inset-right))!important;z-index:2147483647!important;display:block!important;max-width:calc(100vw - 24px)!important;";var r=h.attachShadow({mode:"closed"});var style=document.createElement("style");style.textContent="a{display:inline-flex;box-sizing:border-box;align-items:center;gap:6px;padding:6px 10px;border:1px solid #80b000;border-radius:8px;background:#c6ff32;color:#142000;text-decoration:none;font:600 12px/18px system-ui,sans-serif;box-shadow:0 2px 10px #0003;white-space:nowrap}a:hover{background:#b7f51d}a:active{background:#a7e900}a:focus-visible{outline:2px solid #142000;outline-offset:2px}img{width:18px;height:18px;object-fit:contain;flex:none}";var a=document.createElement("a");a.href=c.href;a.target=c.preview?"_self":"_blank";a.rel="noopener noreferrer";a.setAttribute("aria-label",c.label+(c.preview?"":" (opens in a new tab)"));a.addEventListener("click",function(e){e.stopPropagation();});var img=document.createElement("img");img.src=c.logo;img.alt="";img.referrerPolicy="no-referrer";img.width=18;img.height=18;var text=document.createElement("span");text.textContent=c.label;a.append(img,text);r.append(style,a);document.body.append(h);}function later(){requestAnimationFrame(function(){requestAnimationFrame(mount);});}if(document.readyState==="complete")later();else window.addEventListener("load",later,{once:true});})(${config});</script>`;
}
