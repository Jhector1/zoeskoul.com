import asyncio
import importlib.util
from pathlib import Path
import socket
import unittest

spec = importlib.util.spec_from_file_location('relay', Path(__file__).with_name('zoebuild-native-loopback-relay.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)

class RelayTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.backends = set()
        async def echo(reader, writer):
            self.backends.add(writer)
            try:
                while True:
                    chunk = await reader.read(65536)
                    if not chunk:
                        break
                    writer.write(chunk)
                    await writer.drain()
                if writer.can_write_eof():
                    writer.write_eof()
                    await writer.drain()
            finally:
                await r.close_writer(writer)
                self.backends.discard(writer)
        self.upstream = await asyncio.start_server(echo, '127.0.0.1', 0)
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.bind(('127.0.0.1', 0)); self.sock.listen(); self.sock.setblocking(False)
        self.addr = self.sock.getsockname()
        self.stop = asyncio.Event()
        self.ready = asyncio.Future()
        self.task = asyncio.create_task(r.serve(self.sock, self.upstream.sockets[0].getsockname(), self.stop, self.ready.set_result))
        self.relay = await asyncio.wait_for(self.ready, 2)
    async def asyncTearDown(self):
        self.stop.set()
        await asyncio.wait_for(self.task, 5)
        self.upstream.close()
        await self.upstream.wait_closed()
        for writer in tuple(self.backends):
            await r.close_writer(writer)
        self.assertEqual(len(self.relay.tasks), 0)
    async def test_bidirectional_bytes_and_half_close(self):
        reader, writer = await asyncio.open_connection(*self.addr)
        data = bytes(range(256))*600
        writer.write(data); await writer.drain(); writer.write_eof()
        self.assertEqual(await asyncio.wait_for(reader.read(), 4), data)
        await r.close_writer(writer)
    async def test_concurrent_connections(self):
        async def send(i):
            reader, writer = await asyncio.open_connection(*self.addr)
            data = str(i).encode()*1024
            writer.write(data); await writer.drain()
            self.assertEqual(await asyncio.wait_for(reader.readexactly(len(data)), 3), data)
            await r.close_writer(writer)
        await asyncio.gather(*(send(i) for i in range(20)))
    async def test_shutdown_drains_pending_connections(self):
        pairs = [await asyncio.open_connection(*self.addr) for _ in range(8)]
        for reader, writer in pairs:
            writer.write(b'a'); await writer.drain()
            self.assertEqual(await asyncio.wait_for(reader.readexactly(1), 2), b'a')
        self.stop.set()
        await asyncio.wait_for(self.task, 5)
        self.assertEqual(len(self.relay.tasks), 0)
        for reader, writer in pairs:
            self.assertEqual(await asyncio.wait_for(reader.read(), 2), b'')
            await r.close_writer(writer)
    async def test_unavailable_upstream_does_not_leak_tasks(self):
        self.upstream.close(); await self.upstream.wait_closed()
        for _ in range(5):
            reader, writer = await asyncio.open_connection(*self.addr)
            self.assertEqual(await asyncio.wait_for(reader.read(), 2), b'')
            await r.close_writer(writer)
        for _ in range(30):
            if not self.relay.tasks: break
            await asyncio.sleep(.02)
        self.assertEqual(len(self.relay.tasks), 0)

class DefinitionTests(unittest.TestCase):
    def test_root_rejected(self):
        with self.assertRaises(RuntimeError): r.launch_definition('root', 0)
    def test_fixed_loopback_contract(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        with patch.object(r.pwd, 'getpwuid', return_value=SimpleNamespace(pw_name='admin')):
            d=r.launch_definition('admin',501)
        self.assertEqual(d['UserName'],'admin')
        self.assertEqual(d['Sockets']['LoopbackHTTPS']['SockNodeName'],'127.0.0.1')
        self.assertEqual(d['Sockets']['LoopbackHTTPS']['SockServiceName'],'443')
        self.assertEqual(d['ProgramArguments'],['/usr/bin/python3','-I','-S',str(r.SCRIPT),'--serve','501'])
        self.assertNotIn('RunAtLoad',d)
        self.assertEqual(d['StandardErrorPath'],str(r.LOG))
    def test_pinned_upgrade_and_idempotent_reuse(self):
        from unittest.mock import patch, MagicMock
        from contextlib import ExitStack
        from types import SimpleNamespace
        import tempfile, hashlib, plistlib, shutil, os
        with tempfile.TemporaryDirectory() as d, ExitStack() as st:
            base=Path(d).resolve();script=base/'service.py';plist=base/'service.plist';log=base/'service.log'
            old=b'known predecessor';payload=Path(r.__file__).read_bytes()
            for obj,field,val in [(r.sys,'platform','darwin'),(r.os,'getuid',501),(r.os,'geteuid',501),(r.os,'getgid',20),(r.sys.stdin,'isatty',True),(r.pwd,'getpwuid',SimpleNamespace(pw_name='admin'))]:
                st.enter_context(patch.object(obj,field,return_value=val) if callable(getattr(obj,field)) else patch.object(obj,field,val))
            for field,val in [('SCRIPT',script),('PLIST',plist),('LOG',log),('PREVIOUS_HELPER_SHA256',hashlib.sha256(old).hexdigest())]:st.enter_context(patch.object(r,field,val))
            st.enter_context(patch.object(r,'system_parent'));st.enter_context(patch.object(r,'system_file_bytes',side_effect=lambda p:p.read_bytes()));st.enter_context(patch.object(r,'validate_log'));st.enter_context(patch.object(r,'port_free',return_value=True));st.enter_context(patch.object(r,'check_listener'))
            sudo=st.enter_context(patch.object(r.subprocess,'run'));calls=[];loaded=True
            definition=r.relay_definition_bytes();legacy=plistlib.loads(definition);legacy.pop('StandardErrorPath');plist.write_bytes(plistlib.dumps(legacy))
            def cmd(args,timeout=30,check=True):
                nonlocal loaded
                calls.append(args)
                if args[2:4]==['/bin/launchctl','print']:return SimpleNamespace(returncode=0 if loaded else 1)
                if args[2:4]==['/bin/launchctl','bootout']:
                    self.assertEqual(args[4],'system/'+r.LABEL);loaded=False
                elif args[2:4]==['/bin/launchctl','bootstrap']:
                    self.assertEqual(args[4:],['system',str(plist)]);loaded=True
                elif args[2]=='/usr/bin/install':
                    src,dest=args[-2:];dest=Path(dest);self.assertIn(dest,[log,script,plist])
                    shutil.copyfile(src,dest)
                else:raise AssertionError(args)
                return SimpleNamespace(returncode=0)
            st.enter_context(patch.object(r,'cmd',side_effect=cmd))
            script.write_bytes(b'unknown');
            with self.assertRaisesRegex(RuntimeError,'UNKNOWN_INSTALLED_RELAY_REFUSED'):r.provision()
            sudo.assert_not_called();self.assertEqual(calls,[])
            script.write_bytes(old);r.provision()
            self.assertEqual(script.read_bytes(),payload);self.assertEqual(plist.read_bytes(),definition)
            self.assertEqual(sum('bootout' in c for c in calls),1);self.assertEqual(sum('bootstrap' in c for c in calls),1)
            calls.clear();r.provision();self.assertFalse(any('bootout' in c or 'bootstrap' in c or '/usr/bin/install' in c for c in calls))
    def test_activation_descriptor_and_native_status(self):
        from unittest.mock import patch, MagicMock
        import ctypes, os
        with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as listener:
            listener.bind(('127.0.0.1',0));listener.listen()
            lib=MagicMock()
            array=(ctypes.c_int*1)(os.dup(listener.fileno()))
            def activate(name, values, count):
                self.assertEqual(name,b'LoopbackHTTPS')
                ctypes.cast(values,ctypes.POINTER(ctypes.POINTER(ctypes.c_int)))[0]=ctypes.cast(array,ctypes.POINTER(ctypes.c_int))
                ctypes.cast(count,ctypes.POINTER(ctypes.c_size_t))[0]=1
                return 0
            lib.launch_activate_socket.side_effect=activate
            with patch.object(r.ctypes,'CDLL',return_value=lib),patch.object(r,'BIND',listener.getsockname()):
                with r.activation_socket() as result:
                    self.assertEqual(result.getsockname(),listener.getsockname())
                    self.assertFalse(result.getblocking())
                lib.launch_activate_socket.side_effect=None;lib.launch_activate_socket.return_value=3
                with self.assertRaisesRegex(RuntimeError,'LAUNCHD_SOCKET_ACTIVATION_FAILED_3'):r.activation_socket()
    def test_darwin_acceptconn_unsupported_reasserts_listen(self):
        import errno
        from unittest.mock import patch
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind(('127.0.0.1', 0)); listener.listen()
            class DarwinSocket:
                def getsockopt(self, level, option):
                    if option == socket.SO_ACCEPTCONN:
                        raise OSError(errno.ENOPROTOOPT, 'unsupported')
                    return listener.getsockopt(level, option)
                def getsockname(self): return listener.getsockname()
                def listen(self, backlog): listener.listen(backlog)
            with patch.object(r.sys, 'platform', 'darwin'), patch.object(r, 'BIND', listener.getsockname()):
                r.validate_activation_socket(DarwinSocket())
                with socket.create_connection(listener.getsockname(), timeout=2) as client:
                    listener.settimeout(2)
                    peer, _ = listener.accept()
                    with peer:
                        client.sendall(b'probe'); self.assertEqual(peer.recv(5), b'probe')
    def test_acceptconn_failures_remain_closed(self):
        import errno
        from unittest.mock import patch, MagicMock
        sock=MagicMock();sock.getsockname.return_value=r.BIND
        sock.getsockopt.side_effect=[socket.SOCK_STREAM, OSError(errno.ENOPROTOOPT,'unsupported')]
        with patch.object(r.sys,'platform','linux'), self.assertRaises(OSError):
            r.validate_activation_socket(sock)
        sock.listen.assert_not_called()
        sock.getsockopt.side_effect=[socket.SOCK_STREAM, OSError(errno.EPERM,'denied')]
        with patch.object(r.sys,'platform','darwin'), self.assertRaises(OSError):
            r.validate_activation_socket(sock)
        sock.listen.assert_not_called()
        sock.getsockopt.side_effect=[socket.SOCK_STREAM, 0]
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_SOCKET_IDENTITY'):
            r.validate_activation_socket(sock)
        sock.listen.assert_not_called()
        sock.getsockopt.side_effect=[socket.SOCK_STREAM, OSError(errno.ENOPROTOOPT,'unsupported')]
        sock.listen.side_effect=OSError(errno.EINVAL,'invalid descriptor state')
        with patch.object(r.sys,'platform','darwin'), self.assertRaises(OSError):
            r.validate_activation_socket(sock)
        sock.listen.assert_called_once_with(100)
    def test_wrong_address_and_type_never_listen(self):
        from unittest.mock import MagicMock
        sock=MagicMock();sock.getsockopt.return_value=socket.SOCK_DGRAM;sock.getsockname.return_value=r.BIND
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_SOCKET_IDENTITY'):
            r.validate_activation_socket(sock)
        sock.getsockopt.return_value=socket.SOCK_STREAM;sock.getsockname.return_value=('0.0.0.0',443)
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_SOCKET_IDENTITY'):
            r.validate_activation_socket(sock)
        sock.listen.assert_not_called()
    def test_service_definition_and_socket_required(self):
        from unittest.mock import patch, MagicMock
        from contextlib import ExitStack
        with ExitStack() as st:
            for obj,field,val in [(r.sys,'platform','darwin'),(r.os,'getuid',501),(r.os,'geteuid',501),(r,'relay_definition_bytes',b'definition')]:
                st.enter_context(patch.object(obj,field,return_value=val) if callable(getattr(obj,field)) else patch.object(obj,field,val))
            st.enter_context(patch.object(r,'system_parent'))
            files=st.enter_context(patch.object(r,'system_file'))
            st.enter_context(patch.object(r,'validate_log'))
            sock=MagicMock();sock.__enter__.return_value=sock
            st.enter_context(patch.object(r.socket,'socket',return_value=sock))
            sock.connect_ex.return_value=0;r.check_listener();self.assertEqual(files.call_count,2);sock.connect_ex.assert_called_with(r.BIND)
            sock.connect_ex.return_value=111
            with self.assertRaisesRegex(RuntimeError,'RELAY_SOCKET_UNAVAILABLE'):r.check_listener()
            files.side_effect=RuntimeError('SYSTEM_FILE_CONTENT_DRIFT');sock.connect_ex.reset_mock()
            with self.assertRaisesRegex(RuntimeError,'SYSTEM_FILE_CONTENT_DRIFT'):r.check_listener()
            sock.connect_ex.assert_not_called()

if __name__ == '__main__': unittest.main()
