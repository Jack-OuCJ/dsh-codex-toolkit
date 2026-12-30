import { isAbsolute } from 'node:path'
import { downloadImage } from './image-download.js'

const MiB = 1024 * 1024
const types = ['image/png', 'image/jpeg', 'image/webp']
const attachmentId = /^sha256:[a-f0-9]{64}$/u
const upload = /^upload:[1-9]\d*$/u

// Model call IDs can collide, even in one batch. The host links each result
// to the exact tool/call event; never infer provenance from ID or text alone.
function isGeneratedImage(event, message, events, start) {
  if (event.type !== 'tool/result' || event.sourceEventSeqs?.length !== 1 || message.isError ||
    message.source.kind !== 'tool' || message.source.callId !== message.toolCallId) return false
  const [seq] = event.sourceEventSeqs
  const call = events[seq - start]
  return call?.type === 'tool/call' && call.seq === seq && seq < event.seq &&
    call.data.name === 'codex_generate_image' && call.data.callId === message.toolCallId &&
    call.data.turn === event.data.turn && call.data.step === event.data.step
}

// The attachment store is shared across conversations. An ID is not authority:
// resolve it against the caller's live, projected messages before reading bytes.
async function conversationImages(session) {
  const start = session.inheritedEventCount
  if (!Number.isSafeInteger(start) || start < 0) throw new Error()
  const events = await session.readEvents(start)
  const images = new Map()
  let uploads = []
  let text = []
  for (const seq of session.surface.nodes) {
    if (seq < start) continue
    const event = events[seq - start]
    const message = session.deriveEventMessage(event)
    if (!message) continue
    if (message.role === 'tool') {
      if (!isGeneratedImage(event, message, events, start)) continue
    } else if (message.role !== 'user' || message.source.kind !== 'user') continue
    const refs = message.content.filter(block => block.type === 'image').map(block => block.attachment)
    // A follow-up with no uploads must not silently select an older picture.
    if (message.role === 'user') {
      uploads = refs
      text = message.content.filter(block => block.type === 'text').map(block => block.text)
    }
    for (const ref of refs) {
      if (attachmentId.test(ref.attachmentId)) images.set(ref.attachmentId, ref)
    }
  }
  uploads.forEach((ref, i) => images.set(`upload:${i + 1}`, ref))
  return { images, text }
}

// A model-supplied path alone isn't consent. Don't take a filename from the
// middle of another path, a URL, tool output or an earlier user turn.
function explicitlySelected(source, text) {
  // Consume separators with a complete quoted value, never split an unquoted
  // filename or URL on punctuation. A quote embedded in a name stays literal.
  const quoted = /(?:\[?@?"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`|(?:参考)?“([^”\n]+)”|<([^>\n]+)>)(?:[,，、]|(?=$|[\s\]。；！？]))/uy
  const literal = /(?:"[^"\n]*"|“[^”\n]*”|`[^`\n]*`|'[^'\n]*'|<[^>\n]*>|\S)+/uy
  for (const line of text) {
    for (let i = 0; i < line.length;) {
      if (/\s/u.test(line[i])) { i++; continue }
      quoted.lastIndex = i
      const match = quoted.exec(line)
      if (match) {
        if (match.slice(1).includes(source)) return true
        i = quoted.lastIndex
      } else {
        literal.lastIndex = i
        const [raw] = literal.exec(line)
        if (raw.replace(/^@/u, '') === source) return true
        i = literal.lastIndex
      }
    }
  }
  return false
}

function checkCancellation(signal) {
  if (!signal.aborted) return
  const timeout = signal.reason?.name === 'TimeoutError'
  throw new DOMException(timeout ? 'Image selection timed out.' : 'Image selection canceled.', timeout ? 'TimeoutError' : 'AbortError')
}

function localPath(source) {
  if (/^(?:[\\/]{2}|~)/u.test(source)) return false
  return isAbsolute(source) || !/^[a-z][a-z0-9+.-]*:/iu.test(source)
}

async function readLocal(source, local, limit, signal) {
  const { fs, workingDirectory } = local.files
  const cwd = await workingDirectory.ensure(local.agent, signal)
  const target = await fs.resolve(source, { cwd, signal })
  if (!isAbsolute(source) && !await fs.contains(await fs.resolve('.', { cwd, signal }), target)) throw new Error()
  const info = await fs.stat(target, signal)
  if (info?.type !== 'file' || info.size <= 0 || info.size > limit) throw new Error()
  return fs.readBytes(target, signal, limit)
}

async function validateExternal(data, store, limit) {
  if (!(data instanceof Uint8Array) || !data.length || data.length > limit) throw new Error()
  // Only choose a candidate from the signature. DSH validates the actual
  // bytes, dimensions and pixel budget without saving a private input copy.
  const mediaType = { 0x89: 'image/png', 0xff: 'image/jpeg', 0x52: 'image/webp' }[data[0]]
  if (!mediaType || !store.imageLimits.mediaTypes.includes(mediaType)) throw new Error()
  await store.validateImage({ data, mediaType })
  return mediaType
}

/** Resolve the whole selection before reading any image; never return a partial batch. */
export async function readReferences(ids, session, store, signal, local) {
  checkCancellation(signal)
  const policy = store.imageLimits
  if (!Array.isArray(ids) || !ids.length || ids.length > 5 || ids.length > policy.maxImagesPerMessage ||
    ids.some(id => typeof id !== 'string' || !id.trim() || /[\u0000-\u001f]/u.test(id))) {
    throw new Error('Select 1–5 images within the DSH image count limit.')
  }
  let available
  try {
    available = await conversationImages(session)
  } catch {
    checkCancellation(signal)
    throw new Error('This DSH session cannot resolve image references. No request was sent.')
  }
  checkCancellation(signal)
  const perImage = Math.min(policy.maxImageBytes, 20 * MiB)
  let remaining = Math.min(policy.maxMessageImageBytes, 50 * MiB)
  const selected = ids.map((id, index) => {
    if (!attachmentId.test(id) && !upload.test(id)) {
      const url = /^https?:\/\//iu.test(id)
      if (!local || !(url || (local.files && localPath(id))) || !explicitlySelected(id, available.text)) {
        throw new Error(`Image ${index + 1}: use a path or public HTTP(S) image URL given verbatim in the latest local user message, separated by spaces or quotes.`)
      }
      return { source: id, url }
    }
    const ref = available.images.get(id)
    if (!ref || !attachmentId.test(ref.attachmentId)) throw new Error('A selected image is not available in this conversation. Ask the user to attach it again.')
    if (!types.includes(ref.mediaType) || !policy.mediaTypes.includes(ref.mediaType)) {
      throw new Error('Select PNG, JPEG or WebP images supported by this DSH profile.')
    }
    if (![ref.width, ref.height].every(n => Number.isSafeInteger(n) && n > 0 && n <= policy.maxImageDimension) ||
      ref.width * ref.height > policy.maxImagePixels) {
      throw new Error('A selected image has invalid dimensions or exceeds the DSH pixel limit.')
    }
    remaining -= ref.bytes
    if (!Number.isSafeInteger(ref.bytes) || ref.bytes <= 0 || ref.bytes > perImage || remaining < 0) {
      throw new Error('Reference images exceed the size limits (20 MiB each, 50 MiB total, or lower DSH limits).')
    }
    return { ref }
  })
  const images = []
  for (const [index, { ref, source, url }] of selected.entries()) {
    try {
      checkCancellation(signal)
      let data, mediaType
      if (ref) {
        // readImage verifies the digest, media type, dimensions and length.
        data = (await store.readImage(ref, signal)).data
        if (!(data instanceof Uint8Array) || data.byteLength !== ref.bytes) throw new Error()
        mediaType = ref.mediaType
      } else {
        const limit = Math.min(remaining, perImage)
        if (limit <= 0) throw new Error()
        data = url ? await downloadImage(source, limit, signal) : await readLocal(source, local, limit, signal)
        checkCancellation(signal)
        mediaType = await validateExternal(data, store, limit)
        remaining -= data.length
      }
      checkCancellation(signal)
      images.push({ image_url: `data:${mediaType};base64,${Buffer.from(data).toString('base64')}` })
    } catch {
      checkCancellation(signal)
      if (source) throw new Error(`Image ${index + 1}: cannot read or validate the selected ${url ? 'URL' : 'file'}. Check access, format and size limits. No Codex request was sent.`)
      throw new Error('Could not read or verify a selected DSH image. No request was sent. Ask the user to attach it again.')
    }
  }
  return images
}
