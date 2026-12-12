import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {freeChatOperationKey} from "./v1FreeChat";
describe("Free chat identity",()=>{
 it("namespaces the stable operation to its owner",()=>{const id="4d677989-2a11-4ec2-a7cc-3dbe85342a1e";expect(freeChatOperationKey("free",id)).toMatch(/^zb:free-chat:/);expect(freeChatOperationKey("free",id)).toBe(freeChatOperationKey("free",id.toUpperCase()));expect(freeChatOperationKey("free",id)).not.toBe(freeChatOperationKey("other",id));expect(()=>freeChatOperationKey("free","bad")).toThrow();});
});
