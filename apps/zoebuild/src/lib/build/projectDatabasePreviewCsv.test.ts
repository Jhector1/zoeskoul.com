import {describe, expect, it} from "vitest";
import {databasePreviewCsv} from "./projectDatabasePreviewCsv";
import type {DatabaseBrowseResult} from "./projectDatabaseBrowserContract";
type Page=Extract<DatabaseBrowseResult,{kind:"rows"}>;
const page:Page={kind:"rows",table:"Products",offset:20,more:true,columnsTruncated:false,columns:[{name:"Name",type:"text",preview:true},{name:"privateBinary",type:"bytea",preview:false},{name:"Price",type:"numeric",preview:true}],rows:[["A, \"B\"\nC",null,"12.50"],[null,null,"-5"]]};
describe("database page preview CSV",()=>{
 it("quotes delimiters, quotes and line breaks, excludes unsupported columns and labels the page",()=>{
  const result=databasePreviewCsv(page);
  expect(result.filename).toBe("Products-development-preview-21.csv");
  expect(result.csv).toBe(`"Name","Price"\r\n"A, ""B""\nC","12.50"\r\n"","'-5"\r\n`);
 });
 it("neutralizes formula-like headers and cells including whitespace and control prefixes",()=>{
  const result=databasePreviewCsv({...page,columns:[{name:"=name",type:"text",preview:true}],rows:[["=1+1"],["  @SUM(1)"],["\tfoo"],["\uFEFF+2"],["ordinary"]]});
  expect(result.csv).toBe(`"'=name"\r\n"'=1+1"\r\n"'  @SUM(1)"\r\n"'\tfoo"\r\n"'\uFEFF+2"\r\n"ordinary"\r\n`);
 });
 it("handles empty results and safe names; refuses unsupported-only pages",()=>{
  expect(databasePreviewCsv({...page,table:"a/b",rows:[]}).filename).toBe("a_b-development-preview-21.csv");
  expect(databasePreviewCsv({...page,rows:[]}).csv).toBe('"Name","Price"\r\n');
  expect(()=>databasePreviewCsv({...page,columns:[]})).toThrow("DATABASE_EXPORT_NO_SUPPORTED_COLUMNS");
 });
});
