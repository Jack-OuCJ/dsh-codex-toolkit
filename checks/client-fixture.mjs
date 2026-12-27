import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

export async function client({ form, mount = async () => {}, status, hooks = {} } = {}) {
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
    remote: { $mount: mount, codexToolkit: { status } },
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
