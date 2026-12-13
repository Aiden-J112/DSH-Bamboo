// 设置页 RPC 的信任栅栏。
//
// 优先复用 DSH 自己的 `connection.requestRejection`：401/403 都由宿主判定，
// 这样「本机浏览器带 cookie」和「局域网设备」的规则跟 /api 完全一致。
// 没有 connection 服务时退回最小判定：只放行回环 Host 且同源。

/**
 * @param {object|null} connection DSH 的 connection 服务（可能为 undefined）
 * @param {object} request node:http 请求（只需要 headers）
 * @returns {{ allowed: true } | { allowed: false, status: number, reason: string }}
 */
export function fenceRequest(connection, request) {
  const headers = request?.headers ?? {}
  const host = typeof headers.host === 'string' ? headers.host : null

  if (connection !== undefined && connection !== null && typeof connection.requestRejection === 'function') {
    try {
      // 必须以方法形式调用：内部读 this.trustedHosts / this.browserAuth，
      // 抽成裸函数会丢 this，结果被兜底成 403，浏览器自己也进不来。
      const rejection = connection.requestRejection(request)
      if (rejection === undefined) return { allowed: true }
      return { allowed: false, status: rejection, reason: rejection === 401 ? 'unauthenticated' : 'forbidden' }
    } catch (error) {
      return { allowed: false, status: 403, reason: `connection-error:${error?.message ?? error}` }
    }
  }

  if (host === null) return { allowed: false, status: 403, reason: 'missing-host' }
  const hostname = host.split(':')[0]
  if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '::1') {
    return { allowed: false, status: 403, reason: 'non-loopback-host' }
  }
  if (headers['sec-fetch-site'] === 'cross-site') {
    return { allowed: false, status: 403, reason: 'cross-site' }
  }
  const origin = headers.origin
  if (origin === undefined) return { allowed: true }
  try {
    return new URL(origin).host === host
      ? { allowed: true }
      : { allowed: false, status: 403, reason: 'origin-mismatch' }
  } catch {
    return { allowed: false, status: 403, reason: 'origin-invalid' }
  }
}
