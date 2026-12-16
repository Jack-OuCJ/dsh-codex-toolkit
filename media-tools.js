import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { analyzeMedia } from './responses.js'
import { prepareMedia } from './media.js'
import { readFileSync } from 'node:fs'

const fileLimit = 256 * 1024 * 1024

function skill(kind) {
  const video = kind === 'video'
  return {
    name: `codex-${kind}-understanding`, source: 'runtime',
    description: video ? 'Analyze a selected local video or screen recording with Codex: movements, timestamps and sound.' : 'Transcribe or analyze speech, music and sounds in a selected local recording with Codex.',
    content: readFileSync(new URL(`./skills/${kind}.md`, import.meta.url), 'utf8'),
  }
}

function mediaTool(scope, kind, config, authorize, lifetime) {
  const video = kind === 'video'
  const model = config.analysisModel.trim()
  return defineTool({
    name: `codex_${kind}_understanding`, timeoutMs: config.timeoutMs,
    description: `Send ${video ? 'timestamped frames' + (config.videoAudio ? ' and optional audio' : '') : 'audio'} from a user-selected local ${kind} to OpenAI for analysis using the Codex subscription. Not for offline tasks. Returns text and coverage.`,
    parameters: {
      file_path: { type: 'string', required: true, description: 'Local path, up to 256 MiB.' },
      prompt: { type: 'string', required: true, description: 'Question or transcription instructions.' },
      start_time: { type: 'number', description: 'Start in seconds, default 0.' },
      end_time: { type: 'number', description: 'End in seconds. Up to 60 seconds per call.' },
      ...video ? {
        fps: { type: 'number', description: 'Optional sampling rate, up to 30 fps and 24 frames.' },
        ...config.videoAudio ? { include_audio: { type: 'boolean', description: 'Include available audio; default true.' } } : {},
      } : {},
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text }],
    },
    async execute(args, exec) {
      if (!exec.agent || exec.host !== undefined) throw new ToolContextUnavailableError('Codex media analysis requires a local DSH session.')
      const prompt = args.prompt.trim()
      if (!args.file_path.trim() || !prompt || prompt.length > 16000) throw new ToolArgsError(['Provide a local file and a question of 1–16000 characters.'])
      if (!/^[a-zA-Z0-9._-]{1,128}$/.test(model)) throw new Error('Invalid Codex analysisModel setting.')
      const signal = AbortSignal.any([exec.signal, lifetime])
      signal.throwIfAborted()
      const cwd = await scope.workingDirectory.ensure(exec.agent, signal)
      const target = await scope.fs.resolve(args.file_path, { cwd, signal })
      const info = await scope.fs.stat(target, signal)
      if (info?.type !== 'file' || info.size > fileLimit) throw new ToolArgsError(['Select a regular local media file up to 256 MiB.'])
      const bytes = await scope.fs.readBytes(target, signal, fileLimit)
      const { content, summary } = await prepareMedia(bytes, {
        kind, start_time: args.start_time, end_time: args.end_time, sampling: config.sampling,
        fps: video ? args.fps : undefined, include_audio: !video || (config.videoAudio && args.include_audio !== false),
      }, signal)
      const auth = await authorize(signal, 'CODEX_MEDIA')
      const { text, usage } = await analyzeMedia({ auth, model, prompt, content, signal })
      signal.throwIfAborted()
      const tokens = usage.total_tokens ? `${usage.input_tokens} in / ${usage.output_tokens} out / ${usage.total_tokens} total` : 'unavailable'
      return `${model} · ${summary}\nTokens: ${tokens}\n\n${text}`
    },
  })
}

export function registerMedia(ctx, config, authorize, lifetime) {
  ctx.inject(['fs', 'workingDirectory'], scope => {
    for (const kind of ['audio', 'video']) {
      if (!config[`${kind}Enabled`]) continue
      scope.effect(() => scope.tools.register(mediaTool(scope, kind, config, authorize, lifetime)))
      scope.inject(['skills'], host => { host.effect(() => host.skills.register(skill(kind))) })
    }
  })
}
