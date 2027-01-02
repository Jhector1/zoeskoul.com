/** Wire names and order are part of the hashed structured-output schema.
 * The product supplies concrete ports only after its own domain admission. */
import {capabilities} from "@zoeskoul/ai-client/protocol"
import {mailProposals} from "@zoeskoul/platform-server/mail/sdk"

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
// The same proposal language is offered by mail_prepare and email.propose.
// Product commands, mailbox selection and approval material stay in Mail.
export const emailTools = Object.freeze({
  capability:"email.propose",
  permission:capabilities["email.propose"].permission,
  tool:projectTools.mail_prepare,
  actions:mailProposals,
  instructions:"Use mailbox.search for a query, mailbox.draft for a new draft, mailbox.reply for reply text, and mailbox.send to open a message for explicit human sending. Only the user selects a mailbox and a reply target. Never request private message contents or invent identifiers. Use campaign.create to prepare a campaign. automation.schedule requires a previously approved campaign ID and separate human confirmation. Never claim a search, send, approval or automation ran."
} as const)
export type ProjectAction=keyof typeof projectTools
export function offeredProjectTools(grants:Grants):string[]{
  return (Object.keys(projectTools) as ProjectAction[]).filter(key=>projectTools[key].enabled(grants))
}
