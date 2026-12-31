export const DATABASE_QUERY_REPLY_PREFIX="Development database query result (read-only).";
export const PRODUCTION_DATABASE_QUERY_CARD_PREFIX="[zoe-production-query-v1] ";
export const PRODUCTION_DATABASE_QUERY_CONTEXT_TEXT="A read-only production database query was prepared. Live record values are not stored in chat; use the query card to view current records.";
export const DATABASE_QUERY_CONTEXT_TEXT="Development database query completed. Record values are omitted from AI conversation context; request a new database read if needed.";
export function redactZoeDatabaseQueryContext(text:string):string {
 return text.startsWith(DATABASE_QUERY_REPLY_PREFIX)?DATABASE_QUERY_CONTEXT_TEXT:text.startsWith(PRODUCTION_DATABASE_QUERY_CARD_PREFIX)?PRODUCTION_DATABASE_QUERY_CONTEXT_TEXT:text;
}
