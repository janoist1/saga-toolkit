/* eslint-disable @typescript-eslint/no-explicit-any --
   `any` is required here: thunks are invariant in their type arguments, so `unknown` would reject
   most of them, and the values a generator receives from `yield` can't be typed */
import type { AsyncThunk } from '@reduxjs/toolkit'
import type { SagaAction, SagaPendingAction } from './types'

export type AnyAsyncThunk = AsyncThunk<any, any, any>

export type AnyFunction = (...args: any[]) => any

/** Worker saga signature enforced by the type-safe (action creator) overloads. */
export type SagaActionWorker<Returned, ThunkArg> = (
    action: SagaPendingAction<SagaAction<Returned, ThunkArg>>,
    ...args: any[]
) => Generator<any, Returned, any> | Promise<Returned>
