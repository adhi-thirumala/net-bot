import { Data, Effect, Schema } from "effect"

export class QuoteError extends Data.TaggedError("QuoteError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

// Ranges offered by /net-price; `interval` keeps each chart at a readable point count.
export const Ranges = {
  "1d": { label: "1D", interval: "5m", intraday: true },
  "5d": { label: "5D", interval: "30m", intraday: true },
  "1mo": { label: "1M", interval: "1d", intraday: false },
  "3mo": { label: "3M", interval: "1d", intraday: false },
  "6mo": { label: "6M", interval: "1d", intraday: false },
  ytd: { label: "YTD", interval: "1d", intraday: false },
  "1y": { label: "1Y", interval: "1d", intraday: false },
  "5y": { label: "5Y", interval: "1wk", intraday: false },
} as const
export type Range = keyof typeof Ranges
export const isRange = (s: string): s is Range => Object.hasOwn(Ranges, s)

// Yahoo Finance chart endpoint: public, no API key.
const ChartResponse = Schema.Struct({
  chart: Schema.Struct({
    result: Schema.NonEmptyArray(
      Schema.Struct({
        meta: Schema.Struct({
          symbol: Schema.String,
          currency: Schema.String,
          exchangeTimezoneName: Schema.String,
          longName: Schema.optional(Schema.String),
          regularMarketPrice: Schema.Number,
          chartPreviousClose: Schema.Number,
          regularMarketDayHigh: Schema.optional(Schema.Number),
          regularMarketDayLow: Schema.optional(Schema.Number),
          fiftyTwoWeekHigh: Schema.optional(Schema.Number),
          fiftyTwoWeekLow: Schema.optional(Schema.Number),
        }),
        // Absent when the range has no bars yet (e.g. 1d before the open).
        timestamp: Schema.optional(Schema.Array(Schema.Number)),
        indicators: Schema.Struct({
          quote: Schema.NonEmptyArray(Schema.Struct({ close: Schema.Array(Schema.NullOr(Schema.Number)) })),
        }),
      }),
    ),
  }),
})

export interface Point {
  readonly time: Date
  readonly close: number
}

export interface Chart {
  readonly symbol: string
  readonly name: string
  readonly currency: string
  readonly timeZone: string
  readonly price: number
  /** Close before the first bar; baseline for the range's change. */
  readonly previousClose: number
  readonly dayHigh: number | undefined
  readonly dayLow: number | undefined
  readonly yearHigh: number | undefined
  readonly yearLow: number | undefined
  readonly points: ReadonlyArray<Point>
}

export const fetchChart = (symbol: string, range: Range) =>
  Effect.gen(function* () {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${Ranges[range].interval}&range=${range}`
    const res = yield* Effect.tryPromise({
      // Yahoo rejects requests without a browser-ish User-Agent.
      try: () => fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (net-bot)" } }),
      catch: (cause) => new QuoteError({ message: "request failed", cause }),
    })
    if (!res.ok) {
      return yield* new QuoteError({ message: `upstream HTTP ${res.status}` })
    }
    const json = yield* Effect.tryPromise({
      try: () => res.json(),
      catch: (cause) => new QuoteError({ message: "invalid JSON", cause }),
    })
    const { meta, timestamp = [], indicators } = (yield* Schema.decodeUnknownEffect(ChartResponse)(json).pipe(
      Effect.mapError((cause) => new QuoteError({ message: "unexpected response shape", cause })),
    )).chart.result[0]

    const closes = indicators.quote[0].close
    const points: Point[] = []
    timestamp.forEach((t, i) => {
      const close = closes[i]
      if (close != null) points.push({ time: new Date(t * 1000), close })
    })

    return {
      symbol: meta.symbol,
      name: meta.longName ?? meta.symbol,
      currency: meta.currency,
      timeZone: meta.exchangeTimezoneName,
      price: meta.regularMarketPrice,
      previousClose: meta.chartPreviousClose,
      dayHigh: meta.regularMarketDayHigh,
      dayLow: meta.regularMarketDayLow,
      yearHigh: meta.fiftyTwoWeekHigh,
      yearLow: meta.fiftyTwoWeekLow,
      points,
    } satisfies Chart
  }).pipe(Effect.timeout("5 seconds"))

export interface DailyChange {
  readonly time: Date
  readonly close: number
  readonly change: number
  readonly changePercent: number
}

/** Per-bar change vs the previous close; expects a daily-interval chart. */
export const dailyChanges = (chart: Chart): DailyChange[] =>
  chart.points.map((p, i) => {
    const prev = i === 0 ? chart.previousClose : chart.points[i - 1]!.close
    return { time: p.time, close: p.close, change: p.close - prev, changePercent: (p.close / prev - 1) * 100 }
  })

export const signed = (n: number, digits = 2) => `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`
