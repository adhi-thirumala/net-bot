import { Effect } from "effect"
import { Hono } from "hono"
import { renderChart } from "./chart"
import { InteractionType, ResponseType, editOriginalResponse, executeWebhook, verifySignature } from "./discord"
import { quoteEmbed } from "./message"
import { type Range, Ranges, fetchChart, isRange } from "./stock"

type AppEnv = { Bindings: Env }

interface Interaction {
  type: number
  application_id: string
  token: string
  data?: { name: string; options?: ReadonlyArray<{ name: string; value: unknown }> }
}

const SYMBOL = "NET"
const DEFAULT_RANGE: Range = "1mo"
const WEEKLY_RANGE: Range = "5d"
const CHART_FILE = "chart.png"

// Fetches data and renders the /net-price message. A chart failure still returns the numbers.
const priceMessage = (range: Range) =>
  Effect.gen(function* () {
    const [chart, daily] = yield* Effect.all(
      [fetchChart(SYMBOL, range), Ranges[range].interval === "1d" ? Effect.succeed(undefined) : fetchChart(SYMBOL, "1mo")],
      { concurrency: "unbounded" },
    )
    const image = yield* renderChart(chart, range).pipe(
      Effect.map((data) => ({ filename: CHART_FILE, data })),
      Effect.catch((e) => Effect.logError("chart render failed", e).pipe(Effect.as(undefined))),
    )
    const embed = quoteEmbed(chart, daily ?? chart, range, image && `attachment://${CHART_FILE}`)
    return { payload: { embeds: [embed] }, attachments: image ? [image] : [] }
  }).pipe(
    Effect.catchTag("QuoteError", (e) =>
      Effect.logError("quote failed", e).pipe(
        Effect.as({ payload: { content: `⚠️ Couldn't fetch $${SYMBOL} price right now.` }, attachments: [] }),
      ),
    ),
  )

// Fills in the deferred reply to /net-price.
const answerPriceCommand = (interaction: Interaction, range: Range) =>
  priceMessage(range).pipe(
    Effect.andThen(({ payload, attachments }) =>
      editOriginalResponse(interaction.application_id, interaction.token, payload, attachments),
    ),
    Effect.catch((e) => Effect.logError("price command failed", e)),
  )

// Posts the /net-price message with the week's chart to the channel behind DISCORD_WEBHOOK_URL.
const postWeeklyUpdate = (webhookUrl: string) =>
  priceMessage(WEEKLY_RANGE).pipe(
    Effect.andThen(({ payload, attachments }) => executeWebhook(webhookUrl, payload, attachments)),
    Effect.catch((e) => Effect.logError("weekly update failed", e)),
  )

const app = new Hono<AppEnv>()

app.get("/", (c) => c.text("net-bot ok"))

app.post("/", async (c) => {
  const body = await c.req.text()
  const program = Effect.gen(function* () {
    yield* verifySignature(
      c.env.DISCORD_PUBLIC_KEY,
      c.req.header("X-Signature-Ed25519") ?? "",
      c.req.header("X-Signature-Timestamp") ?? "",
      body,
    )
    const interaction = JSON.parse(body) as Interaction

    if (interaction.type === InteractionType.PING) {
      return c.json({ type: ResponseType.PONG })
    }
    if (interaction.type === InteractionType.APPLICATION_COMMAND && interaction.data?.name === "net-price") {
      const requested = interaction.data.options?.find((o) => o.name === "range")?.value
      const range = typeof requested === "string" && isRange(requested) ? requested : DEFAULT_RANGE
      // Two upstream fetches plus a chart render can exceed Discord's 3s window, so defer and edit later.
      c.executionCtx.waitUntil(Effect.runPromise(answerPriceCommand(interaction, range)))
      return c.json({ type: ResponseType.DEFERRED_CHANNEL_MESSAGE })
    }
    return c.json({ error: "unknown interaction" }, 400)
  }).pipe(Effect.catchTag("InvalidSignature", () => Effect.succeed(c.text("invalid request signature", 401))))

  return Effect.runPromise(program)
})

export default {
  fetch: app.fetch,
  // Cron trigger (see cloudflare.config.ts): the weekly Friday post.
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(Effect.runPromise(postWeeklyUpdate(env.DISCORD_WEBHOOK_URL)))
  },
} satisfies ExportedHandler<Env>
