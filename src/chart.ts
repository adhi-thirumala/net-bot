import { Data, Effect } from "effect"
import { type Chart, Ranges, type Range, sessionAt, signed } from "./stock"

export class ChartRenderError extends Data.TaggedError("ChartRenderError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const UP = "#23a55a"
export const DOWN = "#f23f43"

const labelFormat = (range: Range, timeZone: string) =>
  new Intl.DateTimeFormat(
    "en-US",
    range === "1d"
      ? { timeZone, hour: "numeric", minute: "2-digit" }
      : range === "5d"
        ? { timeZone, weekday: "short", hour: "numeric" }
        : range === "5y"
          ? { timeZone, month: "short", year: "2-digit" }
          : { timeZone, month: "short", day: "numeric" },
  )

// QuickChart's free tier rejects charts with more than ~250 data points.
const MAX_POINTS = 200

// Chart.js v4 config rendered to PNG by QuickChart (https://quickchart.io/documentation/).
const chartConfig = (chart: Chart, range: Range) => {
  const fmt = labelFormat(range, chart.timeZone)
  const change = (chart.price / chart.previousClose - 1) * 100
  const color = change >= 0 ? UP : DOWN
  const grid = "rgba(255,255,255,0.08)"
  const text = "#b5bac1"
  // Evenly thin long series, always keeping the latest point.
  const step = Math.ceil(chart.points.length / MAX_POINTS)
  const points = chart.points.filter((_, i) => (chart.points.length - 1 - i) % step === 0)
  // Shade each run of pre/post/overnight bars; daily bars are all regular.
  const extended = points.map((p) => Ranges[range].intraday && sessionAt(p.time, chart) !== "regular")
  const sessionBoxes: Record<string, object> = {}
  extended.forEach((ext, i) => {
    if (!ext || extended[i - 1]) return
    let end = i
    while (extended[end + 1]) end++
    sessionBoxes[`extended${i}`] = {
      type: "box",
      xMin: i - 0.5,
      xMax: end + 0.5,
      backgroundColor: "rgba(255,255,255,0.05)",
      borderWidth: 0,
      drawTime: "beforeDatasetsDraw",
    }
  })
  return {
    type: "line",
    data: {
      labels: points.map((p) => fmt.format(p.time)),
      datasets: [
        {
          data: points.map((p) => p.close),
          borderColor: color,
          // Shade green above / red below the close before the range.
          fill: { value: chart.previousClose, above: `${UP}33`, below: `${DOWN}33` },
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.2,
        },
      ],
    },
    options: {
      plugins: {
        legend: { display: false },
        annotation: {
          annotations: {
            ...sessionBoxes,
            baseline: {
              type: "line",
              yMin: chart.previousClose,
              yMax: chart.previousClose,
              borderColor: "rgba(255,255,255,0.35)",
              borderDash: [4, 4],
              borderWidth: 1,
            },
          },
        },
        title: {
          display: true,
          text: `$${chart.symbol} · ${Ranges[range].label} · ${signed(change)}%`,
          color: "#f2f3f5",
          font: { size: 16 },
        },
      },
      scales: {
        x: { ticks: { color: text, maxTicksLimit: 8, maxRotation: 0 }, grid: { color: grid } },
        y: { ticks: { color: text }, grid: { color: grid } },
      },
    },
  }
}

export const renderChart = (chart: Chart, range: Range) =>
  Effect.gen(function* () {
    const res = yield* Effect.tryPromise({
      try: () =>
        fetch("https://quickchart.io/chart", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            version: "4",
            width: 800,
            height: 400,
            devicePixelRatio: 2,
            backgroundColor: "#2b2d31",
            format: "png",
            chart: chartConfig(chart, range),
          }),
        }),
      catch: (cause) => new ChartRenderError({ message: "request failed", cause }),
    })
    if (!res.ok) {
      const detail = res.headers.get("X-Quickchart-Error")
      return yield* new ChartRenderError({ message: `upstream HTTP ${res.status}${detail ? `: ${detail}` : ""}` })
    }
    return yield* Effect.tryPromise({
      try: () => res.blob(),
      catch: (cause) => new ChartRenderError({ message: "body read failed", cause }),
    })
  }).pipe(Effect.timeout("10 seconds"))
