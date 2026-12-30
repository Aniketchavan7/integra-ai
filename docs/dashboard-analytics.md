# Home dashboard analytics

The Home page at `/` uses one protected tRPC query, `dashboard.getOverview`,
to populate five metric cards, two charts, and two ranked lists. Only the
activity chart has a 14-day window. A meeting created today and scheduled for
next week counts toward today's activity.

## From the server to the dashboard

```mermaid
flowchart TD
    Page["Home page with a session"] -->|prefetch| Query["dashboard.getOverview"]
    Query -->|six parallel reads| DB[(PostgreSQL)]
    DB --> Query
    Query --> Cache["TanStack Query cache"]
    Cache -->|HydrationBoundary| View["HomeView"]
    View --> Cards["Metrics and lists"]
    View --> Charts["Activity and status charts"]
```

1. The [page component](../src/app/(dashboard)/page.tsx) checks the session
   and redirects signed-out visitors to `/sign-in`. It passes the user's name
   to `HomeView` for the greeting.
2. The page starts `prefetchQuery(trpc.dashboard.getOverview.queryOptions())`
   without awaiting it. The [query client](../src/trpc/query-client.ts)
   includes pending queries in `dehydrate(queryClient)`, so the page can pass
   the work in progress through `HydrationBoundary`.
3. [HomeView](../src/modules/home/ui/views/home-view.tsx) reads the same query
   with `useSuspenseQuery`. Suspense shows `HomeViewLoading` while waiting.
   The error boundary renders `HomeViewError` if rendering fails.
4. The header and the activity and recent meetings empty states can open
   `NewMeetingDialog` through `newMeetingOpen`. After a successful creation,
   [MeetingForm](../src/modules/meetings/ui/components/meeting-form.tsx)
   invalidates the overview query so the dashboard can refresh.

## Query and response

The [root router](../src/trpc/routers/_app.ts) registers `dashboardRouter`
as `dashboard`. Its [getOverview procedure](../src/modules/dashboard/server/procedures.ts)
takes no input. It reads the user ID from `ctx.auth.user.id` and runs six
Drizzle queries concurrently with `Promise.all`. The first two results
combine into `metrics`. The remaining four produce arrays.

### Metric cards

Both totals queries filter by the signed-in user's ID on their respective
tables. PostgreSQL's aggregate `FILTER` clause lets one meeting query count
several subsets while keeping the overall count intact.

| Numeric field in `metrics` | Calculation |
| --- | --- |
| `totalMeetings` | Drizzle `count()` over all the user's meetings, including cancelled ones. |
| `activeAndUpcomingMeetings` | `count(*) filter (where status in ('active', 'upcoming'))` |
| `completedMeetings` | `count(*) filter (where status = 'completed')` |
| `totalAgents` | A separate `count()` over the user's agents. |
| `totalDurationSeconds` | Sum of `extract(epoch from (ended_at - started_at))` for rows with both timestamps, regardless of status. `coalesce` returns zero when no intervals qualify. |

The router converts both filtered counts and the duration to JavaScript
numbers with `Number()`. The meeting time card displays whole minutes,
splitting them into hours and remaining minutes when appropriate.

### Activity and status

- **`activity`** contains 14 objects with a `date` string (`YYYY-MM-DD`) and a
  numeric `meetings` count, oldest first. The query filters the user's
  meetings from `date_trunc('day', now()) - interval '13 days'` onward.
  It groups and orders by `date_trunc('day', created_at)` and formats each
  key with `to_char`. The router builds 14 UTC date keys ending today and
  looks each one up in a map, filling missing days with zero.
- **`statusDistribution`** contains one `{ status, total }` per status present
  across all the user's meetings. PostgreSQL groups by status and counts
  rows. An empty workspace returns `[]` for this series.

The SQL cutoff uses the PostgreSQL session time zone for `now()`.
The [schema](../src/db/schema.ts) stores `createdAt` without a time zone.
When investigating a discrepancy near midnight, check that the session
and stored timestamps follow the same UTC convention as the generated keys.

### Agents and meetings

| Array | Fields per row | Selection and ordering |
| --- | --- | --- |
| `topAgents` | `id`, `name`, `meetingCount` | Up to five of the user's agents, highest meeting count first. Newer agents win ties. |
| `recentMeetings` | `id`, `name`, `status`, `createdAt`, nullable `scheduledAt`, nullable `agentName` | Up to five of the user's meetings, with upcoming and active meetings in the first group. |

For `topAgents`, the query filters agents by owner and puts the meeting
owner check inside the left join alongside the agent ID match. Grouping by
agent ID, name, and creation time and counting `meetings.id` keeps agents
with zero meetings eligible.

For `recentMeetings`, the query filters meetings by owner and left joins
agents by ID for the name. The UI shows “Agent deleted” for a missing name.
The first sort key is `case when status in ('upcoming', 'active') then 0 else 1 end`.
Within each group, newer creation times come first, then higher IDs.
The list displays the creation date, so the first row can differ from the
next meeting on the calendar.

## How HomeView renders the charts

Both `activityConfig` and `statusConfig` satisfy the shadcn `ChartConfig`
type. [ChartContainer](../src/components/ui/chart.tsx) wraps the Recharts
content in a `ResponsiveContainer`. Its `ChartStyle` generates chart-scoped
`--color-<key>` variables from the config. The underlying theme colors come
from [globals.css](../src/app/globals.css).

| Config key | Label | Theme variable |
| --- | --- | --- |
| `activityConfig.meetings` | Meetings | `--chart-1` |
| `statusConfig.upcoming` | Upcoming | `--chart-1` |
| `statusConfig.active` | Active | `--chart-2` |
| `statusConfig.completed` | Completed | `--chart-3` |
| `statusConfig.processing` | Processing | `--chart-4` |
| `statusConfig.cancelled` | Cancelled | `--chart-5` |

- **Meeting activity.** `AreaChart` takes `activity`. The X axis formats
  `date` as a local month and day. The monotone area plots `meetings` with
  `--color-meetings` for the stroke and fill, a fill opacity of 0.16, and
  a tooltip. The empty state appears only when `metrics.totalMeetings` is
  zero. A user with only older meetings sees a flat line at zero.
- **Meeting breakdown.** `PieChart` takes `statusDistribution` through its
  `Pie` child. Each slice uses `total` for size and `status` for its name.
  Each `Cell` uses the matching status color, for example
  `var(--color-completed)`. The inner and outer radii are 55 and 88, with
  a padding angle of 3 degrees. The tooltip and legend use `status` to
  look up labels. An empty distribution shows the no-meetings message.
