// Offline Host check using the installed schema compiler and pi-ai authorization resolver.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire, registerHooks } from 'node:module'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { client } from './client-fixture.mjs'
import { checkImageReferences } from './image-references.mjs'

assert.ok(process.env.DSH_INSTALL_DIR, 'Run from a DSH Desktop shell with DSH_INSTALL_DIR set.')
const anchor = pathToFileURL(join(process.env.DSH_INSTALL_DIR, 'package.json')).href
const base = new URL('../', import.meta.url).href
// Direct imports bypass the profile loader. Catch a rejected bundle before exercising its tools.
const host = createRequire(anchor)
const { Context } = host('@deepseek-ai/cordis')
const boot = host('@deepseek-ai/dsh-app-boot')
const manifest = createRequire(import.meta.url)('../package.json')
if (boot.evaluatePluginCompatibility) {
  assert.equal(boot.evaluatePluginCompatibility(manifest), undefined)
  const { engines, ...peersOnly } = manifest
  assert.equal(boot.evaluatePluginCompatibility(peersOnly), undefined)
}
// Older supported releases predate the standalone native registry.
const registryPackage = '@deepseek-ai/dsh-tool-registry-native'
let registryPath
try { registryPath = host.resolve(registryPackage) } catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error
}
const native = registryPath && new (host(registryPath).NativeToolRegistry)()
// The application normally supplies this resolution for a linked plugin's declared peers.
const hook = registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL?.startsWith(base) && specifier.startsWith('@')) {
    return next(specifier, { ...context, parentURL: anchor })
  }
  return next(specifier, context)
} })

const { apply, Config } = await import('../index.js')
const key = 'llm-pi-ai/openai-codex'
const accountId = 'fixture-account'
const token = `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })).toString('base64url')}.fixture`
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=', 'base64')
const attached = { attachmentId: `sha256:${createHash('sha256').update(png).digest('hex')}`, mediaType: 'image/png', bytes: png.length, width: 1, height: 1, name: 'codex-image.png' }
const fixtureRecord = { kind: 'grant', payload: { type: 'oauth', access: token, refresh: 'fixture', expires: Date.now() + 999_999 } }
let record = fixtureRecord
let save = () => attached
let tool
const dispatched = []
const disposers = []
const liveFetch = globalThis.fetch
try {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://chatgpt.com/backend-api/codex/images/generations')
    assert.equal(options.headers.Authorization, `Bearer ${token}`)
    assert.equal(options.headers['ChatGPT-Account-ID'], accountId)
    dispatched.push(JSON.parse(options.body))
    return Response.json({ data: [{ b64_json: png.toString('base64') }] })
  }
  const tools = new Map(), skills = new Map()
  let updated, status, descriptor, reads = 0
  const media = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=blue:s=160x120:d=1','-f','lavfi','-i','sine=frequency=440:duration=1','-c:v','mpeg4','-c:a','aac','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'])
  const ctx = {
    credentials: {
      readRecord(requested) { reads++; assert.equal(requested, key); return record },
      modifyRecord() { assert.fail('fixture grant should not refresh') },
    },
    attachments: {
      imageLimits: { maxImageBytes: 1024, maxMessageImageBytes: 1024, mediaTypes: ['image/png'] },
      async saveImage(image) { assert.deepEqual(image.data, png); return save() },
    },
    effect(effect) { disposers.push(effect()) },
    workingDirectory: { ensure: async () => '/fixture' },
    fs: {
      resolve(path, opts) { assert.equal(opts.cwd, '/fixture'); return path },
      stat(path) { return { type: path === 'folder' ? 'directory' : 'file', size: media.length } },
      readBytes(path, signal, cap) {
        assert.equal(cap, 256 * 1024 * 1024)
        if (path === 'blocked') throw new Error('sandbox denied read')
        return media
      },
    },
    on(event, cb) { assert.equal(event, 'loader/volatile-update'); updated = cb },
    provide(name, value) {
      assert.equal(name, 'codexToolkit')
      const root = new Context()
      root.provide(name, value)
      status = kind => root.extend({ invocation: kind && { peer: { principal: { kind } } } }).get(name).status()
    },
    typert: { register(def) { descriptor = def.invocations[0]; assert.equal(descriptor.method, 'status') } },
    settings: { configure(opts) { assert.equal(opts.auto, false); return () => {} } },
    inject(_services, run) {
      const cleanup = []
      const scope = Object.create(this)
      scope.effect = fn => cleanup.push(fn())
      const dispose = () => { for (const fn of cleanup.splice(0).reverse()) fn() }
      this.effect(() => dispose)
      run(scope)
      return { dispose }
    },
    logger: { error(e) { throw e } },
    tools: { register(definition) {
      const unregister = native?.register(definition)
      tools.set(definition.name, definition)
      return () => { unregister?.(); tools.delete(definition.name) }
    } },
    skills: { register(skill) { skills.set(skill.name, skill); return () => skills.delete(skill.name) } },
  }
  const fields = Config({})
  apply(ctx, fields)
  await assert.rejects(async () => status(), /owner/)
  await assert.rejects(async () => status('guest'), /owner/)
  assert.equal(reads, 0)
  const pendingStatus = status('owner')
  await assert.rejects(async () => status('guest'), /owner/)
  assert.deepEqual(await pendingStatus, { login: 'ready', ffmpeg: true, ffprobe: true })
  assert.equal(reads, 1)
  assert.match(skills.get('codex-video-understanding').content, /codex_video_understanding/)
  assert.match(skills.get('codex-audio-understanding').content, /codex_audio_understanding/)
  const write = Symbol.for('cosmokit.volatile.write')
  fields.audioEnabled[write](false)
  fields.timeoutMs[write](32000)
  await updated()
  assert.equal(tools.has('codex_audio_understanding'), false)
  assert.equal(skills.has('codex-audio-understanding'), false)
  assert.equal(tools.get('codex_generate_image').timeoutMs, 32000)
  fields.audioEnabled[write](true)
  fields.timeoutMs[write](240000)
  await updated()
  assert.equal(tools.size, 3)
  if (native) assert.deepEqual(native.getAll().map(tool => tool.name).sort(),
    ['codex_audio_understanding', 'codex_generate_image', 'codex_video_understanding'])
  assert.equal(skills.size, 2)
  const registered = native ?? tools
  tool = registered.get('codex_generate_image')

  assert.equal(tool.name, 'codex_generate_image')
  assert.equal(tool.timeoutMs, 240_000)
  const exec = { agent: {}, signal: new AbortController().signal }
  const args = { prompt: 'fake local image', size: '1024x1024', quality: 'low' }
  const ref = await tool.execute(args, exec)
  const content = tool.output.render(args, ref)
  assert.deepEqual(content[1], { type: 'image', attachment: attached })
  let rpc
  const { views, settings } = await client({ mount: async registration => { rpc = registration } })
  assert.equal(await settings.view().props.ready, true)
  assert.deepEqual(JSON.parse(JSON.stringify(rpc.descriptors)), [descriptor])
  // Text results use the generic tool row; only images replace it with a gallery.
  assert.deepEqual([...views.keys()], [tool.name])
  const preview = views.get(tool.name)({
    phase: 'result', block: { name: tool.name, content, isError: false }, t: key => key,
    renderFactorySlot: (name, props) => ({ name, props }),
    loadImage: async attachment => { assert.deepEqual(attachment, attached); return 'blob:fixture' },
  }).children[1]
  assert.equal(preview.name, 'conversation.images.content')
  assert.equal(await preview.props.loadImage(preview.props.images[0].attachment), 'blob:fixture')
  assert.deepEqual(dispatched, [{ model: 'gpt-image-2', background: 'auto', ...args }])
  record = undefined
  await assert.rejects(tool.execute(args, exec), { code: 'CODEX_IMAGE_AUTH_REQUIRED' })
  assert.equal(dispatched.length, 1)

  record = fixtureRecord
  await checkImageReferences(host, ctx.attachments, tool, token, accountId)
  const imageFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://chatgpt.com/backend-api/codex/responses')
    assert.equal(options.headers.Authorization, `Bearer ${token}`)
    assert.equal(options.headers['ChatGPT-Account-ID'], accountId)
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'gpt-6.3-astra')
    requests.push(body.input[0].content.map(x => x.type))
    return new Response('data: {"type":"response.output_text.done","text":"analysis"}\n\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":12,"output_tokens":3}}}\n\n')
  }
  const file = { file_path: 'test.mp4', prompt: 'Analyze it' }
  const video = registered.get('codex_video_understanding')
  const audio = registered.get('codex_audio_understanding')
  const beforeDenied = reads
  for (const mediaTool of [audio, video]) {
    await assert.rejects(mediaTool.execute({ ...file, file_path: 'blocked' }, exec), /sandbox denied read/)
    await assert.rejects(mediaTool.execute(file, { signal: exec.signal }), { code: 'TOOL_CONTEXT_UNAVAILABLE' })
    await assert.rejects(mediaTool.execute(file, { ...exec, host: { id: 'remote' } }), { code: 'TOOL_CONTEXT_UNAVAILABLE' })
  }
  assert.equal(reads, beforeDenied)
  assert.equal(requests.length, 0)
  await assert.rejects(video.execute({ ...file, file_path: 'folder' }, exec))
  const answer = await video.execute(file, exec)
  assert.deepEqual(video.output.render(file, answer), [{ type: 'text', text: answer }])
  assert.match(answer, /15 total/)
  assert.match(answer, /analysis/)
  assert.ok(requests[0].includes('input_image') && requests[0].includes('input_audio'))
  await video.execute({ ...file, include_audio: false }, exec)
  assert.ok(!requests[1].includes('input_audio'))
  const transcript = await audio.execute(file, exec)
  assert.deepEqual(audio.output.render(file, transcript), [{ type: 'text', text: transcript }])
  assert.ok(requests[2].includes('input_audio') && !requests[2].includes('input_image'))
  assert.equal(requests.length, 3)
  globalThis.fetch = imageFetch
  const saving = Promise.withResolvers()
  const release = Promise.withResolvers()
  save = () => { saving.resolve(); return release.promise }
  const pending = tool.execute(args, exec)
  await saving.promise
  for (const dispose of disposers.reverse()) dispose()
  release.resolve(attached)
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(tools.size + skills.size, 0)
  if (native) assert.equal(native.getAll().length, 0)
  apply(ctx, Config({ imageEnabled: false, videoEnabled: false }))
  assert.deepEqual([...tools.keys()], ['codex_audio_understanding'])
  assert.deepEqual([...skills.keys()], ['codex-audio-understanding'])
  for (const dispose of disposers.reverse()) dispose()
  process.stdout.write('Installed Host smoke passed: three tools, two skills, FFmpeg, mock OAuth and requests.\n')
} finally {
  globalThis.fetch = liveFetch
  hook.deregister()
}
