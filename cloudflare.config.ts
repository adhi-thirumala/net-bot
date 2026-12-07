import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "net-bot",
		compatibilityDate: "2026-12-01",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
		// Weekly $NET update, Fridays 21:30 UTC: after the 4pm ET close in both EDT and EST.
		triggers: [triggers.scheduled({ schedule: "30 21 * * FRI" })],
		env: {
			// Discord app public key; set with `cf workers secrets update`, locally via .env
			DISCORD_PUBLIC_KEY: bindings.secret(),
			// Channel webhook URL the weekly update posts to (Channel settings → Integrations → Webhooks)
			DISCORD_WEBHOOK_URL: bindings.secret(),
		},
	},
});
