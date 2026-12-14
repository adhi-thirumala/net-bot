import { Effect } from "effect"

// KV rejects an expirationTtl below 60 seconds.
const MIN_TTL_SECONDS = 60

/**
 * JSON cached under `key`, else the result of `fetchJson`, cached for `ttlSeconds`. Failures are not cached.
 * KV problems only cost the cache: a failed read falls through to the fetch, a failed write is dropped.
 */
export const cachedJson = <E, R>(
  kv: KVNamespace,
  key: string,
  ttlSeconds: number,
  fetchJson: Effect.Effect<unknown, E, R>,
) =>
  Effect.gen(function* () {
    const hit = yield* Effect.tryPromise(() => kv.get(key, "json")).pipe(
      Effect.catch((e) => Effect.logWarning("cache read failed", key, e).pipe(Effect.as(null))),
    )
    if (hit !== null) return hit
    const json = yield* fetchJson
    yield* Effect.tryPromise(() =>
      kv.put(key, JSON.stringify(json), { expirationTtl: Math.max(ttlSeconds, MIN_TTL_SECONDS) }),
    ).pipe(Effect.catch((e) => Effect.logWarning("cache write failed", key, e)))
    return json
  })
