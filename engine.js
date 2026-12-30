// Codex Images request and auth adaptation, based on pi-codex-image-gen v0.2.2 (MIT).
export const PROVIDER = 'openai-codex'
export const IMAGE_MODEL = 'gpt-image-2'
export const IMAGE_URL = 'https://chatgpt.com/backend-api/codex/images/generations'
const EDIT_URL = 'https://chatgpt.com/backend-api/codex/images/edits'
export const IMAGE_SIZES = ['auto', '1024x1024', '1536x1024', '1024x1536']
export const IMAGE_QUALITIES = ['auto', 'low', 'medium', 'high']
export const MAX_PROMPT_LENGTH = 32_000

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const MAX_RESPONSE_BYTES = 36 * 1024 * 1024
const AUTH_CLAIM = 'https://api.openai.com/auth'

function readOAuth(record) {
  const grant = record?.kind === 'grant' ? record.payload : undefined
  if (grant?.type !== 'oauth' || typeof grant.access !== 'string' || !grant.access ||
    typeof grant.refresh !== 'string' || !grant.refresh || !Number.isFinite(grant.expires)) return undefined
  return grant
}

/** Adapt only the existing Codex grant; pi-ai rechecks freshness inside the DSH record lock. */
export function dshOAuthStore(credentials, key) {
  return {
    async read(providerId, options) {
      if (providerId !== PROVIDER) return undefined
      options?.signal?.throwIfAborted()
      return readOAuth(await credentials.readRecord(key))
    },
    async modify(providerId, mutate, options) {
      if (providerId !== PROVIDER) throw new TypeError('Unexpected provider in Codex credential store')
      options?.signal?.throwIfAborted()
      const record = await credentials.modifyRecord(key, async (current) => {
        options?.signal?.throwIfAborted()
        const grant = readOAuth(current)
        if (grant === undefined) return undefined
        const replacement = await mutate(grant)
        if (replacement === undefined) return undefined
        const next = { kind: 'grant', payload: JSON.parse(JSON.stringify(replacement)) }
        if (readOAuth(next) === undefined) throw new TypeError('Invalid replacement Codex grant')
        return next
      })
      return readOAuth(record)
    },
  }
}

/** Resolve only an OAuth-backed account; never accept an ambient or override API key. */
export function oauthRequestAuth(resolution) {
  const token = resolution?.source === 'OAuth' ? resolution.auth?.apiKey : undefined
  if (typeof token !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/u.test(token)) return undefined
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
    const accountId = claims?.[AUTH_CLAIM]?.chatgpt_account_id
    // The token claim selects the upstream account; it is not a local authorization decision.
    if (typeof accountId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/u.test(accountId)) return { token, accountId }
    return undefined
  } catch (_unreadableTokenClaim) {
    return undefined
  }
}

const failure = (code, message) => ({ ok: false, code, message })

function statusFailure(status, editing) {
  if (status === 401) return failure('CODEX_IMAGE_AUTH_FAILED', 'Codex rejected the existing login. Check Settings → Models → OpenAI Codex.')
  if (status === 403) return failure('CODEX_IMAGE_ACCESS_DENIED', 'Codex refused image access. Check whether image generation is available for this account and workspace.')
  if (status === 429) return failure('CODEX_IMAGE_LIMIT', 'Codex reached an image or usage limit. Check your Codex usage before trying again.')
  if (status >= 500) return failure('CODEX_IMAGE_OUTCOME_UNKNOWN', `Codex image service returned HTTP ${status}. Generation may have started; no retry was sent.`)
  if (editing) return failure('CODEX_IMAGE_EDIT_REJECTED', `Codex rejected image editing (HTTP ${status}). Check editing support and inputs. No retry or text-only request was sent.`)
  return failure('CODEX_IMAGE_REJECTED', `Codex rejected the image request (HTTP ${status}). Check the prompt and options; no retry was sent.`)
}

async function readBody(response, maxBytes) {
  if (response.body === null) return ''
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body.cancel().catch(() => undefined)
    return undefined
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return chunks.join('') + decoder.decode()
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return undefined
      }
      chunks.push(decoder.decode(value, { stream: true }))
    }
  } finally {
    reader.releaseLock()
  }
}

function pngFromResponse(body, maxImageBytes) {
  let base64
  try {
    base64 = JSON.parse(body)?.data?.[0]?.b64_json
  } catch (_invalidImageJson) {
    return undefined
  }
  if (typeof base64 !== 'string' || base64.length > 4 * Math.ceil(maxImageBytes / 3) ||
    base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(base64)) return undefined
  const image = Buffer.from(base64, 'base64')
  if (image.length > maxImageBytes || !image.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return undefined
  return image
}

/** Send one bounded generation request to the fixed Codex endpoint; never retry after dispatch. */
export async function generateCodexPng(chosen, auth, { signal, maxImageBytes, send = fetch }) {
  signal.throwIfAborted()
  try {
    const editing = chosen.images !== undefined
    const response = await send(editing ? EDIT_URL : IMAGE_URL, {
      method: 'POST', redirect: 'error', signal,
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'ChatGPT-Account-ID': auth.accountId,
        originator: 'pi',
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ model: IMAGE_MODEL, prompt: chosen.prompt, background: 'auto', size: chosen.size, quality: chosen.quality, images: chosen.images }),
    })
    if (!response.ok) {
      // Provider errors can echo input or secrets; retain only the HTTP status.
      if (response.body !== null) await response.body.cancel().catch(() => undefined)
      return statusFailure(response.status, editing)
    }
    const bodyLimit = Math.min(MAX_RESPONSE_BYTES, 4 * Math.ceil(maxImageBytes / 3) + 32 * 1024)
    const body = await readBody(response, bodyLimit)
    signal.throwIfAborted()
    if (body === undefined) return failure('CODEX_IMAGE_RESPONSE_TOO_LARGE', 'Codex returned an image response larger than the DSH attachment limit.')
    const png = pngFromResponse(body, maxImageBytes)
    return png === undefined
      ? failure('CODEX_IMAGE_INVALID_RESULT', 'Codex returned no usable PNG. No image was saved and no retry was sent.')
      : { ok: true, png }
  } catch (_transportFailure) {
    signal.throwIfAborted()
    return failure('CODEX_IMAGE_OUTCOME_UNKNOWN', 'The Codex image request did not return a complete response. It may have consumed quota; no retry was sent.')
  }
}
