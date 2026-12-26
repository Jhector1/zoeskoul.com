import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {ZoeChatTurn} from "@/lib/build/zoeChatTurns";

export type SuggestionFeatures=Readonly<{auth?:boolean;database?:boolean;email?:boolean;storage?:boolean}>;
type Project=Readonly<{title:string;description:string|null;sourceVersion:number;stackId:string|null}>;

/** Local evidence only. Neither source nor conversation text becomes an instruction.
 * Scan the inventory once per source change, independently of keystrokes or chat. */
export function suggestionInventory(workspace:WorkspaceStateV2){
  let images=0,pages=0,remaining=512*1024;
  const samples:string[]=[];
  for(const node of workspace.nodes){
    if(node.kind!=="file")continue;
    if(/\.(?:png|jpe?g|webp|avif|gif)$/i.test(node.name))images++;
    if(node.binary||!/^.+\.(?:[jt]sx?|html?|vue|svelte|css|mdx)$/i.test(node.name)||/\.gen\.|\.min\.|\.test\./i.test(node.name))continue;
    if(/\.(?:[jt]sx|html?|mdx)$/i.test(node.name))pages++;
    samples.push(node.name);
    if(!remaining)continue;
    const sample=node.content.slice(0,Math.min(remaining,32768));
    samples.push(sample);
    remaining-=sample.length;
  }
  const text=samples.join("\n").toLowerCase();
  return {images,pages,form:/<form\b|useform\b/.test(text),contact:/contact|mailto:/.test(text),
    faq:/faq|frequently asked/.test(text),gallery:/gallery|lightbox|carousel/.test(text),
    menu:/<nav\b|navbar|navigation/.test(text),cart:/cart|basket/.test(text),
    search:/search|filter/.test(text),login:/sign.?in|log.?in/.test(text),
    reset:/forgot.?password|reset.?password/.test(text),empty:/empty.?state|no results|nothing found/.test(text),
    lazy:/loading\s*=\s*["']lazy/.test(text),seo:/description["']?\s*[:,=]|<meta\b/.test(text),
    skip:/skip to (?:main|content)|skiplink/.test(text),validation:/aria-invalid|validation|fieldError/i.test(text)};
}

export function projectSuggestions(input:Readonly<{project:Project;inventory:ReturnType<typeof suggestionInventory>;
  features?:SuggestionFeatures;commerce:boolean;history:readonly ZoeChatTurn[]}>):string[]{
  const {project,inventory:s,features,commerce}=input;
  if(project.sourceVersion<1||project.stackId!=="tanstack-start-v1"||!s.pages)return [];
  const about=(project.title+" "+(project.description??"")).slice(0,1024);
  const recent=input.history.slice(-24).filter(t=>t.role==="user"&&!t.activity).slice(-6)
    .map(t=>t.text.trim().slice(0,1024).toLowerCase());
  const candidates:{text:string;score:number}[]=[];
  function offer(eligible:unknown,topic:RegExp,text:string,priority:number){
    if(!eligible||recent.includes(text.toLowerCase()))return;
    const index=recent.findLastIndex(line=>topic.test(line));
    const score=priority+(topic.test(about)?10:0)+(index>=0?20+index:0);
    candidates.push({text,score});
  }
  offer(commerce&&!s.cart,/store|shop|cart|product/i,"Check the storefront for a missing cart link and add it where shoppers can find it.",9);
  offer(commerce&&s.cart&&!s.empty,/store|shop|cart|product/i,"Add an empty-cart view with a link back to the products.",9);
  offer(features?.auth&&s.login&&!s.reset,/login|sign.in|account|password/i,"Check the sign-in flow for a missing password recovery option and suggest a safe fix.",9);
  offer(features?.database&&s.search&&!s.empty,/search|filter|result/i,"Show a helpful empty state and a clear-filters action when a search returns no results.",8);
  offer(s.form&&!s.validation,/contact|form|validat/i,"Add accessible inline validation to the existing form.",8);
  offer(features?.email&&!s.contact&&!s.form,/contact|email|inquir/i,"Add a contact form with email validation and a clear success message.",6);
  offer(s.images>=3&&!s.gallery,/portfolio|photo|gallery|image/i,"Use the existing images to create a responsive gallery with keyboard navigation.",7);
  offer(s.images>=3&&!s.lazy,/speed|performance|image/i,"Check below-the-fold images for missing lazy loading and keep the main image eager.",6);
  offer(s.menu&&!s.skip,/keyboard|accessib|navigation/i,"Add a keyboard-accessible skip link before the main navigation.",6);
  offer(!s.faq&&(/service|pricing|restaurant|book|shop/i.test(about)||commerce||s.form),/faq|question|pricing/i,"Add a short FAQ covering common visitor questions. Flag any answers that need my input.",4);
  offer(!s.seo,/seo|search engine|description/i,"Review page titles and add any missing search descriptions.",3);
  offer(s.pages>1,/mobile|layout/i,"Review the page layouts on small screens and fix horizontal overflow.",2);
  return candidates.sort((a,b)=>b.score-a.score).slice(0,3).map(c=>c.text);
}
