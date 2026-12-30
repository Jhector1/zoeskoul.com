"""Host-only evidence for the completed image-only Mail peer rollout."""
import json
import os
from pathlib import Path
import re
import stat

import checks
import coordinated_services as services
from coordinated_journal import digest, private
import cutover_operations as ops
import deploy
import mail_release as mail
from deploy import require as need

ROLLOUT = deploy.BASE/'zoemail-peer-wpv63pt4'
REPOS = {services.WEB:'web',services.SOCIAL:'web',services.ACCOUNTS:'accounts',
         services.APP:'zoebuild',services.WORKER:'zoebuild',services.AUTH:'zoebuild'}
MAIL_REPO = 'ghcr.io/jhector1/zoeskoul-zoemail'
REVISION = 'org.opencontainers.image.revision'
HEX = r'[a-f0-9]{64}'


def image(ref):
    row=json.loads(mail.run(checks.D+['image','inspect',ref]))[0]
    need(ref in (row.get('RepoDigests') or []) and re.fullmatch('sha256:'+HEX,row['Id']) and
         (row['Os'],row['Architecture'])==('linux','amd64'),'CURRENT_IMAGE_IDENTITY')
    return row['Id'],(row['Config'].get('Labels') or {}).get(REVISION)


def installed_images(source,pins):
    # Only already present registry digests. Multiple candidates require an explicit pin.
    refs=set(mail.run(checks.D+['image','ls','--digests','--no-trunc','--format',
                                '{{.Repository}}@{{.Digest}}']).splitlines())
    result={}
    for key,repo in [('mail',MAIL_REPO),('previous',MAIL_REPO),('listmonk','listmonk/listmonk'),('clamd','clamav/clamav')]:
        matches=[]
        for ref in sorted(refs):
            if not re.fullmatch(re.escape(repo)+'@sha256:'+HEX,ref):
                continue
            sha=ref.split(':')[-1]
            if pins.get(key) and sha!=pins[key]:
                continue
            _,revision=image(ref)
            if repo==MAIL_REPO:
                if not re.fullmatch('[0-9a-f]{40}',revision or ''):
                    continue
                if (key=='mail' and revision!=source) or (key=='previous' and sha==result['mail']):
                    continue
                if key=='previous':
                    result['rollbackSource']=revision
            matches.append(sha)
        need(len(matches)==1,'MISSING_OR_AMBIGUOUS_IMAGE:'+key)
        result[key]=matches[0]
    return result


def compose_spec(labels):
    work=Path(labels['com.docker.compose.project.working_dir'])
    need(work.is_absolute() and work.is_dir(),'CURRENT_WORKDIR')
    def files(key):
        paths=[str(work/p) for p in labels.get('com.docker.compose.project.'+key,'').split(',') if p]
        need(all(Path(p).resolve()==Path(p) and Path(p).is_file() for p in paths),'CURRENT_COMPOSE_FILES')
        return paths
    spec=dict(project=labels['com.docker.compose.project'],service=labels['com.docker.compose.service'],
              working_directory=str(work),compose_files=files('config_files'))
    disabled=labels.get('com.docker.compose.project.environment_file')=='/dev/null'
    env=[] if disabled else files('environment_file')
    if not disabled and not env and (work/'.env').exists():
        env=[str(work/'.env')]
    for path in env:
        private(Path(path))
    return spec,env


def compose_command(spec,env):
    cmd=ops.compose_command(checks,spec)
    for path in env or ['/dev/null']:
        cmd+=['--env-file',path]
    return cmd+['--profile','*']


def config_hash(cmd,service):
    row=mail.run(cmd+['config','--hash',service]).split()
    need(len(row)==2 and row[0]==service and re.fullmatch(HEX,row[1]),'CURRENT_COMPOSE_HASH')
    return row[1]


def rollout_files(source):
    """Pin the original run's evidence. Completion markers may be empty files."""
    private(ROLLOUT,True)
    markers={name+'.complete' for name in REPOS}
    need({p.name for p in ROLLOUT.glob('*.complete')}==markers,'CURRENT_COMPLETION_SET')
    expected=markers|{'intent.json','complete'}|{name+'.json' for name in REPOS}
    pins={}
    for filename in sorted(expected):
        path=ROLLOUT/filename
        need(path.is_file() and not path.is_symlink(),'CURRENT_RECEIPT_MISSING:'+filename)
        info=path.lstat()
        need(stat.S_ISREG(info.st_mode) and info.st_uid==os.geteuid() and info.st_nlink==1
             and not info.st_mode & 0o022 and info.st_size<=4*1024*1024,'CURRENT_RECEIPT_UNSAFE:'+filename)
        raw=path.read_bytes()
        if filename=='intent.json':
            intent=json.loads(raw)
            need(isinstance(intent,(dict,list)) and intent,'CURRENT_INTENT')
            if isinstance(intent,dict) and 'revision' in intent:
                need(intent['revision']==source,'CURRENT_INTENT_REVISION')
        pins[str(path)]=deploy.sha(raw)
    return pins


def rollout(source,peers,inspect,directory,resume=False):
    evidence=rollout_files(source)
    version=mail.run(checks.D+['compose','version','--short']).removeprefix('v')
    need(version=='5.5.0','CURRENT_COMPOSE_VERSION')
    # Docker's installed Compose labels identify the actual consumers, even when
    # the historical release predates Accounts and the image-only overrides.
    names=set()
    for line in mail.run(checks.D+['ps','-a','--format',
            '{{.Names}}\t{{.Label "com.docker.compose.project.config_files"}}']).splitlines():
        name,_,files=line.partition('\t')
        if any(Path(p).is_relative_to(ROLLOUT) for p in files.split(',')):
            names.add(name)
    need(names==REPOS.keys() and set(peers)<=names,'CURRENT_ROLLOUT_SCOPE')
    bindings={}
    inputs=set()
    routes={}
    for name in sorted(names):
        row=inspect(name)
        need(row['Name']=='/'+name and services.healthy(row),'CURRENT_SERVICE:'+name)
        labels=row['Config']['Labels']
        spec,env=compose_spec(labels)
        service=spec['service']
        files=spec['compose_files']
        overlay=directory/(name+'.mail.json')
        installed=bool(files and files[-1]==str(overlay))
        if installed:
            need(resume and name in peers,'CURRENT_UNEXPECTED_ROUTE')
            files.pop()
        need(len(files)>1 and Path(files[-1])==ROLLOUT/(name+'.json') and str(overlay) not in files
             and not any(Path(p).is_relative_to(ROLLOUT) for p in files[:-1]),
             'CURRENT_ROLLOUT_INPUT')
        inputs.update(files[:-1]+env)
        ref=row['Config']['Image']
        need(re.fullmatch('ghcr.io/jhector1/zoeskoul-'+REPOS[name]+'@sha256:'+HEX,ref),'CURRENT_REPOSITORY')
        raw=Path(files[-1]).read_bytes()
        need(deploy.sha(raw)==evidence[files[-1]],'CURRENT_RECEIPT_CHANGED')
        overrides=json.loads(raw)['services']
        need(set(overrides)=={service} and overrides[service]['image']==ref,'CURRENT_OVERLAY_SERVICE')
        identity,revision=image(ref)
        need(row['Image']==identity and revision==source and labels.get(REVISION,source)==source,
             'CURRENT_SOURCE:'+name)
        cmd=compose_command(spec,env)
        base=json.loads(mail.run(cmd+['config','--format','json']))['services'][service]
        need(base['image']==ref and not base.get('build') and not base.get('privileged'),'CURRENT_COMPOSE_IMAGE')
        before=compose_command(dict(spec,compose_files=files[:-1]),env)
        previous=json.loads(mail.run(before+['config','--format','json']))['services'][service]
        previous['image']=ref
        if base.get('pull_policy')=='never':
            previous['pull_policy']='never'
        need(previous==base,'NOT_IMAGE_ONLY')
        sha=config_hash(cmd,service)
        live=config_hash(cmd+['-f',str(overlay)],service) if installed else sha
        need(live==labels['com.docker.compose.config-hash'],'PEER_COMPOSE_DRIFT')
        bindings[name]=dict(**spec,envFiles=env,image=ref,imageId=identity,revision=revision,
                            composeHash=sha,renderedSha256=digest(base))
        if name in peers:
            routes[name]=dict(image=ref,envFiles=env)
        after=inspect(name)
        need(after['Id']==row['Id'] and services.healthy(after),'CURRENT_PEER_CHANGED')
    need(len({(b['project'],b['service']) for b in bindings.values()})==len(REPOS),'CURRENT_DUPLICATE_SERVICE')
    pins={path:checks.file_digest(Path(path)) for path in sorted(inputs)}
    need(all(pins.values()),'CURRENT_INPUT_MISSING')
    need(rollout_files(source)==evidence,'CURRENT_RECEIPT_CHANGED')
    pins.update(evidence)
    return dict(rollout=str(ROLLOUT),composeVersion=version,containers=bindings,files=pins),routes
