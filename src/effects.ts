import { put, take, fork, cancel } from 'redux-saga/effects'
import type { PutEffect, ActionPattern, ForkEffect } from 'redux-saga/effects'
import type { Task, Channel } from 'redux-saga'
// `redux` is not a dependency of this package, so its exports are imported through RTK
import { unwrapResult } from '@reduxjs/toolkit'
import type { Action, AsyncThunkAction } from '@reduxjs/toolkit'
import { argKey } from './argKey'
import type { AnyFunction, SagaActionWorker } from './internalTypes'
import type { SagaWorker, SagaAction } from './types'
import type { BridgedRequest, RegisteredRequest } from './utils'
import { ABORTED, createDeferred, execute, findRequest, isClaimed, pickUp, release, wrap } from './utils'

// Accepts either a saga action creator (listens on its `pending` type) or a regular pattern
const resolvePattern = (patternOrCreator: unknown): ActionPattern | Channel<Action> => {
    const maybeCreator = patternOrCreator as { pending?: { type?: unknown } }
    if (typeof patternOrCreator === 'function' && maybeCreator.pending && typeof maybeCreator.pending.type === 'string') {
        return maybeCreator.pending.type
    }
    return patternOrCreator as ActionPattern | Channel<Action>
}

// Helper to avoid 'takeEvery' overload issues with spread arguments.
// Note: the action is passed FIRST, extra args after — matching the declared saga signatures.
const takeEveryHelper = (patternOrChannel: ActionPattern | Channel<Action>, worker: SagaWorker, ...args: unknown[]) => fork(function* () {
    while (true) {
        const action = (yield take(patternOrChannel as unknown as ActionPattern)) as Action
        yield fork(worker as (...workerArgs: unknown[]) => unknown, action, ...args)
    }
})

/**
 * Runs the worker on every matching action and settles the dispatched promise with its outcome.
 * Calling `abort()` on the promise cancels the worker.
 *
 * Pass the action creator itself to have the action and the return value of the worker type-checked.
 *
 * @example
 * yield takeEveryAsync(fetchUser, fetchUserSaga)
 */
export function takeEveryAsync<Returned, ThunkArg>(
    creator: SagaAction<Returned, ThunkArg>,
    saga: SagaActionWorker<Returned, ThunkArg>,
    ...args: unknown[]
): ForkEffect<never>
export function takeEveryAsync<A extends Action = Action>(
    pattern: ActionPattern<A> | Channel<A>,
    saga: (action: A, ...args: unknown[]) => unknown,
    ...args: unknown[]
): ForkEffect<never>
export function takeEveryAsync(patternOrCreator: unknown, saga: AnyFunction, ...args: unknown[]): ForkEffect<never> {
    return takeEveryHelper(resolvePattern(patternOrCreator), wrap(saga as SagaWorker), ...args) as ForkEffect<never>
}

/**
 * Like `takeEveryAsync`, but a new action cancels the worker that is still running. The promise of the
 * superseded action rejects with an `AbortError`.
 *
 * @example
 * yield takeLatestAsync(searchUsers, searchUsersSaga)
 */
export function takeLatestAsync<Returned, ThunkArg>(
    creator: SagaAction<Returned, ThunkArg>,
    saga: SagaActionWorker<Returned, ThunkArg>,
    ...args: unknown[]
): ForkEffect<never>
export function takeLatestAsync<A extends Action = Action>(
    pattern: ActionPattern<A> | Channel<A>,
    saga: (action: A, ...args: unknown[]) => unknown,
    ...args: unknown[]
): ForkEffect<never>
export function takeLatestAsync(patternOrCreator: unknown, saga: AnyFunction, ...args: unknown[]): ForkEffect<never> {
    const pattern = resolvePattern(patternOrCreator)
    const worker = wrap(saga as SagaWorker)

    return fork(function* () {
        let lastTask: Task | undefined

        while (true) {
            const action = (yield take(pattern as unknown as ActionPattern)) as Action
            // Cancelling also rejects the promise of the superseded action (no-op if it has finished)
            if (lastTask) yield cancel(lastTask)
            lastTask = (yield fork(worker, action, ...args)) as Task
        }
    }) as ForkEffect<never>
}

/** One worker run whose outcome is shared by every caller that dispatched the same arg. */
const createSharedRun = (onAbandoned: () => void) => {
    const deferred = createDeferred()
    deferred.promise.catch(() => { }) // callers get the outcome through their own promises
    const controller = new AbortController()
    let callers = 0

    /** Settles the request together with the run. The run is aborted once all of its callers have aborted. */
    function* join(request: BridgedRequest): Generator<unknown, void, unknown> {
        callers++
        let registered: RegisteredRequest | undefined
        try {
            registered = (yield pickUp(request)) as RegisteredRequest
        } finally {
            if (!registered) release(request) // cancelled while waiting
        }

        const { signal, deferred: { resolve, reject } } = registered
        const leave = () => {
            release(request)
            if (--callers === 0) {
                onAbandoned()
                controller.abort()
            }
        }

        if (signal.aborted) {
            leave()
            return
        }

        signal.addEventListener('abort', leave, { once: true })
        deferred.promise.then(resolve, reject).then(() => {
            signal.removeEventListener('abort', leave)
            release(request)
        })
    }

    return { deferred, signal: controller.signal, join }
}

/**
 * Like `takeEveryAsync`, but actions dispatched with an equal arg while the worker is running share that
 * run and its result. Args are compared structurally; Map, File and similar objects by identity.
 *
 * Aborting one of the promises does not affect the others. The worker is cancelled once all are aborted.
 *
 * @example
 * yield takeAggregateAsync(refreshUser, refreshUserSaga)
 */
export function takeAggregateAsync<Returned, ThunkArg>(
    creator: SagaAction<Returned, ThunkArg>,
    saga: SagaActionWorker<Returned, ThunkArg>,
    ...args: unknown[]
): ForkEffect<never>
export function takeAggregateAsync<A extends Action = Action>(
    pattern: ActionPattern<A> | Channel<A>,
    saga: (action: A, ...args: unknown[]) => unknown,
    ...args: unknown[]
): ForkEffect<never>
export function takeAggregateAsync(patternOrCreator: unknown, saga: AnyFunction, ...args: unknown[]): ForkEffect<never> {
    const inFlight = new Map<string, ReturnType<typeof createSharedRun>>()
    const runAlone = wrap(saga as SagaWorker)

    function* wrapper(action: unknown, ...rest: unknown[]): Generator<unknown, void, unknown> {
        const request = findRequest(action)
        const key = request ? argKey((action as { meta: { arg?: unknown } }).meta.arg) : null

        if (!request || key === null) {
            yield* runAlone(action, ...rest)
            return
        }

        if (isClaimed(request)) return

        const existing = inFlight.get(key)
        if (existing) {
            yield* existing.join(request)
            return
        }

        const forget = () => {
            if (inFlight.get(key) === run) inFlight.delete(key)
        }
        const run = createSharedRun(forget)
        // Must happen before the first yield, so actions dispatched in the same tick can join
        inFlight.set(key, run)

        try {
            yield* run.join(request)
            yield* execute(saga as SagaWorker, [action, ...rest], run.deferred, run.signal)
        } finally {
            forget()
            run.deferred.reject(ABORTED) // no-op unless cancelled before the worker could start
        }
    }

    return takeEveryHelper(resolvePattern(patternOrCreator), wrapper, ...args) as ForkEffect<never>
}

/**
 * Dispatches an action from a saga and waits for its result. Throws if the action is rejected.
 *
 * @example
 * const user = yield* putAsync(fetchUser('42')) // typed as User
 */
export function* putAsync<Returned = unknown>(
    action: Action | PutEffect | AsyncThunkAction<Returned, unknown, object>,
): Generator<PutEffect | Promise<unknown>, Returned, unknown> {
    const promise = yield put(action as Action)
    const result = yield (promise as Promise<unknown>)
    return unwrapResult(result as { payload: Returned, error?: unknown, meta?: unknown }) as Returned
}
