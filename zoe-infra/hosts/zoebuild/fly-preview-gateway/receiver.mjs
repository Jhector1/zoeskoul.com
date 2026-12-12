import {readFileSync} from 'node:fs';
import {createReceiverAuthority} from './receiver-authority.mjs';
import {createReceiver,serve} from './transport.mjs';
const e=process.env;
const authorize=createReceiverAuthority({authorityHost:e.ZOEBUILD_INTERNAL_AUTHORITY_HOST,ca:readFileSync(e.ZOEBUILD_FLY_AUTHORITY_CA_FILE),credential:e.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET});
serve(createReceiver({authorize,edgeSecret:e.ZOEBUILD_EDGE_SHARED_SECRET,signerHost:e.ZOEBUILD_SIGNER_HOST,signerPort:Number(e.ZOEBUILD_SIGNER_PORT||8090),receiverHost:e.ZOEBUILD_FLY_RECEIVER_HOST}),8081,e.ZOEBUILD_FLY_RECEIVER_BIND||'127.0.0.1');
