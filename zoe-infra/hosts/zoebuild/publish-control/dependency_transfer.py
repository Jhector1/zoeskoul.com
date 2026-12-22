"""Bounded streaming transport for an already attested dependency tree.

Trusted producer and private receiver only. No browser-facing operation.
The receiver accepts an independently authorized expected receipt, never a
receipt supplied by the dependency stream. No package scripts are executed.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import tempfile

MAGIC = b'ZBDEP1\n'
BLOCK = 256 * 1024
HEADER = 65536

def need(ok, code):
    if not ok:
        raise ValueError(code)

def expected_shape(expected):
    need(expected.get('format') == 'zoebuild-dependency-tree-v1' and
         isinstance(expected.get('treeSha256'), str) and re.fullmatch('[a-f0-9]{64}', expected['treeSha256']) and
         all(type(expected.get(k)) is int and 0 < expected[k] <= 2**53-1 for k in ('treeBytes', 'treeEntries')), 'DEPENDENCY_RECEIPT_INVALID')

def read_exact(stream, n):
    data = bytearray()
    while len(data) < n:
        part = stream.read(n-len(data))
        need(bool(part), 'DEPENDENCY_STREAM_TRUNCATED')
        data.extend(part)
    return bytes(data)

def identity(s):
    return (s.st_dev,s.st_ino,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)

def canonical_directory(root):
    root = Path(root)
    need(root.is_absolute() and root.resolve(strict=True) == root and stat.S_ISDIR(root.lstat().st_mode), 'DEPENDENCY_ROOT_INVALID')
    return root

def path_parts(value):
    need(isinstance(value,str) and value and not value.startswith('/') and '\\' not in value and '\0' not in value, 'DEPENDENCY_PATH_INVALID')
    parts = value.split('/')
    need(all(p not in ('','.','..') for p in parts), 'DEPENDENCY_PATH_INVALID')
    return parts

def link_ok(root, file, target):
    need(isinstance(target,str) and target and not os.path.isabs(target) and '\0' not in target and '\\' not in target, 'DEPENDENCY_LINK_INVALID')
    try:
        resolved = file.resolve(strict=True)
        need(resolved == root or root in resolved.parents, 'DEPENDENCY_LINK_INVALID')
    except (OSError, RuntimeError):
        raise ValueError('DEPENDENCY_LINK_INVALID') from None

class Evidence:
    def __init__(self, expected):
        expected_shape(expected)
        self.expected=expected; self.digest=hashlib.sha256(); self.entries=0; self.bytes=0
    def header(self, item):
        t,p=item['type'],item['path']; self.entries+=1
        need(self.entries<=self.expected['treeEntries'],'DEPENDENCY_ENTRY_OVERFLOW')
        if t=='D': text=f'D\0{p}\0'
        elif t=='L': text=f'L\0{p}\0{item["target"]}\0'
        else:
            self.bytes+=item['size']; need(self.bytes<=self.expected['treeBytes'],'DEPENDENCY_BYTE_OVERFLOW')
            text=f'F\0{p}\0{item["exec"]}\0{item["size"]}\0'
        self.digest.update(text.encode('utf-8'))
    def finish(self):
        need(self.entries==self.expected['treeEntries'] and self.bytes==self.expected['treeBytes'] and self.digest.hexdigest()==self.expected['treeSha256'],'DEPENDENCY_TREE_MISMATCH')

def write_header(stream,item):
    data=json.dumps(item,ensure_ascii=False,separators=(',',':')).encode('utf-8')
    need(len(data)<=HEADER,'DEPENDENCY_HEADER_LIMIT')
    stream.write(struct.pack('>I',len(data)));stream.write(data)

def emit_tree(root, expected, stream):
    """Run only under the existing immutable verified lease."""
    root=canonical_directory(root); ev=Evidence(expected);stream.write(MAGIC)
    def walk(directory, prefix):
        before=directory.lstat()
        for child in sorted(directory.iterdir(),key=lambda p:p.name.encode('utf-8')):
            rel=prefix+child.name;path_parts(rel); s=child.lstat()
            if stat.S_ISDIR(s.st_mode): item={'type':'D','path':rel}
            elif stat.S_ISLNK(s.st_mode):
                target=os.readlink(child);link_ok(root,child,target);item={'type':'L','path':rel,'target':target}
            elif stat.S_ISREG(s.st_mode):
                need(s.st_nlink==1,'DEPENDENCY_HARDLINK_DENIED')
                item={'type':'F','path':rel,'exec':s.st_mode&0o111,'size':s.st_size}
            else: raise ValueError('DEPENDENCY_ENTRY_INVALID')
            ev.header(item);write_header(stream,item)
            if item['type']=='D':walk(child,rel+'/')
            elif item['type']=='F':
                fd=os.open(child,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
                with os.fdopen(fd,'rb') as f:
                    need(identity(os.fstat(f.fileno()))==identity(s),'DEPENDENCY_SOURCE_CHANGED')
                    remaining=s.st_size
                    while remaining:
                        chunk=read_exact(f,min(BLOCK,remaining));remaining-=len(chunk);ev.digest.update(chunk);stream.write(chunk)
                    need(not f.read(1) and identity(os.fstat(f.fileno()))==identity(s),'DEPENDENCY_SOURCE_CHANGED')
            need(identity(child.lstat())==identity(s),'DEPENDENCY_SOURCE_CHANGED')
        need(identity(directory.lstat())==identity(before),'DEPENDENCY_SOURCE_CHANGED')
    walk(root,'');ev.finish();stream.write(struct.pack('>I',0));stream.flush()

def verify_tree(root,expected):
    class Sink:
        def write(self, data): return len(data)
        def flush(self): pass
    emit_tree(root,expected,Sink())

def _read_tree(expected,stream,stage=None):
    """One bounded wire validator for materialization and retained-tree proof."""
    expected_shape(expected);need(read_exact(stream,len(MAGIC))==MAGIC,'DEPENDENCY_STREAM_VERSION')
    ev=Evidence(expected);links=[];dirs={''};seen=set()
    while True:
        n=struct.unpack('>I',read_exact(stream,4))[0]
        if n==0:break
        need(n<=HEADER,'DEPENDENCY_HEADER_LIMIT')
        def pairs(items):
            out={}
            for k,v in items:
                need(k not in out,'DEPENDENCY_DUPLICATE_FIELD');out[k]=v
            return out
        item=json.loads(read_exact(stream,n),object_pairs_hook=pairs)
        need(isinstance(item,dict) and item.get('type') in ('D','F','L'),'DEPENDENCY_ENTRY_INVALID')
        t=item['type'];need(set(item)==({'type','path'}|({'exec','size'} if t=='F' else {'target'} if t=='L' else set())),'DEPENDENCY_ENTRY_INVALID')
        parts=path_parts(item['path']);rel=item['path'];need(rel not in seen and '/'.join(parts[:-1]) in dirs,'DEPENDENCY_PATH_ORDER');seen.add(rel)
        dest=stage.joinpath(*parts) if stage is not None else None
        if t=='F':need(type(item['size']) is int and item['size']>=0 and type(item['exec']) is int and item['exec']>=0 and item['exec']&~0o111==0,'DEPENDENCY_FILE_INVALID')
        if t=='L':need(isinstance(item['target'],str) and item['target'] and not os.path.isabs(item['target']) and '\0' not in item['target'] and '\\' not in item['target'],'DEPENDENCY_LINK_INVALID')
        ev.header(item)
        if t=='D':
            if dest is not None:dest.mkdir(mode=0o700)
            dirs.add(rel)
        elif t=='L':
            if dest is not None:links.append((dest,item['target']))
        else:
            def content(out=None):
                remaining=item['size']
                while remaining:
                    chunk=read_exact(stream,min(BLOCK,remaining));remaining-=len(chunk)
                    if out is not None:out.write(chunk)
                    ev.digest.update(chunk)
            if dest is None:content()
            else:
                fd=os.open(dest,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
                with os.fdopen(fd,'wb') as out:
                    content(out);out.flush();os.fchmod(out.fileno(),0o444|item['exec']);os.fsync(out.fileno())
    ev.finish();need(not stream.read(1),'DEPENDENCY_TRAILING_BYTES')
    return links,dirs


def verify_stream(expected,stream):
    """Verify a fresh wire receipt without creating a second dependency tree.

    The caller must independently verify the retained filesystem against the
    same receipt before using it. This function never resolves or writes paths.
    """
    _read_tree(expected,stream)


def receive_tree(parent, expected, stream):
    """Create a private incoming tree; return only after durable verification.

    Caller owns the staging directory and must keep it inaccessible to generated
    processes. No existing node_modules is replaced. No published pointer changed.
    """
    parent=canonical_directory(parent);st=parent.lstat()
    need(st.st_uid==os.getuid() and not(st.st_mode&0o077),'DEPENDENCY_STAGE_NOT_PRIVATE')
    target=parent/'node_modules';need(not os.path.lexists(target),'DEPENDENCY_TARGET_EXISTS')
    stage=Path(tempfile.mkdtemp(prefix='.deps-',dir=parent))
    try:
        links,dirs=_read_tree(expected,stream,stage)
        for dest,value in links:dest.symlink_to(value)
        for dest,value in links:link_ok(stage,dest,value)
        # Independently scan the materialized filesystem, not merely the wire.
        verify_tree(stage,expected)
        for rel in sorted(dirs,key=lambda p:p.count('/'),reverse=True):
            d=stage/rel;fd=os.open(d,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:os.fchmod(fd,0o555);os.fsync(fd)
            finally:os.close(fd)
        # A project activation lock must serialize this operation. Refuse replay.
        need(not os.path.lexists(target),'DEPENDENCY_TARGET_EXISTS');os.rename(stage,target)
        fd=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
        return target
    finally:
        if stage.exists():
            for d,sub,_ in os.walk(stage,followlinks=False):
                os.chmod(d,0o700)
            shutil.rmtree(stage)
