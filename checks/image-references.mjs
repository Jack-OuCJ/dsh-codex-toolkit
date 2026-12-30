import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Use the Desktop session projection and a private, disposable attachment store.
export async function checkImageReferences(host, attachments, tool, token, accountId) {
  const { Context } = host('@deepseek-ai/cordis')
  const { LocalAttachmentStore } = host('@deepseek-ai/dsh-attachment-local')
  const { checkSessionLog, buildSessionHeader } = host('@deepseek-ai/dsh-session')
  const { ArraySessionData } = host('@deepseek-ai/dsh-session-data')
  const { Session } = host('@deepseek-ai/dsh-session-store')
  const { createUserMessage, createAssistantMessage, createToolResultMessage } = host('@deepseek-ai/dsh-llm')
  const log = checkSessionLog('fixture', buildSessionHeader('fixture'), undefined, undefined, 'snapshot')
  const session = Session.fromData(new ArraySessionData(log), { mode: 'create' })
  const exec = { agent: { session }, signal: new AbortController().signal }
  const original = { ...attachments }, previousFetch = globalThis.fetch
  const dshHome = await mkdtemp(join(tmpdir(), 'codex-toolkit-'))
  try {
    const store = new LocalAttachmentStore(new Context(), { dshHome })
    const reads = [], requests = []
    attachments.imageLimits = store.imageLimits
    attachments.readImage = (ref, signal) => {
      reads.push(ref.attachmentId)
      return store.readImage(ref, signal)
    }
    attachments.saveImage = image => store.saveImage(image)
    const makeImage = color => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=16x16`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'])
    const refs = await store.saveImages(['red', 'green', 'blue'].map(color => ({ data: makeImage(color), mediaType: 'image/png' })))
    const content = refs.map(attachment => ({ type: 'image', attachment }))
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content }), { surfaceOp: 'append' })
    const output = makeImage('yellow')
    globalThis.fetch = async (url, options) => {
      requests.push({ url, options })
      return Response.json({ data: [{ b64_json: output.toString('base64') }] })
    }
    const args = { prompt: 'First for shape, second for color, last for glasses only.', reference_images: [refs[1].attachmentId, refs[0].attachmentId, refs[2].attachmentId] }
    const result = await tool.execute(args, exec)
    assert.equal(requests.length, 1)
    const [{ url, options }] = requests
    assert.equal(url, 'https://chatgpt.com/backend-api/codex/images/edits')
    assert.equal(options.headers.Authorization, `Bearer ${token}`)
    assert.equal(options.headers['ChatGPT-Account-ID'], accountId)
    assert.equal(options.redirect, 'error')
    assert.deepEqual(reads, args.reference_images)
    const body = JSON.parse(options.body)
    assert.equal(body.prompt, args.prompt)
    assert.equal(body.images.length, 3)
    for (const [index, ref] of [refs[1], refs[0], refs[2]].entries()) {
      const { data } = await store.readImage(ref)
      assert.equal(body.images[index].image_url, `data:${ref.mediaType};base64,${Buffer.from(data).toString('base64')}`)
    }
    assert.deepEqual(tool.output.render(args, result)[1].attachment, result)
    reads.length = 0
    for (const invalid of [
      { reference_images: [] }, { reference_images: [refs[0].attachmentId, result.attachmentId] },
      { reference_images: [refs[0].attachmentId, '/untrusted.png'] },
      { reference_images: Array(6).fill(refs[0].attachmentId) },
      { images: [refs[0].attachmentId] },
    ]) {
      await assert.rejects(tool.execute({ prompt: 'edit', ...invalid }, exec))
    }
    assert.equal(requests.length, 1)
    assert.deepEqual(reads, [])
    await tool.execute({ prompt: 'use only blue', reference_images: ['upload:3'] }, exec)
    assert.deepEqual(reads, [refs[2].attachmentId])
    assert.deepEqual(JSON.parse(requests[1].options.body).images, [body.images[2]])

    // A successful result in the same projected conversation, not a globally
    // readable ID or a lookalike image from another tool, authorizes an edit.
    function recordBatch(calls) {
      const message = createAssistantMessage({ source: { provider: 'fixture', model: 'fixture' },
        content: calls.map(({ name, id }) => ({ type: 'tool-call', id, name, arguments: '{}' })) })
      session.append('assistant/message', { turn: 1, step: 1, message, stream: [] }, { surfaceOp: 'append' })
      for (const { name, id: callId, image, isError = false } of calls) {
        const call = session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: '{}' })
        const reply = createToolResultMessage({ callId, content: tool.output.render(args, image), isError })
        session.append('tool/result', { turn: 1, step: 1, message: reply }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
      }
    }
    const edit = { prompt: 'Keep the character, replace only the background.', reference_images: [result.attachmentId] }
    recordBatch([{ name: 'read_image', id: 'other', image: result }, { name: tool.name, id: 'failed', image: result, isError: true }])
    await assert.rejects(tool.execute(edit, exec))
    assert.equal(requests.length, 2)
    // Provider call IDs can repeat. Only the linked call event identifies the producer.
    const unrelated = await store.saveImage({ data: makeImage('purple'), mediaType: 'image/png' })
    recordBatch([{ name: 'read_image', id: 'same', image: unrelated }, { name: tool.name, id: 'same', image: result }])
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: edit.prompt }] }), { surfaceOp: 'append' })
    await assert.rejects(tool.execute({ ...edit, reference_images: [unrelated.attachmentId] }, exec))
    assert.deepEqual(reads, [refs[2].attachmentId])
    assert.equal(requests.length, 2)
    await assert.rejects(tool.execute({ ...edit, reference_images: ['upload:3'] }, exec))
    await tool.execute(edit, exec)
    const saved = await store.readImage(result)
    assert.equal(requests.length, 3)
    assert.equal(requests[2].url, url)
    assert.deepEqual(JSON.parse(requests[2].options.body).images, [
      { image_url: `data:${result.mediaType};base64,${Buffer.from(saved.data).toString('base64')}` },
    ])
    assert.deepEqual(reads, [refs[2].attachmentId, result.attachmentId])

    const secret = output.toString('base64')
    const clean = error => ![secret, token, edit.prompt].some(value => String(error).includes(value))
    const success = globalThis.fetch
    let attempts = 0
    for (const [respond, code] of [
      [() => new Response(secret, { status: 404 }), 'CODEX_IMAGE_EDIT_REJECTED'],
      [() => new Response(token, { status: 503 }), 'CODEX_IMAGE_OUTCOME_UNKNOWN'],
      [() => { throw new Error(secret) }, 'CODEX_IMAGE_OUTCOME_UNKNOWN'],
      [() => Response.json({ data: [] }), 'CODEX_IMAGE_INVALID_RESULT'],
    ]) {
      const before = attempts
      globalThis.fetch = async endpoint => { attempts++; assert.equal(endpoint, url); return respond() }
      await assert.rejects(tool.execute(edit, exec), error => error.code === code && clean(error))
      assert.equal(attempts, before + 1)
    }
    const controller = new AbortController()
    globalThis.fetch = async (_url, { signal }) => {
      attempts++
      controller.abort(new DOMException('Tool timed out', 'TimeoutError'))
      signal.throwIfAborted()
    }
    await assert.rejects(tool.execute(edit, { ...exec, signal: controller.signal }), { name: 'TimeoutError' })
    assert.equal(attempts, 5)
    globalThis.fetch = success
    attachments.saveImage = () => { throw new Error(secret) }
    await assert.rejects(tool.execute(edit, exec), error => error.code === 'CODEX_IMAGE_ATTACHMENT_FAILED' && clean(error))
    assert.equal(requests.length, 4)
    attachments.readImage = () => { throw new Error(secret) }
    await assert.rejects(tool.execute(edit, exec), error => clean(error) && /No request/.test(error.message))
    assert.equal(requests.length, 4)
    process.stdout.write('Image references passed: 3 ordered inputs, 1 selected input, saved result reused byte-for-byte; invalid inputs 0 POSTs, failures no replay.\n')
  } finally {
    globalThis.fetch = previousFetch
    delete attachments.readImage
    Object.assign(attachments, original)
    await rm(dshHome, { recursive: true, force: true })
  }
}
