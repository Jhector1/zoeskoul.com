#!/usr/bin/env python3
"""Bounded, read-only OOXML/PDF text extraction. Input is stdin, output stdout.
Never expand an archive to disk, execute formulas/macros, or resolve external links.
This process is resource-limited, not a security sandbox.
"""
import io
import json
import os
import posixpath
import re
import resource
import sys
import zipfile
import xml.etree.ElementTree as ET

MAX_INPUT = 20 * 1024 * 1024
MAX_XML = 2 * 1024 * 1024
MAX_XML_TOTAL = 8 * 1024 * 1024
MAX_ENTRIES = 2048
MAX_PARTS = 80
MAX_PDF_PAGES = 40
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
S = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
P = '{http://schemas.openxmlformats.org/presentationml/2006/main}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
PKG = '{http://schemas.openxmlformats.org/package/2006/relationships}'


def limit_resources():
    for name, limit in [('RLIMIT_CPU', 6), ('RLIMIT_CORE', 0), ('RLIMIT_FSIZE', 0), ('RLIMIT_NOFILE', 64)]:
        key = getattr(resource, name)
        _, hard = resource.getrlimit(key)
        value = limit if hard == resource.RLIM_INFINITY else min(limit, hard)
        resource.setrlimit(key, (value, value))
    if sys.platform.startswith('linux'):
        _, hard = resource.getrlimit(resource.RLIMIT_AS)
        cap = 512 * 1024 * 1024
        cap = cap if hard == resource.RLIM_INFINITY else min(cap, hard)
        resource.setrlimit(resource.RLIMIT_AS, (cap, cap))


class Collector:
    def __init__(self, budget):
        self.budget = budget
        self.data = bytearray()
        self.truncated = False

    def add(self, text):
        if not text or self.truncated:
            return
        part = (text + '\n').encode('utf-8')
        left = self.budget - len(self.data)
        if len(part) > left:
            self.truncated = True
            part = part[:left].decode('utf-8', errors='ignore').encode('utf-8')
        self.data.extend(part)

    def result(self):
        return {'text': self.data.decode('utf-8').strip(), 'truncated': self.truncated}


class Package:
    def __init__(self, data):
        self.zip = zipfile.ZipFile(io.BytesIO(data))
        entries = self.zip.infolist()
        if len(entries) > MAX_ENTRIES:
            raise ValueError('entry limit')
        self.parts = {}
        self.total = 0
        self.reads = 0
        for item in entries:
            name = item.filename
            if (not name or '\\' in name or name.startswith('/') or '\x00' in name
                    or any(p in ('..', '.') for p in name.split('/')) or name in self.parts):
                raise ValueError('invalid archive path')
            if item.flag_bits & 1:
                raise ValueError('encrypted archive')
            self.parts[name] = item
        if '[Content_Types].xml' not in self.parts:
            raise ValueError('not OOXML')

    def xml(self, name, root):
        item = self.parts[name]
        self.total += item.file_size
        self.reads += 1
        if (item.file_size > MAX_XML or self.total > MAX_XML_TOTAL or self.reads > MAX_PARTS
                or item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
            raise ValueError('XML budget')
        with self.zip.open(item) as stream:
            data = stream.read(MAX_XML + 1)
        if len(data) != item.file_size or len(data) > MAX_XML:
            raise ValueError('XML size')
        text = data.decode('utf-8-sig', errors='strict')
        if '\x00' in text or re.search(r'<!\s*(?:DOCTYPE|ENTITY)', text, re.IGNORECASE):
            raise ValueError('XML entities forbidden')
        elem = ET.fromstring(text)
        if elem.tag != root:
            raise ValueError('wrong OOXML part')
        return elem

    def related(self, main, prefix, pattern, type_suffix):
        dirname, base = posixpath.split(main)
        rels = self.xml(dirname + '/_rels/' + base + '.rels', PKG + 'Relationships')
        result = {}
        for rel in rels.findall(PKG + 'Relationship'):
            if not rel.get('Type', '').endswith('/' + type_suffix) or rel.get('TargetMode', 'Internal') != 'Internal':
                continue
            rid, target = rel.get('Id'), rel.get('Target', '')
            if not rid or rid in result or not target or '\\' in target or ':' in target or '%' in target:
                raise ValueError('invalid relation')
            path = posixpath.normpath(target.lstrip('/') if target.startswith('/') else posixpath.join(dirname, target))
            if not path.startswith(prefix) or not re.fullmatch(pattern, path) or path not in self.parts:
                raise ValueError('invalid internal part')
            result[rid] = path
        return result


def paragraphs(node, ns, out):
    for para in node.iter(ns + 'p'):
        if out.truncated:
            break
        out.add(''.join(t.text or '' for t in para.iter(ns + 't')))


def extract_office(kind, data, budget):
    pkg = Package(data)
    out = Collector(budget)
    if kind == 'docx':
        root = pkg.xml('word/document.xml', W + 'document')
        body = root.find(W + 'body')
        if body is None:
            raise ValueError('missing document body')
        paragraphs(body, W, out)
    elif kind == 'pptx':
        main = 'ppt/presentation.xml'
        root = pkg.xml(main, P + 'presentation')
        rels = pkg.related(main, 'ppt/slides/', r'ppt/slides/slide[0-9]+\.xml', 'slide')
        slides = root.findall(P + 'sldIdLst/' + P + 'sldId')
        for index, slide in enumerate(slides[:40], 1):
            if out.truncated:
                break
            part = rels[slide.attrib[R + 'id']]
            out.add('Slide ' + str(index))
            paragraphs(pkg.xml(part, P + 'sld'), A, out)
        out.truncated |= len(slides) > 40
    elif kind == 'xlsx':
        main = 'xl/workbook.xml'
        root = pkg.xml(main, S + 'workbook')
        rels = pkg.related(main, 'xl/worksheets/', r'xl/worksheets/sheet[0-9]+\.xml', 'worksheet')
        shared = []
        if 'xl/sharedStrings.xml' in pkg.parts:
            for si in pkg.xml('xl/sharedStrings.xml', S + 'sst').findall(S + 'si'):
                shared.append(''.join(t.text or '' for t in si.iter(S + 't')))
        sheets = root.findall(S + 'sheets/' + S + 'sheet')
        for sheet in sheets[:20]:
            if out.truncated:
                break
            part = rels[sheet.attrib[R + 'id']]
            out.add('Worksheet: ' + json.dumps(sheet.get('name', ''), ensure_ascii=False))
            worksheet = pkg.xml(part, S + 'worksheet')
            for row in worksheet.findall(S + 'sheetData/' + S + 'row'):
                if out.truncated:
                    break
                for cell in row.findall(S + 'c'):
                    if out.truncated:
                        break
                    addr = cell.get('r', '')
                    if not re.fullmatch(r'[A-Z]{1,3}[1-9][0-9]{0,6}', addr):
                        raise ValueError('invalid cell address')
                    kind = cell.get('t', '')
                    value = cell.findtext(S + 'v')
                    if kind == 's' and value is not None:
                        if not re.fullmatch(r'[0-9]{1,8}', value):
                            raise ValueError('invalid shared string')
                        value = shared[int(value)]
                    elif kind == 'inlineStr':
                        value = ''.join(t.text or '' for t in cell.iter(S + 't'))
                    if cell.find(S + 'f') is not None and value in (None, ''):
                        value = '[formula without cached value]'
                    if value is not None:
                        out.add(addr + ': ' + json.dumps(value, ensure_ascii=False))
        out.truncated |= len(sheets) > 20
    else:
        raise ValueError('unsupported format')
    return out.result()


def main():
    limit_resources()
    kind, budget_arg = sys.argv[1:]
    budget = int(budget_arg)
    if kind == 'pdf-page':
        if not 1 <= budget <= MAX_PDF_PAGES:
            raise ValueError('invalid page')
        binary = next(path for path in ('/usr/bin/pdftoppm', '/opt/homebrew/bin/pdftoppm', '/usr/local/bin/pdftoppm') if os.path.isfile(path) and os.access(path, os.X_OK))
        os.execv(binary, ['pdftoppm', '-f', str(budget), '-l', str(budget), '-singlefile', '-scale-to', '1400', '-png', '-'])
    if not 0 < budget <= 48 * 1024:
        raise ValueError('invalid budget')
    if kind == 'pdf':
        # Replace the resource-limited process, not a detached grandchild.
        # The caller bounds stdin, stdout and wall-clock time; no shell or temp file.
        binary = next(path for path in ('/usr/bin/pdftotext', '/opt/homebrew/bin/pdftotext', '/usr/local/bin/pdftotext') if os.path.isfile(path) and os.access(path, os.X_OK))
        os.execv(binary, ['pdftotext', '-q', '-f', '1', '-l', str(MAX_PDF_PAGES), '-enc', 'UTF-8', '-nopgbrk', '-', '-'])
    data = sys.stdin.buffer.read(MAX_INPUT + 1)
    if not 0 < len(data) <= MAX_INPUT:
        raise ValueError('input size')
    result = extract_office(kind, data, budget)
    sys.stdout.write(json.dumps(result, ensure_ascii=True, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Never echo parser errors or customer content.
        sys.exit(2)
