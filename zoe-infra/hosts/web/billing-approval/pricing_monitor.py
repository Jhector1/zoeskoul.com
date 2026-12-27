#!/usr/bin/env python3
"""Optional read-only pricing alerts. Never writes approvals or authorizes spending."""
import http.client
import json
import os
import re
import signal
import stat
import sys
from decimal import Decimal
from html.parser import HTMLParser
from urllib.parse import urlsplit

REGISTRY = '/opt/zoeskoul/secrets/zoebuild-billing-approval/current.json'
HOSTS = {'openai': {'developers.openai.com', 'platform.openai.com', 'api.openai.com'},
         'deepseek': {'api-docs.deepseek.com', 'api.deepseek.com'}}
LABELS = {
    'input': r'(?<!cached )input(?: tokens?)?(?: \(cache miss\))?',
    'cached_input': r'cached input|input \(cache hit\)',
    'cache_write': r'cache write(?: \(30m\))?',
    'output': r'output(?: tokens?)?',
    'maximumModelOutputTokens': r'max(?:imum)? output(?: tokens?)?',
    'longContextStartsAboveInputTokens': r'long context (?:starts above|threshold)',
    'providerEnforcedInputLimit': r'max(?:imum)? (?:billed )?input tokens',
}


class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.hidden = False
        self.text = []

    def handle_starttag(self, name, attrs):
        if name in ('style', 'script'):
            self.hidden = True

    def handle_endtag(self, name):
        if name in ('style', 'script'):
            self.hidden = False

    def handle_data(self, data):
        if not self.hidden:
            self.text.append(data)


def read_source(provider, url):
    parsed = urlsplit(url)
    if (parsed.scheme != 'https' or parsed.netloc not in HOSTS[provider] or
            parsed.query or parsed.fragment or not re.fullmatch(r'/[A-Za-z0-9_./-]{1,400}', parsed.path)):
        raise ValueError('source')
    connection = http.client.HTTPSConnection(parsed.netloc, timeout=6)
    try:
        connection.request('GET', parsed.path, headers={'Accept-Encoding': 'identity'})
        response = connection.getresponse()
        raw = response.read(1048577)
        if response.status != 200 or len(raw) > 1048576:
            raise ValueError('unavailable')
        return raw.decode('utf8')
    finally:
        connection.close()


def compare(entry, source):
    profile, = entry['profiles']
    price, = profile['pricingCatalog']
    review, = entry['priceReviews']
    rates = {row['category']: row['usdPerMillionTokens'] for row in price['rates']}
    expected = {**rates, 'maximumModelOutputTokens': review['maximumModelOutputTokens'],
                'longContextStartsAboveInputTokens': review['longContextStartsAboveInputTokens']}
    if price['provider'] == 'deepseek':
        expected['providerEnforcedInputLimit'] = profile['evidence']['providerEnforcedInputLimit']
    changes, missing = [], []
    if source.lstrip().startswith('{'):
        values = json.loads(source, parse_float=Decimal)
        values = values.get('terms', values)
        metadata = dict(provider=price['provider'], model=price['model'], currency=price['currency'],
                        billingUnit='million_tokens', region=review['region'], processingTier=review['processingTier'],
                        endpoint=entry['operationalReviews'][0]['processingEndpoint'],
                        additionalBillableFeatures=[], reasoning='included_in_output',
                        effectiveUntil=price.get('effectiveUntil'))
        # Also accept the field names from the earlier structured source format.
        for old, current in [('maximumOutputTokens', 'maximumModelOutputTokens'),
                             ('maximumBilledInputTokens', 'providerEnforcedInputLimit')]:
            if old in values and current in expected:
                if current in values and values[old] != values[current]:
                    changes.append(old)
                values[current] = values[old]
        if price['provider'] == 'openai':
            metadata.update(cacheWriteDuration='30m', inputAccounting='responses/input_tokens',
                            outputLimit='max_output_tokens')
        else:
            metadata.update(cacheWriteDuration='none', outputLimit='max_tokens',
                            inputAccounting='prompt_cache_hit_tokens+prompt_cache_miss_tokens')
        for key, value in metadata.items():
            if key not in values:
                missing.append(key)
            elif values[key] != value:
                changes.append(key)
        if 'rates' in values:
            if set(values['rates']) != set(rates):
                changes.append('categories')
            for key in rates.keys() & values['rates'].keys():
                if key in values and Decimal(str(values[key])) != Decimal(str(values['rates'][key])):
                    changes.append('conflicting_rates')
                values[key] = values['rates'][key]
    else:
        page = VisibleText()
        page.feed(source)
        text = ' '.join(' '.join(page.text).split()).lower()
        if not re.search(r'(?<![\w.-])'+re.escape(price['model'].lower())+r'(?![\w.-])', text):
            raise ValueError('model')
        values = {}
        # Ignore markup and whitespace. Never resolve conflicting numbers by position.
        unit = re.search(r'\b(?:1 ?m|million|1,000,000) tokens?\b', text)
        for key in expected:
            if key in rates and not unit:
                continue
            prefix = r'(?:usd\s*|\$\s*)' if key in rates else ''
            pattern = r'(?<![\w])(?:'+LABELS[key]+r')\s*[:|]?\s*'+prefix+r'([0-9][0-9,]*(?:\.[0-9]+)?)(?![\w.])'
            numbers = {Decimal(n.replace(',', '')) for n in re.findall(pattern, text)}
            if len(numbers) == 1:
                values[key] = numbers.pop()
    for key, value in expected.items():
        if key not in values:
            missing.append(key)
        elif Decimal(str(values[key])) != Decimal(str(value)):
            changes.append(key)
    return sorted(changes), sorted(missing)


def monitor(registry, fetch=read_source):
    entries = [registry] if registry['schemaVersion'] == 1 else registry['models'].values()
    failed = False
    for entry in entries:
        name = 'unknown'
        try:
            price = entry['profiles'][0]['pricingCatalog'][0]
            provider = price['provider']
            if provider not in HOSTS or not re.fullmatch(r'[a-zA-Z0-9._-]{1,120}', price['model']):
                raise ValueError('identity')
            name = provider+'/'+price['model']
            signal.alarm(12)
            changes, missing = compare(entry, fetch(provider, entry['priceReviews'][0]['sourceUrl']))
            if changes or missing:
                failed = True
                print(name, 'review_changes='+','.join(changes), 'unconfirmed='+','.join(missing), file=sys.stderr)
        except Exception:
            failed = True
            print(name, 'source_or_parser_failure', file=sys.stderr)
        finally:
            signal.alarm(0)
    return 1 if failed else 0


def timeout(*_):
    raise TimeoutError()


if __name__ == '__main__':
    signal.signal(signal.SIGALRM, timeout)
    try:
        with os.fdopen(os.open(REGISTRY, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_uid or st.st_mode & 0o022 or not 0 < st.st_size <= 65536:
                raise ValueError('registry')
            raise SystemExit(monitor(json.loads(f.read(65537))))
    except Exception:
        print('zoebuild pricing monitor failed', file=sys.stderr)
        raise SystemExit(2)
