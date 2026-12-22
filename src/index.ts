import { createAsyncThunk } from '@reduxjs/toolkit'
import { addRequest, announceRequest } from './utils'
import { SagaAction } from './types'

export * from './types'
export * from './effects'
export * from './hooks'

/**
 * Creates an async thunk whose result comes from a saga instead of a payload creator.
 *
 * Connect it to a worker with `takeEveryAsync`, `takeLatestAsync` or `takeAggregateAsync`. The value
 * returned by the worker resolves the dispatched promise, an error thrown by it rejects the promise.
 * If no saga picks the action up within 30 seconds, the promise rejects.
 *
 * @example
 * const fetchUser = createSagaAction<User, string>('users/fetchUser')
 * const user = await dispatch(fetchUser('42')).unwrap()
 */
export const createSagaAction = <Returned, ThunkArg = void>(type: string): SagaAction<Returned, ThunkArg> => {
    const thunk = createAsyncThunk<Returned, ThunkArg>(
        type,
        (_, { requestId, signal }) => addRequest(requestId, signal) as Promise<Returned>,
        {
            // Adds nothing to the action. RTK calls this right before it dispatches `pending`
            getPendingMeta: ({ requestId }: { requestId: string }) => announceRequest(requestId, `${type}/pending`),
        },
    )

    return Object.assign(thunk, { type: thunk.pending.type }) as unknown as SagaAction<Returned, ThunkArg>
}
