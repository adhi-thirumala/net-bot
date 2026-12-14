import { Data, Effect, Schema } from "effect"
import { cachedJson } from "./cache"
import { type Chart, type Point, type Range, Ranges, sessionAt, withLatest, withPoints } from "./stock"

export class AlpacaError extends Data.TaggedError("AlpacaError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export interface AlpacaKeys {
  readonly keyId: string
  readonly secretKey: string
}

// Alpaca Market Data API: https://docs.alpaca.markets/us/docs/historical-stock-data-1
// Since Dec 6 2026 the SIP carries the NMS overnight session (9 pm–4 am ET). The free plan gets it 15 min delayed.
const BASE = "https://data.alpaca.markets/v2/stocks"

// Bar sizes matching Yahoo's intervals for the intraday ranges.
const TIMEFRAMES: Partial<Record<Range, string>> = { "1d": "1Hour", "5d": "30Min" }

// Reach back to the overnight session that precedes the first Yahoo bar (4 am ET back to 8 pm ET).
const OVERNIGHT_LOOKBACK_MS = 8 * 60 * 60 * 1000

const BarsResponse = Schema.Struct({
  bars: Schema.optional(Schema.NullOr(Schema.Array(Schema.Struct({ t: Schema.String, c: Schema.Number })))),
})
const LatestTradeResponse = Schema.Struct({ trade: Schema.Struct({ t: Schema.String, p: Schema.Number }) })

// The delayed trade advances continuously; keep it for KV's minimum TTL.
const LATEST_TRADE_TTL_SECONDS = 60

const fetchJson = (keys: AlpacaKeys, url: string) =>
  Effect.gen(function* () {
    const res = yield* Effect.tryPromise({
      try: () =>
        fetch(url, { headers: { "APCA-API-KEY-ID": keys.keyId, "APCA-API-SECRET-KEY": keys.secretKey } }),
      catch: (cause) => new AlpacaError({ message: "request failed", cause }),
    })
    if (!res.ok) {
      return yield* new AlpacaError({ message: `upstream HTTP ${res.status}: ${yield* Effect.promise(() => res.text())}` })
    }
    return yield* Effect.tryPromise({
      try: () => res.json(),
      catch: (cause) => new AlpacaError({ message: "invalid JSON", cause }),
    })
  })

/** GET `url` as `schema`, through the cache (keyed by URL; it carries no credentials). */
const get = <S extends Schema.Top>(keys: AlpacaKeys, cache: KVNamespace, url: string, ttlSeconds: number, schema: S) =>
  cachedJson(cache, url, ttlSeconds, fetchJson(keys, url)).pipe(
    Effect.flatMap((json) =>
      Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError((cause) => new AlpacaError({ message: "unexpected response shape", cause })),
      ),
    ),
  )

/** All-session SIP bars since `start`. One page: the intraday ranges stay far below the 10000 limit. */
const fetchBars = (keys: AlpacaKeys, cache: KVNamespace, symbol: string, range: Range, timeframe: string, start: Date) =>
  get(
    keys,
    cache,
    `${BASE}/${encodeURIComponent(symbol)}/bars?timeframe=${timeframe}&start=${start.toISOString()}&feed=sip&limit=10000`,
    Ranges[range].cacheTtl,
    BarsResponse,
  ).pipe(Effect.map(({ bars }) => (bars ?? []).map((b): Point => ({ time: new Date(b.t), close: b.c }))))

const fetchLatestTrade = (keys: AlpacaKeys, cache: KVNamespace, symbol: string) =>
  get(
    keys,
    cache,
    `${BASE}/${encodeURIComponent(symbol)}/trades/latest?feed=delayed_sip`,
    LATEST_TRADE_TTL_SECONDS,
    LatestTradeResponse,
  ).pipe(Effect.map(({ trade }): Point => ({ time: new Date(trade.t), close: trade.p })))

/**
 * Adds what Yahoo lacks: overnight bars on intraday ranges, and the latest extended-hours trade as the headline
 * price. Any Alpaca failure falls back to the Yahoo-only chart.
 */
export const withAlpaca = (chart: Chart, range: Range, keys: AlpacaKeys, cache: KVNamespace) => {
  const timeframe = TIMEFRAMES[range]
  const first = chart.points[0]
  return Effect.all(
    [
      timeframe && first
        ? fetchBars(keys, cache, chart.symbol, range, timeframe, new Date(first.time.getTime() - OVERNIGHT_LOOKBACK_MS))
        : Effect.succeed([]),
      fetchLatestTrade(keys, cache, chart.symbol),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    // Yahoo already covers pre/post; take only the overnight bars it is missing.
    Effect.map(([bars, latest]) =>
      withLatest(withPoints(chart, bars.filter((p) => sessionAt(p.time, chart) === "overnight")), latest),
    ),
    Effect.timeout("5 seconds"),
    Effect.catch((e) => Effect.logError("alpaca failed, using Yahoo only", e).pipe(Effect.as(chart))),
  )
}
