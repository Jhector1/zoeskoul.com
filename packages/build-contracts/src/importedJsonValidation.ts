/** A deterministic early check for explicitly imported, relative JSON modules.
 * Do not apply strict JSON to unrelated configuration files (e.g. JSONC
 * tsconfig), and never expose document contents or parser error text. The
 * compiler is still authoritative for dynamic imports and aliases. */
export function firstInvalidImportedJson(files:ReadonlyMap<string,string>):string|null {
  const checked=new Set<string>();
  for(const [path,source] of files){
    if(!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(path))continue;
    for(const match of source.matchAll(/^\s*(?:import\s+(?:[^;\r\n]*?\s+from\s+)?|export\s+[^;\r\n]*?\s+from\s+)(["'])(\.{1,2}\/[^"'\r\n]+\.json)\1/gm)){
      const parts=path.split("/").slice(0,-1);
      let safe=true;
      for(const segment of match[2]!.split("/")){
        if(segment==="."||!segment)continue;
        if(segment===".."){if(!parts.length){safe=false;break;}parts.pop();}
        else parts.push(segment);
      }
      const resolved=parts.join("/");
      if(!safe||checked.has(resolved)||!files.has(resolved))continue;
      checked.add(resolved);
      try{JSON.parse(files.get(resolved)!.replace(/^\uFEFF/,""));}
      catch{return resolved;}
    }
  }
  return null;
}
