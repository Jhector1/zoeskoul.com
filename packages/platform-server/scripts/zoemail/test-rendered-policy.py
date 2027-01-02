"""Verify private helper output through the same Node parser and product policy as the release."""
from pathlib import Path
import hashlib
import subprocess
import tempfile
from runtime import settings

root=Path(__file__).resolve().parents[4]
business='mail-synthetic'
route=hashlib.sha256(business.encode()).hexdigest()[:32]
c=dict(features=['forms','studio','ai','mailbox','campaigns','marketing','publication'],profiles=[],
       cluster='12345678901234567',redis='redis://:fixture@zoebuild-handoff-redis:6379/0',
       namespace='fixture',channelKeys=dict(WORKSPACE='a'*64,GATEWAY='b'*64,AI='c'*64),
       digest='d'*64,deliveryPolicy='metered',correspondencePolicy='metered')
grant=dict(route=route,publicKey='-----BEGIN PUBLIC KEY-----\nYQ==\n-----END PUBLIC KEY-----',
           unsubscribe='1'*64,marketing=dict(container='2'*64,key='M'*32),
           projection=dict(container='3'*64,key='P'*32),
           transactional=dict(container='4'*64,key='T'*32,sender='sender@example.org'))
check="""
const policy = require('./src/runtimePolicy.ts');
const runtime = require('./src/runtime.ts');
const lane = process.env.ZOEMAIL_LANE;
const assert = require('node:assert/strict');
assert.equal(runtime.publicSelector().length,32);
if(lane==='web'){
  for (const action of ['list','sync','oauth.begin','connect','send','design.preview','design.ai',
                        'design.publishImage','form.list','campaign.schedule'])
    assert.equal(policy.mailActionEnabled(action),true,action);
  assert.equal(policy.productionWorkerLane(),null);
} else {
  assert.equal(policy.productionWorkerLane(),lane);
  assert.equal(process.env.ZOEMAIL_WORKSPACE_SECRET,undefined);
}
if(['transactional','marketing','web'].includes(lane))
  assert.equal(process.env.ZOEMAIL_POSTAL_PUBLIC_KEY.split('\\n').length,3);
console.log(lane+' rendered Node policy PASS');
"""
import os
for lane in ('web','sync','dns','archive','marketing','transactional','projection'):
    with tempfile.NamedTemporaryFile(mode='w') as f:
        for key,value in settings(c,business,route,lane,'e'*64,'f'*64,grant).items():
            f.write(f"{key}='{value}'\n")
        f.flush()
        subprocess.run(['node','--env-file='+f.name,'--import','tsx','-e',check],check=True,
                       cwd=root/'apps/zoemail',env=dict(PATH=os.environ['PATH'],NODE_ENV='production'))
