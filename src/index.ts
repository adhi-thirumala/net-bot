import { type CommandContext, DiscordHono } from "discord-hono"
import { Data, Effect } from "effect"
import { withAlpaca } from "./alpaca"
import { renderChart } from "./chart"
import { quoteEmbed } from "./message"
import { type Range, Ranges, fetchChart, parseRange, searchRanges } from "./stock"

type AppEnv = { Bindings: Env; Variables: { range?: string } }

class DiscordApiError extends Data.TaggedError("DiscordApiError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const SYMBOL = "NET"
const DEFAULT_RANGE: Range = "5d"
const CHART_FILE = "chart.png"

/** Fills in the deferred reply; discord-hono resolves non-2xx responses instead of throwing, so check here. */
const followup = (c: CommandContext<AppEnv>, ...args: Parameters<CommandContext<AppEnv>["followup"]>) =>
  Effect.tryPromise({
    try: () => c.followup(...args),
    catch: (cause) => new DiscordApiError({ message: "request failed", cause }),
  }).pipe(
    Effect.flatMap((res) =>
      res.ok
        ? Effect.void
        : Effect.promise(() => res.text()).pipe(
            Effect.flatMap((body) => new DiscordApiError({ message: `HTTP ${res.status}: ${body}` })),
          ),
    ),
  )

// Fetches data, renders the chart, and fills in the deferred reply. A chart failure still posts the numbers.
const answerPriceCommand = (c: CommandContext<AppEnv>, range: Range) =>
  Effect.gen(function* () {
    const env = c.env
    const [chart, daily] = yield* Effect.all(
      [
        fetchChart(SYMBOL, range, env.CACHE).pipe(
          Effect.flatMap((c) =>
            withAlpaca(c, range, { keyId: env.ALPACA_KEY_ID, secretKey: env.ALPACA_SECRET_KEY }, env.CACHE),
          ),
        ),
        Ranges[range].interval === "1d" ? Effect.succeed(undefined) : fetchChart(SYMBOL, "1mo", env.CACHE),
      ],
      { concurrency: "unbounded" },
    )
    const image = yield* renderChart(chart, range).pipe(
      Effect.map((blob) => ({ blob, name: CHART_FILE })),
      Effect.catch((e) => Effect.logError("chart render failed", e).pipe(Effect.as(undefined))),
    )
    const embed = quoteEmbed(chart, daily ?? chart, range, image && `attachment://${CHART_FILE}`)
    yield* followup(c, { embeds: [embed] }, image)
  }).pipe(
    Effect.catchTag("QuoteError", (e) =>
      Effect.logError("quote failed", e).pipe(
        Effect.andThen(followup(c, `⚠️ Couldn't fetch $${SYMBOL} price right now.`)),
      ),
    ),
    Effect.catch((e) => Effect.logError("price command failed", e)),
  )

// Verifies signatures (DISCORD_PUBLIC_KEY), answers PING and GET health checks, and routes by command name.
// `Variables` holds the parsed command options (discord-hono exposes them as `c.var.<option>`).
export default new DiscordHono<AppEnv>().autocomplete(
  "net-price",
  (c) =>
    c.resAutocomplete(
      searchRanges(String(c.focused?.value ?? "")).map((r) => ({
        name: `${Ranges[r].label} · ${Ranges[r].bars} bars${r === DEFAULT_RANGE ? " (default)" : ""}`,
        value: r,
      })),
    ),
  (c) => {
    // Autocomplete allows free text, so accept aliases ("month", "6m") and reject anything else.
    const requested = c.var.range
    const range = requested === undefined ? DEFAULT_RANGE : parseRange(requested)
    if (!range) {
      const valid = Object.values(Ranges)
        .map((r) => r.label)
        .join(", ")
      return c.flags("EPHEMERAL").res(`Unknown range \`${requested}\`. Pick one of: ${valid}.`)
    }
    // Two upstream fetches plus a chart render can exceed Discord's 3s window, so defer and edit later.
    return c.resDefer((c) => Effect.runPromise(answerPriceCommand(c, range)))
  },
)
