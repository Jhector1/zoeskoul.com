import contextlib
import copy
import io
import json
import unittest
from pricing_monitor import compare, monitor, read_source

RATES = dict(input='0.10', cached_input='0.01', cache_write='0.125', output='0.50')
TERMS = dict(model='unit', provider='openai', maximumModelOutputTokens=16000,
             longContextStartsAboveInputTokens=270000, currency='USD', region='global',
             processingTier='default', billingUnit='million_tokens', reasoning='included_in_output',
             additionalBillableFeatures=[], endpoint='https://api.openai.com/v1', effectiveUntil=None,
             cacheWriteDuration='30m', inputAccounting='responses/input_tokens',
             outputLimit='max_output_tokens', rates=RATES)
ENTRY = dict(profiles=[dict(pricingCatalog=[dict(model='unit', provider='openai', currency='USD',
             rates=[dict(category=k, usdPerMillionTokens=v) for k,v in RATES.items()])])],
             operationalReviews=[dict(processingEndpoint=TERMS['endpoint'])],
             priceReviews=[dict(**TERMS, sourceUrl='https://developers.openai.com/unit')])
PAGE = 'Unit per million tokens. Input $0.10 Cached input $0.01 Cache write $0.125 Output $0.50 Maximum output tokens 16,000 Long context threshold 270000'


class MonitorTest(unittest.TestCase):
    def test_ignores_formatting_and_compares_numeric_values(self):
        for page in (PAGE, PAGE.replace('Input $0.10', '<b>Input</b>\n  $0.1'), json.dumps(TERMS, indent=4)):
            self.assertEqual(compare(ENTRY, page), ([], []))
        self.assertEqual(compare(ENTRY, PAGE.replace('$0.50', '$0.60').replace('16,000', '15,000')),
                         (['maximumModelOutputTokens', 'output'], []))

    def test_detects_semantic_changes_and_ambiguity(self):
        for field in ('region', 'processingTier', 'model', 'reasoning', 'additionalBillableFeatures',
                      'cacheWriteDuration', 'inputAccounting', 'outputLimit'):
            self.assertEqual(compare(ENTRY, json.dumps({**TERMS, field:'changed'}))[0], [field])
        self.assertIn('output',compare(ENTRY,PAGE+' Output $1.50')[1])

    def test_deepseek_structured_input_limit(self):
        entry = copy.deepcopy(ENTRY)
        profile = entry['profiles'][0]
        profile['evidence'] = dict(providerEnforcedInputLimit=8000)
        price = profile['pricingCatalog'][0]
        price['provider'] = 'deepseek'
        rates = dict(RATES, cache_write='0')
        price['rates'] = [dict(category=k, usdPerMillionTokens=v) for k, v in rates.items()]
        endpoint = 'https://api.deepseek.com'
        entry['operationalReviews'][0]['processingEndpoint'] = endpoint
        terms = dict(TERMS, provider='deepseek', endpoint=endpoint, cacheWriteDuration='none',
                     inputAccounting='prompt_cache_hit_tokens+prompt_cache_miss_tokens',
                     maximumBilledInputTokens=8000, outputLimit='max_tokens', rates=rates)
        terms['maximumOutputTokens'] = terms.pop('maximumModelOutputTokens')
        self.assertEqual(compare(entry, json.dumps(terms)), ([], []))
        terms['maximumBilledInputTokens'] = 7000
        self.assertEqual(compare(entry, json.dumps(terms)), (['providerEnforcedInputLimit'], []))

    def test_outage_is_read_only_and_other_sources_still_checked(self):
        registry = dict(schemaVersion=2, models={'a':ENTRY,'b':ENTRY})
        original = copy.deepcopy(registry)
        calls = []
        def fetch(*_):
            calls.append(1)
            if len(calls)==1:
                raise TimeoutError('sensitive')
            return PAGE
        with contextlib.redirect_stderr(io.StringIO()) as logs:
            self.assertEqual(monitor(registry,fetch),1)
        self.assertEqual(len(calls),2)
        self.assertNotIn('sensitive',logs.getvalue())
        self.assertEqual(original,registry)
        with self.assertRaises(ValueError):
            read_source('openai','https://example.invalid/review')
