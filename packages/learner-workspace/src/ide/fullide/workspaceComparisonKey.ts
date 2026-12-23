/** Exact comparison without materializing another JSON string containing all
 * original Base64 bytes. Strings are immutable; retain references to the same
 * values and compare their full contents, never trust a supplied checksum. */
export type WorkspaceComparisonKey = string | Readonly<{structure:string; payloads:readonly string[]}>;

export function makeWorkspaceComparisonKey(value:unknown):WorkspaceComparisonKey {
    const payloads:string[]=[];
    const structure=JSON.stringify(value,function(this:unknown,key,child:unknown){
        if(key==="data"&&typeof child==="string"&&this&&typeof this==="object"&&
            (this as {encoding?:unknown}).encoding==="base64"){
            const index=payloads.push(child)-1;
            return {workspaceBinaryPayloadIndex:index};
        }
        return child;
    }) ?? "undefined";
    return payloads.length?{structure,payloads}:structure;
}

export function workspaceComparisonKeysEqual(a:WorkspaceComparisonKey|null,b:WorkspaceComparisonKey|null):boolean {
    if(a===b)return true;
    return a!==null&&b!==null&&typeof a!=="string"&&typeof b!=="string"&&
        a.structure===b.structure&&a.payloads.length===b.payloads.length&&
        a.payloads.every((payload,i)=>payload===b.payloads[i]);
}

export function combineWorkspaceComparisonKeys(a:WorkspaceComparisonKey,b:WorkspaceComparisonKey):WorkspaceComparisonKey {
    if(typeof a==="string"&&typeof b==="string")return `${a}::initial:${b}`;
    const part=(key:WorkspaceComparisonKey)=>typeof key==="string"?{structure:key,count:0}:{structure:key.structure,count:key.payloads.length};
    return {structure:JSON.stringify([part(a),part(b)]),payloads:[...(typeof a==="string"?[]:a.payloads),...(typeof b==="string"?[]:b.payloads)]};
}
