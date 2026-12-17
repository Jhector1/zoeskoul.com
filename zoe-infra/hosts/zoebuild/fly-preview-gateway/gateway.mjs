import {createGateway,serve} from './transport.mjs';
const e=process.env;
serve(createGateway({host:e.FLY_APP_NAME+'.fly.dev',origin:e.ZOEBUILD_FLY_RECEIVER_ORIGIN,transportSecret:e.ZOEBUILD_FLY_TRANSPORT_SECRET}),8080,'0.0.0.0');
