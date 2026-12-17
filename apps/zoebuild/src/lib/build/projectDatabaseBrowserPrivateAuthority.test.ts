import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
vi.mock("@/lib/build/reactPreviewSourceAttestationServer",()=>({attestCurrentTanstackSavedPreviewSource:vi.fn(),readCurrentDetachedTanstackSavedPreviewMedia:vi.fn()}));
vi.mock("@/lib/build/standaloneDatabaseRuntimeAuthority",()=>({resolveStandaloneDatabaseRuntimeAuthority:vi.fn(),StandaloneDatabaseRuntimeAuthorityUnavailable:class extends Error{}}));
vi.mock("@/lib/build/standaloneVerificationDatabaseAuthority",()=>({resolveStandaloneVerificationDatabaseAuthority:vi.fn()}));
vi.mock("@/lib/build/standaloneDevelopmentMigrationAuthority",()=>({resolveStandaloneDevelopmentMigrationAuthority:vi.fn()}));
vi.mock("./projectDatabaseBrowserAuthority",()=>({readProjectDatabaseBrowser:vi.fn(),editProjectDatabaseBrowser:vi.fn()}));
import {readProjectDatabaseBrowser,editProjectDatabaseBrowser} from "./projectDatabaseBrowserAuthority";
import {handlePrivateRunnerAuthority} from "./privateRunnerAuthority";
const secret="a".repeat(64),runner="b".repeat(64),fly="c".repeat(64);
const scope={ownerId:"owner",projectId:"project",request:{action:"tables"}};
const req=(headers:Record<string,string>,body:unknown={databaseBrowser:scope})=>new Request("https://10.1.2.3:33004/api/internal/build/preview-source-authority",{method:"POST",headers,body:JSON.stringify(body)});
beforeEach(()=>{vi.stubEnv("ZOEBUILD_DATABASE_BROWSER_SECRET",secret);vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET",runner);vi.stubEnv("ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET",fly);vi.mocked(readProjectDatabaseBrowser).mockResolvedValue({kind:"tables",tables:[],truncated:false});});
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
describe("private database browser credential",()=>{
 it("allows the separate credential only for the browser operation",async()=>{const r=await handlePrivateRunnerAuthority(req({"x-zoebuild-database-browser-authority":secret}));expect(r.status).toBe(200);expect(await r.json()).toEqual({ok:true,result:{kind:"tables",tables:[],truncated:false}});expect(readProjectDatabaseBrowser).toHaveBeenCalledWith(scope);});
 it("denies Runner, Fly, and mixed credentials",async()=>{for(const headers of ([{"x-zoebuild-database-browser-authority":runner},{"x-zoebuild-preview-authority":runner},{"x-zoebuild-fly-receiver-authority":fly},{"x-zoebuild-database-browser-authority":secret,"x-zoebuild-preview-authority":runner}] as Record<string,string>[]))expect((await handlePrivateRunnerAuthority(req(headers))).status).not.toBe(200);expect(readProjectDatabaseBrowser).not.toHaveBeenCalled();});
 it("rejects reused configuration, unrelated operations and oversized bodies",async()=>{vi.stubEnv("ZOEBUILD_DATABASE_BROWSER_SECRET",runner);expect((await handlePrivateRunnerAuthority(req({"x-zoebuild-database-browser-authority":runner}))).status).toBe(403);vi.stubEnv("ZOEBUILD_DATABASE_BROWSER_SECRET",secret);expect((await handlePrivateRunnerAuthority(req({"x-zoebuild-database-browser-authority":secret},{databaseRuntime:scope}))).status).toBe(400);expect((await handlePrivateRunnerAuthority(req({"x-zoebuild-database-browser-authority":secret},{databaseBrowser:"x".repeat(5000)}))).status).toBe(400);expect(readProjectDatabaseBrowser).not.toHaveBeenCalled();});
 it("redacts private exceptions",async()=>{vi.mocked(readProjectDatabaseBrowser).mockRejectedValueOnce(Error("secret detail"));const r=await handlePrivateRunnerAuthority(req({"x-zoebuild-database-browser-authority":secret}));expect(r.status).toBe(503);expect(await r.json()).toEqual({ok:false});});
});

it("dispatches record edits through the dedicated browser operation only",async()=>{const input={...scope,request:{action:"update",table:"products",column:"name",token:"abc."+"a".repeat(64),value:"new"}};vi.mocked(editProjectDatabaseBrowser).mockResolvedValueOnce({kind:"update",updated:true});const body={databaseBrowserEdit:input};expect((await handlePrivateRunnerAuthority(req({"x-zoebuild-database-browser-authority":secret},body))).status).toBe(200);expect(editProjectDatabaseBrowser).toHaveBeenCalledWith(input);expect(readProjectDatabaseBrowser).not.toHaveBeenCalled();expect((await handlePrivateRunnerAuthority(req({"x-zoebuild-preview-authority":runner},body))).status).not.toBe(200);expect(editProjectDatabaseBrowser).toHaveBeenCalledTimes(1);});

it("uses the dedicated private mutation envelope for inserts and deletes",async()=>{
 for(const action of ["insert","delete"] as const){const input={...scope,request:{action,table:"products",token:"abc."+"a".repeat(64),...(action==="insert"?{values:[]}:{})}};vi.mocked(editProjectDatabaseBrowser).mockResolvedValueOnce({kind:action,changed:true});expect((await handlePrivateRunnerAuthority(req({"x-zoebuild-database-browser-authority":secret},{databaseBrowserEdit:input}))).status).toBe(200);expect(editProjectDatabaseBrowser).toHaveBeenLastCalledWith(input);}
 expect(readProjectDatabaseBrowser).not.toHaveBeenCalled();
});
