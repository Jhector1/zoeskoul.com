"use client";

import type {ComponentProps,ReactNode} from "react";
import Tooltip from "@zoeskoul/learner-workspace/ui/Tooltip";
import {IconFolder,IconFile,IconPencil,IconTrash,IconChevronRight,IconPlay} from "@zoeskoul/learner-workspace/ide/fullide/icons";
import styles from "./ProjectMediaLibrary.module.css";

type Glyph="folder"|"file"|"rename"|"trash"|"chevron"|"video"|"image"|"upload"|"newFolder"|"refresh"|"replace"|"download"|"move"|"restore"|"close"|"play"|"table"|"check"|"coin"|"wallet"|"plus";
export function ZoeFileGlyph({name}:{name:Glyph}) {
  const shared={folder:IconFolder,file:IconFile,rename:IconPencil,trash:IconTrash,chevron:IconChevronRight,video:IconPlay,play:IconPlay} as const;
  if(name in shared){const Icon=shared[name as keyof typeof shared];return <span className={styles.glyph} aria-hidden="true"><Icon/></span>;}
  const paths:Partial<Record<Glyph,string>>={plus:"M12 5v14M5 12h14",table:"M3 5h18v14H3z M3 10h18 M3 14h18 M9 10v9 M15 10v9",check:"m5 12 4 4L19 6",coin:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v10 M9 9h4a2 2 0 0 1 0 4h-2a2 2 0 0 0 0 4h4",wallet:"M3 6h17v14H3z M3 6l14-3v3 M15 11h6v5h-6a2.5 2.5 0 0 1 0-5z",image:"M4 4h16v16H4z M4 16l5-5 4 4 3-3 4 4 M15 8h.01",upload:"M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5",newFolder:"M3 6h7l2 2h9v12H3z M12 11v6m-3-3h6",refresh:"M20 12a8 8 0 1 0-2.34 5.66 M20 6v6h-6",replace:"M3 7h14m-4-4 4 4-4 4M21 17H7m4-4-4 4 4 4",download:"M12 3v13m-5-5 5 5 5-5M4 16v4h16v-4",move:"M3 6h7l2 2h9v12H3z M8 14h8m-3-3 3 3-3 3",restore:"M4 11a8 8 0 1 1 2 6M4 4v7h7",close:"m6 6 12 12M18 6 6 18"};
  return <span className={styles.glyph} aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg></span>;
}

type Action={label:string;tip?:string;icon:Glyph;children?:ReactNode;danger?:boolean};
export function ZoeFileAction({label,tip=label,icon,children,danger,...props}:Action&Omit<ComponentProps<"button">,"children"|"aria-label"|"className"|"type">){
  return <Tooltip tip={tip} side="top"><button {...props} type="button" aria-label={label} className={`${styles.iconAction} ${children?styles.labeledAction:""} ${danger?styles.dangerAction:""}`}><ZoeFileGlyph name={icon}/>{children}</button></Tooltip>;
}
export function ZoeFileDownload({href,label="Download"}:{href:string;label?:string}){
  return <Tooltip tip="Download" side="top"><a className={styles.iconAction} href={href} download aria-label={label}><ZoeFileGlyph name="download"/></a></Tooltip>;
}
