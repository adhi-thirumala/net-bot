import { makeSlashCommand, makeStringOption, register } from "discord-hono"

// Registers the global /net-price slash command (with an optional autocompleted `range`). Rerun after changes:
// `bun run register`. Reads DISCORD_APPLICATION_ID and DISCORD_TOKEN from env (bun auto-loads .env).
declare const process: { env: Record<string, string | undefined>; exit(code: number): never }

const res = await register(
  [
    makeSlashCommand("net-price", "Current $NET (Cloudflare) stock price with a chart").options([
      makeStringOption("range", "Chart range: day, 5D (default), month, 3M, 6M, YTD, 1Y, 5Y").autocomplete(true),
    ]),
  ],
  process.env.DISCORD_APPLICATION_ID,
  process.env.DISCORD_TOKEN,
)
if (!res.ok) process.exit(1)
