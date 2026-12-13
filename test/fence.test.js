import test from 'node:test'
import assert from 'node:assert/strict'

import { fenceRequest } from '../lib/fence.js'

const loopback = { headers: { host: '127.0.0.1:14258' } }

test('有 connection 服务时交给宿主的 requestRejection 判定', () => {
  const connection = { requestRejection: () => undefined }
  assert.deepEqual(fenceRequest(connection, loopback), { allowed: true })
})

test('宿主返回 401 时如实转成 401，前端才能提示重新打开页面', () => {
  const connection = { requestRejection: () => 401 }
  assert.deepEqual(fenceRequest(connection, loopback), { allowed: false, status: 401, reason: 'unauthenticated' })
})

test('requestRejection 必须以方法形式调用，丢 this 会变 403', () => {
  const connection = {
    trusted: true,
    requestRejection() {
      return this.trusted === true ? undefined : 403
    },
  }
  assert.equal(fenceRequest(connection, loopback).allowed, true)
})

test('connection 抛错时拒绝而不是放行', () => {
  const connection = {
    requestRejection() {
      throw new Error('boom')
    },
  }
  const verdict = fenceRequest(connection, loopback)
  assert.equal(verdict.allowed, false)
  assert.equal(verdict.status, 403)
  assert.match(verdict.reason, /boom/)
})

test('没有 connection 服务时只放行回环 Host', () => {
  assert.equal(fenceRequest(undefined, loopback).allowed, true)
  assert.equal(fenceRequest(undefined, { headers: { host: '192.168.1.9:14258' } }).allowed, false)
  assert.equal(fenceRequest(undefined, { headers: {} }).allowed, false)
})

test('回退路径仍拦截跨站与不同源请求', () => {
  assert.equal(
    fenceRequest(undefined, { headers: { host: '127.0.0.1:14258', 'sec-fetch-site': 'cross-site' } }).allowed,
    false,
  )
  assert.equal(
    fenceRequest(undefined, { headers: { host: '127.0.0.1:14258', origin: 'http://evil.example' } }).allowed,
    false,
  )
  assert.equal(
    fenceRequest(undefined, { headers: { host: '127.0.0.1:14258', origin: 'http://127.0.0.1:14258' } }).allowed,
    true,
  )
})
