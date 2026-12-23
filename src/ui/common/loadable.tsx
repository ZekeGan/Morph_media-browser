import { type ComponentType, useLayoutEffect, useState } from 'react'

// R-719: a part of the app whose code comes with its first use. In place of React's `lazy` and `Suspense`: those show
// their fallback even when the code is already there, and then keep it for 300 ms. `Waiting` stands in until the code
// has come, with the part's own props; it shows nothing for the first moment (UI_RULES, loading feedback).
export function loadable<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  Waiting?: ComponentType<Props>
) {
  let loaded: ComponentType<Props> | undefined
  const preload = async () => (loaded ??= await load())

  function Loadable(props: Props) {
    const [state, setState] = useState<{ Part?: ComponentType<Props>; error?: unknown }>({
      Part: loaded,
    })
    useLayoutEffect(() => {
      if (state.Part) return
      let alive = true
      preload().then(
        (Part) => alive && setState({ Part }),
        (error: unknown) => alive && setState({ error })
      )
      return () => {
        alive = false
      }
    }, [])
    if (state.error) throw state.error
    const { Part } = state
    if (Part) return <Part {...props} />
    return Waiting ? <Waiting {...props} /> : null
  }

  return Object.assign(Loadable, { preload })
}
