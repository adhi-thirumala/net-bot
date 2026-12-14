import { DOWN, UP } from "./chart"
import { type Chart, Ranges, type Range, type Session, dailyChanges, signed } from "./stock"

const RECENT_DAYS = 5

const SESSION_LABELS: Record<Exclude<Session, "regular">, string> = {
  pre: "🌅 pre-market",
  post: "🌆 after hours",
  overnight: "🌙 overnight",
}

const money = (n: number | undefined) => (n === undefined ? "—" : n.toFixed(2))

/**
 * Embed for /net-price. `daily` is a daily-interval chart (drives day change and the per-day table);
 * `chart` is the requested range (drives the range change). They are the same object for daily ranges.
 */
export const quoteEmbed = (chart: Chart, daily: Chart, range: Range, image: string | undefined) => {
  const days = dailyChanges(daily)
  const today = days.at(-1)
  const rangeChange = chart.price - chart.previousClose
  const rangePercent = (rangeChange / chart.previousClose) * 100
  const dayFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: daily.timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  })

  const weekdayFmt = new Intl.DateTimeFormat("en-US", { timeZone: chart.timeZone, weekday: "short" })

  const recent = days
    .slice(-RECENT_DAYS)
    .reverse()
    .map((d) => `${d.change >= 0 ? "🟢" : "🔴"} \`${dayFmt.format(d.time).padEnd(11)} ${d.close.toFixed(2).padStart(8)}  ${`${signed(d.changePercent)}%`.padStart(7)}\``)
    .join("\n")

  const dayLine = today
    ? `${today.change >= 0 ? "📈" : "📉"} ${signed(today.change)} (${signed(today.changePercent)}%) on ${dayFmt.format(today.time)}`
    : ""
  const headline =
    chart.session === "regular"
      ? `**${money(chart.price)} ${chart.currency}**  ${dayLine}`
      : `**${money(chart.price)} ${chart.currency}**  ${SESSION_LABELS[chart.session]} (${signed((chart.price / chart.regularPrice - 1) * 100)}% vs ${weekdayFmt.format(chart.regularTime)} close)\n` +
        `${money(chart.regularPrice)} close  ${dayLine}`

  return {
    title: `$${chart.symbol} · ${chart.name}`,
    url: `https://finance.yahoo.com/quote/${encodeURIComponent(chart.symbol)}`,
    description: headline,
    color: Number.parseInt(((today?.change ?? rangeChange) >= 0 ? UP : DOWN).slice(1), 16),
    fields: [
      {
        name: `${Ranges[range].label} change`,
        value: `${signed(rangeChange)} (${signed(rangePercent)}%)`,
        inline: true,
      },
      { name: "Day range", value: `${money(daily.dayLow)} – ${money(daily.dayHigh)}`, inline: true },
      { name: "52W range", value: `${money(daily.yearLow)} – ${money(daily.yearHigh)}`, inline: true },
      ...(recent ? [{ name: `Last ${Math.min(RECENT_DAYS, days.length)} trading days`, value: recent }] : []),
    ],
    ...(image ? { image: { url: image } } : {}),
    footer: { text: "Data: Yahoo Finance, Alpaca · prices may be delayed" },
    timestamp: new Date().toISOString(),
  }
}
