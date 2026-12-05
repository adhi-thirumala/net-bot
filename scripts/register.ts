import { Ranges } from "../src/stock"

// Registers the global /net-price slash command (with an optional `range`). Rerun after changes: `bun run register`.
// Reads DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN from env (bun auto-loads .env).
declare const process: { env: Record<string, string | undefined>; exit(code: number): never }

const appId = process.env.DISCORD_APPLICATION_ID
const token = process.env.DISCORD_BOT_TOKEN
if (!appId || !token) {
  console.error("Set DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN")
  process.exit(1)
}

const res = await fetch(`https://discord.com/api/v10/applications/${appId}/commands`, {
  method: "PUT",
  headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify([
    {
      name: "net-price",
      description: "Current $NET (Cloudflare) stock price with a chart",
      type: 1,
      options: [
        {
          type: 3, // STRING
          name: "range",
          description: "Chart range (default 1M)",
          required: false,
          choices: Object.entries(Ranges).map(([value, { label }]) => ({ name: label, value })),
        },
      ],
    },
  ]),
})
console.log(res.status, await res.text())
if (!res.ok) process.exit(1)
