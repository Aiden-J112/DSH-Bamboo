import { connect } from 'node:tls'

export const PSK_CIPHER = 'PSK-AES128-GCM-SHA256'

export function connectPsk({ host, port }, identity, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    let usedPsk = false
    const socket = connect({
      host, port, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', ciphers: PSK_CIPHER,
      // The sole permitted suite authenticates both peers with the USB-paired PSK.
      checkServerIdentity: () => undefined,
      rejectUnauthorized: true,
      pskCallback: () => {
        usedPsk = true
        return { identity: identity.name, psk: identity.key }
      },
    })
    const onAbort = () => socket.destroy(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    socket.on('error', () => reject(signal.aborted ? signal.reason : new Error('设备无线身份验证失败')))
    socket.once('close', () => {
      signal.removeEventListener('abort', onAbort)
      reject(signal.aborted ? signal.reason : new Error('设备关闭了无线连接'))
    })
    socket.once('secureConnect', () => {
      if (!usedPsk || !socket.authorized || socket.getCipher()?.name !== PSK_CIPHER) {
        socket.destroy(new Error('无线身份验证失败'))
        return
      }
      resolve(socket)
    })
  })
}
