import {platformRoute,subscriptionReview} from "@zoeskoul/platform-server/payment";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const GET=subscriptionReview;
export async function POST(req:Request){
 return platformRoute("zoebuild","billing/application",req);
}
