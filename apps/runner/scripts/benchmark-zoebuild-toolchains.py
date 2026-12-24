"""Linux offline probes. Run inside a disposable VM with a prepared starter.
Each process tree, including the Python probe, gets a new systemd scope.
The driver requires the adapter argv JSON and a preinstalled dependency tree.
"""
import json, os, shutil, subprocess, sys, time, tempfile, urllib.request
from pathlib import Path

limits=['systemd-run','--user','--quiet','--scope','-p','MemoryMax=1024M','-p','CPUQuota=100%','-p','TasksMax=96']

# Synthetic opaque payloads test transport only. No generated audio or video.
media_types = ['png','woff2','pdf','mp4','m4a']
payload = bytes(range(256))*32

def check_media(port):
    results={}
    for ext in media_types:
        path='/probe.'+ext
        url=f'http://127.0.0.1:{port}'+path
        info={}
        results[ext]=info
        try:
            with urllib.request.urlopen(url, timeout=10) as response:
                info['mime']=response.headers.get_content_type()
                info['exact']=response.read()==payload
            if ext in ('mp4','m4a'):
                request=urllib.request.Request(url,headers={'Range':'bytes=16-63'})
                with urllib.request.urlopen(request,timeout=10) as response:
                    info['range']=response.status==206 and response.read()==payload[16:64] and response.headers.get('Content-Range')=='bytes 16-63/8192'
            Path('public'+path).write_bytes(payload[::-1])
            with urllib.request.urlopen(url,timeout=10) as response:
                info['replaced']=response.read()==payload[::-1]
        except OSError as error:
            info['error']=type(error).__name__
    return results

def probe(tool, case, mode):
    port = 5173 if case!='pair' else 5180+int(mode)
    cgroup = Path('/sys/fs/cgroup') / Path('/proc/self/cgroup').read_text().split('::')[-1].strip().lstrip('/')
    def stat(key):
        return int((cgroup / key).read_text())
    def mib(key):
        return round(stat(key) / 2**20, 1)
    def http(path):
        try:
            with urllib.request.urlopen('http://127.0.0.1:'+str(port)+path, timeout=3) as r:
                return r.read() if r.status == 200 else b''
        except OSError:
            return b''
    def until(path, marker, seconds):
        start=time.monotonic()
        while proc.poll() is None and time.monotonic()-start<seconds:
            if marker in http(path):
                return round((time.monotonic()-start)*1000)
            time.sleep(.05)
        return None
    out=dict(tool=tool,case=case,mode=mode)
    argv=json.loads(Path(os.environ['ZB_ADAPTERS']).read_text())[tool]['build' if mode=='build' else 'preview']
    argv=[arg.replace("/workspace/",str(Path.cwd())+"/") for arg in argv]
    if case=='pair':
        argv[argv.index("5173")]=str(port)
    if case=='install':
        argv=['pnpm','install','--offline','--ignore-scripts','--frozen-lockfile']
    start=time.monotonic()
    with open('probe.log','wb') as log:
        proc=subprocess.Popen(argv,stdout=log,stderr=log,start_new_session=True)
        try:
            if case=='install':
                out['exit']=proc.wait(timeout=180)
                out['installMs']=round((time.monotonic()-start)*1000)
            elif mode=='build':
                out['exit']=proc.wait(timeout=120)
                out['buildMs']=round((time.monotonic()-start)*1000)
                out['serverJs']=Path('dist/server/server.js').is_file()
                out['client']=Path('dist/client').is_dir()
            else:
                out['httpMs']=until('/', b'<html' if case=='react' else b'Welcome to My Website', 35)
                if out['httpMs'] is not None:
                    if case!='react':
                        out['health']=b'generated-application' in http('/api/health')
                        out['about']=b'About My Website' in http('/about').replace(b'<!-- -->',b'')
                    if case=='pair':
                        Path('ready').touch()
                        deadline=time.monotonic()+60
                        peer=Path('..')/str(1-int(mode))/'ready'
                        while not peer.exists() and time.monotonic()<deadline:
                            time.sleep(.1)
                        out['overlap']=peer.exists() and b'Welcome to My Website' in http('/')
                    if case=='routes':
                        out['deep']=b'Product 42' in http('/products/42')
                    if case=='media':
                        out['asset']=http('/binary.pdf')==Path('public/binary.pdf').read_bytes()
                    time.sleep(1)
                    out['steadyMiB']=mib('memory.current')
                    out['tasks']=stat('pids.current')
                    if case=='pair' and mode=='0':
                        out['media']=check_media(port)
                    if case=='updates' and mode=='warm':
                        times=[]
                        data=Path('src/data/site.ts')
                        before=data.read_text()
                        for i in range(10):
                            marker='Revision '+str(i)
                            data.write_text(before.replace('Welcome to My Website',marker))
                            with open('src/styles.css','a') as css:
                                css.write('\n.test{padding:'+str(i)+'px}')
                            times.append(until('/',marker.encode(),5))
                        out['editHttpMs']=times
                        out['afterMiB']=mib('memory.current')
                else:
                    out['exit']=proc.poll()
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid,15)
                try: proc.wait(4)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid,9)
                    proc.wait()
            time.sleep(.15)
    out['remaining']=len((cgroup/'cgroup.procs').read_text().splitlines())-1
    out['cpuMs']=int((cgroup/'cpu.stat').read_text().split()[1])//1000
    out['peakMiB']=mib('memory.peak')
    out['oomKills']=int(dict(x.split() for x in (cgroup/'memory.events').read_text().splitlines())['oom_kill'])
    out['diskKiB']=int(subprocess.check_output(['du','-sk','.']).split()[0])
    if out.get('exit') or out.get('httpMs',1) is None:
        out['diagnostic']=Path('probe.log').read_text(errors='replace')[-450:]
    print(json.dumps(out),flush=True)

def matrix(starter):
    script=Path(__file__).resolve()
    for case in ['starter','react','routes','database','media','updates']:
        for tool in ['vite','oj']:
            with tempfile.TemporaryDirectory() as directory:
                root=Path(directory)
                shutil.copytree(starter,root,symlinks=True,dirs_exist_ok=True,ignore=shutil.ignore_patterns('.oj-cache','.tanstack','.vite','.vite-temp','routeTree.gen.ts'))
                if case=='react':
                    shutil.rmtree(root/'src')
                    (root/'package.json').write_text('{"type":"module","private":true}')
                    (root/'vite.config.ts').write_text("import react from '@vitejs/plugin-react';export default {plugins:[react()]}")
                    (root/'index.html').write_text('<html><body><div id="app"></div><script type="module" src="/main.tsx"></script></body></html>')
                    (root/'main.tsx').write_text("import React from 'react';import {createRoot} from 'react-dom/client';createRoot(document.getElementById('app')!).render(<h1>Ready</h1>)")
                if case=='routes':
                    for n in range(100):
                        (root/f'src/routes/products.{n}.tsx').write_text("import {createFileRoute} from '@tanstack/react-router';export const Route=createFileRoute('/products/%d')({component:()=> <main>Product %d</main>})"%(n,n))
                if case=='media':
                    (root/'public/binary.pdf').write_bytes(bytes(range(256))*32768)
                if case=='database':
                    f=root/'src/server/siteInfo.server.ts'
                    f.write_text("import {DatabaseSync} from 'node:sqlite';\n"+f.read_text().replace('return {',"""const db=new DatabaseSync(':memory:');
  const value=db.prepare('select ? as title').get(site.tagline);
  db.close();
  if (value?.title!==site.tagline) throw Error('read failed');
  return {"""))
                for mode in ['cold','warm','build']:
                    subprocess.run([*limits,sys.executable,script,tool,case,mode],cwd=root,check=True)
def capacity(starter):
    script=Path(__file__).resolve()
    with tempfile.TemporaryDirectory() as directory:
        root=Path(directory)
        for filename in ['package.json','pnpm-lock.yaml']:
            shutil.copy(starter/filename,root)
        subprocess.run([*limits,sys.executable,script,'vite','install','offline'],cwd=root,check=True)
    for tool in ['vite','oj']:
        with tempfile.TemporaryDirectory() as directory:
            roots=[Path(directory)/str(i) for i in range(2)]
            for root in roots:
                shutil.copytree(starter,root,symlinks=True)
                for ext in media_types:
                    (root/'public'/('probe.'+ext)).write_bytes(payload)
            workers=[subprocess.Popen([*limits,sys.executable,script,tool,'pair',root.name],cwd=root) for root in roots]
            if any([worker.wait() for worker in workers]):
                raise RuntimeError('failed paired probe')

if __name__=='__main__':
    if len(sys.argv)==3 and sys.argv[2]=='--capacity':
        capacity(Path(sys.argv[1]).resolve())
    elif len(sys.argv)==2:
        matrix(Path(sys.argv[1]).resolve())
    else:
        probe(*sys.argv[1:])
