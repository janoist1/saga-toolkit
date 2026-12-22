# Changelog

## [2.6.0] - 2026-12-22
### Fixed
- `takeAggregateAsync`: aborting the first caller no longer rejects everyone who shares its run (regression in 2.5.0). The worker is cancelled only when all callers have aborted.
- `takeAggregateAsync`: an action dispatched right after an `abort()` no longer joins the aborted run. This made effects that abort on cleanup fail in React StrictMode.
- `takeAggregateAsync`: different `Map`, `Set`, `File`, `FormData`, `NaN`/`null` or function-containing args no longer share a result. Args that only differ in key order now do.
- `takeAggregateAsync`: cancelling the watcher right after a dispatch no longer leaves joined promises pending forever.
- Two watchers on the same saga action: the first one serves it again. In 2.5.0 neither ran, and the promise rejected after 30 seconds.
- Workers now run for actions that have a `requestId` but no waiting promise, such as `fetchUser.fulfilled` or a regular `createAsyncThunk`. They used to be skipped silently, leaking an internal entry each time.
- Cancelling a watcher while `pending` is being dispatched rejects the promise immediately, not after 30 seconds with a misleading "not picked up" error.
- Redux Toolkit 2: `fetchUser.settled` exists at runtime (it was only in the types), and `fetchUser(arg, { signal })` respects the signal.
- Type declarations no longer import the undeclared `redux` package, which failed to resolve with pnpm.

### Changed
- Every cancellation now rejects with `name: 'AbortError'` and sets `meta.aborted`. The message is still "Aborted".
- `useSagaActions`: args that accept `undefined` are optional, and the `{ signal }` config of RTK 2 can be passed.
- `takeAggregateAsync` runs with less overhead, and no watchdog timer is created for actions that a saga picks up immediately.
- The package no longer bundles part of redux 4.
- Public functions have documentation comments that show up in editors.
- CI also runs the type check and tests against Redux Toolkit 2 with React 19.

### Deprecated
- `SagaActionFromCreator`: it resolves to `any`. Use `SagaPendingAction`.

## [2.5.0] - 2026-07-17
### Added
- **Type-safe effect overloads**: `takeEveryAsync` / `takeLatestAsync` / `takeAggregateAsync` now also accept the saga action creator itself — `takeEveryAsync(fetchUser, saga)` — inferring the worker's action type *and* enforcing its return type automatically (no more manual `SagaActionFromCreator` annotations).
- `putAsync` is now generic — `yield* putAsync(action())` returns the typed result.
- New `SagaPendingAction<C>` type helper and `AbortablePromise<T>` type.
- `useSagaActions` promises now expose the thunk's **`abort()`** so cancellation is reachable from components.
- CI workflow: lint + tests + build on Node 20/22, plus a **Redux Toolkit 2.x** compatibility job (the RTK 2 peer range is now actually tested).
- Test coverage for `useSagaActions` (jsdom + Testing Library).

### Fixed
- **Cancellation now truly propagates from the promise to the saga**: calling `promise.abort()` cancels the running worker saga (the README claimed this, but it was not implemented).
- **Unhandled actions no longer hang forever**: if no saga picks up a dispatched saga action within 30s, its promise rejects with an actionable error message pointing at the missing watcher registration.
- **`takeAggregateAsync` deduplicates per argument**: actions with different `meta.arg` no longer receive each other's results (matches the documented "identical actions" behavior). A same-tick race where concurrent dispatches could each start their own run is also fixed.
- **Extra `...args` support was broken**: the action was passed *last* to the worker (redux-saga convention) while the wrapper expected it *first* — any effect used with extra args crashed or hung. Arguments now follow the documented `(action, ...args)` order.
- Workers watching plain (non-saga) actions no longer crash — they run without promise bridging instead.
- `takeAggregateAsync`: non-JSON-serializable args (circular structures, functions…) no longer collide on a lossy `String(arg)` key — objects/functions deduplicate by identity, everything else opts out of deduplication, so distinct args can never receive each other's results.
- `takeLatestAsync`: superseding a request in the same tick no longer leaks its internal registry entry (and watchdog timer) permanently — the worker's cleanup now also covers cancellation while it is still waiting for request registration.
- `useSagaActions`: plain (non-thunk) action creators are returned as-is instead of being wrapped in a promise (their declared types were already claiming this).
- TTL watchdog timers are cleared as soon as a request completes, and `unref`ed in Node.js so they don't keep SSR/test processes alive.
- `useSagaActions` types resolved to `never` under **Redux Toolkit 2** (the `AsyncThunk<infer R, infer A, any>` pattern breaks with RTK 2's types — broken since 2.3.x): `Returned`/`ThunkArg` are now read structurally off the `fulfilled`/`pending` creators, verified against both RTK 1 and RTK 2.

### Changed
- Packaging: added `sideEffects: false` (tree-shaking); ESM consumers now get `index.d.mts` through a properly split `exports` → `types` condition; added the `./package.json` export.
- Inlined the ~10-line deferred helper, removing the *undeclared* runtime dependency on `@redux-saga/deferred` (previously it worked only because tsup happened to bundle it).
- Dev/test stack: React 18 + react-redux 8 + Testing Library locally (the oldest supported peer line), RTK 2.x covered in CI.

## [2.4.0] - 2026-07-17
### Changed
- Extended `peerDependencies` to support **React 19** (`^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0.0`). Fixes ERESOLVE install errors in React 19 projects (#6).
- Bumped `@types/react` to `^19.0.0` in `devDependencies`.

## [2.2.7] - 2026-01-17
### Fixed
- **Critical Fix**: Resolved a regression where `takeLatestAsync` would hang indefinitely if the previous action's request was already cleaned up (e.g., via TTL).
- Updated internal request lookups in effects to use non-blocking `getRequestSync`.

## [2.2.6] - 2026-01-17
### Fixed
- Updated `peerDependencies` to support **Redux Toolkit 2.0** (`^1.9.5 || ^2.0.0`).

## [2.2.5] - 2026-01-17
### Added
- New effect: `takeAggregateAsync` for request de-duplication (multiple identical actions share the same promise).
- Restored `SagaActionFromCreator` type helper for better TypeScript ergonomics in worker sagas.
- Comprehensive TypeScript examples in README.
- `bindActionCreators` usage recommendation in README and Example App.

### Changed
- Refactored Example App to use **Vite**, **React 18**, and **TypeScript**.
- Improved worker saga typing using `SagaActionFromCreator`.

## [2.2.4] - 2026-01-17
### Fixed
- **Critical Memory Leak**: Refactored `takeLatestAsync` to use a loop-based `fork`/`cancel` pattern, eliminating internal task accumulation.
- **Resource Cleanup**: Added 30-second TTL auto-cleanup for unhandled actions in the internal request register.
- Regression tests for memory leak verification.

## [2.1.x] -> [2.2.3]
### Changed
- Modernized build system to **tsup**.
- Migration to **Vitest** for testing.
- Full TypeScript conversion of the core library.
- Improved error handling and cancellation propagation.
