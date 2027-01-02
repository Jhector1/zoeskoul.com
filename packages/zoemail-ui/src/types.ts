/** JSON projections consumed by both Mail interfaces. No provider credentials or ORM imports. */
export type WireDate = string;
export type Call = <T>(action: string, data?: Record<string, unknown>) => Promise<T>;
export type Box = {id:string; email:string; health:string; syncedAt:WireDate|null; imap:string; smtp:string; port:number; provider:string; saveSent:boolean; signature:string; folders:{path:string;special:string|null;partial:boolean}[];permissions:string[]};
export type Row = {id:string;boxId:string;subject:string;sender:string;recipients:string;thread:string;date:WireDate;seen:boolean;flagged:boolean;path:string;attachments:unknown;preview:string};
export type ProjectChoice = {id:string;title:string};
export type WorkspaceCapabilities = {send?:boolean;connectionAllowance?:boolean;connect:boolean;studio:boolean;ai:boolean;publication:boolean;testSend:boolean;campaigns:boolean;campaignDraft:boolean;campaignDispatch:boolean;automation?:boolean;subscribers:boolean;forms:boolean;domains:boolean;administration:boolean};
export type Data = {directory?:boolean;projects?:ProjectChoice[];moreProjects?:boolean;capabilities?:WorkspaceCapabilities;mailRoute?:string;boxes:Box[];canConnect:boolean;actions:{id:string;status:string;createdAt:WireDate;boxId:string;archived?:boolean}[];more:boolean;letters:Row[]};
export type FileMeta = {name:string;index:number;size:number;hash:string};
export type Letter = Omit<Row,"attachments"|"preview"> & {body:string;cc:string;bcc:string;replyTo:string;attachments:FileMeta[];html?:string;blocked?:boolean;related:Pick<Row,"boxId"|"id"|"subject"|"date"|"seen">[]};
export type History = {forms:{id:string;title:string;kind:string;active:boolean}[];inquiries:{eventId:string;message:string;filename:string|null;createdAt:WireDate;form:{title:string;boxId:string};event:{contact:{email:string}|null;deliveries:{purpose:string;status:string}[]}}[]};
export type Design = {subject:string;preheader:string;source:string;html:string;text:string;hash:string;bytes:number};
export type Saved = Design & {id:string;series:string;revision:number};
export type Campaign = {id:string;designId:string;senderId:string;audienceId:string;artifact:string;approval:string|null;selected:string[];status:string;filter:string;budget:number;scheduledAt:WireDate;timezone:string};
export type CampaignData = {campaigns:Campaign[];designs:{id:string;hash:string;subject:string;revision:number}[];senders:{id:string;email:string}[];audiences:{id:string;name:string}[]};
export type Analytics = {selected:number;eligible:number;withdrawals:number;submitted:number;accepted:number;attempts:number;counts:Record<string,number>;events:Record<string,number>};
export type Audience = {audiences:{id:string;name:string}[];people:{id:string;email:string;blocks:{channel:string}[];consents:{decision:string;purpose:string;createdAt:WireDate;evidenceRef:string}[]}[];csv?:string};
export type Senders = {id:string;email:string;verifiedAt:WireDate|null;records:{host:string;type:string;value:string}[]}[];
