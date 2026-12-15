'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const FIXED = 1735689600;

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipkfix-'));
  fs.mkdirSync(path.join(dir, 'js'));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'appinfo.json'), JSON.stringify({ id: 'com.test.app', version: '1.2.3', title: 'Test', vendor: 'Me' }));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>x</title>');
  fs.writeFileSync(path.join(dir, 'js', 'app.js'), 'var a = 1;');
  fs.writeFileSync(path.join(dir, 'config.xml'), '<widget/>');
  fs.writeFileSync(path.join(dir, 'tests', 'x.test.js'), 'test');
  fs.writeFileSync(path.join(dir, 'README.md'), '# x');
  return dir;
}

test('pack_ipk is reproducible and uses the fixed positive timestamp', () => {
  const src = makeFixture();
  const out1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ipkout1-'));
  const out2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ipkout2-'));
  execFileSync('python3', ['-I', path.join(ROOT, 'tools', 'pack_ipk.py'), src, out1]);
  execFileSync('python3', ['-I', path.join(ROOT, 'tools', 'pack_ipk.py'), src, out2]);
  const f1 = path.join(out1, 'com.test.app_1.2.3_all.ipk');
  const f2 = path.join(out2, 'com.test.app_1.2.3_all.ipk');
  assert.ok(fs.existsSync(f1));
  assert.equal(sha(f1), sha(f2), 'two builds must have the same SHA-256');

  // ar header timestamps are the fixed value
  const raw = fs.readFileSync(f1).toString('latin1');
  assert.ok(raw.startsWith('!<arch>\n'));
  const hdr = raw.slice(8, 68);
  assert.equal(hdr.slice(16, 28).trim(), String(FIXED));
  assert.equal(hdr.slice(28, 34), '0     ');
  // member names and order
  assert.ok(raw.includes('debian-binary/'));
  assert.ok(raw.includes('control.tar.gz/'));
  assert.ok(raw.includes('data.tar.gz/'));
});

test('packed ipk lists the app files, excludes raw sources and tests, tar mtimes fixed', () => {
  const src = makeFixture();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ipkout-'));
  execFileSync('python3', ['-I', path.join(ROOT, 'tools', 'pack_ipk.py'), src, out]);
  const f = path.join(out, 'com.test.app_1.2.3_all.ipk');
  const script = `
import sys, tarfile, io, re
raw = open(sys.argv[1], 'rb').read()
names = []
mtimes = set()
pos = 8
while pos < len(raw):
    name = raw[pos:pos+16].decode().strip()
    size = int(raw[pos+48:pos+58].decode().strip())
    body = raw[pos+60:pos+60+size]
    if name.startswith('data.tar.gz') or name.startswith('control.tar.gz'):
        t = tarfile.open(fileobj=io.BytesIO(body), mode='r:gz')
        for m in t.getmembers():
            names.append(m.name)
            mtimes.add(m.mtime)
    pos += 60 + size + (size % 2)
print('\\n'.join(names))
print('MTIMES', sorted(mtimes))
`;
  const outp = execFileSync('python3', ['-c', script, f]).toString();
  assert.ok(outp.includes('usr/palm/applications/com.test.app/index.html'));
  assert.ok(outp.includes('usr/palm/applications/com.test.app/js/app.js'));
  assert.ok(outp.includes('usr/palm/applications/com.test.app/appinfo.json'));
  assert.ok(outp.includes('usr/palm/packages/com.test.app/packageinfo.json'));
  assert.ok(!outp.includes('config.xml'), 'Samsung config must be excluded');
  assert.ok(!outp.includes('tests/x.test.js'), 'tests must be excluded');
  assert.ok(!outp.includes('README.md'), 'docs must be excluded');
  assert.ok(outp.includes('MTIMES [' + FIXED + ']'), 'all tar entries must carry the fixed mtime: ' + outp);
  assert.ok(!outp.includes('MTIMES [0'), 'mtime 0 is rejected by webOS pkgverifier');
});
