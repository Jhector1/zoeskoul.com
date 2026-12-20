import {describe,expect,it} from "vitest";
import {capabilityAvailabilityChanged,capabilityDraftChanged,initializeCapabilityAvailability,loadCapabilityRevision,updateCapabilityAvailability,validateCapabilityReport,type Configuration,type Report} from "./builderCapabilityDraft";
const configuration:Configuration={schemaVersion:1,global:{chat:true,team:true},plans:{free:{chat:true,team:false},advanced:{chat:true,team:true}}};
const draft:Configuration={...configuration,availability:{chat:"available",team:"planned"}};
const report:Report={active:{id:"r1",configuration},history:[],features:["chat","team"],featureRows:[{key:"chat",label:"AI chat",availabilityControlled:true},{key:"team",label:"Team collaboration",availabilityControlled:true}],plans:["free","advanced"],publicationAllowed:true,availabilityPublicationAllowed:true,availabilityDraft:draft};
describe("Capability availability drafts",()=>{
 it("requires explicit initialization and tracks availability independently of plan switches",()=>{
  expect(validateCapabilityReport(report)).toBe(report);
  expect(capabilityDraftChanged(report,configuration)).toBe(false);
  const initialized=initializeCapabilityAvailability(report,configuration);
  expect(initialized).toEqual(draft);
  expect(configuration.availability).toBeUndefined();
  expect(capabilityDraftChanged(report,initialized)).toBe(true);
  expect(capabilityAvailabilityChanged(report,initialized)).toBe(true);
  const updated=updateCapabilityAvailability(report,initialized,"team","available");
  expect(updated.availability?.team).toBe("available");
  expect(updated.plans).toBe(configuration.plans);
  expect(initialized.availability?.team).toBe("planned");
 });
 it("retains published availability when loading pre-availability history",()=>{
  const published={...report,active:{id:"r2",configuration:draft}};
  expect(loadCapabilityRevision(published,report.active)).toEqual(draft);
  const changed={...draft,availability:{chat:"planned",team:"available"}} as Configuration;
  expect(loadCapabilityRevision(published,{id:"r0",configuration:changed})).toEqual(changed);
  expect(loadCapabilityRevision({...published,availabilityPublicationAllowed:false},{id:"r0",configuration:changed})).toEqual(draft);
 });
 it("blocks unavailable publication and rejects an incoherent server vocabulary",()=>{
  const locked={...report,availabilityPublicationAllowed:false};
  expect(()=>initializeCapabilityAvailability(locked,configuration)).toThrow();
  expect(()=>updateCapabilityAvailability(locked,draft,"chat","planned")).toThrow();
  expect(()=>validateCapabilityReport({...report,featureRows:report.featureRows.slice(1)})).toThrow();
  expect(()=>validateCapabilityReport({...report,availabilityDraft:configuration})).toThrow();
  expect(()=>updateCapabilityAvailability(report,draft,"unknown","planned")).toThrow();
 });
});
