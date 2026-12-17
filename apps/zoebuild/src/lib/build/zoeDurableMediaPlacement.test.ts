import {describe,it,expect,vi} from "vitest";
import {createHash} from "node:crypto";
import {aiCreditResultKeyring} from "./aiCreditResultCrypto";
import {sealZoeAgentCheckpoint,openZoeAgentCheckpoint,readOwnedZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import {readDurablePlacementReceipt,revalidateDurablePlacement,assertDurablePlacementDraft,placementCheckpointRequestParts} from "./zoeDurableMediaPlacement";
import type {ZoeAgentCheckpointDraft} from "./zoeAgentCheckpointState";
import type {PrismaClient} from "@zoeskoul/db";
const assetId=`asset_${"a".repeat(32)}`,digest="b".repeat(64);
const path=`__zoebuild_media/v1/${assetId}/image-hero-v1/${digest}.webp`;
const receipt=readDurablePlacementReceipt({assetId,path,checksum:`sha256:${digest}`,usage:"image-hero",references:[path]});
const draft:ZoeAgentCheckpointDraft={format:1,userRequest:"Place selected image",conversation:[],requestedPage:null,funding:"paid",placementReceipt:receipt,state:{phase:"working",nextStep:1,stagedEdits:[],fullyReadPaths:[],inspected:[],observations:[],responseCorrections:0}};
const keyring=aiCreditResultKeyring({v1:Buffer.alloc(32,19).toString("base64")});
const hash=(d:ZoeAgentCheckpointDraft)=>createHash("sha256").update(JSON.stringify(placementCheckpointRequestParts(d))).digest("hex");
const scope={userId:"owner",buildProjectId:"project",operationId:"zb:edit:project:12345678-1234-4234-8234-123456789abc",sourceVersion:1,requestSha256:hash(draft)};
function row(d:ZoeAgentCheckpointDraft=draft){return {...scope,...sealZoeAgentCheckpoint(scope,d,keyring),nextStep:d.state.nextStep,phase:d.state.phase,stagedFileCount:d.state.stagedEdits.length};}
describe("durable exact native media placement",()=>{
 it("encrypts selection and reconstructs exact owner checkpoint",async()=>{const stored=row();expect(JSON.stringify(stored)).not.toContain(assetId);expect(openZoeAgentCheckpoint(scope,stored,keyring)).toEqual(draft);const client={$queryRaw:vi.fn(async()=>[stored])} as unknown as PrismaClient;expect((await readOwnedZoeAgentCheckpoint({client,userId:scope.userId,buildProjectId:scope.buildProjectId,operationId:scope.operationId,keyring}))?.draft).toEqual(draft);});
 it("keeps ordinary task request identity unchanged and binds placement to its request",()=>{const ordinary={...draft,placementReceipt:undefined};expect(placementCheckpointRequestParts(ordinary)).toEqual([draft.userRequest,draft.conversation,draft.requestedPage]);expect(hash(ordinary)).not.toEqual(hash(draft));});
 it("rejects substituted assets, variants, paths and extra caller fields",()=>{for(const v of [{...receipt,assetId:`asset_${"c".repeat(32)}`},{...receipt,checksum:`sha256:${"c".repeat(64)}`},{...receipt,usage:"image-card"},{...receipt,path:"https://example.invalid/a.png"},{...receipt,privateKey:"secret"},{...receipt,references:[]}])expect(()=>readDurablePlacementReceipt(v)).toThrow();});
 it("re-reads exact frozen selection; changed or unavailable variant refuses recovery",async()=>{const read=vi.fn(async()=>({receipt}));await expect(revalidateDurablePlacement(receipt,read)).resolves.toEqual({receipt});expect(read).toHaveBeenCalledWith(receipt);const different=readDurablePlacementReceipt({...receipt,path:path.replace(digest,"c".repeat(64)),checksum:`sha256:${"c".repeat(64)}`,references:[path.replace(digest,"c".repeat(64))]});await expect(revalidateDurablePlacement(receipt,async()=>({receipt:different}))).rejects.toThrow("AGENT_MEDIA_PLACEMENT_CHANGED");await expect(revalidateDurablePlacement(receipt,async()=>{throw Error("OWNER_DENIED")})).rejects.toThrow("OWNER_DENIED");});
 it("denies incompatible funding and generation capability changes",()=>{for(const d of [{...draft,funding:undefined},{...draft,requestedPage:"/other"},{...draft,state:{...draft.state,mediaReuse:true as const}},{...draft,state:{...draft.state,sourceScope:"standalone-draft" as const}}])expect(()=>assertDurablePlacementDraft(d)).toThrow();});
 it("accepts exact Free image receipts without enabling provider generation",()=>{expect(()=>assertDurablePlacementDraft({...draft,funding:"free_generation"})).not.toThrow();});
 it("accepts an exact Free video replacement receipt and rejects missing poster references",()=>{
   const references=["video-background-mobile-v1","video-poster-v1"].map(profile=>`__zoebuild_media/v1/${assetId}/${profile}/${digest}.${profile==="video-poster-v1"?"jpg":"mp4"}`);
   const video=readDurablePlacementReceipt({assetId,path:references[0],checksum:`sha256:${digest}`,usage:"video-background",references});
   const replacement:ZoeAgentCheckpointDraft={...draft,userRequest:"Replace the existing homepage background video with this video",funding:"free_generation",placementReceipt:video};
   expect(()=>assertDurablePlacementDraft(replacement)).not.toThrow();
   const staged={path:"src/routes/index.tsx",content:references.map(p=>JSON.stringify(p)).join(";"),create:false};
   const completed:ZoeAgentCheckpointDraft={...replacement,state:{...replacement.state,phase:"proposal-ready",proposalSummary:"Replacement",stagedEdits:[staged]}};
   expect(()=>assertDurablePlacementDraft(completed)).not.toThrow();
   expect(()=>assertDurablePlacementDraft({...completed,state:{...completed.state,stagedEdits:[{...staged,content:JSON.stringify(references[0])}]}})).toThrow();
 });
 it("requires exact quoted references in final proposal, not a bare asset ID",()=>{const staged={path:"src/routes/index.tsx",content:`const src = ${JSON.stringify(path)};`,create:false};const complete:ZoeAgentCheckpointDraft={...draft,state:{...draft.state,phase:"proposal-ready",proposalSummary:"Placement",stagedEdits:[staged]}};expect(()=>assertDurablePlacementDraft(complete)).not.toThrow();expect(()=>assertDurablePlacementDraft({...complete,state:{...complete.state,stagedEdits:[{...staged,content:`const src = '${assetId}'`}]}})).toThrow();});
});
