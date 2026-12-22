/* eslint-disable require-yield */
import { configureStore, createAsyncThunk, createReducer } from '@reduxjs/toolkit'
import createSagaMiddleware from 'redux-saga'
import type { Task } from 'redux-saga'
import { cancel, cancelled, delay, fork, put, take } from 'redux-saga/effects'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createSagaAction, takeEveryAsync, takeLatestAsync, takeAggregateAsync } from '../src/index'
import { _getInternalState, _clearInternalState } from '../src/utils'

const createStore = (rootSaga: () => Generator) => {
    const sagaMiddleware = createSagaMiddleware()
    const store = configureStore({
        reducer: createReducer({}, () => { }),
        middleware: (getDefaultMiddleware) => getDefaultMiddleware({
            serializableCheck: false,
            immutableCheck: false,
        }).concat(sagaMiddleware),
    })
    sagaMiddleware.run(rootSaga)
    return store
}

// Settles to a readable outcome, so a hanging promise fails the assertion instead of the test timeout
const outcome = (promise: Promise<unknown>) => {
    const state: { value: unknown } = { value: 'pending' }
    promise.then(
        value => { state.value = { ok: value } },
        (error: { message?: string }) => { state.value = { error: error.message } },
    )
    return state
}

describe('edge cases', () => {
    beforeEach(() => {
        _clearInternalState()
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    describe('takeAggregateAsync: abort() only affects the caller that asked for it', () => {
        const setup = () => {
            const action = createSagaAction<string, number>('edge/aggregateAbort')
            const stats = { started: 0, cancelled: 0 }

            function* saga(): Generator<unknown, string, unknown> {
                stats.started++
                const run = stats.started
                try {
                    yield delay(50)
                    return `run ${run}`
                } finally {
                    if (yield cancelled()) stats.cancelled++
                }
            }

            const store = createStore(function* () {
                yield takeAggregateAsync(action.pending.type, saga)
            })
            return { action, store, stats }
        }

        it('keeps the run alive for joiners when the first caller aborts', async () => {
            const { action, store, stats } = setup()
            const p1 = store.dispatch(action(1))
            const p2 = store.dispatch(action(1))
            const [r1, r2] = [outcome(p1.unwrap()), outcome(p2.unwrap())]

            await vi.advanceTimersByTimeAsync(10)
            p1.abort()
            await vi.advanceTimersByTimeAsync(100)

            expect(r1.value).toEqual({ error: 'Aborted' })
            expect(r2.value).toEqual({ ok: 'run 1' })
            expect(stats).toEqual({ started: 1, cancelled: 0 })
            expect(_getInternalState().size).toBe(0)
        })

        it('cancels the run once every caller has aborted', async () => {
            const { action, store, stats } = setup()
            const p1 = store.dispatch(action(1))
            const p2 = store.dispatch(action(1))
            const [r1, r2] = [outcome(p1.unwrap()), outcome(p2.unwrap())]

            await vi.advanceTimersByTimeAsync(10)
            p1.abort()
            p2.abort()
            await vi.advanceTimersByTimeAsync(10)

            expect(r1.value).toEqual({ error: 'Aborted' })
            expect(r2.value).toEqual({ error: 'Aborted' })
            expect(stats).toEqual({ started: 1, cancelled: 1 })
            expect(_getInternalState().size).toBe(0)
        })

        it('serves a fresh call made right after an abort in the same tick (React StrictMode)', async () => {
            const { action, store } = setup()
            const p1 = store.dispatch(action(1))
            const r1 = outcome(p1.unwrap())
            p1.abort()
            const r2 = outcome(store.dispatch(action(1)).unwrap())

            await vi.advanceTimersByTimeAsync(100)

            expect(r1.value).toEqual({ error: 'Aborted' })
            expect(r2.value).toMatchObject({ ok: expect.stringContaining('run') })
            expect(_getInternalState().size).toBe(0)
        })

        it('starts a new run when the running one has just been aborted', async () => {
            const { action, store, stats } = setup()
            const p1 = store.dispatch(action(1))
            const r1 = outcome(p1.unwrap())
            await vi.advanceTimersByTimeAsync(10)
            p1.abort()
            const p2 = store.dispatch(action(1))
            const p3 = store.dispatch(action(1))
            const [r2, r3] = [outcome(p2.unwrap()), outcome(p3.unwrap())]

            await vi.advanceTimersByTimeAsync(100)

            expect(r1.value).toEqual({ error: 'Aborted' })
            expect(r2.value).toEqual({ ok: 'run 2' })
            expect(r3.value).toEqual({ ok: 'run 2' }) // the new run is still shared
            expect(stats).toEqual({ started: 2, cancelled: 1 })
            expect(_getInternalState().size).toBe(0)
        })
    })

    describe('takeAggregateAsync: argument comparison', () => {
        const countRuns = async (args: unknown[]) => {
            const action = createSagaAction<unknown, unknown>('edge/aggregateArgs')
            let runs = 0
            const store = createStore(function* () {
                yield takeAggregateAsync(action, function* (act) {
                    runs++
                    yield delay(10)
                    return act.meta.arg
                })
            })
            const results = args.map(arg => outcome(store.dispatch(action(arg)).unwrap()))
            await vi.advanceTimersByTimeAsync(50)
            return { runs, results: results.map(r => (r.value as { ok: unknown }).ok) }
        }

        it.each([
            ['Map', new Map([['id', 1]]), new Map([['id', 2]])],
            ['Set', new Set([1]), new Set([2])],
            ['Blob', new Blob(['a']), new Blob(['b'])],
            ['nested Blob', { file: new Blob(['a']) }, { file: new Blob(['b']) }],
            ['nested function', { cb: () => 1 }, { cb: () => 2 }],
            ['NaN / null', NaN, null],
            ['Infinity / -Infinity', Infinity, -Infinity],
        ])('never mixes up different values: %s', async (_name, a, b) => {
            const { runs, results } = await countRuns([a, b])
            expect(runs).toBe(2)
            expect(results[0]).toBe(a)
            expect(results[1]).toBe(b)
        })

        class Query { constructor(public id: number) { } }

        it.each([
            ['key order', { a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 }],
            ['undefined props', { page: 1, filter: undefined }, { page: 1 }],
            ['dates', { from: new Date(0) }, { from: new Date(0) }],
            ['arrays', [1, [2, 'x']], [1, [2, 'x']]],
            ['class instances', new Query(1), new Query(1)],
            ['no argument', undefined, undefined],
        ])('shares one run between structurally equal values: %s', async (_name, a, b) => {
            expect((await countRuns([a, b])).runs).toBe(1)
        })
    })

    it('takeAggregateAsync: cancelling the watcher in the same tick must not strand joiners', async () => {
        const action = createSagaAction<string>('edge/aggregateCancel')
        let watcher!: Task
        const store = createStore(function* () {
            watcher = (yield takeAggregateAsync(action, function* () {
                yield delay(10)
                return 'done'
            })) as Task
        })

        const r1 = outcome(store.dispatch(action()).unwrap())
        const r2 = outcome(store.dispatch(action()).unwrap())
        watcher.cancel()
        await vi.advanceTimersByTimeAsync(60000)

        expect(r1.value).toEqual({ error: 'Aborted' })
        expect(r2.value).toEqual({ error: 'Aborted' })
        expect(_getInternalState().size).toBe(0)
    })

    it('rejects right away when the watcher is cancelled while `pending` is being dispatched', async () => {
        const action = createSagaAction<string>('edge/cancelDuringPending')
        const store = createStore(function* () {
            const watcher = (yield takeEveryAsync(action, function* () { return 'done' })) as Task
            yield fork(function* () {
                yield take(action.pending.type)
                yield cancel(watcher)
            })
        })

        const r = outcome(store.dispatch(action()).unwrap())
        await vi.advanceTimersByTimeAsync(10)

        expect(r.value).toEqual({ error: 'Aborted' })
        expect(_getInternalState().size).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
    })

    describe('actions that carry a requestId but are not awaiting a saga', () => {
        const effects = { takeEveryAsync, takeLatestAsync, takeAggregateAsync }

        it.each(Object.keys(effects) as (keyof typeof effects)[])('%s runs the worker for a `fulfilled` action', async (name) => {
            const action = createSagaAction<string>('edge/login')
            const seen: string[] = []
            const store = createStore(function* () {
                yield takeEveryAsync(action, function* () { return 'user' })
                yield effects[name](action.fulfilled.type, function* (act) { seen.push(act.type) })
            })

            store.dispatch(action())
            await vi.advanceTimersByTimeAsync(10)

            expect(seen).toEqual(['edge/login/fulfilled'])
            expect(_getInternalState().size).toBe(0)
        })

        it('runs the worker for a regular createAsyncThunk', async () => {
            const thunk = createAsyncThunk('edge/regular', async () => 'thunk result')
            const seen: string[] = []
            const store = createStore(function* () {
                yield takeEveryAsync(thunk.pending.type, function* (act) { seen.push(act.type) })
            })

            const r = outcome(store.dispatch(thunk()).unwrap())
            await vi.advanceTimersByTimeAsync(10)

            expect(seen).toEqual(['edge/regular/pending'])
            expect(r.value).toEqual({ ok: 'thunk result' })
            expect(_getInternalState().size).toBe(0)
        })
    })

    it('two watchers on the same action: the first one serves the request', async () => {
        const action = createSagaAction<string>('edge/twoWatchers')
        const ran: string[] = []
        const store = createStore(function* () {
            yield takeEveryAsync(action, function* () { ran.push('first'); return 'first' })
            yield takeEveryAsync(action, function* () { ran.push('second'); return 'second' })
        })

        const r = outcome(store.dispatch(action()).unwrap())
        await vi.advanceTimersByTimeAsync(10)

        expect(ran).toEqual(['first'])
        expect(r.value).toEqual({ ok: 'first' })
        expect(_getInternalState().size).toBe(0)
    })

    it('reports every kind of cancellation to reducers as aborted', async () => {
        const action = createSagaAction<string>('edge/abortedMeta')
        const rejected: { error: unknown, meta: { aborted: boolean } }[] = []
        const sagaMiddleware = createSagaMiddleware()
        const store = configureStore({
            reducer: (state: object = {}, act) => {
                if (action.rejected.match(act)) rejected.push(act)
                return state
            },
            middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(sagaMiddleware),
        })
        const root = sagaMiddleware.run(function* () {
            yield takeLatestAsync(action, function* () { yield delay(100); return 'done' })
        })

        store.dispatch(action())
        store.dispatch(action()) // supersedes the first one
        await vi.advanceTimersByTimeAsync(10)
        store.dispatch(action()).abort() // supersedes the second one, then aborts
        await vi.advanceTimersByTimeAsync(10)
        store.dispatch(action())
        await vi.advanceTimersByTimeAsync(10)
        root.cancel()
        await vi.advanceTimersByTimeAsync(10)

        expect(rejected).toHaveLength(4)
        for (const { error, meta } of rejected) {
            expect(error).toEqual({ name: 'AbortError', message: 'Aborted' })
            expect(meta.aborted).toBe(true)
        }
    })

    it('does not leak a request when a reducer throws on `pending`', async () => {
        const action = createSagaAction<string>('edge/reducerThrows')
        const store = configureStore({
            reducer: (state: object = {}, act) => {
                if (action.pending.match(act)) throw new Error('reducer failed')
                return state
            },
        })

        const r = outcome(store.dispatch(action()).unwrap())
        await vi.advanceTimersByTimeAsync(10)

        expect(r.value).toEqual({ error: 'reducer failed' })
        expect(_getInternalState().size).toBe(0)
    })

    it('exposes everything createAsyncThunk does (e.g. `settled` in RTK 2)', () => {
        const thunk = createAsyncThunk('edge/parity', async () => null)
        const action = createSagaAction('edge/parity')
        expect(Object.keys(action)).toEqual(expect.arrayContaining(Object.keys(thunk)))
    })

    it('does not schedule a watchdog timer for actions a saga has already picked up', () => {
        const action = createSagaAction<string>('edge/timers')
        const store = createStore(function* () {
            yield takeEveryAsync(action, function* () {
                yield put({ type: 'noop' })
                return 'done'
            })
        })

        store.dispatch(action())
        expect(vi.getTimerCount()).toBe(0)
    })
})
