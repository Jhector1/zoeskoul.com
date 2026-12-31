/** Wire names and order are part of the hashed structured-output schema.
 * The product supplies concrete ports only after its own domain admission. */
type Grants = {
  pagePlanning:boolean, mediaAvailable:boolean, mediaGeneration:boolean, functionalVerification:boolean,
  shopifyDiscovery:boolean, databaseSchema:boolean, mail:boolean
}
const always=()=>true
const media=(g:Grants)=>g.mediaAvailable
type Effect='read'|'draft'|'proposal'|'billable'|'asset'
function tool(permission:string,effect:Effect,enabled:(g:Grants)=>boolean=always,owner:'zoebuild'|'zoemail'='zoebuild'){
  return Object.freeze({owner,permission,enabled,effect,scope:'project',timeout:'remaining execution deadline',
    input:'zoeProjectAgentResponseSchema',output:'validated observation or terminal proposal',
    approval:effect==='proposal'?'product review':'server admission',
    idempotency:effect==='read'?'revision':'checkpoint ordinal',automaticRetry:false,
    audit:'project execution, action, ordinal and outcome'} as const)
}
export const projectTools=Object.freeze({
  list:tool('files.list','read'),
  read:tool('files.read','read'),
  read_many:tool('files.read','read'),
  inspect:tool('files.inspect','read'),
  search:tool('files.search','read'),
  patch:tool('draft.patch','draft'),
  stage:tool('draft.stage','draft'),
  read_staged:tool('draft.read','read'),
  unstage:tool('draft.unstage','draft'),
  propose:tool('draft.propose','proposal'),
  page_plan:tool('pages.plan','draft',g=>g.pagePlanning),
  media_list:tool('assets.list','read',media),
  media_select:tool('assets.select','asset',media),
  media_generate:tool('assets.generate','billable',g=>media(g)&&g.mediaGeneration),
  functional_plan:tool('preview.plan','draft',g=>g.functionalVerification),
  shopify_discover:tool('shopify.discover','proposal',g=>g.shopifyDiscovery),
  database_schema:tool('database.schema','read',g=>g.databaseSchema),
  mail_prepare:tool('mail.prepare','proposal',g=>g.mail,'zoemail')
})
export type ProjectAction=keyof typeof projectTools
export function offeredProjectTools(grants:Grants):string[]{
  return (Object.keys(projectTools) as ProjectAction[]).filter(key=>projectTools[key].enabled(grants))
}
