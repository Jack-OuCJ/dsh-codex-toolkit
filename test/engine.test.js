import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dshOAuthStore, generateCodexPng, IMAGE_URL, oauthRequestAuth, PROVIDER } from '../engine.js'

const key = 'llm-pi-ai/openai-codex'
const accountId = 'test-account'
const token = `test.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })).toString('base64url')}.test`
const validGrant = { type: 'oauth', access: token, refresh: 'sample-refresh', expires: 1234, extra: 'preserved' }
const auth = { token, accountId }
const chosen = { prompt: 'a blue square', quality: 'low', size: '1024x1024' }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=', 'base64')

function stubStore(record) {
  return {
    calls: [],
    async readRecord(requested) {
      this.calls.push(['read', requested])
      return record
    },
    async modifyRecord(requested, mutate) {
      this.calls.push(['modify', requested])
      record = (await mutate(record)) ?? record
      return record
    },
  }
}

test('uses only the DSH Codex record and persists refresh through the same record mutation', async () => {
  const store = stubStore({ kind: 'grant', payload: validGrant })
  const bridge = dshOAuthStore(store, key)
  assert.equal(await bridge.read('unrelated-provider'), undefined)
  assert.deepEqual(await bridge.read(PROVIDER), validGrant)
  const refreshed = { ...validGrant, expires: 5678, refresh: 'rotated', unused: undefined }
  assert.deepEqual(await bridge.modify(PROVIDER, async () => refreshed), {
    ...validGrant, expires: 5678, refresh: 'rotated',
  })
  assert.deepEqual(store.calls, [['read', key], ['modify', key]])
  assert.equal((await bridge.read(PROVIDER)).refresh, 'rotated')
})

test('refuses mismatched grants and cannot restore a signed-out credential', async () => {
  for (const record of [undefined, { kind: 'api-key', key: 'not-oauth' }, { kind: 'grant', payload: { type: 'oauth' } }]) {
    const bridge = dshOAuthStore(stubStore(record), key)
    assert.equal(await bridge.read(PROVIDER), undefined)
    assert.equal(await bridge.modify(PROVIDER, () => assert.fail('foreign grant mutated')), undefined)
  }
  assert.deepEqual(oauthRequestAuth({ source: 'OAuth', auth: { apiKey: token } }), auth)
  assert.equal(oauthRequestAuth({ source: 'API key', auth: { apiKey: token } }), undefined)
  assert.equal(oauthRequestAuth({ source: 'OAuth', auth: { apiKey: 'invalid.token.value' } }), undefined)
})

test('generates one PNG through the fixed origin without following redirects', async () => {
  const calls = []
  const result = await generateCodexPng(chosen, auth, {
    signal: new AbortController().signal, maxImageBytes: 1024,
    send: async (url, request) => {
      calls.push([url, request])
      return Response.json({ data: [{ b64_json: png.toString('base64') }] })
    },
  })
  assert.deepEqual(result, { ok: true, png })
  assert.equal(calls.length, 1)
  const [[url, request]] = calls
  assert.equal(url, IMAGE_URL)
  assert.equal(request.method, 'POST')
  assert.equal(request.redirect, 'error')
  assert.equal(request.headers.Authorization, `Bearer ${token}`)
  assert.equal(request.headers['ChatGPT-Account-ID'], accountId)
  assert.deepEqual(JSON.parse(request.body), { model: 'gpt-image-2', background: 'auto', ...chosen })
})

test('the subscription edit request preserves options and never retries as text on rejection', async () => {
  const signal = new AbortController().signal
  const images = [{ image_url: `data:image/png;base64,${png.toString('base64')}` }]
  const calls = []
  const result = await generateCodexPng({ ...chosen, images }, auth, {
    signal, maxImageBytes: 1024, send: async (url, request) => {
      calls.push({ url, request })
      return new Response(token, { status: 415 })
    },
  })
  assert.equal(result.code, 'CODEX_IMAGE_EDIT_REJECTED')
  assert.ok(!result.message.includes(token))
  assert.equal(calls.length, 1)
  const [{ url, request }] = calls
  assert.equal(url, 'https://chatgpt.com/backend-api/codex/images/edits')
  assert.equal(request.method, 'POST')
  assert.equal(request.signal, signal)
  assert.deepEqual(JSON.parse(request.body), { model: 'gpt-image-2', background: 'auto', ...chosen, images })
})

test('rejects malformed, oversized, rate-limited and ambiguous results without retry or leaked data', async () => {
  const signal = new AbortController().signal
  for (const [makeResponse, code] of [
    [() => Response.json({ data: [{ b64_json: 'not an image' }] }), 'CODEX_IMAGE_INVALID_RESULT'],
    [() => new Response('x'.repeat(40_000)), 'CODEX_IMAGE_RESPONSE_TOO_LARGE'],
    [() => new Response('not printed', { headers: { 'content-length': '40000' } }), 'CODEX_IMAGE_RESPONSE_TOO_LARGE'],
    [() => new Response(token, { status: 429 }), 'CODEX_IMAGE_LIMIT'],
    [() => new Response(token, { status: 401 }), 'CODEX_IMAGE_AUTH_FAILED'],
    [() => new Response(token, { status: 403 }), 'CODEX_IMAGE_ACCESS_DENIED'],
    [() => new Response(token, { status: 502 }), 'CODEX_IMAGE_OUTCOME_UNKNOWN'],
    [() => { throw new Error(token) }, 'CODEX_IMAGE_OUTCOME_UNKNOWN'],
  ]) {
    let requests = 0
    const response = await generateCodexPng(chosen, auth, { signal, maxImageBytes: 1024, send: async () => {
      requests++
      return makeResponse()
    } })
    assert.equal(requests, 1)
    assert.equal(response.ok, false)
    assert.equal(response.code, code)
    assert.ok(!response.message.includes(token))
  }
})

test('cancellation before dispatch prevents generation', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(generateCodexPng(chosen, auth, {
    signal: controller.signal, maxImageBytes: 1024, send: () => assert.fail('request dispatched'),
  }), { name: 'AbortError' })
})
