import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

async function client({ form, mount = async () => {}, status, hooks = {} } = {}) {
  const views = new Map()
  const texts = new Map()
  let module
  runInNewContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load(entry) { module = entry } } },
  })
  assert.equal(module.id, '@local/dsh-codex-toolkit')
  const { apply, inject } = module.factory(name => {
    assert.equal(name, 'react')
    return { createElement: (tag, props, ...children) => ({ tag, props, children }), ...hooks }
  })
  assert.ok(inject.includes('configForms') && inject.includes('remote'))
  let settings, language = 'zh'
  apply({
    remote: { $mount: mount },
    get(key) { assert.equal(key, 'remote.codexToolkit'); return { status } },
    configForms: { get(ns) { assert.equal(ns, 'codex-toolkit'); return form } },
    locale: { register(_name, language, data) { texts.set(language, data) }, bind() { return key => texts.get(language)[key] } },
    effect(run) { run() },
    slots: { inject(slot, run) { assert.ok(['tool.call.toolview', 'settings.section'].includes(slot)); run() },
      register(config, view) {
        if (config.name === 'settings.section') settings = { config, view }
        else views.set(config.key, view)
      } },
  })
  return { views, texts, settings, setLanguage(next) { language = next } }
}

test('only the image tool registers a preview and uses the session image loader', async () => {
  const { views, texts } = await client()
  const calls = []
  assert.deepEqual([...views.keys()], ['codex_generate_image'])
  const view = views.get('codex_generate_image')
  const loadImage = async ref => { calls.push(ref.attachmentId); return 'blob:fixture' }
  const t = key => texts.get('zh')[key]
  const renderFactorySlot = (name, props) => ({ name, props })
  const render = (phase, block) => view({ phase, block, renderFactorySlot, loadImage, t })
  const attachmentId = `sha256:${'1'.repeat(64)}`
  const ref = { attachmentId, bytes: 1, width: 1, height: 1 }
  for (const mediaType of ['image/png', 'image/jpeg', 'image/webp']) {
    const block = { content: [{ type: 'image', attachment: { ...ref, mediaType } }] }
    const gallery = render('result', block).children[1]
    assert.equal(gallery.name, 'conversation.images.content')
    const delivered = gallery.props.images[0].attachment
    assert.equal(delivered.mediaType, mediaType)
    assert.equal(await gallery.props.loadImage(delivered), 'blob:fixture')
  }
  assert.equal(render('result', { content: [] }).children[1].children[0], t('missing'))
  assert.equal(render('start', {}).children[1].children[0], t('generating'))
  assert.equal(render('result', { isError: true, error: { code: 'CODEX_IMAGE_AUTH_REQUIRED' } }).children[1].children[0], t('auth'))
  assert.deepEqual(calls, [attachmentId, attachmentId, attachmentId])
})

test('settings bind the volatile host namespace and local environment RPC with bilingual labels', async () => {
  const form = {}
  let rpc
  const { settings, texts, setLanguage } = await client({ form, mount: async item => { rpc = item } })
  assert.equal(settings.config.id, 'codex-toolkit')
  assert.equal(settings.config.label(), 'Codex 工具箱')
  setLanguage('en')
  assert.equal(settings.config.label(), 'Codex toolkit')
  assert.deepEqual(Object.keys(texts.get('en')).sort(), Object.keys(texts.get('zh')).sort())
  assert.equal(settings.view().props.form, form)
  assert.equal(await settings.view().props.ready, true)
  assert.equal(rpc.package, '@local/dsh-codex-toolkit')
  assert.equal(rpc.descriptors[0].id, 'codexToolkit/status')
  const unavailable = await client({ mount: async () => { throw new Error('unavailable') } })
  assert.equal(await unavailable.settings.view().props.ready, false)
})

test('settings submit only valid changes with the original revision and preserve refused drafts', async () => {
  const snapshot = { status: 'ready', revision: 11, writable: true, value: {
    imageEnabled: true, audioEnabled: true, videoEnabled: true, videoAudio: true,
    sampling: 'auto', analysisModel: 'gpt-6.3-astra', timeoutMs: 240000,
  } }
  const writes = [], state = []
  let position = 0, accept = false
  const { settings, texts } = await client({
    form: {
      getSnapshot: () => snapshot,
      async mutate(ops, revision) { writes.push([JSON.parse(JSON.stringify(ops)), revision]); return accept },
    },
    hooks: {
      useId: () => 'settings',
      useSyncExternalStore: (_watch, read) => read(),
      useState(initial) {
        const i = position++
        if (!(i in state)) state[i] = initial
        return [state[i], value => { state[i] = value }]
      },
    },
  })
  const page = settings.view()
  const controls = () => {
    position = 0
    const root = page.tag(page.props)
    const fields = root.children.slice(1, 4).flatMap(group => group.children.slice(1).map(row => row.children[1].props))
    return {
      fields: Object.fromEntries(fields.map(props => [props.id.slice('settings-'.length), props])),
      submit: () => root.props.onSubmit({ preventDefault() {} }),
      feedback: root.children.at(-1).children[0].children[0],
      discard: root.children.at(-1).children[1].props.onClick,
    }
  }
  const first = controls().fields
  assert.deepEqual(Object.keys(first).sort(), Object.keys(snapshot.value).sort())
  assert.equal(first.timeoutMs.value, '240')
  assert.equal(first.videoAudio['aria-checked'], true)
  first.videoAudio.onClick()
  controls().fields.sampling.onChange({ target: { value: 'dense' } })
  controls().fields.timeoutMs.onChange({ target: { value: '601' } })
  await controls().submit()
  assert.equal(writes.length, 0)
  controls().fields.timeoutMs.onChange({ target: { value: '35.25' } })
  await controls().submit()
  assert.deepEqual(writes, [[[
    { op: 'set', path: ['videoAudio'], value: false },
    { op: 'set', path: ['sampling'], value: 'dense' },
    { op: 'set', path: ['timeoutMs'], value: 35250 },
  ], 11]])
  assert.equal(controls().feedback, texts.get('zh').saveFailedSettings)
  assert.equal(controls().fields.timeoutMs.value, '35.25')
  snapshot.revision++
  await controls().submit()
  assert.equal(writes.length, 1)
  assert.equal(controls().feedback, texts.get('zh').conflict)
  controls().discard()
  assert.equal(controls().fields.timeoutMs.value, '240')
  accept = true
  controls().fields.imageEnabled.onClick()
  await controls().submit()
  assert.equal(controls().feedback, texts.get('zh').saved)
  snapshot.writable = false
  assert.ok(Object.values(controls().fields).every(field => field.disabled))
})

test('environment waits for the mounted RPC and supports retry after a failed check', async () => {
  const mounted = Promise.withResolvers()
  let calls = 0, check, index, state = []
  const { settings } = await client({
    form: { getSnapshot: () => ({ status: 'loading' }) },
    mount: () => mounted.promise,
    async status() {
      if (++calls === 1) throw new Error('RPC error')
      return { ok: true, value: { login: 'refresh', ffmpeg: true, ffprobe: false } }
    },
    hooks: {
      useId: () => 'settings', useEffect: fn => { check = fn },
      useSyncExternalStore: (_watch, read) => read(),
      useState(initial) {
        const i = index++
        if (!(i in state)) state[i] = initial
        return [state[i], value => { state[i] = typeof value === 'function' ? value(state[i]) : value }]
      },
    },
  })
  const section = settings.view()
  index = 0
  const env = section.tag(section.props).children.at(-1)
  state = []
  const read = () => { index = 0; return env.tag(env.props) }
  assert.equal(read().children[1].children[1].props.disabled, true)
  const dispose = check()
  assert.equal(calls, 0)
  mounted.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  assert.equal(read().children[1].children[0].children[0], '未能检测本地环境。')
  dispose()
  read().children[1].children[1].props.onClick()
  read()
  const stop = check()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 2)
  assert.match(read().children[1].children[0].children[0].children[0], /需要刷新登录/)
  assert.match(read().children[2].children[0].children[0], /FFmpeg · 可用.*ffprobe · 不可用/)
  stop()
})
