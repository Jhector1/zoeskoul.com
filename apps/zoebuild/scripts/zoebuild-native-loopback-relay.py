#!/usr/bin/env python3
"""Canonical Mac TLS byte relay, socket-activated by launchd as a non-root user.
No TLS termination, credential access, network exposure, or dynamic forwarding.
The one-time provision command installs a fixed root-owned launchd definition;
the ordinary service never runs with administrative privileges.
"""
import asyncio
import ctypes
import errno
import hashlib
import re
import os
from pathlib import Path
import plistlib
import pwd
import signal
import socket
import stat
import subprocess
import sys
import tempfile

LABEL = 'com.zoeskoul.zoebuild.dev-tls-relay'
SCRIPT = Path('/Library/PrivilegedHelperTools') / (LABEL + '.py')
PLIST = Path('/Library/LaunchDaemons') / (LABEL + '.plist')
LOG = SCRIPT.with_suffix('.stderr.log')
PREVIOUS_HELPER_SHA256 = 'e8e04fa8ede234840ae4c50083c8cdeb8a9c7983aa9c9fe7bc48070d15008a7a'
LIVE_COMPAT_HELPER_SHA256 = '40238ae8773b01fc595e8c0c2667f3c4c3f0b5889e4214feb9b2cc123ff534d7'
BIND = ('127.0.0.1', 443)
TARGET = ('127.0.0.1', 24443)


def need(condition, code):
    if not condition:
        raise RuntimeError(code)


async def close_writer(writer):
    if writer is None:
        return
    writer.close()
    try:
        await asyncio.wait_for(writer.wait_closed(), 3)
    except (OSError, asyncio.TimeoutError):
        writer.transport.abort()


async def copy_stream(reader, writer):
    while True:
        chunk = await reader.read(65536)
        if not chunk:
            if writer.can_write_eof():
                writer.write_eof()
                await writer.drain()
            return
        writer.write(chunk)
        await writer.drain()


class Relay:
    """Own every accepted connection and both directional pump tasks."""
    def __init__(self, target=TARGET):
        self.target = target
        self.tasks = {}
        self.stopping = False

    def accepted(self, reader, writer):
        # Bound simultaneous connections, not application or storage capacity.
        if self.stopping or len(self.tasks) >= 512:
            writer.close()
            return
        task = asyncio.create_task(self.handle(reader, writer))
        self.tasks[task] = writer
        task.add_done_callback(self.finished)

    def finished(self, task):
        self.tasks.pop(task, None)
        if not task.cancelled():
            # Consume any exception, including an unexpected implementation error.
            error = task.exception()
            if error is not None:
                print('MAC_TLS_RELAY_CONNECTION_FAILED=' + type(error).__name__, flush=True)

    async def handle(self, reader, writer):
        upstream = None
        pumps = []
        try:
            back, upstream = await asyncio.wait_for(
                asyncio.open_connection(*self.target), timeout=5)
            pumps = [asyncio.create_task(copy_stream(reader, upstream)),
                     asyncio.create_task(copy_stream(back, writer))]
            await asyncio.gather(*pumps)
        except (OSError, asyncio.TimeoutError):
            # Tunnel may legitimately be down while npm dev is not running.
            pass
        finally:
            for task in pumps:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*pumps, return_exceptions=True)
            await asyncio.gather(close_writer(writer), close_writer(upstream))

    async def shutdown(self):
        self.stopping = True
        connections = tuple(self.tasks.items())
        for task, writer in connections:
            # A task canceled before its coroutine first runs has no finally.
            writer.close()
            task.cancel()
        await asyncio.gather(*(task for task, _ in connections), return_exceptions=True)
        await asyncio.gather(*(close_writer(writer) for _, writer in connections))
        for task, _ in connections:
            self.tasks.pop(task, None)


async def serve(sock, target=TARGET, stop=None, ready=None):
    relay = Relay(target)
    server = await asyncio.start_server(relay.accepted, sock=sock)
    if ready is not None:
        ready(relay)
    try:
        if stop is None:
            stop = asyncio.Event()
            loop = asyncio.get_running_loop()
            for sig in (signal.SIGTERM, signal.SIGINT):
                loop.add_signal_handler(sig, stop.set)
        print('MAC_TLS_BYTE_RELAY_READY=YES TARGET=127.0.0.1:24443', flush=True)
        await stop.wait()
    finally:
        relay.stopping = True
        server.close()
        # Newer asyncio waits for accepted transports in wait_closed().
        # Close the owned connections first to avoid a shutdown deadlock.
        await relay.shutdown()
        await server.wait_closed()


def validate_activation_socket(sock):
    # The descriptor is supplied by the exact named launchd socket. Verify its
    # actual address and type before making any change to listening state.
    need(sock.getsockopt(socket.SOL_SOCKET, socket.SO_TYPE) == socket.SOCK_STREAM
         and sock.getsockname() == BIND, 'UNEXPECTED_SOCKET_IDENTITY')
    try:
        accepting = sock.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)
    except OSError as exc:
        if sys.platform != 'darwin' or exc.errno != errno.ENOPROTOOPT:
            raise
        # Darwin may expose the constant but reject the query. Reassert listen
        # on the already bound, trusted descriptor (asyncio also calls listen
        # with backlog 100). This fails on a connected stream; no bind, no
        # new socket, no widening the address and no swallowed listen error.
        sock.listen(100)
    else:
        need(accepting == 1, 'UNEXPECTED_SOCKET_IDENTITY')


def activation_socket():
    lib = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
    fn = lib.launch_activate_socket
    fn.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.POINTER(ctypes.c_int)),
                   ctypes.POINTER(ctypes.c_size_t)]
    fn.restype = ctypes.c_int
    values = ctypes.POINTER(ctypes.c_int)()
    count = ctypes.c_size_t()
    status = fn(b'LoopbackHTTPS', ctypes.byref(values), ctypes.byref(count))
    need(status == 0, 'LAUNCHD_SOCKET_ACTIVATION_FAILED_' + str(status))
    try:
        descriptors = [values[i] for i in range(count.value)]
    finally:
        lib.free.argtypes = [ctypes.c_void_p]
        lib.free.restype = None
        lib.free(values)
    if len(descriptors) != 1:
        for fd in descriptors:
            os.close(fd)
        raise RuntimeError('UNEXPECTED_SOCKET_COUNT')
    sock = socket.socket(family=socket.AF_INET, type=socket.SOCK_STREAM, fileno=descriptors[0])
    try:
        validate_activation_socket(sock)
        sock.setblocking(False)
        return sock
    except BaseException:
        sock.close()
        raise


def launch_definition(user, uid):
    need(uid > 0 and user == pwd.getpwuid(uid).pw_name, 'NONROOT_USER_REQUIRED')
    return {'Label': LABEL, 'UserName': user,
            'ProgramArguments': ['/usr/bin/python3', '-I', '-S', str(SCRIPT), '--serve', str(uid)],
            'Sockets': {'LoopbackHTTPS': {'SockNodeName': BIND[0], 'SockServiceName': str(BIND[1]),
                                         'SockFamily': 'IPv4', 'SockType': 'stream', 'SockProtocol': 'TCP'}},
            'ProcessType': 'Background', 'ThrottleInterval': 5,
            'StandardErrorPath': str(LOG)}


def system_file_bytes(path):
    s = path.lstat()
    need(path.resolve() == path and stat.S_ISREG(s.st_mode) and s.st_uid == 0
         and s.st_gid == 0 and s.st_nlink == 1 and not s.st_mode & 0o022,
         'SYSTEM_FILE_IDENTITY')
    return path.read_bytes()


def system_file(path, data):
    need(system_file_bytes(path) == data, 'SYSTEM_FILE_CONTENT_DRIFT')


def system_parent(path):
    for parent in (path.parent, *path.parent.parents):
        s = parent.lstat()
        need(parent.resolve() == parent and stat.S_ISDIR(s.st_mode) and s.st_uid == 0
             and not s.st_mode & 0o022, 'SYSTEM_PARENT_IDENTITY')


def cmd(args, timeout=30, check=True):
    return subprocess.run(args, timeout=timeout, check=check, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def service_loaded():
    return cmd(['/bin/launchctl', 'print', 'system/' + LABEL], check=False).returncode == 0


def port_free():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(2)
        return probe.connect_ex(BIND) == errno.ECONNREFUSED


def relay_definition_bytes():
    return plistlib.dumps(launch_definition(pwd.getpwuid(os.getuid()).pw_name, os.getuid()))


def validate_log():
    s = LOG.lstat()
    need(LOG.resolve() == LOG and stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid()
         and s.st_nlink == 1 and stat.S_IMODE(s.st_mode) == 0o600,
         'RELAY_LOG_IDENTITY')


def check_listener():
    # launchd (PID 1), not the unprivileged relay, owns the listening socket.
    # This is preliminary evidence only; the tunnel helper must verify real HTTPS.
    need(sys.platform == 'darwin' and os.getuid() == os.geteuid() and os.getuid() > 0
         and os.environ.get('NODE_ENV') != 'production', 'MAC_NONROOT_CHECK_REQUIRED')
    system_parent(PLIST); system_parent(SCRIPT)
    system_file(SCRIPT, Path(__file__).resolve().read_bytes())
    system_file(PLIST, relay_definition_bytes()); validate_log()
    # launchctl print may not be accessible without administrator authorization.
    # Do not infer service ownership from TCP success alone; use the exact
    # provisioned definition, then require CA-verified HTTPS at the caller.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(2)
        need(probe.connect_ex(BIND) == 0, 'RELAY_SOCKET_UNAVAILABLE')
    print('MAC_TLS_RELAY_LISTENER=PROVISIONED_UNVERIFIED')


def provision():
    need(sys.platform == 'darwin' and os.getuid() == os.geteuid() and os.getuid() > 0
         and sys.stdin.isatty() and os.environ.get('NODE_ENV') != 'production',
         'INTERACTIVE_MAC_NONROOT_PROVISION_REQUIRED')
    source = Path(__file__).resolve(); payload = source.read_bytes()
    definition = relay_definition_bytes()
    old_definition = plistlib.loads(definition); old_definition.pop('StandardErrorPath')
    old_definition = plistlib.dumps(old_definition)
    system_parent(PLIST)
    if not SCRIPT.parent.exists(): system_parent(SCRIPT.parent)
    else: system_parent(SCRIPT)
    previous = {}
    for path, data in ((SCRIPT, payload), (PLIST, definition)):
        if os.path.lexists(path):
            prior = system_file_bytes(path)
            known = (hashlib.sha256(prior).hexdigest() in (PREVIOUS_HELPER_SHA256, LIVE_COMPAT_HELPER_SHA256) if path == SCRIPT else prior == old_definition)
            need(prior == data or known, 'UNKNOWN_INSTALLED_RELAY_REFUSED')
            previous[path] = prior
    if os.path.lexists(LOG): validate_log()
    # Explicit one-time privilege to upgrade the exact previously provisioned
    # service. Never terminate any other port-443 owner or replace unknown files.
    subprocess.run(['/usr/bin/sudo', '-v'], check=True, timeout=90)
    sudo = ['/usr/bin/sudo', '-n']
    loaded = cmd(sudo+['/bin/launchctl','print','system/'+LABEL],check=False).returncode == 0
    current = previous.get(SCRIPT)==payload and previous.get(PLIST)==definition and os.path.lexists(LOG)
    if loaded and current:
        check_listener(); print('MAC_TLS_RELAY_SERVICE=ALREADY_PROVISIONED'); return
    if loaded:
        need(set(previous)=={SCRIPT,PLIST}, 'UNKNOWN_LOADED_RELAY_REFUSED')
        cmd(sudo+['/bin/launchctl','bootout','system/'+LABEL])
    need(port_free(), 'PORT_443_OCCUPIED_STOP_PREVIOUS_OWNED_RELAY_FIRST')
    if not SCRIPT.parent.exists():
        cmd(sudo+['/usr/bin/install','-d','-o','root','-g','wheel','-m','0755',str(SCRIPT.parent)])
    system_parent(SCRIPT)
    if not os.path.lexists(LOG):
        cmd(sudo+['/usr/bin/install','-o',pwd.getpwuid(os.getuid()).pw_name,'-g',str(os.getgid()),'-m','0600','/dev/null',str(LOG)])
    validate_log()
    with tempfile.TemporaryDirectory(prefix='zoebuild-relay-') as d:
        for name, content, dest in [('relay.py',payload,SCRIPT),('relay.plist',definition,PLIST)]:
            if os.path.lexists(dest):
                prior=system_file_bytes(dest)
                need(prior==previous.get(dest), 'SYSTEM_FILE_CHANGED_DURING_PROVISION')
                if prior==content: continue
            p=Path(d)/name; p.write_bytes(content); p.chmod(0o600)
            cmd(sudo+['/usr/bin/install','-o','root','-g','wheel','-m','0644',str(p),str(dest)])
            system_file(dest,content)
    need(port_free(), 'PORT_443_CHANGED_DURING_PROVISION')
    cmd(sudo+['/bin/launchctl','bootstrap','system',str(PLIST)])
    need(cmd(sudo+['/bin/launchctl','print','system/'+LABEL],check=False).returncode==0,'LAUNCHD_SERVICE_UNVERIFIED')
    check_listener()
    print('MAC_TLS_RELAY_SERVICE=PROVISIONED_SOCKET_ACTIVATION_NONROOT')
    print('MAC_TLS_RELAY_DIAGNOSTIC_LOG='+str(LOG))


def main():
    if sys.argv[1:] == ['--provision']:
        provision()
        return
    if sys.argv[1:] == ['--check-listener']:
        check_listener()
        return
    need(len(sys.argv) == 3 and sys.argv[1] == '--serve' and sys.argv[2].isdigit()
         and sys.platform == 'darwin' and os.getuid() == os.geteuid() == int(sys.argv[2])
         and os.getuid() > 0, 'LAUNCHD_NONROOT_SERVICE_REQUIRED')
    print("MAC_TLS_RELAY_ACTIVATION=STARTING", file=sys.stderr, flush=True)
    sock = activation_socket()
    print("MAC_TLS_RELAY_ACTIVATION=SOCKET_VERIFIED", file=sys.stderr, flush=True)
    asyncio.run(serve(sock))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        code = str(exc) if isinstance(exc, RuntimeError) and re.fullmatch(r'[A-Z0-9_]+', str(exc)) else type(exc).__name__
        if isinstance(exc, OSError) and isinstance(exc.errno, int):
            code += '_ERRNO_' + str(exc.errno)
        print('MAC_TLS_RELAY_STOPPED=' + code, file=sys.stderr, flush=True)
        sys.exit(1)
