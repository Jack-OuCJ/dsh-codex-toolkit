import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeMedia } from '../responses.js'

const request = {
  auth: { token: 'token-secret', accountId: 'account-secret' }, model: 'gpt-6.3-astra', prompt: 'prompt-secret',
  content: [
    { type: 'input_audio', audio_url: 'data:audio/wav;base64,QQ==' },
    { type: 'input_text', text: '0–2s' },
    { type: 'input_image', image_url: 'data:image/png;base64,Qg==' },
  ],
}
const event = value => `data: ${JSON.stringify(value)}\r\n\r\n`
const complete = response => event({ type: 'response.completed', response })
const delta = event({ type: 'response.output_text.delta', delta: '答案' })
const done = event({ type: 'response.output_text.done', text: '答案' })
const usage = { input_tokens: 10, output_tokens: 3, total_tokens: 13 }

test('sends one mixed-media request and handles split UTF-8, CRLF and multiline SSE without duplicating text', async () => {
  const signal = new AbortController().signal
  let calls = 0, cancelled = false
  const answer = await analyzeMedia({ ...request, signal, send: async (url, init) => {
    calls++
    assert.equal(url, 'https://chatgpt.com/backend-api/codex/responses')
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'error')
    assert.equal(init.signal, signal)
    assert.equal(init.headers.Authorization, 'Bearer token-secret')
    assert.equal(init.headers['ChatGPT-Account-ID'], 'account-secret')
    assert.equal(init.headers.Accept, 'text/event-stream')
    const body = JSON.parse(init.body)
    assert.equal(body.model, request.model)
    assert.equal(body.stream, true)
    assert.equal(body.store, false)
    assert.deepEqual(body.input, [{ role: 'user', content: [{ type: 'input_text', text: request.prompt }, ...request.content] }])
    const stream = ': ping\n\nevent: response.output_text.delta\n' + delta + done +
      complete({ usage: { ...usage, details: 'secret' } }).replace(',"response"', ',\r\ndata: "response"')
    return new Response(new ReadableStream({
      start(controller) { for (const byte of Buffer.from(stream)) controller.enqueue(Uint8Array.of(byte)) },
      cancel() { cancelled = true },
    }))
  } })
  assert.equal(calls, 1)
  assert.equal(cancelled, true)
  assert.deepEqual(answer, { text: '答案', usage })
})

test('prefers final message text; supports delta-only text when completed', async () => {
  const output = [{ type: 'reasoning', content: [] }, { type: 'message', content: [{ type: 'output_text', text: 'final' }] }]
  const run = stream => analyzeMedia({ ...request, send: async () => new Response(stream) })
  assert.deepEqual(await run(delta + complete({ output, usage })), { text: 'final', usage })
  assert.deepEqual(await run(delta + complete({ usage: { input_tokens: 10, output_tokens: 3 } }).trim()), { text: '答案', usage })
})

test('never retries or exposes upstream, parser, transport or partial-result details', async () => {
  for (const make of [
    () => new Response('secret', { status: 429 }), () => { throw Error('secret') },
    () => new Response('data: secret\n\n'), () => new Response(done), () => new Response(complete({})),
    () => new Response(delta + 'data: [DONE]\n\n'),
    ...['response.failed', 'response.incomplete', 'error'].map(type => () => new Response(delta + event({ type, message: 'secret' }))),
  ]) {
    let calls = 0
    await assert.rejects(analyzeMedia({ ...request, send: async () => { calls++; return make() } }), error => {
      assert.doesNotMatch(error.stack, /secret|答案/u)
      assert.equal(error.cause, undefined)
      return true
    })
    assert.equal(calls, 1)
  }
})

test('rejects oversized serialized input before dispatch', async () => {
  let sent = false
  const prompt = '音'.repeat(22 * 1024 * 1024)
  await assert.rejects(analyzeMedia({ ...request, prompt, send: () => { sent = true } }), /too large/u)
  assert.equal(sent, false)
})

test('enforces declared and actual stream byte limits', async () => {
  for (const response of [new Response('x', { headers: { 'Content-Length': '99999999' } }), new Response(new Uint8Array(8 * 1024 * 1024 + 1))]) {
    await assert.rejects(analyzeMedia({ ...request, send: async () => response }), /too large/u)
  }
})

test('cancellation prevents dispatch and interrupts a blocked read without leaking the reason', async () => {
  const controller = new AbortController()
  let calls = 0, cancelled = false
  const run = () => analyzeMedia({ ...request, signal: controller.signal, send: async () => {
    calls++
    return new Response(new ReadableStream({ cancel() { cancelled = true } }))
  } })
  const pending = run()
  setImmediate(() => controller.abort(Error('secret')))
  const expected = { name: 'AbortError', message: 'Codex media request was cancelled.' }
  await assert.rejects(pending, expected)
  assert.equal(cancelled, true)
  await assert.rejects(run(), expected)
  assert.equal(calls, 1)
})
