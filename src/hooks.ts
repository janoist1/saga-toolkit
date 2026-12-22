import { useMemo, useRef } from 'react'
import { useDispatch, shallowEqual } from 'react-redux'
import { bindActionCreators } from '@reduxjs/toolkit'
import type { ActionCreatorsMapObject } from '@reduxjs/toolkit'
import type { AnyAsyncThunk } from './internalTypes'

/** Unwrapped thunk promise that still exposes the thunk's abort(). */
export type AbortablePromise<T> = Promise<T> & { abort: (reason?: string) => void }

// Returned/ThunkArg are read structurally off the fulfilled/pending action creators instead of
// `Thunk extends AsyncThunk<infer R, infer A, any>` — the infer pattern breaks under RTK 2's types
type ThunkReturned<Thunk extends AnyAsyncThunk> = ReturnType<Thunk['fulfilled']>['payload']
type ThunkArgOf<Thunk extends AnyAsyncThunk> = ReturnType<Thunk['pending']>['meta']['arg']
// RTK 2.7+ also accepts a config after the arg: `{ signal }`
type ThunkConfigParams<Thunk extends AnyAsyncThunk> = Parameters<Thunk> extends [unknown?, ...infer Config] ? Config : []

type BoundSagaAction<Thunk extends AnyAsyncThunk> = undefined extends ThunkArgOf<Thunk>
    ? (arg?: ThunkArgOf<Thunk>, ...config: ThunkConfigParams<Thunk>) => AbortablePromise<ThunkReturned<Thunk>>
    : (arg: ThunkArgOf<Thunk>, ...config: ThunkConfigParams<Thunk>) => AbortablePromise<ThunkReturned<Thunk>>

type HookResult<M extends ActionCreatorsMapObject> = {
    [K in keyof M]: M[K] extends AnyAsyncThunk
    ? BoundSagaAction<M[K]>
    : M[K]
}

function useShallowStable<T>(value: T): T {
    const ref = useRef(value)
    if (!shallowEqual(ref.current, value)) {
        ref.current = value
    }
    return ref.current
}

/**
 * Binds action creators to `dispatch`. Saga actions (and any other async thunk) return a promise of
 * the unwrapped result, with an `abort()` method. Plain action creators work as usual.
 *
 * The returned object is stable as long as the same action creators are passed, so it is safe to use
 * in dependency arrays.
 *
 * @example
 * const { fetchUser } = useSagaActions({ fetchUser: actions.fetchUser })
 *
 * useEffect(() => {
 *     const promise = fetchUser(id)
 *     promise.then(setUser, handleError)
 *     return () => promise.abort()
 * }, [fetchUser, id])
 */
export const useSagaActions = <M extends ActionCreatorsMapObject>(actions: M): HookResult<M> => {
    const dispatch = useDispatch()
    // Ensure the actions object is referentially stable if its content is shallowly equal
    const stableActions = useShallowStable(actions)

    return useMemo(() => {
        const bound = bindActionCreators(stableActions, dispatch)
        const wrapped: Record<string, unknown> = {}

        for (const key in bound) {
            const creator = bound[key] as (...args: unknown[]) => unknown
            wrapped[key] = (...args: unknown[]) => {
                const result = creator(...args)
                // AsyncThunk dispatch result: unwrap it but keep abort() reachable
                if (result && typeof result === 'object' && 'unwrap' in result
                    && typeof (result as { unwrap: unknown }).unwrap === 'function') {
                    const thunkResult = result as { unwrap: () => Promise<unknown>, abort?: (reason?: string) => void }
                    const promise = thunkResult.unwrap() as AbortablePromise<unknown>
                    if (typeof thunkResult.abort === 'function') {
                        promise.abort = (reason?: string) => thunkResult.abort!(reason)
                    }
                    return promise
                }
                // Plain action creators are returned as-is (already dispatched by bindActionCreators)
                return result
            }
        }
        return wrapped as HookResult<M>
    }, [stableActions, dispatch])
}
