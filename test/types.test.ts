/* eslint-disable require-yield */
// Compile-time checks: `npm run typecheck` fails if any of these types change
import { createAsyncThunk } from '@reduxjs/toolkit'
import { describe, it, expectTypeOf } from 'vitest'
import { createSagaAction, putAsync, takeEveryAsync, takeLatestAsync, takeAggregateAsync, useSagaActions } from '../src/index'
import type { AbortablePromise, SagaActionFromCreator, SagaPendingAction } from '../src/index'

interface User { id: string }

const fetchUser = createSagaAction<User, string>('types/fetchUser')
const refresh = createSagaAction<User[]>('types/refresh')
const search = createSagaAction<User[], string | undefined>('types/search')
const regular = createAsyncThunk('types/regular', async (id: number) => ({ count: id }))
const plain = (value: number) => ({ type: 'types/plain', payload: value })

describe('types', () => {
    it('worker sagas receive a typed action', () => {
        expectTypeOf<SagaPendingAction<typeof fetchUser>['meta']['arg']>().toEqualTypeOf<string>()
        // Deprecated helper: must stay `any`, a stricter type would break existing code
        expectTypeOf<SagaActionFromCreator<typeof fetchUser>>().toBeAny()

        for (const effect of [takeEveryAsync, takeLatestAsync, takeAggregateAsync] as (typeof takeEveryAsync)[]) {
            effect(fetchUser, function* (action) {
                expectTypeOf(action.meta.arg).toEqualTypeOf<string>()
                return { id: action.meta.arg }
            })
            // @ts-expect-error the worker must return a User
            effect(fetchUser, function* () { return 42 })
        }
    })

    it('putAsync infers the result', () => {
        const saga = function* () {
            const user = yield* putAsync(fetchUser('1'))
            expectTypeOf(user).toEqualTypeOf<User>()
        }
        expectTypeOf(saga).toBeFunction()
    })

    it('useSagaActions keeps args and results', () => {
        const useBound = () => {
            const actions = useSagaActions({ fetchUser, refresh, search, regular, plain })

            expectTypeOf(actions.fetchUser('1')).toEqualTypeOf<AbortablePromise<User>>()
            expectTypeOf(actions.regular(1)).toEqualTypeOf<AbortablePromise<{ count: number }>>()
            expectTypeOf(actions.plain).toEqualTypeOf<typeof plain>()
            // @ts-expect-error the arg is required
            actions.fetchUser()
            // @ts-expect-error wrong arg type
            actions.fetchUser(1)

            actions.refresh()
            actions.refresh(undefined)
            actions.search()
            actions.search('term')
        }
        expectTypeOf(useBound).toBeFunction()
    })
})
