import { getGoogleAccessToken } from "./google-auth"

/**
 * GA4 Data API v1 (`runReport`) — daily overview metrics per property. We pull a
 * date-keyed report and normalise it into our metric_type rows. Called by the
 * ingestion step; failures bubble up to be logged there.
 */

const GA4_METRICS = [
  { api: "activeUsers", type: "users" },
  { api: "newUsers", type: "new_users" },
  { api: "sessions", type: "sessions" },
  { api: "engagedSessions", type: "engaged_sessions" },
] as const

export type Ga4DailyRow = { date: string; metric_type: string; value: number }

const toIsoDay = (ga4Date: string) =>
  `${ga4Date.slice(0, 4)}-${ga4Date.slice(4, 6)}-${ga4Date.slice(6, 8)}`

export async function fetchGa4Daily(
  propertyId: string,
  startDate: string,
  endDate: string
): Promise<Ga4DailyRow[]> {
  const token = await getGoogleAccessToken()
  const res = await fetch(
    `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        dateRanges: [{ startDate, endDate }],
        dimensions: [{ name: "date" }],
        metrics: GA4_METRICS.map((m) => ({ name: m.api })),
        orderBys: [{ dimension: { dimensionName: "date" } }],
        limit: 100000,
      }),
    }
  )

  if (!res.ok) {
    const body = await res.text()
    throw new Error(`GA4 runReport ${res.status}: ${body.slice(0, 300)}`)
  }

  const data: any = await res.json()
  const out: Ga4DailyRow[] = []
  for (const row of data.rows ?? []) {
    const date = toIsoDay(row.dimensionValues?.[0]?.value ?? "")
    GA4_METRICS.forEach((m, i) => {
      const value = Number(row.metricValues?.[i]?.value ?? 0)
      out.push({ date, metric_type: m.type, value })
    })
  }
  return out
}

// Known AI-assistant referral hosts, as they appear in GA4 `sessionSource`.
// Used both to filter the GA4 report (regex) and to classify each returned row.
// `test` matches the host substrings case-insensitively.
const AI_SOURCE_REGEX = "chatgpt|openai|perplexity|gemini|bard|copilot|claude"
const isChatgptSource = (src: string) => /chatgpt|openai/i.test(src)

/**
 * Daily sessions/users referred by AI assistants (the GEO / "AI referral"
 * signal). GA4 records these under `sessionSource` = e.g. `chatgpt.com`,
 * `perplexity.ai`, `gemini.google.com`, `copilot.microsoft.com`, `claude.ai`.
 * One report, grouped by source, from which we derive BOTH the combined AI total
 * (`ai_sessions` / `ai_users`, all assistants) and the ChatGPT-only subset
 * (`chatgpt_sessions` / `chatgpt_users`). All ride through the same ga4-source
 * storage and aggregation as the core metrics.
 *
 * Note: AI tools often strip the referrer, so GA4 undercounts real AI traffic —
 * treat these as a floor. `activeUsers` summed across sources double-counts a
 * person who arrived via two assistants; acceptable for a trend signal.
 */
export async function fetchGa4AiReferralDaily(
  propertyId: string,
  startDate: string,
  endDate: string
): Promise<Ga4DailyRow[]> {
  const token = await getGoogleAccessToken()
  const res = await fetch(
    `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        dateRanges: [{ startDate, endDate }],
        dimensions: [{ name: "date" }, { name: "sessionSource" }],
        metrics: [{ name: "sessions" }, { name: "activeUsers" }],
        dimensionFilter: {
          filter: {
            fieldName: "sessionSource",
            stringFilter: {
              matchType: "PARTIAL_REGEXP",
              value: AI_SOURCE_REGEX,
              caseSensitive: false,
            },
          },
        },
        orderBys: [{ dimension: { dimensionName: "date" } }],
        limit: 100000,
      }),
    }
  )

  if (!res.ok) {
    const body = await res.text()
    throw new Error(`GA4 runReport (ai) ${res.status}: ${body.slice(0, 300)}`)
  }

  const data: any = await res.json()
  // Sum per day into the combined-AI and ChatGPT-only buckets.
  type Agg = { aiS: number; aiU: number; cgS: number; cgU: number }
  const byDate = new Map<string, Agg>()
  for (const row of data.rows ?? []) {
    const date = toIsoDay(row.dimensionValues?.[0]?.value ?? "")
    const src = String(row.dimensionValues?.[1]?.value ?? "")
    const sessions = Number(row.metricValues?.[0]?.value ?? 0)
    const users = Number(row.metricValues?.[1]?.value ?? 0)
    const a = byDate.get(date) ?? { aiS: 0, aiU: 0, cgS: 0, cgU: 0 }
    a.aiS += sessions
    a.aiU += users
    if (isChatgptSource(src)) {
      a.cgS += sessions
      a.cgU += users
    }
    byDate.set(date, a)
  }

  const out: Ga4DailyRow[] = []
  for (const [date, a] of byDate) {
    out.push({ date, metric_type: "ai_sessions", value: a.aiS })
    out.push({ date, metric_type: "ai_users", value: a.aiU })
    out.push({ date, metric_type: "chatgpt_sessions", value: a.cgS })
    out.push({ date, metric_type: "chatgpt_users", value: a.cgU })
  }
  return out
}
