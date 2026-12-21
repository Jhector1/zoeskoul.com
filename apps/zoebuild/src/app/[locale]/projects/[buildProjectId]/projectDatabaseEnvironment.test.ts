import {describe,it,expect} from "vitest";
import {selectedDatabaseEnvironment,type DatabaseAllocation} from "./projectDatabaseEnvironment";
const development:DatabaseAllocation={environment:"development",status:"allocated"};
const production:DatabaseAllocation={environment:"production",status:"allocated"};
describe("database environment selection",()=>{
 it("defaults to development and reflects explicit production selection",()=>{
  expect(selectedDatabaseEnvironment([production,development],null)).toBe("development");
  expect(selectedDatabaseEnvironment([development,production],"production")).toBe("production");
 });
 it("falls back to the allocated environment if the selected resource is unavailable",()=>{
  expect(selectedDatabaseEnvironment([development,{...production,status:"provisioning"}],"production")).toBe("development");
  expect(selectedDatabaseEnvironment([production],"development")).toBe("production");
 });
 it("does not select unverified or missing resources",()=>{
  expect(selectedDatabaseEnvironment([{...development,status:"unverified"}],null)).toBeNull();
  expect(selectedDatabaseEnvironment([],"production")).toBeNull();
 });
});
