import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('selection', Path(__file__).with_name('select-production-images.py'))
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)

class Selection(unittest.TestCase):
    def setUp(self):
        self.graph = {'apps/web': ('web', {'server'}), 'apps/payment': ('payment', {'ledger'}),
                      'apps/accounts': ('accounts', {'server'}), 'apps/runner': ('runner', {'runner-lib'}),
                      'apps/admin': ('admin', {'server'}), 'packages/server': ('server', {'shared'}),
                      'packages/shared': ('shared', set()), 'packages/ledger': ('ledger', set()),
                      'packages/runner-lib': ('runner-lib', set())}
    def choose(self, *paths):
        return s.select(paths, self.graph, self.graph)
    def test_transitive(self):
        self.assertEqual(self.choose('packages/shared/src/index.ts'), {'web','accounts'})
    def test_extracted_payment_dependency(self):
        self.assertEqual(self.choose('packages/ledger/src/index.ts'), {'web'})
    def test_deleted_dependency(self):
        self.assertEqual(s.select(['packages/ledger/src/index.ts'], self.graph, {**self.graph,'apps/payment':('payment',set())}), {'web'})
    def test_manual_candidates(self):
        graph = {**self.graph, 'apps/zoemail':('mail',{'server','mail-ui'}),
                 'apps/zoebuild':('builder',{'server','mail-ui'}),'packages/zoemail-ui':('mail-ui',set())}
        for path in ['packages/shared/src/index.ts','packages/zoemail-ui/src/Studio.tsx','pnpm-lock.yaml']:
            self.assertEqual(s.manual_candidates([path], graph, graph), {'zoemail','zoebuild'})
        self.assertEqual(s.manual_candidates(['apps/zoemail/src/worker.ts'],graph,graph),{'zoemail'})
        self.assertNotIn('zoemail',s.select(['apps/zoemail/src/worker.ts'],graph,graph))
    def test_storage_closure_and_removal(self):
        graph = {**self.graph,'apps/zoestorage':('storage',{'protocol'}),
                 'packages/protocol':('protocol',{'core'}),'packages/core':('core',set())}
        for name in ['apps/zoestorage/Dockerfile','packages/core/src/io.ts','packages/protocol/package.json']:
            self.assertEqual(s.select([name],graph,{**graph,'apps/zoestorage':('storage',set())}),{'zoestorage'})
        self.assertEqual(s.IMAGES['zoestorage'],('zoeskoul-zoestorage','apps/zoestorage/Dockerfile'))
    def test_hosting_shared_implementation(self):
        graph={**self.graph,'apps/zoehosting':('hosting',{'client'}),'apps/zoebuild':('builder',set()),
               'packages/hosting-client':('client',set())}
        for path in ('apps/zoebuild/src/lib/source.ts','apps/zoehosting/src/main.ts','packages/hosting-client/src/client.ts'):
            self.assertIn('zoehosting',s.select([path],graph,graph))
            self.assertIn('zoebuild',s.manual_candidates([path],graph,graph))
    def test_runtime(self):
        self.assertEqual(self.choose('apps/runner/runtime/Dockerfile'), {'runtime'})
        self.assertEqual(self.choose('apps/runner/pty-runner.py'), {'runtime','runner'})
    def test_browser_app(self):
        self.assertEqual(self.choose('apps/admin/src/app.tsx'), set())
    def test_unknown(self):
        self.assertEqual(self.choose('root-build-input.json'), s.APP_IMAGES)
    def test_global(self):
        self.assertEqual(self.choose('.dockerignore'), set(s.IMAGES))
        self.assertEqual(self.choose('pnpm-lock.yaml'), s.APP_IMAGES)
    def test_workflow(self):
        self.assertEqual(self.choose('.github/workflows/build-images.yml'), set())

if __name__ == '__main__': unittest.main()
