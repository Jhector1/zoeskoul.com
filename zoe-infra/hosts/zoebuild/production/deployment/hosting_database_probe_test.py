"""Fixed read-only PostgreSQL probe; independent SCRAM wire transcript fixture."""
import base64
import hashlib
import hmac
from pathlib import Path
import struct
import sys
import tempfile
from types import SimpleNamespace
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'publish-control'))
import hosting_static_rollout as rollout

def n32(n):return struct.pack('!I',n)

class Transcript:
    def __init__(self,test,case,h):
        self.test=test;self.case=case;self.h=h;self.buffer=bytearray();self.phase=0;self.queries=[]
    def settimeout(self,value):self.test.assertGreater(value,0)
    def recv(self,n):
        # Exercise partial frames as a real socket may deliver them.
        n=min(n,7);data=bytes(self.buffer[:n]);del self.buffer[:n];return data
    def send(self,kind,data):self.buffer.extend(kind+n32(len(data)+4)+data)
    def sendall(self,data):
        t=self.test;h=self.h;case=self.case
        database=h['database'].encode();user=h['username'].encode();password=h['password'].encode()
        phase=self.phase;self.phase+=1
        if phase==0:
            t.assertEqual(data[:4],n32(len(data)))
            t.assertEqual(data[4:],n32(196608)+b'user\0'+user+b'\0database\0'+database+b'\0client_encoding\0UTF8\0\0')
            if case=='size':self.buffer.extend(b'R'+n32(65537));return
            if case=='cleartext':self.send(b'R',n32(3));return
            self.send(b'R',n32(10)+b'SCRAM-SHA-256\0\0');return
        kind=data[:1];t.assertEqual(data[1:5],n32(len(data)-1));data=data[5:]
        if phase==1:
            t.assertEqual(kind,b'p')
            mech,initial=data.split(b'\0',1);t.assertEqual(mech,b'SCRAM-SHA-256')
            t.assertEqual(initial[:4],n32(len(initial)-4))
            first=initial[4:];t.assertTrue(first.startswith(b'n,,n='+user+b',r='))
            self.bare=first[3:];self.nonce=self.bare.split(b',r=')[1]+b'_server'
            self.salt=b'test-salt-12345';self.server=b'r='+self.nonce+b',s='+base64.b64encode(self.salt)+b',i=4096'
            self.send(b'R',n32(11)+(self.server.replace(self.nonce,b'invalid') if case=='nonce' else self.server));return
        if phase==2:
            t.assertEqual(kind,b'p');final,proof=data.split(b',p=');t.assertEqual(final,b'c=biws,r='+self.nonce)
            salted=hashlib.pbkdf2_hmac('sha256',password,self.salt,4096)
            def mac(k,v):return hmac.new(k,v,hashlib.sha256).digest()
            auth=self.bare+b','+self.server+b','+final;client=mac(salted,b'Client Key')
            expected=bytes(a^b for a,b in zip(client,mac(hashlib.sha256(client).digest(),auth)))
            t.assertEqual(base64.b64decode(proof),expected)
            signature=mac(mac(salted,b'Server Key'),auth)
            self.send(b'R',n32(12)+b'v='+base64.b64encode(b'x'*32 if case=='signature' else signature))
            self.send(b'R',n32(0));self.send(b'S',b'client_encoding\0UTF8\0');self.send(b'K',b'\0'*8);self.send(b'Z',b'I');return
        t.assertEqual(phase,3);t.assertEqual(kind,b'Q');self.queries.append(data)
        t.assertEqual(data,b"BEGIN READ ONLY; SET LOCAL statement_timeout = '5000'; SELECT current_database(), current_user, current_setting('transaction_read_only'); ROLLBACK;\0")
        self.send(b'C',b'BEGIN\0');self.send(b'C',b'SET\0')
        fields=b''.join(name+b'\0'+struct.pack('!IhIhih',0,0,25,-1,-1,0) for name in (b'current_database',b'current_user',b'current_setting'))
        self.send(b'T',b'\0\x03'+fields)
        row=[database,user,b'on']
        if case=='database':row[0]=b'other'
        if case=='role':row[1]=b'other'
        if case=='readonly':row[2]=b'off'
        self.send(b'D',b'\0\x03'+b''.join(n32(len(v))+v for v in row))
        self.send(b'C',b'SELECT 1\0');self.send(b'C',b'ROLLBACK\0')
        self.send(b'Z',b'T' if case=='transaction' else b'I')

class DatabaseProbeTests(unittest.TestCase):
    def run_case(self,case):
        database='zb_'+'a'*40
        h=dict(database=database,username=database+'_r',password='b'*64)
        transport=Transcript(self,case,h)
        if case=='success':rollout._db_wire_probe(transport,h)
        else:
            with self.assertRaisesRegex(RuntimeError,'HOSTING_DB_ROLLOUT_SQL_UNCONFIRMED'):
                rollout._db_wire_probe(transport,h)
        self.assertEqual(len(transport.queries),int(case in ('success','database','role','readonly','transaction')))
    def test_success(self):self.run_case('success')
    def test_denials(self):
        for case in ('size','cleartext','nonce','signature','database','role','readonly','transaction'):
            with self.subTest(case=case):self.run_case(case)
    def test_socket_symlink_denied(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);(root/'current').symlink_to('../outside')
            with self.assertRaisesRegex(RuntimeError,'HOSTING_DB_ROLLOUT_SQL_SOCKET'):
                rollout._db_probe_readonly(SimpleNamespace(relay=root,handoff={}))

if __name__=='__main__':unittest.main()
