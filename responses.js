const URL = 'https://chatgpt.com/backend-api/codex/responses'
const MAX_REQUEST = 64 * 1024 * 1024
const MAX_STREAM = 8 * 1024 * 1024

// Only errors constructed here may cross the tool boundary. In particular, JSON
// parse errors and provider messages can contain fragments of the submitted media.
class MediaError extends Error {}

function result(response, done, deltas) {
  const final = response?.output?.flatMap(item => item.type === 'message' ? item.content ?? [] : [])
    .filter(part => part.type === 'output_text' && typeof part.text === 'string')
    .map(part => part.text).join('\n')
  const text = (final || done.join('\n') || deltas.join('')).trim()
  if (!text) throw new MediaError('Codex returned no analysis text.')
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0
  const input_tokens = count(response?.usage?.input_tokens)
  const output_tokens = count(response?.usage?.output_tokens)
  const total_tokens = count(response?.usage?.total_tokens) || input_tokens + output_tokens
  return { text, usage: { input_tokens, output_tokens, total_tokens } }
}

async function readEvents(response, signal) {
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const done = [], deltas = [], data = []
  let bytes = 0, pending = ''
  try {
    if (Number(response.headers.get('content-length')) > MAX_STREAM) throw new MediaError('Codex media response is too large.')
    for (;;) {
      signal?.throwIfAborted()
      const chunk = await reader.read()
      signal?.throwIfAborted()
      bytes += chunk.value?.byteLength ?? 0
      if (bytes > MAX_STREAM) throw new MediaError('Codex media response is too large.')
      pending += decoder.decode(chunk.value, { stream: !chunk.done })
      // Hold a trailing CR across chunk boundaries so a split CRLF is one newline.
      const end = chunk.done ? pending.length : pending.endsWith('\r') ? pending.length - 1 : pending.length
      const lines = pending.slice(0, end).split(/\r\n|\r|\n/u)
      if (chunk.done) lines.push('')
      else pending = lines.pop() + pending.slice(end)
      for (const line of lines) {
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
        if (line !== '' || !data.length) continue
        const payload = data.join('\n')
        data.length = 0
        if (payload === '[DONE]') throw new MediaError('Codex media stream ended before completion.')
        const event = JSON.parse(payload)
        switch (event.type) {
          case 'response.output_text.delta':
            if (typeof event.delta === 'string') deltas.push(event.delta)
            break
          case 'response.output_text.done':
            if (typeof event.text === 'string') done.push(event.text)
            break
          case 'response.completed':
            if (!event.response?.error && (!event.response?.status || event.response.status === 'completed')) {
              return result(event.response, done, deltas)
            }
            throw new MediaError('Codex media analysis did not complete.')
          case 'error':
          case 'response.failed':
          case 'response.incomplete':
            throw new MediaError('Codex media analysis did not complete.')
        }
      }
      if (chunk.done) throw new MediaError('Codex media stream ended before completion.')
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

/** One subscription request. Never replay a request after an uncertain outcome. */
export async function analyzeMedia({ auth, model, prompt, content, signal, send = fetch }) {
  try {
    signal?.throwIfAborted()
    const body = JSON.stringify({
      model, stream: true, store: false,
      instructions: 'Analyze the supplied media. Answer in the user’s language.',
      input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }, ...content] }],
    })
    if (Buffer.byteLength(body) > MAX_REQUEST) throw new MediaError('Codex media request is too large. Select a shorter interval or fewer frames.')
    const response = await send(URL, {
      method: 'POST', redirect: 'error', signal, body,
      headers: {
        Authorization: `Bearer ${auth.token}`, 'ChatGPT-Account-ID': auth.accountId,
        'Content-Type': 'application/json', Accept: 'text/event-stream',
      },
    })
    if (!response.ok || signal?.aborted) {
      void response.body?.cancel().catch(() => {})
      throw new MediaError(`Codex media request failed (HTTP ${Number(response.status)}).`)
    }
    return await readEvents(response, signal)
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Codex media request was cancelled.', 'AbortError')
    if (error instanceof MediaError) throw error
    throw new Error('Could not read a complete Codex media response. Usage may have been charged; no retry was sent.')
  }
}
