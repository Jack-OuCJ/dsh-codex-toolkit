import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

// Use the Desktop session projection and a private, disposable attachment store.
export async function checkImageReferences(host, ctx, tool, token, accountId) {
  const { attachments, fs, workingDirectory } = ctx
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
    attachments.validateImage = image => store.validateImage(image)
    const makeImage = (color, codec = 'png') => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=16x16`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', codec, 'pipe:1'])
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
    attachments.saveImage = image => store.saveImage(image)
    attachments.readImage = (ref, signal) => store.readImage(ref, signal)
    const { LocalFileSystem } = host('@deepseek-ai/dsh-fs-local')
    const cwd = join(dshHome, 'workspace')
    await mkdir(cwd)
    ctx.fs = new LocalFileSystem(new Context(), { diffBasisMaxBytes: 1024 })
    ctx.workingDirectory = { ensure(agent) { assert.equal(agent, exec.agent); return cwd } }
    const absolute = join(dshHome, 'first image.png'), relative = '第二张.png'
    const first = makeImage('cyan'), second = makeImage('orange', 'mjpeg')
    await writeFile(absolute, first)
    await writeFile(join(cwd, relative), second)
    const select = text => session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }), { surfaceOp: 'append' })
    select(`Use "${absolute}" and ${relative}`)
    await tool.execute({ prompt: 'shape then color', reference_images: [absolute, relative] }, exec)
    assert.equal(requests.length, 5)
    assert.equal(requests[4].url, url)
    const asImage = (data, format = 'png') => ({ image_url: `data:image/${format};base64,${data.toString('base64')}` })
    assert.deepEqual(JSON.parse(requests[4].options.body).images, [asImage(first), asImage(second, 'jpeg')])

    await symlink(absolute, join(cwd, 'outside.png'))
    await writeFile(join(cwd, 'broken.png'), first.subarray(0, 34))
    const reject = async (sources, context = exec) => {
      await assert.rejects(tool.execute({ prompt: 'edit', reference_images: sources }, context), error =>
        clean(error) && !sources.some(source => String(error).includes(source)) && !String(error).includes(dshHome) && !String(error).includes('fixture-secret'))
      assert.equal(requests.length, 5)
    }
    await reject([absolute], { ...exec, host: { id: 'remote' } })
    select(`Use other/${relative}`)
    await reject([relative])
    await reject([absolute])
    for (const source of ['../first image.png', 'outside.png', 'broken.png', 'missing.png', cwd]) {
      select(`Use "${source}"`)
      await reject([result.attachmentId, source])
    }
    select(`Use "${absolute}"`)
    const localFs = ctx.fs
    await writeFile(join(cwd, 'private.png'), first)
    await writeFile(join(cwd, '封面.png'), first)
    const ensure = ctx.workingDirectory.ensure
    let fileAccess = 0
    ctx.workingDirectory.ensure = agent => { fileAccess++; return ensure(agent) }
    for (const full of ['assets/风景，private.png', 'https://example.org/风景，private.png', 'https://example.org/海、private.png']) {
      select(`参考 ${full}`)
      await reject(['private.png'])
    }
    select('参考 “春天”封面.png')
    await reject(['封面.png'])
    select('参考 "a.png"、"assets/海 private.png 副本.png"')
    await reject(['private.png'])
    assert.equal(fileAccess, 0)
    ctx.workingDirectory.ensure = ensure
    select(`Use "${absolute}"`)
    ctx.fs = Object.create(localFs, { readBytes: { value() { throw new Error(`${absolute}: ${secret}`) } } })
    await reject([absolute])
    ctx.fs = localFs
    attachments.imageLimits = { ...store.imageLimits, maxImageBytes: first.length - 1 }
    await reject([absolute])
    attachments.imageLimits = { ...store.imageLimits, maxMessageImageBytes: first.length + result.bytes - 1 }
    await reject([absolute, result.attachmentId])
    attachments.imageLimits = store.imageLimits
    const strict = new LocalAttachmentStore(new Context(), { dshHome, maxImagePixels: 100 })
    attachments.validateImage = image => strict.validateImage(image)
    await reject([absolute])
    attachments.validateImage = image => store.validateImage(image)

    const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')
    const remote = 'https://8.8.8.8/海、private.png?key=fixture-secret'
    const downloads = []
    const originalHttp = http.get, originalHttps = https.get
    let payload = Buffer.from('not an image')
    let stall = false, stalled
    try {
      http.get = https.get = (options, callback) => {
        downloads.push(options)
        if (stall) {
          stalled = new Readable({ signal: options.signal, read() {} })
          stalled.push(webp.subarray(0, 8))
        }
        const response = Object.assign(stall ? stalled : Readable.from([payload]), { statusCode: 200, headers: {} })
        queueMicrotask(() => callback(response))
        return Object.assign(new EventEmitter(), { destroy: () => response.destroy() })
      }
      const blocked = 'http://127.0.0.1/private'
      select(`Use ${blocked}`)
      await reject([blocked])
      await reject([remote])
      select(`参考 https://8.8.8.8/a，${remote}`)
      await reject([remote])
      assert.equal(downloads.length, 0)
      select(`参考 ${remote}`)
      const timeout = AbortSignal.timeout, deadline = new AbortController()
      try {
        AbortSignal.timeout = () => deadline.signal
        stall = true
        const pending = reject([remote])
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(stalled.readableDidRead, true)
        deadline.abort(new Error('fixture-secret'))
        await pending
        assert.equal(stalled.destroyed, true)
        assert.equal(downloads.length, 1)
      } finally {
        AbortSignal.timeout = timeout
        stall = false
      }
      session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
        { type: 'text', text: `参考 "${absolute}"、${remote} 和 "${relative}"，再加上传图与刚才的结果。` }, content[0],
      ] }), { surfaceOp: 'append' })
      await reject(['upload:1', remote])
      assert.equal(downloads.length, 2)
      payload = webp
      const mixed = { prompt: 'Use images 1 to 5 for shape, light, color, texture and framing.',
        reference_images: [relative, 'upload:1', remote, result.attachmentId, absolute] }
      await tool.execute(mixed, exec)
      assert.equal(downloads.length, 3)
      assert.deepEqual(downloads[2].headers, { Host: '8.8.8.8' })
      assert.equal(downloads[2].path, '/%E6%B5%B7%E3%80%81private.png?key=fixture-secret')
      assert.equal(requests.length, 6)
      assert.equal(requests[5].url, url)
      const sent = JSON.parse(requests[5].options.body)
      assert.equal(sent.prompt, mixed.prompt)
      assert.deepEqual(sent.images, [asImage(second, 'jpeg'), body.images[1], asImage(webp, 'webp'), asImage(Buffer.from(saved.data)), asImage(first)])
      for (const value of [absolute, relative, 'fixture-secret']) assert.ok(!requests[5].options.body.includes(value))
      const punctuated = 'assets/风景，private.png'
      await mkdir(join(cwd, 'assets'))
      await writeFile(join(cwd, punctuated), second)
      select(`参考 ${punctuated}`)
      await tool.execute({ prompt: 'use the whole filename', reference_images: [punctuated] }, exec)
      assert.equal(requests.length, 7)
      assert.deepEqual(JSON.parse(requests[6].options.body).images, [asImage(second, 'jpeg')])
      const full = '“春天”封面.png', spaced = 'assets/海 private.png 副本.png'
      await writeFile(join(cwd, full), second)
      await writeFile(join(cwd, spaced), first)
      select(`参考 ${full} 和 "${relative}"、"${spaced}"`)
      await tool.execute({ prompt: 'use three images', reference_images: [full, relative, spaced] }, exec)
      assert.deepEqual(JSON.parse(requests[7].options.body).images, [asImage(second, 'jpeg'), asImage(second, 'jpeg'), asImage(first)])
    } finally {
      http.get = originalHttp
      https.get = originalHttps
    }
    process.stdout.write('Image references passed: 5 mixed inputs, selection and saved result matched byte-for-byte; invalid inputs 0 POSTs, failures no replay.\n')
  } finally {
    globalThis.fetch = previousFetch
    Object.assign(ctx, { fs, workingDirectory })
    delete attachments.validateImage
    delete attachments.readImage
    Object.assign(attachments, original)
    await rm(dshHome, { recursive: true, force: true })
  }
}
