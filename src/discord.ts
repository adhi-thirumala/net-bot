import { Data, Effect } from "effect"

// https://discord.com/developers/docs/interactions/receiving-and-responding
export const InteractionType = { PING: 1, APPLICATION_COMMAND: 2 } as const
export const ResponseType = { PONG: 1, CHANNEL_MESSAGE: 4, DEFERRED_CHANNEL_MESSAGE: 5 } as const

export class InvalidSignature extends Data.TaggedError("InvalidSignature")<{}> {}
export class DiscordApiError extends Data.TaggedError("DiscordApiError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const hexToBytes = (hex: string): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

// Discord signs `timestamp + body` with Ed25519; unverified requests must get 401.
export const verifySignature = (publicKey: string, signature: string, timestamp: string, body: string) =>
  Effect.tryPromise({
    try: async () => {
      const key = await crypto.subtle.importKey("raw", hexToBytes(publicKey), { name: "Ed25519" }, false, ["verify"])
      return crypto.subtle.verify("Ed25519", key, hexToBytes(signature), new TextEncoder().encode(timestamp + body))
    },
    catch: () => new InvalidSignature(),
  }).pipe(Effect.filterOrFail((ok) => ok, () => new InvalidSignature()))

export interface Attachment {
  readonly filename: string
  readonly data: Blob
}

// Interaction replies and channel webhooks share the same multipart message format.
const sendWebhookMessage = (
  method: "POST" | "PATCH",
  url: string,
  payload: object,
  attachments: ReadonlyArray<Attachment>,
) =>
  Effect.gen(function* () {
    const form = new FormData()
    form.set(
      "payload_json",
      JSON.stringify({ ...payload, attachments: attachments.map((a, id) => ({ id, filename: a.filename })) }),
    )
    attachments.forEach((a, i) => form.set(`files[${i}]`, a.data, a.filename))
    const res = yield* Effect.tryPromise({
      try: () => fetch(url, { method, body: form }),
      catch: (cause) => new DiscordApiError({ message: "request failed", cause }),
    })
    if (!res.ok) {
      return yield* new DiscordApiError({ message: `HTTP ${res.status}: ${yield* Effect.promise(() => res.text())}` })
    }
  })

/**
 * Fills in a deferred response. The interaction token authorizes this for 15 minutes; no bot token needed.
 * https://discord.com/developers/docs/interactions/receiving-and-responding#edit-original-interaction-response
 */
export const editOriginalResponse = (
  applicationId: string,
  interactionToken: string,
  payload: object,
  attachments: ReadonlyArray<Attachment> = [],
) =>
  sendWebhookMessage(
    "PATCH",
    `https://discord.com/api/v10/webhooks/${applicationId}/${interactionToken}/messages/@original`,
    payload,
    attachments,
  )

/**
 * Posts a new message through a channel webhook URL (Channel settings → Integrations → Webhooks).
 * Used for scheduled posts, which have no interaction token to reply to.
 * https://discord.com/developers/docs/resources/webhook#execute-webhook
 */
export const executeWebhook = (webhookUrl: string, payload: object, attachments: ReadonlyArray<Attachment> = []) =>
  sendWebhookMessage("POST", webhookUrl, payload, attachments)
