import { connectPsk } from './wifi-psk.js'

const controller = new AbortController()
process.once('disconnect', () => controller.abort())

process.once('message', async ({ endpoint, name, keyHex }) => {
  let socket
  try {
    socket = await connectPsk(endpoint, { name, key: Buffer.from(keyHex, 'hex') }, controller.signal)
  } catch {
    if (process.connected) process.send('authentication-failed', () => process.disconnect())
    return
  }

  socket.once('close', () => {
    process.stdin.destroy()
    if (process.connected) process.disconnect()
    process.stdout.end()
  })
  process.stdout.once('error', () => socket.destroy())
  process.stdin.once('error', () => socket.destroy())
  if (process.connected) {
    process.send('connected', error => {
      if (error) socket.destroy()
      else {
        process.stdin.pipe(socket)
        socket.pipe(process.stdout)
      }
    })
  }
})
