import { Data, Effect, Schema } from "effect"
import { cachedJson } from "./cache"

export class QuoteError extends Data.TaggedError("QuoteError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

// Ranges offered by /net-price; `interval` keeps each chart at a readable point count.
// `aliases` are extra words the range option accepts (autocomplete and typed input).
// `cacheTtl` (seconds) keeps upstream responses for a quarter of a bar, capped at 15 min: the newest bar and the
// headline price move live, and a Yahoo price older than Alpaca's 15-min-delayed trade would let that trade
// replace it mid-session (see `withLatest`).
export const Ranges = {
  "1d": { label: "1D", bars: "hourly", aliases: ["day", "today"], interval: "60m", intraday: true, cacheTtl: 15 * 60 },
  "5d": { label: "5D", bars: "30-min", aliases: ["week", "5 days"], interval: "30m", intraday: true, cacheTtl: 450 },
  "1mo": { label: "1M", bars: "daily", aliases: ["month", "1 month"], interval: "1d", intraday: false, cacheTtl: 15 * 60 },
  "3mo": { label: "3M", bars: "daily", aliases: ["3 months", "quarter"], interval: "1d", intraday: false, cacheTtl: 15 * 60 },
  "6mo": { label: "6M", bars: "daily", aliases: ["6 months", "half year"], interval: "1d", intraday: false, cacheTtl: 15 * 60 },
  ytd: { label: "YTD", bars: "daily", aliases: ["year to date"], interval: "1d", intraday: false, cacheTtl: 15 * 60 },
  "1y": { label: "1Y", bars: "daily", aliases: ["year", "12 months"], interval: "1d", intraday: false, cacheTtl: 15 * 60 },
  "5y": { label: "5Y", bars: "weekly", aliases: ["5 years"], interval: "1wk", intraday: false, cacheTtl: 15 * 60 },
} as const
export type Range = keyof typeof Ranges
const RANGE_KEYS = Object.keys(Ranges) as Range[]

const normalize = (s: string) => s.toLowerCase().replace(/[\s-]/g, "")
const names = (r: Range) => [r, Ranges[r].label, ...Ranges[r].aliases].map(normalize)

/** Range whose key, label, or alias equals `input` (case and spacing ignored). */
export const parseRange = (input: string): Range | undefined => {
  const q = normalize(input)
  return RANGE_KEYS.find((r) => names(r).includes(q))
}

/** Ranges whose key, label, alias, or bar size contains `input`; all of them for an empty query. */
export const searchRanges = (input: string): Range[] => {
  const q = normalize(input)
  return RANGE_KEYS.filter((r) => [...names(r), Ranges[r].bars].some((n) => n.includes(q)))
}

const Period = Schema.Struct({ start: Schema.Number, end: Schema.Number })
const Periods = Schema.Array(Schema.Array(Period))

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
          regularMarketTime: Schema.Number,
          chartPreviousClose: Schema.Number,
          regularMarketDayHigh: Schema.optional(Schema.Number),
          regularMarketDayLow: Schema.optional(Schema.Number),
          fiftyTwoWeekHigh: Schema.optional(Schema.Number),
          fiftyTwoWeekLow: Schema.optional(Schema.Number),
          currentTradingPeriod: Schema.Struct({ pre: Period, regular: Period, post: Period }),
          // Per-day session windows; only present for intraday intervals with includePrePost.
          tradingPeriods: Schema.optional(Schema.Struct({ pre: Periods, regular: Periods, post: Periods })),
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

export type Session = "pre" | "regular" | "post" | "overnight"

/** One trading day's session windows, epoch seconds, end-exclusive. */
interface TradingDay {
  readonly pre: { readonly start: number; readonly end: number }
  readonly regular: { readonly start: number; readonly end: number }
  readonly post: { readonly start: number; readonly end: number }
}

export interface Chart {
  readonly symbol: string
  readonly name: string
  readonly currency: string
  readonly timeZone: string
  /** Newest known price; from an extended session when it traded after the regular close. */
  readonly price: number
  readonly priceTime: Date
  readonly session: Session
  /** Last regular-session price (the close outside regular hours). */
  readonly regularPrice: number
  readonly regularTime: Date
  /** Close before the first bar; baseline for the range's change. */
  readonly previousClose: number
  readonly dayHigh: number | undefined
  readonly dayLow: number | undefined
  readonly yearHigh: number | undefined
  readonly yearLow: number | undefined
  readonly points: ReadonlyArray<Point>
  readonly tradingDays: ReadonlyArray<TradingDay>
}

/**
 * Session a timestamp falls in. Uses Yahoo's per-day windows (exact on half days), else the usual
 * exchange clock: pre 4:00–9:30, regular 9:30–16:00, post 16:00–20:00, overnight 20:00–4:00.
 */
export const sessionAt = (time: Date, chart: Pick<Chart, "tradingDays" | "timeZone">): Session => {
  const t = time.getTime() / 1000
  for (const d of chart.tradingDays) {
    if (t >= d.pre.start && t < d.post.end) return t < d.regular.start ? "pre" : t < d.regular.end ? "regular" : "post"
  }
  const { hour, minute } = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: chart.timeZone, hour: "numeric", minute: "numeric", hourCycle: "h23" })
      .formatToParts(time)
      .map((p) => [p.type, Number(p.value)]),
  )
  const minutes = hour! * 60 + minute!
  return minutes < 4 * 60 ? "overnight" : minutes < 9 * 60 + 30 ? "pre" : minutes < 16 * 60 ? "regular" : minutes < 20 * 60 ? "post" : "overnight"
}

/** Uses `latest` as the headline price when it traded after the current price. */
export const withLatest = (chart: Chart, latest: Point | undefined): Chart => {
  if (!latest || latest.time <= chart.priceTime) return chart
  const session = sessionAt(latest.time, chart)
  // Anything after the regular close is extended, even inside 9:30–16:00 (half days without Yahoo windows).
  return { ...chart, price: latest.close, priceTime: latest.time, session: session === "regular" ? "post" : session }
}

/** Merges extra bars into the chart, sorted by time; Yahoo's bar wins on duplicate timestamps. */
export const withPoints = (chart: Chart, extra: ReadonlyArray<Point>): Chart => {
  if (extra.length === 0) return chart
  const byTime = new Map(extra.map((p) => [p.time.getTime(), p]))
  for (const p of chart.points) byTime.set(p.time.getTime(), p)
  return { ...chart, points: [...byTime.values()].sort((a, b) => a.time.getTime() - b.time.getTime()) }
}

const fetchJson = (url: string) =>
  Effect.gen(function* () {
    const res = yield* Effect.tryPromise({
      // Yahoo rejects requests without a browser-ish User-Agent.
      try: () => fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (net-bot)" } }),
      catch: (cause) => new QuoteError({ message: "request failed", cause }),
    })
    if (!res.ok) {
      return yield* new QuoteError({ message: `upstream HTTP ${res.status}` })
    }
    return yield* Effect.tryPromise({
      try: () => res.json(),
      catch: (cause) => new QuoteError({ message: "invalid JSON", cause }),
    })
  })

export const fetchChart = (symbol: string, range: Range, cache: KVNamespace) =>
  Effect.gen(function* () {
    const { interval, intraday, cacheTtl } = Ranges[range]
    // Pre/post-market bars only exist at intraday intervals; Yahoo has no overnight bars at all.
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}${intraday ? "&includePrePost=true" : ""}`
    const json = yield* cachedJson(cache, url, cacheTtl, fetchJson(url))
    const { meta, timestamp = [], indicators } = (yield* Schema.decodeUnknownEffect(ChartResponse)(json).pipe(
      Effect.mapError((cause) => new QuoteError({ message: "unexpected response shape", cause })),
    )).chart.result[0]

    const closes = indicators.quote[0].close
    const points: Point[] = []
    timestamp.forEach((t, i) => {
      const close = closes[i]
      if (close != null) points.push({ time: new Date(t * 1000), close })
    })

    const periods = meta.tradingPeriods
    const tradingDays: TradingDay[] = [meta.currentTradingPeriod]
    periods?.regular.forEach((day, i) => {
      const pre = periods.pre[i]?.[0]
      const regular = day[0]
      const post = periods.post[i]?.[0]
      if (pre && regular && post) tradingDays.push({ pre, regular, post })
    })

    const regularTime = new Date(meta.regularMarketTime * 1000)
    const chart: Chart = {
      symbol: meta.symbol,
      name: meta.longName ?? meta.symbol,
      currency: meta.currency,
      timeZone: meta.exchangeTimezoneName,
      price: meta.regularMarketPrice,
      priceTime: regularTime,
      session: "regular",
      regularPrice: meta.regularMarketPrice,
      regularTime,
      previousClose: meta.chartPreviousClose,
      dayHigh: meta.regularMarketDayHigh,
      dayLow: meta.regularMarketDayLow,
      yearHigh: meta.fiftyTwoWeekHigh,
      yearLow: meta.fiftyTwoWeekLow,
      points,
      tradingDays,
    }
    return intraday ? withLatest(chart, points.at(-1)) : chart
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
