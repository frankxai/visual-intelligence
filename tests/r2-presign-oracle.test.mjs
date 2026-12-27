// Independent oracle for createR2PresignedUrl: signatures computed by botocore (AWS's own SDK core) for
// fixed inputs must equal ours byte for byte. Vectors use fake credentials and a frozen clock.
// Regenerate with the script in docs/visual-memory/COMPATIBILITY_MATRIX.md (section "Oracle vectors").
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createR2PresignedUrl } from '../core/adapters/cloudflare-r2-adapter.mjs'

const v = JSON.parse(fs.readFileSync(new URL('./fixtures/botocore-sigv4-vectors.json', import.meta.url), 'utf8'))

for (const c of v.cases) {
  test(`SigV4 oracle (${v.oracle}): ${c.method} ${c.key.slice(0, 28)}`, () => {
    const ours = createR2PresignedUrl({
      method: c.method, bucket: c.bucket, key: c.key, accountId: v.accountId, accessKeyId: v.accessKeyId,
      secretAccessKey: v.secretAccessKey, expiresIn: c.expires, contentType: c.contentType, now: new Date(v.now),
    })
    const a = new URL(ours.url), b = new URL(c.url)
    assert.equal(a.pathname, b.pathname)
    for (const k of ['X-Amz-Algorithm', 'X-Amz-Credential', 'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-SignedHeaders', 'X-Amz-Signature']) {
      assert.equal(a.searchParams.get(k), b.searchParams.get(k), k)
    }
  })
}

test('presign hygiene: immutable prefixes cannot be deleted and unsafe keys are refused', () => {
  const base = { bucket: 'b', accountId: 'a', accessKeyId: 'AKIDFIXTUREONLY00000', secretAccessKey: 'fixture-secret-not-a-credential-0000' }
  assert.throws(() => createR2PresignedUrl({ ...base, method: 'DELETE', key: `masters/ab/${'ab'.repeat(32)}` }))
  assert.throws(() => createR2PresignedUrl({ ...base, method: 'GET', key: 'test/../masters/x' }))
  assert.throws(() => createR2PresignedUrl({ ...base, method: 'PUT', key: `masters/ab/${'ab'.repeat(32)}` }), /contentSha256/)
  assert.equal(createR2PresignedUrl({ ...base, method: 'GET', key: 'test/a.png', expiresIn: 999999 }).expiresIn, 3600)
})
