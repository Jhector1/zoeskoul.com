import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
import { TANSTACK_PREVIEW_HMR_WORKER as worker } from "./tanstackPreviewHmrWorker.js";

// Execute the actual embedded Python functions, without Docker or a compiler.
const definitions=worker.split("\ntry: main()\n")[0]!;
function python(body:string){
  execFileSync("python3",["-B","-c",definitions+"\n"+body],{timeout:8_000,stdio:"pipe"});
}
const support=String.raw`
import contextlib

def frame(opcode,body=b'',fin=True):
    size=len(body)
    first=(128 if fin else 0)|opcode
    if size<126: return bytes([first,size])+body
    if size<=65535: return bytes([first,126])+struct.pack('!H',size)+body
    return bytes([first,127])+struct.pack('!Q',size)+body

@contextlib.contextmanager
def pair():
    a,b=socket.socketpair()
    try:
        a.settimeout(.02);b.settimeout(2)
        yield a,b
    finally: a.close();b.close()

def read_n(sock,n):
    result=b''
    while len(result)<n:
        chunk=sock.recv(n-len(result))
        if not chunk: raise EOFError()
        result+=chunk
    return result

def decode(sock):
    first,second=read_n(sock,2)
    assert second&128
    size=second&127
    if size==126: size=struct.unpack('!H',read_n(sock,2))[0]
    elif size==127: size=struct.unpack('!Q',read_n(sock,8))[0]
    key=read_n(sock,4);body=read_n(sock,size)
    return first&15,bytes(c^key[i%4] for i,c in enumerate(body))
`;

test("embedded HMR worker consumes the authoritative timing policy",()=>{
  assert.ok(worker.includes(`HANDSHAKE_SECONDS=${timing.hmr.privateHandshakeMs/1000}`));
  assert.ok(worker.includes(`IO_POLL_SECONDS=${timing.hmr.privateIoPollMs/1000}`));
  assert.ok(worker.includes(`FRAME_SECONDS=${timing.hmr.privateFrameAssemblyMs/1000}`));
  python("assert HANDSHAKE_SECONDS > 0 and FRAME_SECONDS > IO_POLL_SECONDS");
});
test("masked frames preserve every length encoding boundary including 64 KiB",()=>{
  python(support+String.raw`
for size in (0,125,126,65535,65536):
    with pair() as (a,b):
        a.settimeout(2)
        body=b'x'*size
        t=threading.Thread(target=write_frame,args=(a,1,body));t.start()
        assert decode(b)==(1,body), size
        t.join()
try: write_frame(None,1,b'x'*(LIMIT+1))
except ValueError: pass
else: raise AssertionError('accepted oversized frame')
`);
});
test("partial TCP header survives an idle poll without losing framing",()=>{
  python(support+String.raw`
IO_POLL_SECONDS=.02;FRAME_SECONDS=.5
received=[]
reply=lambda event,value=None: received.append((event,value))
with pair() as (a,b):
    def sender():
        b.sendall(b'\x81');time.sleep(.08)
        b.sendall(b'\x02ok'+frame(8))
    t=threading.Thread(target=sender);t.start()
    receive_frames(a);t.join()
assert received==[('text',b'ok')],received
`);
});
test("interleaved ping does not consume a fragmented message's byte allowance",()=>{
  python(support+String.raw`
received=[]
reply=lambda event,value=None: received.append((event,value))
with pair() as (a,b):
    payload=frame(1,b'x'*LIMIT,False)+frame(9,b'heartbeat')+frame(0)+frame(8)
    t=threading.Thread(target=b.sendall,args=(payload,));t.start()
    receive_frames(a)
    t.join()
    assert decode(b)==(10,b'heartbeat')
assert received==[('text',b'x'*LIMIT)]
`);
});
test("a partial frame and incomplete fragmented message both expire",()=>{
  python(support+String.raw`
IO_POLL_SECONDS=.02;FRAME_SECONDS=.08
for partial in (b'\x81',frame(1,b'x',False)):
    with pair() as (a,b):
        b.sendall(partial)
        started=time.monotonic()
        try: receive_frames(a)
        except TimeoutError: assert time.monotonic()-started<1
        else: raise AssertionError('unbounded partial message')
`);
});
test("rejects malformed control frames and noncanonical lengths",()=>{
  python(support+String.raw`
for invalid in (frame(9,b'x',False),frame(10,b'x'*126),frame(8,b'x'),b'\x81\x7e\x00\x01x',frame(11)):
    with pair() as (a,b):
        b.sendall(invalid)
        try: receive_frames(a)
        except ValueError: pass
        else: raise AssertionError('malformed frame accepted')
`);
});
test("application data and heartbeat replies serialize socket writes",()=>{
  python(String.raw`
class Wire:
    def __init__(self): self.active=0;self.peak=0;self.writes=0
    def sendall(self,data):
        self.active+=1;self.peak=max(self.peak,self.active)
        time.sleep(.01)
        self.writes+=1;self.active-=1
wire=Wire()
threads=[threading.Thread(target=write_frame,args=(wire,opcode,b'x')) for opcode in (1,10)*4]
for t in threads:t.start()
for t in threads:t.join()
assert wire.peak==1 and wire.writes==8
`);
});
test("a fully idle connection survives without refreshing a partial message budget",()=>{
  python(support+String.raw`
IO_POLL_SECONDS=.02;FRAME_SECONDS=.08
received=[]
reply=lambda event,value=None: received.append((event,value))
with pair() as (a,b):
    def sender():
        time.sleep(.2);b.sendall(frame(1,b'after idle')+frame(8))
    t=threading.Thread(target=sender);t.start()
    receive_frames(a);t.join()
assert received==[('text',b'after idle')]
`);
});
test("private handshake alarm bounds a stalled token request",()=>{
  python(String.raw`
import io
HANDSHAKE_SECONDS=.08
sys.stdin=io.StringIO('{"path":"/"}\n')
vite_ws_token=lambda path: time.sleep(2)
started=time.monotonic()
try: main()
except TimeoutError: assert time.monotonic()-started<1
else: raise AssertionError('unbounded token handshake')
assert signal.getitimer(signal.ITIMER_REAL)==(0.0,0.0)
`);
});
