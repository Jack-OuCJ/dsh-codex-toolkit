import { spawn } from 'node:child_process'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

const targets = new Map([['sparse', 6], ['auto', 12], ['dense', 24]])
const maxFrames = 24
const maxSeconds = 60
const maxBytes = 256 * 1024 * 1024
export function mediaEnv() {
  const paths = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
  return { PATH: [...paths, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].join(delimiter) }
}
const input = [
  '-protocol_whitelist', 'fd', '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegts,flv,wav,mp3,aac,flac,ogg,aiff,opus,amr',
  '-max_alloc', '134217728', '-max_pixels', '33554432', '-threads', '2', '-i', 'fd:',
]

// A regular file on stdin allows seeking even when MP4 metadata is at the end.
// Never give a demuxer the file protocol, a caller-supplied path or a URL.
async function run(file, command, args, limit, signal) {
  signal.throwIfAborted()
  const source = await open(file, 'r')
  try {
    signal.throwIfAborted()
    return await new Promise((resolve, reject) => {
      const env = mediaEnv()
      const child = spawn(command, args, { stdio: [source.fd, 'pipe', 'ignore', 'pipe'], env, windowsHide: true })
      const output = []
      const index = []
      let failure
      const stop = error => {
        failure ??= error
        child.kill('SIGKILL')
      }
      const cancel = () => stop(signal.reason)
      signal.addEventListener('abort', cancel, { once: true })
      const collect = (stream, chunks, remaining) => {
        stream.on('error', () => stop(new Error('Failed to read media output.')))
        stream.on('data', chunk => {
          remaining -= chunk.length
          if (remaining < 0) stop(new Error('Decoded media exceeds the limit. Choose a shorter interval or fewer frames.'))
          else chunks.push(chunk)
        })
      }
      collect(child.stdout, output, limit)
      collect(child.stdio[3], index, 4096)
      child.on('error', () => { failure ??= new Error(`Cannot launch ${command}. Install FFmpeg with ffprobe.`) })
      child.on('close', code => {
        signal.removeEventListener('abort', cancel)
        if (failure) reject(failure)
        else if (code !== 0) reject(new Error(`${command} cannot read this media. Check the file format and FFmpeg fd protocol support.`))
        else resolve({ data: Buffer.concat(output), index: Buffer.concat(index).toString() })
      })
    })
  } finally {
    await source.close()
  }
}

const seconds = value => `${Number(value.toFixed(3))}s`
const text = value => ({ type: 'input_text', text: value })

function wav(pcm) {
  const header = Buffer.alloc(44)
  header.write('RIFF')
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(24000, 24)
  header.writeUInt32LE(48000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm]).toString('base64')
}

async function decode(file, opts, signal) {
  const probe = await run(file, 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type:stream_disposition=attached_pic', '-of', 'json', ...input], 65536, signal)
  const { streams, format } = JSON.parse(probe.data.toString())
  const duration = Number(format?.duration)
  const start = opts.start_time ?? 0
  const requested = opts.end_time ?? duration
  const end = Math.min(duration, requested, start + maxSeconds)
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Media has no readable duration.')
  if (start >= end) throw new Error('Selected interval is outside the media duration.')
  const video = opts.kind === 'video'
  const hasAudio = streams.some(s => s.codec_type === 'audio')
  if (!video && !hasAudio) throw new Error('No audio track in this file.')
  if (video && !streams.some(s => s.codec_type === 'video' && !s.disposition?.attached_pic)) throw new Error('No video track in this file.')
  const length = end - start
  const args = ['-nostdin', '-v', 'error', '-ss', start.toFixed(6), '-t', length.toFixed(6), ...input, '-t', length.toFixed(6), '-threads', '2']
  const content = []
  let audio = hasAudio ? 'disabled' : 'no track'
  if (hasAudio && (!video || opts.include_audio !== false)) {
    const { data } = await run(file, 'ffmpeg', [...args, '-map', '0:a:0', '-af', 'aresample=24000:async=1:first_pts=0', '-ac', '1', '-f', 's16le', 'pipe:1'], maxSeconds * 48000, signal)
    if (!data.length && !video) throw new Error('No audio samples in the selected interval.')
    audio = data.length ? `included (${seconds(data.length / 48000)})` : 'no samples'
    if (data.length) content.push(text(`Audio starts at ${seconds(start)} in the source.`), { type: 'input_audio', audio_url: `data:audio/wav;base64,${wav(data)}` })
  }
  let frames = 0
  if (video) {
    const interval = opts.fps ? Math.min(length, Math.max(1 / opts.fps, length / maxFrames)) : length / targets.get(opts.sampling ?? 'auto')
    // FFmpeg writes the exact packet timestamp and JPEG byte length to a separate pipe.
    const filter = `select='gte(t,selected_n*${interval})',scale=w='min(iw,1024)':h='min(ih,1024)':force_original_aspect_ratio=decrease:force_divisible_by=2`
    const { data, index } = await run(file, 'ffmpeg', [...args, '-map', '0:V:0', '-vf', filter, '-frames:v', String(maxFrames),
      '-fps_mode', 'passthrough', '-c:v', 'mjpeg', '-q:v', '4', '-stats_mux_pre', 'pipe:3', '-stats_mux_pre_fmt', '{t} {size}', '-f', 'mjpeg', 'pipe:1'], 8 * 1024 * 1024, signal)
    let offset = 0
    for (const line of index.trim().split('\n')) {
      const [time, size] = line.split(' ').map(Number)
      if (!Number.isFinite(time) || !Number.isSafeInteger(size) || size <= 0 || offset + size > data.length) throw new Error('Missing or incomplete video frames.')
      const image = data.toString('base64', offset, offset + size)
      content.push(text(`Frame at ${seconds(start + time)} in the source.`), { type: 'input_image', image_url: `data:image/jpeg;base64,${image}` })
      offset += size
      frames++
    }
    if (offset !== data.length) throw new Error('Incomplete frame index.')
  }
  const summary = `Interval ${seconds(start)}–${seconds(end)} of ${seconds(duration)}; frames: ${frames}; audio: ${audio}; truncated: ${end < requested ? 'yes' : 'no'}.`
  return { content: [text(summary), ...content], summary }
}

/** Decode only bytes already authorized by DSH. No paths or URLs are accepted. */
export async function prepareMedia(bytes, options, signal) {
  signal?.throwIfAborted()
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxBytes) throw new Error('Expected nonempty media up to 256 MiB.')
  const { kind, start_time: start = 0, end_time: end, fps, sampling = 'auto', include_audio: audio } = options
  if (!['audio', 'video'].includes(kind) || !targets.has(sampling) || (audio !== undefined && typeof audio !== 'boolean')) throw new Error('Invalid media options.')
  if (!Number.isFinite(start) || start < 0 || (end !== undefined && (!Number.isFinite(end) || end <= start))) throw new Error('Invalid time interval.')
  if (fps !== undefined && (!Number.isFinite(fps) || fps <= 0 || fps > 30)) throw new Error('Expected 0 < fps <= 30.')
  const timeout = AbortSignal.timeout(90000)
  const abort = signal ? AbortSignal.any([signal, timeout]) : timeout
  const dir = await mkdtemp(join(tmpdir(), 'codex-media-'))
  const file = join(dir, 'input')
  try {
    await writeFile(file, bytes, { mode: 0o600, flag: 'wx', signal: abort })
    return await decode(file, options, abort)
  } catch (error) {
    abort.throwIfAborted()
    throw error
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
