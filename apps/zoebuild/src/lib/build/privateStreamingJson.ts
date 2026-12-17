/** Syntax-only JSON validation, with no materialized values or token buffers.
 * A fixed nesting ceiling bounds adversarial parser state independently of file
 * size. Strings, numbers and whitespace may span any number of input chunks. */
const MAX_DEPTH=4096;
const invalid=()=>Error("BUILD_PROJECT_FILE_INVALID");
type Frame="array-first"|"array-value"|"array-next"|"object-first"|"object-key"|"object-colon"|"object-value"|"object-next";
type NumberState="minus"|"zero"|"integer"|"dot"|"fraction"|"exponent"|"exponent-sign"|"exponent-digits";
const digit=(c:number)=>c>=48&&c<=57;
const hex=(c:number)=>digit(c)||(c>=65&&c<=70)||(c>=97&&c<=102);
const whitespace=(c:number)=>c===32||c===9||c===10||c===13;
const terminalNumber=(state:NumberState)=>state==="zero"||state==="integer"||state==="fraction"||state==="exponent-digits";

export class PrivateStreamingJsonValidator {
 private readonly stack:Frame[]=[];
 private rootDone=false;
 private mode:"normal"|"string"|"escape"|"unicode"|"number"|"literal"="normal";
 private number:NumberState="zero";
 private unicodeRemaining=0;
 private literal="";
 private literalOffset=0;
 private key=false;
 private finished=false;
 private fail():never{throw invalid();}
 private push(frame:Frame){if(this.stack.length>=MAX_DEPTH)this.fail();this.stack.push(frame);}
 private replace(frame:Frame){this.stack[this.stack.length-1]=frame;}
 private valueDone(){
  const frame=this.stack.at(-1);
  if(frame===undefined){if(this.rootDone)this.fail();this.rootDone=true;}
  else if(frame==="array-first"||frame==="array-value")this.replace("array-next");
  else if(frame==="object-value")this.replace("object-next");
  else this.fail();
 }
 private close(){this.stack.pop();this.valueDone();}
 private startValue(c:number){
  if(c===123){this.push("object-first");return;}
  if(c===91){this.push("array-first");return;}
  if(c===34){this.key=false;this.mode="string";return;}
  if(c===45||digit(c)){this.mode="number";this.number=c===45?"minus":c===48?"zero":"integer";return;}
  if(c===116||c===102||c===110){this.mode="literal";this.literal=c===116?"true":c===102?"false":"null";this.literalOffset=1;return;}
  this.fail();
 }
 private normal(c:number){
  if(whitespace(c))return;
  const frame=this.stack.at(-1);
  switch(frame){
   case undefined:if(this.rootDone)this.fail();this.startValue(c);return;
   case "array-first":if(c===93){this.close();return;}this.startValue(c);return;
   case "array-value":this.startValue(c);return;
   case "array-next":if(c===93){this.close();return;}if(c!==44)this.fail();this.replace("array-value");return;
   case "object-first":
   case "object-key":if(frame==="object-first"&&c===125){this.close();return;}if(c!==34)this.fail();this.key=true;this.mode="string";return;
   case "object-colon":if(c!==58)this.fail();this.replace("object-value");return;
   case "object-value":this.startValue(c);return;
   case "object-next":if(c===125){this.close();return;}if(c!==44)this.fail();this.replace("object-key");return;
  }
 }
 /** Returns false only when a valid number ends before the current character. */
 private numberChar(c:number):boolean{
  const state=this.number;
  if(state==="minus"){
   if(!digit(c))this.fail();this.number=c===48?"zero":"integer";return true;
  }
  if(state==="dot"||state==="exponent-sign"){
   if(!digit(c))this.fail();this.number=state==="dot"?"fraction":"exponent-digits";return true;
  }
  if(state==="exponent"){
   if(c===43||c===45){this.number="exponent-sign";return true;}
   if(!digit(c))this.fail();this.number="exponent-digits";return true;
  }
  if(digit(c)){if(state==="zero")this.fail();return true;}
  if(c===46&&(state==="zero"||state==="integer")){this.number="dot";return true;}
  if((c===69||c===101)&&(state==="zero"||state==="integer"||state==="fraction")){this.number="exponent";return true;}
  if(!terminalNumber(state))this.fail();
  this.mode="normal";this.valueDone();return false;
 }
 write(text:string){
  if(this.finished)this.fail();
  for(let i=0;i<text.length;i++){
   const c=text.charCodeAt(i);
   switch(this.mode){
    case "normal":this.normal(c);break;
    case "string":
     if(c===34){this.mode="normal";if(this.key)this.replace("object-colon");else this.valueDone();}
     else if(c===92)this.mode="escape";
     else if(c<32)this.fail();
     break;
    case "escape":
     if(c===117){this.unicodeRemaining=4;this.mode="unicode";}
     else if(c===34||c===92||c===47||c===98||c===102||c===110||c===114||c===116)this.mode="string";
     else this.fail();break;
    case "unicode":if(!hex(c))this.fail();if(--this.unicodeRemaining===0)this.mode="string";break;
    case "literal":if(c!==this.literal.charCodeAt(this.literalOffset++))this.fail();if(this.literalOffset===this.literal.length){this.mode="normal";this.valueDone();}break;
    case "number":if(!this.numberChar(c))this.normal(c);break;
   }
  }
 }
 finish(){
  if(this.finished)this.fail();
  if(this.mode==="number"&&terminalNumber(this.number)){this.mode="normal";this.valueDone();}
  if(this.mode!=="normal"||this.stack.length!==0||!this.rootDone)this.fail();
  this.finished=true;
 }
}
