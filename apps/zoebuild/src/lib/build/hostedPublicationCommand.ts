export * from "../../../../zoehosting/src/publication/hostedPublicationCommand";
import * as authority from "../../../../zoehosting/src/publication/hostedPublicationCommand";
import {createZoeBuildPrivateR2PublishBundleStore} from "./cloudflareR2MediaServer";
import type {PrismaClient} from "@zoeskoul/db";

// Only the pre-cutover Build process can supply the legacy object port.
export const advanceHostedPublication=(client:PrismaClient)=>authority.advanceHostedPublication(client,createZoeBuildPrivateR2PublishBundleStore);
export const startHostedPublicationSupervisor=(client:PrismaClient)=>authority.startHostedPublicationSupervisor(client,createZoeBuildPrivateR2PublishBundleStore);
