import type { AsyncThunk } from '@reduxjs/toolkit'
import type { AnyAsyncThunk, AnyFunction } from './internalTypes'

export type SagaWorker = (...args: unknown[]) => unknown

export interface Deferred<T = unknown> {
    resolve: (value: T) => void
    reject: (error: unknown) => void
    promise: Promise<T>
}

export interface Request {
    requestId?: string
    deferred?: Deferred
    /** @deprecated No longer set. Kept so that existing code using this type still compiles. */
    abort?: (reason?: string) => void
    signal?: AbortSignal
    timer?: ReturnType<typeof setTimeout>
    type?: string
    /** @deprecated Never set. Kept so that existing code using this type still compiles. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    task?: any
    onAdd?: (request: Request) => void
    handled?: boolean
}

/** Action creator returned by `createSagaAction`. */
export type SagaAction<Returned, ThunkArg = void> = AsyncThunk<Returned, ThunkArg, object>

/**
 * @deprecated Use `SagaPendingAction` instead. This type resolves to `any` when it is given a saga
 * action creator, so nothing is checked. It stays that way to keep existing code compiling.
 */
export type SagaActionFromCreator<T extends AnyFunction> = ReturnType<ReturnType<T>['pending']>

/**
 * The action your worker saga receives, with a typed `meta.arg`.
 *
 * @example
 * function* fetchUserSaga(action: SagaPendingAction<typeof fetchUser>) { … }
 */
export type SagaPendingAction<C extends AnyAsyncThunk> = ReturnType<C['pending']>
