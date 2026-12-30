import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { downloadImage } from '../image-download.js'

const signal = new AbortController().signal
const source = 'http://8.8.8.8/reference.png?size=1#ignored'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=', 'base64')

function respond(t, client, response) {
  return t.mock.method(client, 'get', (options, callback) => {
    queueMicrotask(() => callback(response))
    return Object.assign(new EventEmitter(), { destroy() { response.destroy() } })
  })
}

test('read the original bytes of a public HTTP image without credentials', async t => {
  const response = Object.assign(Readable.from([png]), { statusCode: 200, headers: {} })
  const get = respond(t, http, response)
  assert.deepEqual(await downloadImage(source, png.length, signal), png)
  const [request] = get.mock.calls[0].arguments
  assert.equal(request.path, '/reference.png?size=1')
  assert.deepEqual(request.headers, { Host: '8.8.8.8' })
  assert.equal(request.auth, undefined)
  assert.equal(request.agent, false)
})

function blockNetwork(t) {
  const unexpected = () => { throw new Error('unexpected connection') }
  return [http, https].map(client => t.mock.method(client, 'get', unexpected))
}

test('reject credentials, unsafe schemes and non-public literals before DNS or HTTP', async t => {
  const gets = blockNetwork(t)
  const lookup = t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }])
  for (const url of [
    'file:///secret', 'ftp://8.8.8.8/', 'http://u:secret@8.8.8.8/', 'https://@8.8.8.8/',
    'http://localhost.', 'http://printer.local', 'http://metadata.google.internal', 'http://intranet',
    ...[
      '0', '127.1', '2130706433', '0x7f000001', '0177.0.0.1', '10.0.1.1', '100.64.0.1', '168.63.129.16',
      '169.254.169.254', '172.31.0.1', '192.0.0.1', '192.0.2.2', '192.88.99.1', '192.168.0.1',
      '198.18.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255',
      '[::]', '[::1]', '[::ffff:127.0.0.1]', '[::10.0.0.1]', '[64:ff9b::7f00:1]', '[100::1]',
      '[2001::1]', '[2001:2::1]', '[2001:db8::1]', '[2002:7f00:1::]', '[3fff::1]', '[fc00::1]', '[fe80::1]', '[ff02::1]',
    ].map(host => `http://${host}/secret`),
  ]) await assert.rejects(downloadImage(url, 1024, signal), error => !error.message.includes('secret'))
  for (const call of [lookup, ...gets]) assert.equal(call.mock.callCount(), 0)
})

test('pin HTTPS to a verified address while preserving the TLS name and Host, never accept mixed DNS', async t => {
  const good = { address: '2606:4700:4700::1111', family: 6 }
  const local = { address: '127.0.0.1', family: 4 }
  let answers = [good, local]
  const lookup = t.mock.method(dns, 'lookup', async () => answers)
  const get = respond(t, https, Object.assign(Readable.from([png]), { statusCode: 200, headers: {} }))
  const url = 'https://images.example.org:8443/photo'
  await assert.rejects(downloadImage(url, png.length, signal))
  assert.equal(get.mock.callCount(), 0)
  answers = [good]
  assert.deepEqual(await downloadImage(url, png.length, signal), png)
  assert.equal(lookup.mock.callCount(), 2)
  assert.equal(lookup.mock.calls[1].arguments[1].all, true)
  const [request] = get.mock.calls[0].arguments
  assert.equal(request.hostname, good.address)
  assert.equal(request.port, '8443')
  assert.equal(request.servername, 'images.example.org')
  assert.equal(request.rejectUnauthorized, true)
  assert.deepEqual(request.headers, { Host: 'images.example.org:8443' })
  assert.equal(request.agent, false)
})

test('stop at redirects, bad status or declared oversize without consuming the response or retrying', async t => {
  for (const [statusCode, headers] of [
    [302, { location: 'http://127.0.0.1/secret' }], [403, {}], [206, {}], [200, { 'content-length': '1025' }],
  ]) {
    const body = Object.assign(Readable.from([Buffer.from('secret')]), { statusCode, headers })
    const get = respond(t, http, body)
    await assert.rejects(downloadImage(source, 1024, signal), error => !error.message.includes('secret'))
    assert.equal(body.readableDidRead, false)
    assert.equal(body.destroyed, true)
    assert.equal(get.mock.callCount(), 1)
    get.mock.restore()
  }
})

test('enforce the byte limit on the stream and reject empty or truncated bodies', async t => {
  for (const [chunks, headers] of [
    [[png.subarray(0, 1), png], {}], [[], {}], [[png.subarray(1)], { 'content-length': String(png.length) }],
  ]) {
    const body = Object.assign(Readable.from(chunks), { statusCode: 200, headers })
    const get = respond(t, http, body)
    await assert.rejects(downloadImage(source, png.length, signal))
    assert.equal(body.destroyed, true)
    get.mock.restore()
  }
})

test('never expose a URL, query, transport error, or response on failure', async t => {
  const url = 'https://private.example.org/secret?token=hidden'
  const redacted = error => !/private|secret|token|hidden|transport|response data/u.test(error.message) && !error.cause && !error.input
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }])
  const get = t.mock.method(https, 'get', () => {
    const request = new EventEmitter()
    queueMicrotask(() => request.emit('error', new Error(`transport ${url}`)))
    return request
  })
  await assert.rejects(downloadImage(url, 1024, signal), redacted)
  assert.equal(get.mock.callCount(), 1)
  await assert.rejects(downloadImage('https://[secret', 1024, signal), redacted)
  const broken = Readable.from((async function* () { yield png; throw new Error('response data') })())
  respond(t, http, Object.assign(broken, { statusCode: 200, headers: {} }))
  await assert.rejects(downloadImage(source, 1024, signal), redacted)
})

test('cancel before or during DNS, ignoring any late answer and the caller’s private reason', async t => {
  const gets = blockNetwork(t)
  const controller = new AbortController()
  const dnsResult = Promise.withResolvers()
  const lookup = t.mock.method(dns, 'lookup', () => dnsResult.promise)
  const start = () => downloadImage('https://example.org/photo', 1024, controller.signal)
  const pending = start()
  controller.abort(new Error('secret'))
  const aborted = error => error.name === 'AbortError' && !error.message.includes('secret') && !error.cause
  await assert.rejects(Promise.race([pending, new Promise(resolve => setImmediate(resolve))]), aborted)
  dnsResult.resolve([{ address: '8.8.8.8', family: 4 }])
  await assert.rejects(start(), aborted)
  assert.equal(lookup.mock.callCount(), 1)
  for (const get of gets) assert.equal(get.mock.callCount(), 0)
})

test('one deadline covers DNS and a response that stalls after the first bytes', async t => {
  const deadline = new AbortController()
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal)
  let beforeDNS, body
  t.mock.method(dns, 'lookup', async () => {
    beforeDNS = timeout.mock.callCount()
    return [{ address: '8.8.8.8', family: 4 }]
  })
  t.mock.method(http, 'get', (options, callback) => {
    body = Object.assign(new Readable({ signal: options.signal, read() {} }), { statusCode: 200, headers: {} })
    body.push(png)
    queueMicrotask(() => callback(body))
    return new EventEmitter()
  })
  const pending = downloadImage('http://example.org/photo', 1024, signal)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(body.readableDidRead, true)
  deadline.abort()
  await assert.rejects(Promise.race([pending, new Promise(resolve => setImmediate(resolve))]))
  assert.equal(body.destroyed, true)
  assert.equal(beforeDNS, 1)
  assert.equal(timeout.mock.callCount(), 1)
  assert.ok(timeout.mock.calls[0].arguments[0] <= 15000)
})
