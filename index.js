import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { createModels } from '@earendil-works/pi-ai/models'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import z from '@deepseek-ai/schemastery'
import { readReferences } from './image-references.js'
import { registerMedia } from './media-tools.js'
import { registerStatus } from './status.js'
import {
  dshOAuthStore, generateCodexPng, IMAGE_MODEL, IMAGE_QUALITIES, IMAGE_SIZES, MAX_PROMPT_LENGTH, oauthRequestAuth, PROVIDER,
} from './engine.js'

export const name = 'codex-toolkit'
export const inject = ['tools', 'credentials', 'attachments']
export const Config = z.object({
  imageEnabled: z.boolean().default(true).volatile(),
  audioEnabled: z.boolean().default(true).volatile(),
  videoEnabled: z.boolean().default(true).volatile(),
  analysisModel: z.string().default('gpt-6.3-astra').volatile(),
  sampling: z.union(['auto', 'sparse', 'dense']).default('auto').volatile(),
  videoAudio: z.boolean().default(true).volatile(),
  timeoutMs: z.natural().min(1_000).max(600_000).default(240_000).volatile(),
})

const attachmentSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object', additionalProperties: false,
      properties: { width: { type: 'integer', required: true }, height: { type: 'integer', required: true } },
    },
  },
}
const attachmentExtensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }

/** All tools share one OAuth resolver; each request gets a fresh grant. */
export function apply(ctx, fields) {
  const key = credentialKey('llm-pi-ai', PROVIDER)
  const store = dshOAuthStore(ctx.credentials, key)
  const authModels = createModels({ credentials: store })
  authModels.setProvider(openaiCodexProvider())
  ctx.inject(['settings'], scope => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber))
  })
  ctx.inject(['typert'], scope => { registerStatus(scope, () => store.read(PROVIDER)) })
  // Bind tool schemas and skill lifetimes to a replaceable child, not the settings page.
  const mount = () => ctx.inject(['tools'], scope => {
    const config = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.get()]))
    registerTools(scope, config, authModels)
  })
  let active = mount()
  let closed = false
  ctx.effect(() => () => { closed = true })
  let changes = Promise.resolve()
  ctx.on('loader/volatile-update', () => {
    changes = changes.then(async () => {
      await active.dispose()
      if (!closed) active = mount()
    }).catch(error => ctx.logger.error(error))
    return changes
  })
}

function registerTools(ctx, config, authModels) {
  const attachmentStore = ctx.attachments
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())

  async function authorize(signal, prefix) {
    signal.throwIfAborted()
    let auth
    try {
      auth = oauthRequestAuth(await authModels.getAuth(PROVIDER, { signal }))
    } catch {
      signal.throwIfAborted()
      throw new HarnessError('Could not resolve the existing Codex login. Check Settings → Models → OpenAI Codex.', `${prefix}_AUTH_FAILED`)
    }
    if (!auth) throw new HarnessError('No usable Codex subscription login in DSH. Check Settings → Models → OpenAI Codex.', `${prefix}_AUTH_REQUIRED`)
    return auth
  }

  if (config.audioEnabled || config.videoEnabled) registerMedia(ctx, config, authorize, lifetime.signal)
  if (!config.imageEnabled) return

  // Keep attachment-only edits available on hosts without local file services.
  let files
  ctx.inject(['fs', 'workingDirectory'], scope => {
    scope.effect(() => {
      files = scope
      return () => { files = undefined }
    })
  })

  async function generate(args, exec) {
    // DSH's top-level parameter schema is open. A misspelled reference field
    // must not turn an intended edit into a billable text-only request.
    if (Object.keys(args).some(key => !['prompt', 'size', 'quality', 'reference_images'].includes(key))) {
      throw new ToolArgsError(['Unexpected image option. Use reference_images for selected images.'])
    }
    const prompt = args.prompt.trim()
    if (prompt.length === 0 || prompt.length > MAX_PROMPT_LENGTH) {
      throw new ToolArgsError([`prompt must contain 1–${MAX_PROMPT_LENGTH} characters`])
    }
    const policy = attachmentStore.imageLimits
    if (!policy.mediaTypes.includes('image/png')) throw new HarnessError('This DSH profile does not accept PNG attachments.', 'CODEX_IMAGE_ATTACHMENT_UNAVAILABLE')
    const maxImageBytes = Math.min(policy.maxImageBytes, policy.maxMessageImageBytes)
    const signal = AbortSignal.any([exec.signal, lifetime.signal])
    const images = args.reference_images === undefined ? undefined
      : await readReferences(args.reference_images, exec.agent.session, attachmentStore, signal,
        exec.host === undefined ? { files, agent: exec.agent } : undefined)
    const auth = await authorize(signal, 'CODEX_IMAGE')

    const result = await generateCodexPng({ prompt, images, size: args.size ?? 'auto', quality: args.quality ?? 'auto' }, auth, { signal, maxImageBytes })
    if (!result.ok) throw new HarnessError(result.message, result.code)
    signal.throwIfAborted()
    let ref
    try {
      ref = await attachmentStore.saveImage({ data: result.png, mediaType: 'image/png', name: 'codex-image.png' })
    } catch (_attachmentFailure) {
      throw new HarnessError('Codex generated the image, but DSH could not save it as an attachment. No retry was sent.', 'CODEX_IMAGE_ATTACHMENT_FAILED')
    }
    // Store commits cannot be interrupted, but a closed caller must not publish its result.
    signal.throwIfAborted()
    return { ...ref, name: `codex-image.${attachmentExtensions[ref.mediaType]}` }
  }

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'codex_generate_image',
    description: 'Generate or edit one image with the DSH Codex subscription. Only on user request. Send selected images to OpenAI via reference_images; never substitute descriptions or include source paths or URLs in the prompt. If unclear or unavailable, ask the user. Do not retry automatically.',
    timeoutMs: config.timeoutMs,
    parameters: {
      prompt: { type: 'string', required: true, description: 'Describe the image or edits. Refer to image 1, 2, etc. in reference_images order.' },
      reference_images: {
        type: 'array', items: { type: 'string' },
        description: 'Mix 1–5 PNG/JPEG/WebP images in prompt order. In local sessions pass absolute paths, workspace-relative paths or public HTTP/HTTPS image URLs verbatim from the latest user message. Only use explicitly selected images; never search for files. No redirects, login credentials or Base64. Use upload:1, upload:2, etc. for current uploads or full sha256: IDs for this conversation’s uploads and successful codex_generate_image results. To edit the last image pass its result ID. Omit only for text-to-image.',
      },
      size: { type: 'string', enum: IMAGE_SIZES, description: 'Output size; defaults to auto.' },
      quality: { type: 'string', enum: IMAGE_QUALITIES, description: 'Output quality; defaults to auto.' },
    },
    output: {
      schema: attachmentSchema,
      render(_args, attachment) {
        return [
          { type: 'text', text: `Generated one image with Codex (${IMAGE_MODEL}). Attachment ID for edits: ${attachment.attachmentId}` },
          { type: 'image', attachment },
        ]
      },
    },
    async execute(args, exec) {
      if (exec.agent === undefined) throw new ToolContextUnavailableError('Generating an image requires a DSH conversation.')
      return generate(args, exec)
    },
  })))
}
