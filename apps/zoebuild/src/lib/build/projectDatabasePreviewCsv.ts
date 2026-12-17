import type {DatabaseBrowseResult} from "./projectDatabaseBrowserContract";

type RowPage=Extract<DatabaseBrowseResult,{kind:"rows"}>;
// Quote every value (including headers) and neutralize spreadsheet formulas.
// CSV is an explicitly lossy preview export, not a backup or import format.
function csvField(value:string):string {
  const safe=/^[\s\u0000-\u001f\u007f\ufeff]*[=+@-]/u.test(value)||/^[\t\r\n]/.test(value)?"'"+value:value;
  return '"'+safe.replace(/"/g,'""')+'"';
}
export function databasePreviewCsv(page:RowPage):{filename:string;csv:string} {
  const supported=page.columns.flatMap((c,i)=>c.preview?[i]:[]);
  if(!supported.length)throw Error("DATABASE_EXPORT_NO_SUPPORTED_COLUMNS");
  const records=[supported.map(i=>page.columns[i]!.name),...page.rows.map(row=>supported.map(i=>row[i]??""))];
  const table=page.table.replace(/[^a-zA-Z0-9_-]/g,"_").slice(0,63)||"table";
  return {filename:`${table}-development-preview-${page.offset+1}.csv`,csv:records.map(row=>row.map(csvField).join(",")).join("\r\n")+"\r\n"};
}
