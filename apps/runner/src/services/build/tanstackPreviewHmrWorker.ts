/** Python stdlib-only, isolated WebSocket worker. The sandbox has no network
 * interface and the worker can connect only to its own preview loopback port.
 * Docker streams newline-delimited, bounded, base64-encoded application
 * messages. This is not an HTTP proxy and does not accept arbitrary URLs. */
import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";

export const TANSTACK_PREVIEW_HMR_WORKER = String.raw`
import base64, hashlib, http.client, json, os, re, select, signal, socket, struct, sys, threading, time, urllib.parse

LIMIT=65536
CLIENT_LIMIT=524288
HANDSHAKE_SECONDS=${timing.hmr.privateHandshakeMs / 1000}
IO_POLL_SECONDS=${timing.hmr.privateIoPollMs / 1000}
FRAME_SECONDS=${timing.hmr.privateFrameAssemblyMs / 1000}
PATH=re.compile(r'^/(?:@oj-start/hmr)?$')
TOKEN=re.compile(r'(?m)^const wsToken = "([A-Za-z0-9_-]{12})";$')
WRITE_LOCK=threading.Lock()
SOCKET_WRITE_LOCK=threading.Lock()
STOP=threading.Event()

def reply(event, value=None):
    item={'event':event}
    if value is not None: item['data']=base64.b64encode(value).decode('ascii')
    with WRITE_LOCK:
        sys.stdout.write(json.dumps(item, separators=(',', ':'))+'\n')
        sys.stdout.flush()

def remaining(deadline):
    budget=deadline-time.monotonic()
    if budget<=0: raise TimeoutError()
    return budget

def exact(sock, size, deadline):
    # An idle poll may expire, but partial bytes must never be discarded.
    # The entire frame (and fragmented message) has one absolute deadline.
    result=bytearray()
    while len(result)<size and not STOP.is_set():
        if not select.select([sock],[],[],min(IO_POLL_SECONDS,remaining(deadline)))[0]: continue
        try: piece=sock.recv(size-len(result))
        except socket.timeout: continue
        if not piece: raise EOFError()
        result.extend(piece)
    if len(result)!=size: raise EOFError()
    remaining(deadline)
    return bytes(result)

def write_frame(sock, opcode, content):
    if not isinstance(content, bytes) or len(content)>LIMIT: raise ValueError()
    if opcode not in (1,8,9,10) or (opcode>=8 and len(content)>125): raise ValueError()
    key=os.urandom(4)
    size=len(content)
    if size<126: head=bytes([0x80 | opcode,0x80 | size])
    elif size<=65535: head=bytes([0x80 | opcode,0x80 | 126])+struct.pack('!H',size)
    else: head=bytes([0x80 | opcode,0x80 | 127])+struct.pack('!Q',size)
    masked=bytes(c ^ key[i%4] for i,c in enumerate(content))
    # Browser text and upstream ping replies share exactly one writer.
    with SOCKET_WRITE_LOCK: sock.sendall(head+key+masked)

def receive_frames(sock):
    data=bytearray()
    collecting=False
    message_deadline=None
    while not STOP.is_set():
        if message_deadline is None:
            # Only an entirely idle stream may restart its polling window.
            try: first=sock.recv(1)
            except socket.timeout: continue
            if not first: raise EOFError()
            deadline=time.monotonic()+FRAME_SECONDS
        else:
            deadline=message_deadline
            first=exact(sock,1,deadline)
        second=exact(sock,1,deadline)[0]
        fin=bool(first[0]&0x80)
        opcode=first[0]&0x0f
        if first[0]&0x70 or second&0x80: raise ValueError()
        size=second&0x7f
        if size==126:
            size=struct.unpack('!H',exact(sock,2,deadline))[0]
            if size<126: raise ValueError()
        elif size==127:
            size=struct.unpack('!Q',exact(sock,8,deadline))[0]
            if size<=65535: raise ValueError()
        if size>LIMIT: raise ValueError()
        if opcode>=8:
            if opcode not in (8,9,10) or size>125 or not fin or (opcode==8 and size==1): raise ValueError()
            body=exact(sock,size,deadline)
            if opcode==8: return
            if opcode==9: write_frame(sock,10,body)
            continue
        if opcode==1:
            if collecting: raise ValueError()
            collecting=True;message_deadline=deadline
        elif opcode==0:
            if not collecting: raise ValueError()
        else: raise ValueError()
        if size+len(data)>LIMIT: raise ValueError()
        data.extend(exact(sock,size,deadline))
        if fin:
            body=bytes(data)
            body.decode('utf8','strict')
            reply('text',body)
            collecting=False;message_deadline=None;data.clear()

def vite_ws_token(path):
    connection=http.client.HTTPConnection('127.0.0.1',5173,timeout=HANDSHAKE_SECONDS)
    try:
        connection.request('GET',path+'@vite/client',headers={
            'Host':'127.0.0.1:5173',
            'Accept':'text/javascript',
        })
        response=connection.getresponse()
        body=response.read(CLIENT_LIMIT+1)
        if response.status!=200 or len(body)>CLIENT_LIMIT: raise ValueError()
        matches=TOKEN.findall(body.decode('utf8','strict'))
        if len(matches)!=1: raise ValueError()
        return matches[0]
    finally:
        connection.close()

def from_browser(sock):
    try:
        while not STOP.is_set():
            line=sys.stdin.readline(90001)
            if not line or len(line)>90000 or not line.endswith('\n'): break
            item=json.loads(line)
            if not isinstance(item,dict): break
            if item.get('event')=='close': break
            if item.get('event')!='text' or set(item)!=set(('event','data')): break
            raw=item['data']
            if not isinstance(raw,str) or len(raw)>88000: break
            body=base64.b64decode(raw,validate=True)
            if len(body)>LIMIT: break
            body.decode('utf8','strict')
            write_frame(sock,1,body)
    except Exception: pass
    finally:
        STOP.set()
        try: sock.shutdown(socket.SHUT_RDWR)
        except Exception: pass

def main():
    line=sys.stdin.readline(1024)
    item=json.loads(line)
    if not isinstance(item,dict) or set(item)!=set(('path',)) or not isinstance(item['path'],str) or not PATH.fullmatch(item['path']):
        raise ValueError()
    path=item['path']
    oj=path=='/@oj-start/hmr'
    # The sandbox worker owns a hard handshake alarm, including token fetch.
    # Socket inactivity timeouts alone do not bound a trickling handshake.
    def handshake_timeout(_signum,_frame): raise TimeoutError()
    signal.signal(signal.SIGALRM,handshake_timeout)
    deadline=time.monotonic()+HANDSHAKE_SECONDS
    signal.setitimer(signal.ITIMER_REAL,HANDSHAKE_SECONDS)
    sock=None
    try:
        token=None if oj else vite_ws_token(path)
        sock=socket.create_connection(('127.0.0.1',5173),timeout=remaining(deadline))
        key=base64.b64encode(os.urandom(16)).decode('ascii')
        request_path=path if oj else path+'?token='+urllib.parse.quote(token,safe='')
        request=('GET '+request_path+' HTTP/1.1\r\nHost: 127.0.0.1:5173\r\n'
                 'Connection: Upgrade\r\nUpgrade: websocket\r\n'
                 'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: '+key+'\r\n'
                 +('' if oj else 'Sec-WebSocket-Protocol: vite-hmr\r\n')+'Origin: http://127.0.0.1:5173\r\n\r\n')
        sock.sendall(request.encode('ascii'))
        header=b''
        while b'\r\n\r\n' not in header:
            if len(header)>8192: raise ValueError()
            header+=exact(sock,1,deadline)
        lines=header.decode('iso-8859-1').split('\r\n')
        if lines[0]!='HTTP/1.1 101 Switching Protocols': raise ValueError()
        fields={a.strip().lower():b.strip() for a,b in (line.split(':',1) for line in lines[1:] if ':' in line)}
        expected=base64.b64encode(hashlib.sha1((key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode('ascii')).digest()).decode('ascii')
        if fields.get('sec-websocket-accept')!=expected or fields.get('upgrade','').lower()!='websocket': raise ValueError()
        remaining(deadline)
        signal.setitimer(signal.ITIMER_REAL,0)
        sock.settimeout(IO_POLL_SECONDS)
        reply('ready')
        thread=threading.Thread(target=from_browser,args=(sock,),daemon=True)
        thread.start()
        # Lifetime is owned by the authenticated Runner lease and stdin.
        receive_frames(sock)
    finally:
        signal.setitimer(signal.ITIMER_REAL,0)
        STOP.set()
        if sock is not None:
            try: sock.close()
            except Exception: pass

try: main()
except Exception: pass
finally:
    try: reply('closed')
    except Exception: pass
`;
