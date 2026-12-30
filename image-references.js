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
    if (message.role === 'user') uploads = refs
    for (const ref of refs) {
      if (attachmentId.test(ref.attachmentId)) images.set(ref.attachmentId, ref)
    }
  }
  uploads.forEach((ref, i) => images.set(`upload:${i + 1}`, ref))
  return images
}

/** Resolve the whole selection before reading any image; never return a partial batch. */
export async function readReferences(ids, session, store, signal) {
  signal.throwIfAborted()
  const policy = store.imageLimits
  if (!Array.isArray(ids) || !ids.length || ids.length > 5 || ids.length > policy.maxImagesPerMessage ||
    ids.some(id => typeof id !== 'string' || !(attachmentId.test(id) || upload.test(id)))) {
    throw new Error('Select 1–5 images by upload:N or full sha256: ID within the DSH image count limit.')
  }
  let available
  try {
    available = await conversationImages(session)
  } catch {
    signal.throwIfAborted()
    throw new Error('This DSH session cannot resolve image references. No request was sent.')
  }
  signal.throwIfAborted()
  let total = 0
  const selected = ids.map(id => {
    const ref = available.get(id)
    if (!ref || !attachmentId.test(ref.attachmentId)) throw new Error('A selected image is not available in this conversation. Ask the user to attach it again.')
    if (!types.includes(ref.mediaType) || !policy.mediaTypes.includes(ref.mediaType)) {
      throw new Error('Select PNG, JPEG or WebP images supported by this DSH profile.')
    }
    if (![ref.width, ref.height].every(n => Number.isSafeInteger(n) && n > 0 && n <= policy.maxImageDimension) ||
      ref.width * ref.height > policy.maxImagePixels) {
      throw new Error('A selected image has invalid dimensions or exceeds the DSH pixel limit.')
    }
    total += ref.bytes
    if (!Number.isSafeInteger(ref.bytes) || ref.bytes <= 0 || ref.bytes > Math.min(policy.maxImageBytes, 20 * MiB) ||
      total > Math.min(policy.maxMessageImageBytes, 50 * MiB)) {
      throw new Error('Reference images exceed the size limits (20 MiB each, 50 MiB total, or lower DSH limits).')
    }
    return ref
  })
  const images = []
  for (const ref of selected) {
    try {
      // readImage verifies the digest, media type, dimensions and length against the stored image.
      const { data } = await store.readImage(ref, signal)
      signal.throwIfAborted()
      if (!(data instanceof Uint8Array) || data.byteLength !== ref.bytes) throw new Error()
      images.push({ image_url: `data:${ref.mediaType};base64,${Buffer.from(data).toString('base64')}` })
    } catch {
      signal.throwIfAborted()
      throw new Error('Could not read or verify a selected DSH image. No request was sent. Ask the user to attach it again.')
    }
  }
  return images
}
