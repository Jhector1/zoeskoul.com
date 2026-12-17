import {beforeEach,describe,it,expect,vi} from "vitest";
const mocks=vi.hoisted(()=>({findFirst:vi.fn(),verify:vi.fn(),resolver:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:mocks.findFirst}}}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:()=>({}),verifyStandaloneDatabaseAdmission:mocks.verify,createStandaloneDatabaseCredentialResolver:mocks.resolver}));
vi.mock("@zoeskoul/db",()=>({assertIndependentRuntimePrivileges:vi.fn(),createStandalonePostgresAdminConnect:vi.fn(),deriveAppDatabaseNames:vi.fn()}));
vi.mock("./standaloneDatabaseTransport",()=>({configuredStandaloneDatabaseTransport:()=>({})}));
vi.mock("./standaloneDevelopmentMigrationJournal",()=>({hasBlockingDevelopmentMigration:vi.fn()}));
vi.mock("./projectDatabaseBrowserConfiguration",()=>({databaseBrowserConfiguration:vi.fn()}));
import {readProjectDatabaseBrowser,editProjectDatabaseBrowser} from "./projectDatabaseBrowserAuthority";
import {databaseSchemaBinding} from "./zoeDatabaseSchemaTool";
const allocation="a".repeat(32),scope={ownerId:"owner",projectId:"project",request:{action:"tables"}},binding=databaseSchemaBinding(scope.ownerId,scope.projectId,5,"resource",allocation);
beforeEach(()=>{vi.resetAllMocks();mocks.findFirst.mockResolvedValue({codeProject:{currentVersion:5},resources:[{id:"resource",status:"ready",providerRef:allocation}]});mocks.verify.mockRejectedValue(Error("EXPECTED_EXISTING_ADMISSION"));});
describe("private authority checks the exact agent allocation",()=>{
 it("rejects the wrong allocation before touching database transport",async()=>{await expect(readProjectDatabaseBrowser({...scope,schemaBinding:"b".repeat(64)})).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");expect(mocks.verify).not.toHaveBeenCalled();expect(mocks.resolver).not.toHaveBeenCalled();});
 it("uses the same admission service for the exact binding",async()=>{await expect(readProjectDatabaseBrowser({...scope,schemaBinding:binding})).rejects.toThrow("EXPECTED_EXISTING_ADMISSION");expect(mocks.verify).toHaveBeenCalledOnce();});
 it("rejects a schema binding on a mutation",async()=>{await expect(editProjectDatabaseBrowser({...scope,schemaBinding:binding,request:{action:"delete",table:"Products",token:"abc."+"c".repeat(64)}})).rejects.toThrow("DATABASE_BROWSER_INVALID");expect(mocks.findFirst).not.toHaveBeenCalled();});
 it("binds record command preparation and insertion to the same actual allocation",async()=>{
  const prep={...scope,request:{action:"rows",table:"Products",offset:0,prepareInsert:true}};
  await expect(readProjectDatabaseBrowser({...prep,recordCommandBinding:"b".repeat(64)})).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");expect(mocks.verify).not.toHaveBeenCalled();
  await expect(readProjectDatabaseBrowser({...prep,recordCommandBinding:binding})).rejects.toThrow("EXPECTED_EXISTING_ADMISSION");
  await expect(editProjectDatabaseBrowser({...scope,recordCommandBinding:binding,request:{action:"insert",table:"Products",token:"abc."+"c".repeat(64),values:[]}})).rejects.toThrow("EXPECTED_EXISTING_ADMISSION");expect(mocks.verify).toHaveBeenCalledTimes(2);
  const target={...scope,request:{action:"rows",table:"Products",offset:0,prepareTarget:{keyColumn:"id",keyValue:"7"}}};
  await expect(readProjectDatabaseBrowser({...target,recordCommandBinding:"b".repeat(64)})).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");
  await expect(readProjectDatabaseBrowser({...target,recordCommandBinding:binding})).rejects.toThrow("EXPECTED_EXISTING_ADMISSION");
  await expect(editProjectDatabaseBrowser({...scope,recordCommandBinding:binding,request:{action:"delete",table:"Products",token:"abc."+"c".repeat(64)}})).rejects.toThrow("EXPECTED_EXISTING_ADMISSION");expect(mocks.verify).toHaveBeenCalledTimes(4);
 });
});

it("checks the record-query binding before any private transport access",async()=>{
 const read={...scope,request:{action:"rows",table:"Products",offset:0}};
 await expect(readProjectDatabaseBrowser({...read,recordQueryBinding:"b".repeat(64)})).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");expect(mocks.verify).not.toHaveBeenCalled();
 await expect(readProjectDatabaseBrowser({...read,recordQueryBinding:binding})).rejects.toThrow("EXPECTED_EXISTING_ADMISSION");expect(mocks.verify).toHaveBeenCalledOnce();
});
