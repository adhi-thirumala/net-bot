import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "net-bot",
		compatibilityDate: "2026-12-01",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
		env: {
			// Discord app credentials, read by discord-hono; set with `cf workers secrets update`, locally via .env.
			// Public key verifies requests; app ID + bot token edit deferred replies.
			DISCORD_PUBLIC_KEY: bindings.secret(),
			DISCORD_APPLICATION_ID: bindings.secret(),
			DISCORD_TOKEN: bindings.secret(),
			// Alpaca market data keys (extended + overnight prices); same setup as above
			ALPACA_KEY_ID: bindings.secret(),
			ALPACA_SECRET_KEY: bindings.secret(),
		},
	},
});
