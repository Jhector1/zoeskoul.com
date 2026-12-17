"use client";

import {useEffect,useId,useRef,type ReactNode} from "react";
import {ZoeFileGlyph} from "./ZoeFileAction";
import styles from "./ProjectMediaLibrary.module.css";

/** Shared native modal shell: retains browser focus containment and Escape handling. */
export default function ZoeProjectPopup({open,title,onDismiss,busy=false,wide=false,keepMounted=false,children}:{open:boolean;title:string;onDismiss:()=>void;busy?:boolean;wide?:boolean;keepMounted?:boolean;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  const titleId=useId();
  useEffect(()=>{
    const dialog=ref.current;
    if(!dialog)return;
    if(!open){if(dialog.open)dialog.close();return;}
    const previous=document.activeElement;
    if(!dialog.open)dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-popup-initial-focus]")?.focus();
    return ()=>{if(dialog.open)dialog.close();if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};
  },[open]);
  return <dialog ref={ref} className={`${styles.dialog} ${wide?styles.widePopup:styles.compactPopup}`} aria-labelledby={titleId} onCancel={event=>{event.preventDefault();if(!busy)onDismiss();}}>
    <header className={styles.dialogTop}><h2 id={titleId}>{title}</h2><button type="button" className={styles.iconAction} aria-label="Close dialog" title="Close" disabled={busy} onClick={onDismiss}><ZoeFileGlyph name="close"/></button></header>
    {open||keepMounted?children:null}
  </dialog>;
}
