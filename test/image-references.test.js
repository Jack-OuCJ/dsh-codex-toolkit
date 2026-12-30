import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { readReferences } from '../image-references.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=', 'base64')
const id = `sha256:${createHash('sha256').update(png).digest('hex')}`
const ref = { attachmentId: id, mediaType: 'image/png', bytes: png.length, width: 1, height: 1 }
const limits = { maxImageBytes: 1024, maxMessageImageBytes: 1024, maxImagesPerMessage: 5, mediaTypes: ['image/png'], maxImageDimension: 100, maxImagePixels: 100 }
const signal = new AbortController().signal
const user = attachment => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment }] })
function session(messages, nodes = [0], inheritedEventCount = 0) {
  return { surface: { nodes }, inheritedEventCount, readEvents: async start => messages.slice(start), deriveEventMessage: event => event }
}

test('only current visible human uploads are readable; never search another conversation or inherited history', async () => {
  let reads = 0
  const store = { imageLimits: limits, readImage: () => { reads++; return { data: png } } }
  for (const scope of [
    undefined, session([], []), session([user(ref)], []), session([user(ref)], [0], 1),
    session([{ ...user(ref), source: { kind: 'injected' } }]), session([{ ...user(ref), role: 'assistant' }]),
    session([{ ...user(ref), content: [{ type: 'file', attachment: ref }] }]),
  ]) await assert.rejects(readReferences([id], scope, store, signal))
  assert.equal(reads, 0)
  const result = await readReferences([id], session([user(ref), user(ref)], [0, 1], 1), store, signal)
  assert.deepEqual(result, [{ image_url: `data:image/png;base64,${png.toString('base64')}` }])
  assert.equal(reads, 1)
})

test('paths must be selected in the latest user text, never from injected text or inside a URL', async () => {
  const input = text => ({ ...user(ref), content: [{ type: 'text', text }] })
  const source = 'private.png'
  let access = 0
  const local = { files: { workingDirectory: { ensure() { access++; throw new Error() } } } }
  for (const messages of [
    [input(source), input('draw a bird')], [input(`https://example.org/a(${source})`)],
    [input(`参考 assets/风景，${source}`)], [input(`参考 https://example.org/风景，${source}`)],
    [input(`参考 https://example.org/海、${source}`)], [input(`参考 assets/a：${source}`)],
    [input(`参考 “春天”${source}`)], [input(`参考 "a.png"、"assets/海 ${source} 副本.png"`)],
    [input(`参考 "a.png"、"assets/海 ${source} 副本.png".png`)],
    [{ ...input(source), source: { kind: 'injected' } }], [input('assets/private.png')],
  ]) {
    const scope = session(messages, messages.map((_, i) => i))
    await assert.rejects(readReferences([source], scope, { imageLimits: limits }, signal, local))
  }
  assert.equal(access, 0)
})

test('file cancellation does not expose the host error or continue to another image', async () => {
  const controller = new AbortController()
  const scope = session([{ ...user(ref), content: [{ type: 'text', text: 'use private.png' }] }])
  let reads = 0
  const files = { workingDirectory: { ensure: () => '/work' }, fs: {
    resolve: path => path, contains: () => true, stat: () => ({ type: 'file', size: png.length }),
    readBytes() { reads++; controller.abort(new Error('private.png')); return png },
  } }
  await assert.rejects(readReferences(['private.png', 'private.png'], scope, { imageLimits: limits }, controller.signal, { files }),
    error => error.name === 'AbortError' && !String(error).includes('private.png'))
  assert.equal(reads, 1)
})

test('accept quoted, @-prefixed and list selections without treating a quoted space as a separator', async () => {
  const scope = session([{ ...user(ref), content: [{ type: 'text', text: '参考“a b.png”、@c.png 和 ["d.png", "e.png"]' }] }])
  const files = { workingDirectory: { ensure: () => '/work' }, fs: {
    resolve: path => path, contains: () => true, stat: () => ({ type: 'file', size: png.length }), readBytes: () => png,
  } }
  const store = { imageLimits: limits, validateImage: () => {} }
  const read = sources => readReferences(sources, scope, store, signal, { files })
  assert.equal((await read(['a b.png', 'c.png', 'd.png', 'e.png'])).length, 4)
  await assert.rejects(read(['b.png']))
})

test('reject missing, ambiguous, mismatched and inherited generation sources before reading', async () => {
  const call = { type: 'tool/call', seq: 0, data: { name: 'codex_generate_image', turn: 1, step: 2, callId: 'a' } }
  const reply = { ...user(ref), type: 'tool/result', seq: 1, data: { turn: 1, step: 2 }, role: 'tool',
    toolCallId: 'a', source: { kind: 'tool', callId: 'a' }, isError: false, sourceEventSeqs: [0] }
  let reads = 0
  const store = { imageLimits: limits, readImage: () => { reads++; return { data: png } } }
  for (const scope of [
    session([call, { ...reply, sourceEventSeqs: undefined }], [1]),
    session([call, { ...reply, sourceEventSeqs: [0, 0] }], [1]),
    session([call, { ...reply, data: { turn: 2, step: 2 } }], [1]),
    session([call, { ...reply, toolCallId: 'b', source: { kind: 'tool', callId: 'b' } }], [1]),
    session([call, reply], [1], 1),
  ]) await assert.rejects(readReferences([id], scope, store, signal))
  assert.equal(reads, 0)
  await readReferences([id], session([call, reply], [1]), store, signal)
  assert.equal(reads, 1)
})

test('apply the tighter of DSH and edit limits before reading any bytes', async () => {
  let reads = 0
  for (const [meta, policy, count] of [
    [{ mediaType: 'image/gif' }, { mediaTypes: ['image/gif'] }, 1], [{}, { mediaTypes: [] }, 1],
    [{ bytes: 0 }, {}, 1], [{}, { maxImageBytes: png.length - 1 }, 1],
    [{}, { maxMessageImageBytes: png.length * 2 - 1 }, 2], [{}, { maxImagesPerMessage: 1 }, 2],
    [{ bytes: 21 * 2 ** 20 }, { maxImageBytes: 1e8, maxMessageImageBytes: 1e8 }, 1],
    [{ bytes: 18 * 2 ** 20 }, { maxImageBytes: 1e8, maxMessageImageBytes: 1e8 }, 3],
    [{ width: 101 }, {}, 1], [{ width: 20, height: 20 }, {}, 1],
  ]) {
    const store = { imageLimits: { ...limits, ...policy }, readImage: () => { reads++; return { data: png } } }
    await assert.rejects(readReferences(Array(count).fill(id), session([user({ ...ref, ...meta })]), store, signal))
  }
  assert.equal(reads, 0)
})

test('redact missing, corrupt and denied reads and stop on cancellation', async () => {
  const scope = session([user(ref)])
  for (const readImage of [undefined, () => ({ data: png.subarray(1) }), () => { throw new Error(png.toString('base64')) }]) {
    await assert.rejects(readReferences([id], scope, { imageLimits: limits, readImage }, signal), error =>
      error.message.includes('No request') && !error.message.includes(png.toString('base64')))
  }
  const controller = new AbortController()
  let reads = 0
  const store = { imageLimits: limits, readImage() { reads++; controller.abort(); return { data: png } } }
  await assert.rejects(readReferences([id, id], scope, store, controller.signal), { name: 'AbortError' })
  assert.equal(reads, 1)
})
