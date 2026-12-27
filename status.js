import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mediaEnv } from './media.js'
import { oauthRequestAuth } from './engine.js'

const exec = promisify(execFile)
async function probe(binary) {
  const options = { env: mediaEnv(), timeout: 4000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
  try {
    const { stdout } = await exec(binary, ['-hide_banner', '-protocols'], options)
    if (!/^\s*fd\s*$/m.test(stdout)) return false
    if (binary === 'ffprobe') return true
    const help = await exec(binary, ['-hide_banner', '-h', 'full'], options)
    return /^-stats_mux_pre(?:\[|\s)/m.test(help.stdout)
  } catch { return false }
}

export async function environment(readGrant) {
  let login = 'unknown'
  try {
    const grant = await readGrant()
    if (!grant) login = 'missing'
    else if (grant.expires <= Date.now()) login = 'refresh'
    else if (oauthRequestAuth({ source: 'OAuth', auth: { apiKey: grant.access } })) login = 'ready'
  } catch { /* never send credential errors to the client */ }
  const [ffmpeg, ffprobe] = await Promise.all([probe('ffmpeg'), probe('ffprobe')])
  return { login, ffmpeg, ffprobe }
}

export function registerStatus(ctx, readGrant) {
  const key = 'codexToolkit'
  let checking
  const service = {
    // The Gateway binds the invocation to the accessing Context, not the plugin's scope.
    [Symbol.for('cordis.tracker')]: { property: 'ctx' },
    ctx,
    status() {
      if (this.ctx.invocation?.peer.principal.kind !== 'owner') {
        throw new Error('Only the owner can check the Codex login and media environment.')
      }
      checking ??= environment(readGrant).finally(() => { checking = undefined })
      return checking
    },
  }
  service.typertRemote = { service, serviceKey: key, namespace: key }
  ctx.provide(key, service)
  ctx.typert.register({
    package: '@local/dsh-codex-toolkit', face: 'host', schemas: [],
    model: { services: [], objects: [], events: [] },
    invocations: [{ id: 'codexToolkit/status', namespace: key, service: key, method: 'status',
      invocation: { kind: 'direct' }, parameters: [], result: { mode: 'src-json' } }],
  })
}
