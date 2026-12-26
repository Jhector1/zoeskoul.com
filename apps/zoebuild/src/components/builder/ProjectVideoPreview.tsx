"use client";
import {useState,type CSSProperties,type Ref} from "react";
import ProjectPreviewLoading from "./ProjectPreviewLoading";
import styles from "./ProjectMediaLibrary.module.css";

type Props={src:string;videoRef?:Ref<HTMLVideoElement>;className?:string;style?:CSSProperties;onFailure?:()=>void};
/** Same player status for library previews and AI-generated video attachments. */
export default function ProjectVideoPreview(props:Props){
  return <VideoBody key={props.src} {...props}/>;
}
function VideoBody({src,videoRef,className,style,onFailure}:Props){
  const [loading,setLoading]=useState(true);
  const [failed,setFailed]=useState(false);
  if(failed)return <p className={styles.error} role="alert">Video playback unavailable. Download the original to view it.</p>;
  const ready=()=>setLoading(false);
  return <><ProjectPreviewLoading pending={loading} label="Loading video…"/>
    <video ref={videoRef} src={src} controls playsInline preload="metadata" className={className} style={style}
      onLoadedMetadata={ready} onCanPlay={ready} onPlaying={ready} onWaiting={()=>setLoading(true)}
      onPause={ready} onEnded={ready} onError={()=>{setFailed(true);onFailure?.();}}/>
  </>;
}
