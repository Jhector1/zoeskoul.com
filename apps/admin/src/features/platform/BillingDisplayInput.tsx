import {useEffect,useRef,useState} from "react";
import {formatDisplayUnits,parseDisplayUnits} from "./billingDisplayUnits";

export function BillingDisplayInput({label,units,scale,onChange,disabled,whole=false,min=1n,max=9223372036854775807n}:{label:string;units:string;scale:bigint;onChange:(units:string)=>void;disabled?:boolean;whole?:boolean;min?:bigint;max?:bigint}){
 const [text,setText]=useState(()=>formatDisplayUnits(units,scale));
 const input=useRef<HTMLInputElement>(null);
 const parse=(v:string)=>whole&&!/^\d+$/.test(v)?"":parseDisplayUnits(v,scale,min,max);
 useEffect(()=>{setText(previous=>parse(previous)===units?previous:formatDisplayUnits(units,scale));},[units,scale,min,max,whole]);
 useEffect(()=>{input.current?.setCustomValidity(text&&!parse(text)?"Enter an exact amount within the allowed range.":"");},[text,scale,min,max,whole]);
 return <input ref={input} aria-label={label} type="text" inputMode={whole?"numeric":"decimal"} required disabled={disabled} maxLength={52} value={text} onChange={event=>{const next=event.target.value;const parsed=parse(next);event.target.setCustomValidity(next&&!parsed?"Enter an exact amount within the allowed range.":"");setText(next);onChange(parsed);}}/>;
}
