import {answerPrompt,agentEditPrompt,intentPrompt,pageEditPrompt,ZOE_CAPABILITY_CONVERSATION_POLICY} from "@zoeskoul/ai-core/projectPrompts";
import {ZOE_NATURAL_CONVERSATION_POLICY} from "./zoeConversationV2";
import {projectFileCommandGuidance} from "./zoeProjectFileCommandContract";

const policy={ZOE_CAPABILITY_CONVERSATION_POLICY,ZOE_NATURAL_CONVERSATION_POLICY};
const available={
  ...policy,agentImageGenerationAvailable:true,imagePlanDenied:false,videoPlanDenied:false,
  databaseProposalAvailable:true,imageEnabled:true,imageReferencePlacementEnabled:true,
  videoEnabled:true,creditMedia:true,mediaEnabled:true,videoPlacementEnabled:true,
  standaloneDraftAvailable:true,mediaScope:true,projectFileCommandGuidance,
};
export const intentExamples=[
  intentPrompt(available),
  intentPrompt({...available,agentImageGenerationAvailable:false,imagePlanDenied:true,videoPlanDenied:true,
    imageEnabled:false,videoEnabled:false,mediaEnabled:false,videoPlacementEnabled:false,imageReferencePlacementEnabled:false}),
].join("\n");
export const answerExample=answerPrompt({...policy,projectFileEvidence:true});
export const agentEditExample=agentEditPrompt(policy);
export const pageEditExample=pageEditPrompt({...policy,reactPage:true,pagePath:"/about",
  targetPageSource:"src/pages/About.tsx",pageAlreadyExists:false,isReactProject:true});
export const refactorExample=pageEditPrompt({...policy,reactPage:false,pagePath:null,
  targetPageSource:null,pageAlreadyExists:false,isReactProject:true});
