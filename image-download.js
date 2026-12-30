import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'

// Exclude special-use networks, including transition mechanisms that embed IPv4.
const reserved = new BlockList()
for (const [base, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['2620:4f:8000::', 48], ['3ffe::', 16], ['3fff::', 20],
]) reserved.addSubnet(base, bits, isIP(base) === 4 ? 'ipv4' : 'ipv6')
reserved.addAddress('168.63.129.16') // Azure platform endpoint
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

function isPublic(address) {
  if (isIP(address) === 4) return !reserved.check(address)
  return isIP(address) === 6 && !address.includes('%') && globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6')
}

async function publicAddress(host) {
  if (!isIP(host) && (!host.includes('.') || /(?:^|\.)(?:localhost|local|internal|arpa|onion)\.?$/iu.test(host))) throw new Error()
  const records = isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true })
  if (!records.length || !records.every(({ address }) => isPublic(address))) throw new Error()
  return records[0].address
}

async function readUrl(source, limit, signal) {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error()
  if (!/^https?:\/\/[^@/?#\\\s]+(?:[/?#]|$)/iu.test(source)) throw new Error()
  const url = new URL(source)
  if (url.username || url.password || url.port === '0') throw new Error()
  const host = url.hostname.replace(/^\[|\]$/gu, '')
  const address = await publicAddress(host)
  signal.throwIfAborted()
  const client = url.protocol === 'https:' ? https : http
  const response = await new Promise((resolve, reject) => {
    // Use the vetted IP directly, not another lookup or a shared/proxy agent.
    client.get({
      hostname: address, port: url.port, path: url.pathname + url.search,
      servername: isIP(host) ? '' : host, rejectUnauthorized: true,
      headers: { Host: url.host }, agent: false, signal,
    }, resolve).on('error', reject)
  })
  const declared = response.headers['content-length']
  if (response.statusCode !== 200 || Number(declared) > limit) {
    response.destroy()
    throw new Error()
  }
  const chunks = []
  let size = 0
  for await (const chunk of response) {
    size += chunk.length
    if (size > limit) throw new Error()
    chunks.push(chunk)
  }
  if (!size || (declared !== undefined && size !== Number(declared))) throw new Error()
  return Buffer.concat(chunks, size)
}

export async function downloadImage(source, limit, parentSignal) {
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(15_000)])
  let onAbort
  try {
    signal.throwIfAborted()
    // Node cancels HTTP via signal, but dns.lookup cannot itself be interrupted.
    const canceled = new Promise((_, reject) => {
      onAbort = reject
      signal.addEventListener('abort', onAbort, { once: true })
    })
    const data = await Promise.race([readUrl(source, limit, signal), canceled])
    signal.throwIfAborted()
    return data
  } catch {
    if (parentSignal.aborted) throw new DOMException('Image download canceled.', 'AbortError')
    if (signal.aborted) throw new Error('Image download timed out.')
    throw new Error('Could not download a selected image. Use a direct public HTTP or HTTPS image URL within the size limit.')
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
