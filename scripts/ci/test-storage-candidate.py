import runpy
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

c=runpy.run_path(str(Path(__file__).with_name('storage-candidate.py')))


class Candidate(TestCase):
    def setUp(self):
        self.proof=c['receipt'](c['IMAGE']+'1'*64,'a'*40,'2'*64,3,2)
        self.run=dict(id=3,run_attempt=2,head_sha='a'*40,head_branch='main',event='push',
                      status='completed',head_repository=dict(full_name=c['REPO']),path='.github/workflows/build-images.yml')
        self.job=dict(name='Build zoestorage image',status='completed',conclusion='success',
            steps=[dict(name=n,status='completed',conclusion='success') for n in
                   ['Build and publish immutable image','Record published candidate digest',*c['STEPS']]])

    def bind(self):
        return c['bind'](dict(gateway=dict(services=dict(zoestorage={}))),self.proof,self.run,[self.job],'a'*40,3)

    def test_exact_job_and_attempt(self):
        self.assertEqual(self.bind()['gateway']['services']['zoestorage']['image'],self.proof['ref'])
        for key,value in [('head_branch','feature'),('id',4),('run_attempt',3)]:
            with patch.dict(self.run,{key:value}),self.assertRaises(RuntimeError):
                self.bind()
        self.job['steps'][3]['conclusion']='skipped'
        with self.assertRaises(RuntimeError):self.bind()

    def test_hosting_is_a_distinct_job(self):
        proof=dict(self.proof,ref=self.proof['ref'].replace('zoestorage','zoehosting'))
        with self.assertRaises(RuntimeError):c['bind']({},self.proof,self.run,[self.job],'a'*40,3,True)
        self.job.update(name='Build zoehosting image')
        for step in self.job['steps']:step['name']=step['name'].replace('ZoeStorage','ZoeHosting')
        self.assertEqual(c['bind']({},proof,self.run,[self.job],'a'*40,3,True)['hostingCandidate'],proof)
        with self.assertRaises(RuntimeError):c['bind']({},self.proof,self.run,[self.job],'a'*40,3,True)

    def test_image_binding(self):
        cfg=dict(User='node',Cmd=['node','--import','tsx','src/main.ts'],Labels={
            'org.opencontainers.image.revision':'a'*40,'org.zoeskoul.node-base':'2'*64,
            'org.zoeskoul.storage.protocol':'1'},Env=['HOME=/home/node'])
        row=dict(Os='linux',Architecture='amd64',RepoDigests=[self.proof['ref']],Config=cfg)
        c['check_image'](row,self.proof)
        for obj,key,value in [(row,'Architecture','arm64'),(row,'RepoDigests',[]),(cfg,'User','root'),
                (cfg,'Env',['AWS_KEY=fixture']),(cfg['Labels'],'org.opencontainers.image.revision','f'*40)]:
            with patch.dict(obj,{key:value}), self.assertRaises(RuntimeError):
                c['check_image'](row,self.proof)


if __name__=="__main__":
    import unittest
    unittest.main()
