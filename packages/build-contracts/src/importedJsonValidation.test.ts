import {describe,expect,it} from "vitest";
import {firstInvalidImportedJson} from "./importedJsonValidation";
describe("early imported JSON diagnostics",()=>{
  it("identifies the precise corrupt imported module without exposing content",()=>{
    expect(firstInvalidImportedJson(new Map([["src/data/model.ts","import settings from './settings.json'"],["src/data/settings.json","<svg/>"],["tsconfig.json","// jsonc"]]))).toBe("src/data/settings.json");
  });
  it("handles a nested relative import and permits BOMs and unrelated JSONC",()=>{
    const files=new Map([["src/components/Layout.tsx","import settings from '../data/settings.json'"],["src/data/settings.json","\uFEFF{\"palette\":{}}"],["tsconfig.json","// jsonc"]]);
    expect(firstInvalidImportedJson(files)).toBeNull();
    files.set("src/data/settings.json", "");expect(firstInvalidImportedJson(files)).toBe("src/data/settings.json");
  });
});
