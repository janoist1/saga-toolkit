import { call, race } from 'redux-saga/effects'
import { Request, SagaWorker, Deferred } from './types'

/** Registry entry of a dispatched saga action, from its `pending` action until it settles. */
export interface BridgedRequest extends Request {
    requestId: string
    /** Type of the `pending` action, the only action that may be matched with this entry */
    type: string
}

/** Entry whose thunk is already waiting for the result. */
export type RegisteredRequest = BridgedRequest & Required<Pick<Request, 'deferred' | 'signal'>>

const requests = new Map<string, BridgedRequest>()

// How long a dispatched action may wait for a saga to pick it up before its promise is rejected
const UNHANDLED_TIMEOUT = 30000

// Same shape RTK itself rejects with on `promise.abort()`, so reducers see `meta.aborted: true`
// no matter which side stopped the work
export const ABORTED = Object.freeze({ name: 'AbortError', message: 'Aborted' })

export const createDeferred = <T = unknown>(): Deferred<T> => {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

/** Called right before `pending` is dispatched, so effects can tell saga actions from any other action. */
export const announceRequest = (requestId: string, type: string) => {
    const request: BridgedRequest = { requestId, type }
    requests.set(requestId, request)

    // RTK calls addRequest in this same tick, unless a reducer or middleware threw on `pending`
    Promise.resolve().then(() => {
        if (!request.deferred) requests.delete(requestId)
    })
}

/** Called right after `pending` was dispatched. The returned promise settles with the saga's outcome. */
export const addRequest = (requestId: string, signal: AbortSignal): Promise<unknown> => {
    const request = requests.get(requestId)

    // The worker was cancelled while `pending` was still being dispatched
    if (!request) return Promise.reject(ABORTED)

    const deferred = createDeferred()
    request.deferred = deferred
    request.signal = signal

    if (request.handled) {
        request.onAdd?.(request)
        return deferred.promise
    }

    // Reject (instead of hanging forever) if no saga picks the action up in time
    const timer = setTimeout(() => {
        requests.delete(requestId)
        deferred.reject(new Error(
            `[saga-toolkit] Action "${request.type}" was not picked up by any saga within ${UNHANDLED_TIMEOUT / 1000}s. ` +
            'Did you forget to register it with takeEveryAsync / takeLatestAsync / takeAggregateAsync in your root saga?',
        ))
    }, UNHANDLED_TIMEOUT)
    // Don't keep a Node.js process (SSR, tests) alive just for this watchdog
    if (typeof timer === 'object') {
        (timer as { unref?: () => void }).unref?.()
    }
    request.timer = timer

    return deferred.promise
}

/** Finds the request awaiting this action. Any other action (plain, fulfilled, regular thunk…) has none. */
export const findRequest = (action: unknown): BridgedRequest | undefined => {
    const { type, meta } = (action ?? {}) as { type?: unknown, meta?: { requestId?: string } }
    const request = meta?.requestId === undefined ? undefined : requests.get(meta.requestId)
    return request?.type === type ? request : undefined
}

/** True if another watcher took this action first; a request is served by one worker only. */
export const isClaimed = (request: BridgedRequest) => Boolean(request.handled && !request.deferred)

/** Marks the request as handled. Yield the result to get the request once its thunk is waiting for it. */
export const pickUp = (request: BridgedRequest): RegisteredRequest | Promise<RegisteredRequest> => {
    request.handled = true
    clearTimeout(request.timer)

    return request.deferred
        ? request as RegisteredRequest
        : new Promise(resolve => { request.onAdd = resolve as (request: Request) => void })
}

/** Drops the request from the registry. If it has not settled yet, it rejects as aborted. */
export const release = (request: BridgedRequest) => {
    clearTimeout(request.timer)
    request.deferred?.reject(ABORTED)
    requests.delete(request.requestId)
}

/** Runs the worker and settles `deferred` with its outcome. Aborting `signal` cancels the worker. */
export function* execute(saga: SagaWorker, args: unknown[], deferred: Deferred, signal: AbortSignal): Generator<unknown, void, unknown> {
    if (signal.aborted) {
        deferred.reject(ABORTED)
        return
    }

    let onAbort!: () => void
    const aborted = new Promise<true>(resolve => { onAbort = () => resolve(true) })
    signal.addEventListener('abort', onAbort, { once: true })

    try {
        const winner = (yield race({
            result: call(saga, ...args),
            aborted: call(() => aborted),
        })) as { result?: unknown, aborted?: true }

        if (!winner.aborted) deferred.resolve(winner.result)
    } catch (error) {
        deferred.reject(error)
    } finally {
        signal.removeEventListener('abort', onAbort)
        // No-op if settled above, so this only takes effect when the worker was aborted or cancelled
        deferred.reject(ABORTED)
    }
}

/** Connects a worker saga to the promise of the action that triggered it. */
export const wrap = (saga: SagaWorker) => function* (action: unknown, ...rest: unknown[]): Generator<unknown, void, unknown> {
    const request = findRequest(action)

    if (!request) {
        // Nobody is awaiting this action, so run the worker without promise bridging
        yield saga(action, ...rest)
        return
    }

    if (isClaimed(request)) return

    // The try block also covers the wait in pickUp: a worker can be cancelled there too
    // (e.g. when takeLatestAsync gets a newer action in the same tick)
    try {
        const { deferred, signal } = (yield pickUp(request)) as RegisteredRequest
        yield* execute(saga, [action, ...rest], deferred, signal)
    } finally {
        release(request)
    }
}

/** @internal */
export const _clearInternalState = () => {
    for (const request of requests.values()) {
        clearTimeout(request.timer)
    }
    requests.clear()
}

/** @internal */
export const _getInternalState = () => ({
    requests,
    size: requests.size,
})
