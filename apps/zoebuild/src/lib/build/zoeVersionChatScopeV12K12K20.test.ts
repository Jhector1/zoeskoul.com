import {describe,expect,it} from "vitest";
import {decodeZoeVersionChatScope,decodeZoeSourceHistoryChatScope,matchingZoeVersionScope,scopeForCodeProject} from "./zoeVersionChatScope";

describe("K20 saved-version chat scope",()=>{
  it("keeps a saved selection separate from monotonic source revisions",()=>{
    const scope=scopeForCodeProject(57,{activeHistoryVersion:16,activeHistorySourceVersion:57});
    expect(scope).toEqual({sourceVersion:57,savedVersion:16});
    expect(matchingZoeVersionScope(scope,{sourceVersion:57,savedVersion:15})).toBe(false);
    expect(matchingZoeVersionScope(scope,{sourceVersion:58,savedVersion:16})).toBe(false);
  });
  it("automatically begins a separate thread after ordinary source saves",()=>{
    expect(scopeForCodeProject(58,{activeHistoryVersion:16,activeHistorySourceVersion:57}))
      .toEqual({sourceVersion:58,savedVersion:58});
  });
  it("refuses malformed and untrusted chat identities",()=>{
    for(const value of [null,[],{sourceVersion:0,savedVersion:1},
      {sourceVersion:2,savedVersion:3},{sourceVersion:1.2,savedVersion:1},
      {sourceVersion:"57",savedVersion:16},{sourceVersion:57,savedVersion:"16"}])
      expect(decodeZoeVersionChatScope(value)).toBeNull();
  });
  it("enforces version-specific persistence and guards against stale browser responses",()=>{
    expect(matchingZoeVersionScope({sourceVersion:57,savedVersion:16},{sourceVersion:57,savedVersion:16})).toBe(true);
    expect(matchingZoeVersionScope(null,{sourceVersion:57,savedVersion:16})).toBe(false);
  });
});

describe("GEN13B.4 initial workspace source-history/chat boundary",()=>{
  const initial={ok:true,currentVersion:0,activeVersion:null,hasMore:false,revisions:[]};
  it("decodes the exact unsaved source history as a private initial conversation",()=>{
    expect(decodeZoeSourceHistoryChatScope(initial,0)).toEqual({sourceVersion:0,savedVersion:0});
    expect(matchingZoeVersionScope(decodeZoeSourceHistoryChatScope(initial,0),scopeForCodeProject(0,null))).toBe(true);
    expect(decodeZoeVersionChatScope({sourceVersion:0,savedVersion:null})).toBeNull();
  });
  it("preserves positive saved selections and rejects stale or malformed source history",()=>{
    expect(decodeZoeSourceHistoryChatScope({ok:true,currentVersion:57,activeVersion:16},57)).toEqual({sourceVersion:57,savedVersion:16});
    for (const value of [null,[],{...initial,ok:false},{...initial,activeVersion:0},{...initial,activeVersion:1},
      {...initial,hasMore:true},{...initial,revisions:[{version:0}]},{...initial,revisions:null},
      {ok:true,currentVersion:1,activeVersion:null},{ok:true,currentVersion:1,activeVersion:0}]) {
      expect(decodeZoeSourceHistoryChatScope(value,0)).toBeNull();
    }
    expect(decodeZoeSourceHistoryChatScope(initial,1)).toBeNull();
    expect(decodeZoeSourceHistoryChatScope({ok:true,currentVersion:1,activeVersion:null},1)).toBeNull();
    expect(decodeZoeSourceHistoryChatScope({ok:true,currentVersion:1,activeVersion:0},1)).toBeNull();
  });
});
