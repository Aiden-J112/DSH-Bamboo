import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const script = readFileSync(new URL('../../client/client.js', import.meta.url), 'utf8')

export function mountSettingsCard(rpc) {
  let Settings
  let nextHook
  let refresh
  const hooks = []
  const react = {
    createElement(tag, props, ...children) {
      return typeof tag === 'function' ? tag(props) : { tag, props, children }
    },
    useState(initial) {
      const index = nextHook++
      if (!(index in hooks)) hooks[index] = initial
      return [hooks[index], value => {
        hooks[index] = typeof value === 'function' ? value(hooks[index]) : value
      }]
    },
    useRef(initial) {
      const index = nextHook++
      return hooks[index] ??= { current: initial }
    },
    useCallback(fn) { return fn },
    useEffect(fn) {
      const index = nextHook++
      if (!(index in hooks)) hooks[index] = fn()
    },
  }
  const load = ({ factory }) => factory(() => react).apply({
    connection: { rpc },
    slots: {
      inject: (_slot, fn) => fn(),
      register: (_options, component) => { Settings = component },
    },
  })
  runInNewContext(script, {
    window: { __ModuleLoader__: { load } },
    setInterval: fn => { refresh = fn; return 1 },
    clearInterval() {},
  })
  const tree = () => {
    nextHook = 0
    return Settings()
  }
  tree()
  return { tree, render: () => JSON.stringify(tree()), refresh: () => refresh() }
}
