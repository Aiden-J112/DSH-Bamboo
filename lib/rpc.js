// 浏览器 ⇄ Host 的控制通道：设置页读状态、选会话、重新扫描。
//
// 复用 DSH 自带的 RPC 信封（client-request / server-response），这样客户端可以
// 直接用 `ctx.connection.rpc.call(channel, endpoint, payload, signal)`，不必自己拼协议。
// 信任栅栏交给 ctx.connection.requestRejection：401/403 都由宿主统一判定。

const ENDPOINT_PATTERN = /^[A-Za-z0-9_$.-]+$/
const INVALID_RPC_ID = 'invalid-request'
const BODY_LIMIT = 64 * 1024

function endpointFromPath(channel, pathname) {
  if (!pathname.startsWith(`${channel}/`)) return undefined
  const endpoint = pathname.slice(channel.length + 1)
  if (endpoint.split('/').some((segment) => segment === '' || segment === '.' || segment === '..' || !ENDPOINT_PATTERN.test(segment))) {
    return undefined
  }
  return endpoint
}

function respond(rpcId, result) {
  return new Response(JSON.stringify({ type: 'server-response', rpcId, result }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function fail(rpcId, code, message) {
  return respond(rpcId, { ok: false, error: { code, message, details: { issues: [{ message }] } } })
}

/**
 * @param {string} channel 形如 `/dsh-bamboo`
 * @param {(endpoint: string, payload: unknown) => Promise<unknown>} handler
 */
export function createRpcHandler(channel, handler) {
  return {
    async fetch(request) {
      const endpoint = endpointFromPath(channel, new URL(request.url).pathname)
      if (request.method !== 'POST' || endpoint === undefined) {
        return new Response('not found', { status: 404 })
      }
      const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
      if (mediaType !== 'application/json') {
        return new Response('content type must be application/json', { status: 415 })
      }

      let body
      try {
        body = await request.json()
      } catch {
        return new Response('body is not JSON', { status: 400 })
      }

      const rpcId = typeof body?.rpcId === 'string' ? body.rpcId : INVALID_RPC_ID
      const method = typeof body?.method === 'string' ? body.method : null
      if (rpcId === INVALID_RPC_ID || method === null) {
        return fail(rpcId, 'bad-request', 'invalid client-request message')
      }
      if (method !== endpoint) {
        return fail(rpcId, 'bad-request', `method ${JSON.stringify(method)} does not match endpoint ${JSON.stringify(endpoint)}`)
      }

      try {
        return respond(rpcId, await handler(endpoint, body.payload))
      } catch (error) {
        return fail(rpcId, 'internal', error?.message ?? String(error))
      }
    },
  }
}

/** node:http 请求 → fetch handler → node:http 响应，行为与宿主 /api 通道一致。 */
export async function bridgeToHttp(req, res, fetchHandler, maxBodyBytes = BODY_LIMIT) {
  const abort = new AbortController()
  res.on('close', () => {
    if (!res.writableEnded) abort.abort()
  })

  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBodyBytes) {
    res.writeHead(413, { connection: 'close' })
    res.end()
    req.destroy()
    return
  }

  const chunks = []
  let received = 0
  for await (const chunk of req) {
    received += chunk.length
    if (received > maxBodyBytes) {
      res.writeHead(413, { connection: 'close' })
      res.end()
      req.destroy()
      return
    }
    chunks.push(chunk)
  }

  const init = {
    method: req.method ?? 'GET',
    headers: Object.fromEntries(Object.entries(req.headers).filter(([, value]) => typeof value === 'string')),
    signal: abort.signal,
  }
  if (chunks.length > 0) init.body = Buffer.concat(chunks)

  const response = await fetchHandler.fetch(new Request(`http://${req.headers.host ?? '127.0.0.1'}${req.url}`, init))
  res.writeHead(response.status, Object.fromEntries(response.headers.entries()))
  if (response.body === null) {
    res.end()
    return
  }
  for await (const chunk of response.body) {
    if (!res.write(chunk)) {
      await new Promise((resolve) => {
        const done = () => {
          res.off('drain', done)
          res.off('close', done)
          resolve()
        }
        res.once('drain', done)
        res.once('close', done)
      })
    }
    if (res.writableEnded) break
  }
  res.end()
}
