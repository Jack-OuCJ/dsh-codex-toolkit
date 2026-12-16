import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { prepareMedia } from '../media.js'

const skip = ['ffmpeg', 'ffprobe'].some(cmd => spawnSync(cmd, ['-version']).status !== 0) && 'Requires local FFmpeg and ffprobe'

function fixture(...args) {
  return execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', ...args, 'pipe:1'], { maxBuffer: 4 * 1024 * 1024 })
}

test('one window has absolute JPEG timestamps and a matching mono PCM WAV', { skip }, async () => {
  const bytes = fixture('-i', 'testsrc=size=160x96:rate=10:duration=4', '-f', 'lavfi', '-i', 'sine=duration=4', '-c:v', 'mpeg4', '-c:a', 'pcm_s16le', '-f', 'matroska')
  const { summary, content } = await prepareMedia(bytes, { kind: 'video', start_time: 1, end_time: 3, fps: 2 })
  assert.match(summary, /1s–3s of .*; frames: 4; audio: included \(2s\); truncated: no/)
  assert.equal(content[0].text, summary)
  assert.equal(content[2].type, 'input_audio')
  const wav = Buffer.from(content[2].audio_url.split(',')[1], 'base64')
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 24000)
  assert.equal(wav.readUInt32LE(40), 96000)
  assert.equal(wav.length, 96044)
  for (const [i, time] of [1, 1.5, 2, 2.5].entries()) {
    assert.equal(content[3 + i * 2].text, `Frame at ${time}s in the source.`)
    assert.match(content[4 + i * 2].image_url, /^data:image\/jpeg;base64,\/9j/)
  }
  const muted = await prepareMedia(bytes, { kind: 'video', end_time: 2, include_audio: false, sampling: 'sparse' })
  assert.match(muted.summary, /frames: 6; audio: disabled/)
  assert.ok(!muted.content.some(item => item.type === 'input_audio'))
})

test('silent video reports no audio, caps frames and rejects absent tracks', { skip }, async () => {
  const bytes = fixture('-i', 'color=red:size=64x64:rate=30:duration=2', '-c:v', 'mpeg4', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4')
  const { content, summary } = await prepareMedia(bytes, { kind: 'video', fps: 30 })
  assert.match(summary, /frames: 24; audio: no track/)
  assert.equal(content.filter(x => x.type === 'input_image').length, 24)
  await assert.rejects(prepareMedia(bytes, { kind: 'audio' }), /No audio track/)
  await assert.rejects(prepareMedia(bytes, { kind: 'video', start_time: 99 }), /outside/)
})

test('audio-only mode bounds the default window and reports truncation', { skip }, async () => {
  const bytes = fixture('-i', 'sine=duration=64:sample_rate=8000', '-f', 'wav')
  const { content, summary } = await prepareMedia(bytes, { kind: 'audio', start_time: 1 })
  assert.match(summary, /1s–61s of 64s; frames: 0; audio: included \(60s\); truncated: yes/)
  assert.equal(content.length, 3)
  await assert.rejects(prepareMedia(bytes, { kind: 'video' }), /No video track/)
})

test('reject playlists and malformed media without echoing input', { skip }, async () => {
  for (const data of ['ffconcat version 1.0\nfile file:///nonexistent-secret\n', '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nhttps://invalid.invalid/secret\n#EXT-X-ENDLIST\n', 'secret']) {
    await assert.rejects(prepareMedia(Buffer.from(data), { kind: 'video' }), error => /ffprobe/.test(error.message) && !error.message.includes('secret'))
  }
})

test('reject invalid controls and preserve cancellation before processing', async () => {
  const bytes = Uint8Array.of(1)
  for (const options of [{ start_time: -1 }, { end_time: NaN }, { fps: 31 }, { fps: 0 }, { sampling: '__proto__' }, { include_audio: 1 }]) {
    await assert.rejects(prepareMedia(bytes, { kind: 'video', ...options }), /Invalid|Expected/)
  }
  const reason = new Error('caller stopped')
  await assert.rejects(prepareMedia(bytes, { kind: 'audio' }, AbortSignal.abort(reason)), error => error === reason)
  const controller = new AbortController()
  const pending = prepareMedia(bytes, { kind: 'audio' }, controller.signal)
  controller.abort(reason)
  await assert.rejects(pending, error => error === reason)
})
