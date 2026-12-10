# CLAUDE.md — OptionTrap

An options research and paper-trading tool for Indian markets (NSE) on the Zerodha Kite Connect API.
It never places real orders. The user is the sole developer; prod (optiontrap.com) runs pushed `master`.

## Stack and layout

- **Frontend** `src/`: React 18 + TypeScript, Vite (port 3000), React Router 6, StrictMode in dev.
  - `pages/` route pages (lazy-loaded in `App.tsx`), `components/<Feature>/` feature components,
    `services/` API clients + pure pricing/analysis logic, `hooks/`, `utils/`, `styles/` (one CSS file per page/area).
  - Import from `src` with the `@/` alias (`@/services/apiClient`). Import `shared/` by relative path (`../../shared/x.js`).
- **Backend** `server/`: Node 22 + Express (port 3001), plain ESM JavaScript. `index.js` sets up the app, mounts the
  routers, and holds the Kite REST proxy (`/api/*` → api.kite.trade) and WebSocket ticker proxy (`/ws`). Routes live in
  `routes/`, one router per resource (`routes/watchlists.js` …), listed in `routes/index.js` (`ROUTERS`); add a router by
  adding it there. `authMiddleware.js` holds the guards, `serverConfig.js` the environment settings. All Postgres access is
  in `db/`, one module per table or area (`db/positions.js`, `db/orders.js` …, connection and query helpers in
  `db/pool.js`); `db.js` re-exports them, and callers (and test mocks) import from `db.js` only.
- **Plug-in host** `server/pluginHost/`: the app's runtime for long-running work. `host.js` (`createPluginHost`) is only a
  host: it starts and stops plug-ins of the shape `{ id, start(ctx), stop?(), status?(), health?() }` and gives each a
  context: `ctx.market` (`market.js`: `onOpen`, `onClose`, `every`, `daily`, `afterClose`, `repeat`, `isOpen` on the IST
  clock), `ctx.services` (the services by id, the only way plug-ins reach each other) and `ctx.log`. Each host holds its own
  Postgres advisory lock so one copy runs; a plug-in that fails is logged and shown on Admin Services while the others keep
  running. The app runs two hosts: the trade engine and the scheduled jobs.
- **Scheduled jobs** `server/scheduledJobs.js`: background data work (OI snapshots, OI history, the stock scan, the
  instrument sync, nightly jobs, signal outcomes; `*Job.js`, `nightlyJobs.js`, `signalOutcomesJob.js`) as plug-ins
  on their own host. Each job is self-contained: it holds its own run time and decides itself whether to run or skip.
  The market clock only raises the events (`ctx.market`: `every`, `daily(at, ms, fn)`, `afterClose(ms, fn)`, `repeat`) and
  knows no job's time; a job never writes its own timer. Add a job by adding it to `JOBS`.
- **Trade engine** `server/tradeEngine/`: the one runtime for trading, a plug-in host started with the server and alive as
  long as it (`index.js` builds it: its services, then its strategies).
  - **Services** (`services/`): `orders` (every order, manual or automated, entry or exit), `signals` (a strategy's signals →
    each user's settings and entry rules → orders), `tradeMonitor` (exits on every open position, one channel per source),
    `sessionSquareOff` (no intraday position outlives its session).
  - **Strategies** (`strategies/`, server-only, one file each): metadata + `prepare`/`select` + `start(ctx)`; each decides its own
    schedule. The browser gets their descriptions from `GET /api/strategies` (`useStrategies`).
  - `index.js` builds the engine with the real plug-ins (`tradeEngine.services.orders` etc. for routes); `positions.js` opens and
    closes paper positions; `fillPrice.js` prices market fills; `automationConfigs.js` completes stored configurations with defaults.
  - **Engines don't know their plug-ins**, and the host holds no trading logic: add a strategy or service by adding it to its
    list, never with an `if` in the host. If a design forces coupling, flag it before building on it.
- **Shared** `shared/`: plain JS used by **both** server and browser (market time, trade rules, automation, stock setups).
  Type-checked through JSDoc (`checkJs`), so give it `@typedef`/`@param` annotations and casts until `tsc` is clean.
- **Database**: Postgres 16 in docker (`optiontrap-postgres`, port 5433, user/db/password `optiontrap`).
- Vite proxies `/api`, `/auth`, `/ws` to 3001. In the browser, always call relative URLs (`/api/...`).

## Commands

- `npm run dev`: starts the DB container, the server (`node --watch`) and Vite.
  - The server restarts on edits **only for files in the `--watch-path` list** in `package.json` `dev`/`dev:server`.
    When you add a server or shared module the server imports, add it to both lists.
  - A restart runs startup code (migrations, schedulers) against the real local DB.
- `npx tsc --noEmit -p .` (CI runs `npx tsc -b`): type-check, must be clean.
- `npx vitest run`: all tests, must pass.
- `npm run lint` (ESLint, config in `eslint.config.js`): must be clean; it fails on warnings too. A deliberately
  incomplete hook dependency list gets `// eslint-disable-next-line react-hooks/exhaustive-deps` under a comment saying why.
- Run all three before every commit. CI (`.github/workflows/ci.yml`) runs the type-check, the lint, the tests and gitleaks.
- Shell is Windows (PowerShell + Git Bash). In PowerShell, a commit message containing double quotes breaks argument passing;
  commit with `git commit -F -` and a heredoc from Bash.

## Git workflow

- Work is committed on `master` (automation included; its old `trade-automation` branch was merged and deleted).
- Run `git branch --show-current` before committing.
- **Commit only when asked; push only when explicitly asked** ("commit" and "push" are separate requests). Prod runs pushed master.
- Commit with explicit paths, or check `git diff --cached` first, so unrelated staged work doesn't slip in.
- Commit message style (follow `git log`):
  - Subject: one plain-English imperative sentence describing the behaviour change for the user, no prefixes
    (`feat:` etc.), no trailing period. E.g. "Price holdings from the quote API, not the holdings reply".
  - Body: short prose (or bullets for several changes) saying what changed and why, wrapped at ~72 columns.
    Mention how it was checked when an API changed ("Checked end to end against the dev server as a throwaway user").
  - End with the `Co-Authored-By:` trailer.

## Working rules (the user has asked for these explicitly)

1. **Don't invent requirements or limits.** No range caps, max values, clamping or extra restrictions the user didn't ask for.
   Never silently rewrite an input the user picked: send it as chosen and show a message if it's invalid.
   If a limit seems wise, ask first.
2. **Never break existing functionality.** Before changing shared code (a service, hook, component, `db.js` function,
   shared rule, route, CSS class), find every caller (grep) and make sure each still works the same.
   - Run the full type-check and test suite after every change, not just the tests for the touched file.
   - Changing a reply shape, function signature, column or class name means updating every use in the same change.
   - Migrations must keep existing data and queries working (see Database).
   - If a change could affect another screen or flow, check that flow too (live check for API changes) and say what you checked.
   - If you're unsure whether something depends on the old behaviour, ask instead of guessing.
3. **Add tests where they add real value**, not for every change:
   - **Always** when fixing a bug: a test that fails before the fix and passes after, so it can't come back.
   - For new or changed logic with real risk: calculations (P&L, pricing, quantities), rules/validation, merges,
     state transitions, date/IST handling, SQL-building, API routes and their error paths.
   - When a test is the only practical way to prove the change doesn't break existing behaviour.
   - **Skip** tests that add little: pure copy/markup/CSS tweaks, moving an element, renames, or tests that only
     restate the implementation. Update existing tests the change breaks instead of piling on new ones.
   - For API changes, also do a live check against the dev server (see Testing).
4. **Design for production scale.** Many users; **assume every table holds millions of rows**, even though the local DB is tiny.
   - Never skip an index because a table is "small" today.
   - **Every new table, column or query gets its indexes in the same change (in the migration).** For each query you add
     or change, check that an index covers it, and add one if not (see "Indexes" under Database).
   - The browser never fetches a full history: filter, page and aggregate on the server, and fetch on demand.
5. **Local dev isn't prod.** Missing local data (snapshots, nightly runs) usually means the laptop or server was off.
   Ask before diagnosing, and don't add timeouts, retries or catch-up code for it.
6. **Market time is IST, always.** The user is in Ireland (4.5–5.5 h behind IST).
   - Never use browser or server local time for market logic. NSE is open 09:15–15:30 IST.
   - Browser helpers: `istDateString`, `istTimeLabel`, `istDaysUntil`, `formatCalendarDate`, `getMarketStatus`, `isMarketLive`
     in `src/utils/marketStatus.ts`.
   - Shared helpers: `shared/marketTime.js` (`marketClock`, `marketDate`, `isMarketOpen`, `isTradingDay`, `MARKET_TIME_ZONE`).
   - The server uses the shared helpers too.
   - Convert any local time the user mentions to IST before reasoning about it.
7. **One code path per concept.** When two screens show the same data (e.g. Portfolio and Dashboard holdings), share a
   hook/service, so the screens can't disagree. Extend the shared one; don't fork logic per page.
8. **Ask before touching the local database** (deletes, edits, resets). Test DB code on a scratch database in the docker
   container (create it, run the code, drop it), not on `optiontrap`.
9. Stay in scope. Postponed items (see memory) aren't implemented unasked. Mention them when relevant.
10. When a claim turns out wrong, correct it plainly. Don't guess at causes; prove them (e.g. compare real API replies).

## No hardcoded symbols

**Logic must never depend on a hardcoded symbol.** No index/symbol names (`NIFTY…`, `BANKNIFTY`, `SENSEX`, …) or
instrument tokens in conditions, lookups, keys, defaults, maps, URLs, SQL filters or any other code that decides behaviour.
- Which symbols are indices, their labels, TradingView symbols, lot sizes, `always_snapshot` and `is_market_reference`
  all come from the **instruments table** (its own columns, in `000_base_schema.sql`), via `getUnderlying(s)` / `GET /api/underlyings` / `useUnderlyings`.
  If logic needs to treat a symbol specially, add a column/flag to the table, not an `if (symbol === …)`.
- **Quoting a symbol as information is fine:** comments, docs, help notes, examples or explanatory text shown to the user
  (e.g. "e.g. NIFTY weekly options"), test data and migrations may name symbols. The rule is about behaviour, not text.
- `shared/noHardcodedSymbols.test.js` guards this, but it can't tell text from logic: it flags any symbol in a string
  outside comments. For a genuine informational string in app code, add the file to its `ALLOWED` map with the reason
  (like the Login demo card); never use that to let symbol logic through.

## Enums

- Every fixed set of values (statuses, sides, modes, kinds, stages …) is an enum: a frozen object whose **values equal the
  member names** (`OrderStatus.Open` is `'Open'`; Kite's own codes keep Kite's spelling: `Side.BUY`, `Exchange.NFO`).
  The database stores and the API sends exactly that text, and every enum column has a CHECK listing its members.
  - `shared/tradeEnums.js` (trading), `shared/analysisEnums.js` (option, OI and stock analysis: patterns, setups, flows,
    each with an `{ id, label }` list and a `xLabel()` for display text), `shared/appEnums.js` (the rest).
  - `src/utils/uiEnums.ts`: sets only the browser uses (tones, toasts, the accent theme, tabs and views). Read a URL
    parameter with `enumFromParam`, which also accepts links saved in the old lower-case spelling.
  - Plug-in ids (entry/exit rules, engine services) are not central enums: each plug-in exports its own id
    constant (`TARGET_RULE_ID`), and callers import it. Stored rule and strategy ids never change.
  - Strategy ids: a strategy states its own id once (`id: 'expiry-call-sell'`); everywhere else names it through
    `StrategyId` (`server/tradeEngine/strategies/index.js`), built from `STRATEGIES` with the id in PascalCase as the member
    (`StrategyId.ExpiryCallSell`). The enum guard checks it like the other enums.
- **CSS classes stay lower-case:** a class modifier built from a value lower-cases it: `badge--${tone.toLowerCase()}`.
- Code names the member, never the value: `OrderStatus.Open`, not `'Open'`. This holds everywhere the app runs:
  - SQL in JS: `${sqlEnum(OrderStatus.Open)}` (`server/sql.js`); Postgres still gets a literal, so partial indexes match.
  - Nightly jobs: SQL that names a value is a `.js` job using `runSql` + `sqlEnum`, not a `.sql` file.
  - Display text that happens to read like a value (`label: 'Open'`) is fine; it is text, not the value.
- Migrations are the exception: a fixed, checksummed record, so they write the values they store as literals.
- `shared/enumGuards.test.js` enforces this (typed values, members inside SQL strings, values in `.sql` job files,
  class modifiers that aren't lower-cased; it reads every `shared/*Enums.js` and `uiEnums.ts`).
  Words that equal a value only by chance go in its `ALLOWED` map with the reason; never use that to let a real value through.

## Database and migrations

- Schema changes are numbered SQL files in `server/migrations/NNN_description.sql`, applied on startup in order by
  `server/migrationRunner.js` and recorded with a checksum in `schema_migrations`. Line endings are normalised to LF
  (`.gitattributes`: `*.sql eol=lf`).
- An applied migration whose content changes **blocks server startup**.
- **The base schema** `000_base_schema.sql` (a fixed name) is the end state of every migration folded into it, one
  `CREATE TABLE` per table with its indexes. Its `-- replaces: <file>` line names the last migration folded in. A new
  database runs it; a database with that migration recorded only records it (and clears the rows of deleted files);
  one behind it is refused. To squash again, in one release with no code change: regenerate the base file from a scratch
  DB built by the current files (`pg_dump --schema-only`, rewritten per table, plus seed rows), update its `replaces`
  line, delete the folded-in files, and prove a fresh build's `pg_dump` matches the old one exactly.
- **If the latest migration hasn't reached prod yet, edit it instead of adding a new file.** Check with
  `git log origin/master..HEAD`. The base schema is all that is in prod, so the next schema change is a new `001_…`
  file (which can then be edited until it is pushed).
  - After editing it, the local DB's row for it must be deleted so it re-applies. The user does this themselves; tell them the command:
    `docker exec optiontrap-postgres psql -U optiontrap -d optiontrap -c "DELETE FROM schema_migrations WHERE name = '<file>'"`.
- Migrations must work on an existing DB with data: `IF NOT EXISTS`, backfill before `NOT NULL`, add constraints in a
  `DO` block guarded by an existence check, and don't fail on odd legacy rows.
- Comment each migration block: what it's for and which query/route it serves (see `000_base_schema.sql`).
- **Indexes** (all tables are assumed to hold millions of rows):
  - Create them in the migration that adds the table/column/query, not "later". `CREATE INDEX IF NOT EXISTS`.
  - Match the query: equality columns first (`user_id`, `mode`, `status`…), then the range/sort column
    (`created_at DESC`, `trade_date`), so the query reads one index range in order, with no sort and no full scan.
  - Every foreign key column gets an index (Postgres doesn't create one), so joins and `ON DELETE CASCADE` stay fast.
  - Use a partial index (`WHERE status = 'Open'`) when queries only touch a small slice, and a `UNIQUE` index where the
    data must be unique (also used for upserts with `ON CONFLICT`).
  - Cross-user scans (schedulers, jobs) need their own index or a redesign; never a sequential scan over all users' rows.
  - Don't add duplicate indexes: a composite index on `(a, b)` already serves queries on `a` alone.
  - Prove it: `EXPLAIN` the query with synthetic rows in a rolled-back transaction on a scratch DB and check it uses the index.
- `db/` conventions:
  - A new query goes in its area's module and is added to `db.js`'s re-exports. A module imports another's
    helpers directly (`./pool.js`), never through `db.js`.
  - SQL only: no business rules or calculations (charges, merges, P&L). Compute them in the service and pass the
    result in (e.g. `tradeEngine/positions.js` decides how a trade merges and what a close costs; `db/positions.js` stores it).
  - Use the `query` / `rows` / `firstRow` helpers with `$n` parameters only, never string-built values.
    The one exception is an enum value written into SQL text: `${sqlEnum(Exchange.NFO)}` (`server/sql.js`), never a bare literal like `'NFO'` (see Enums).
  - Every user-owned query filters by `user_id`.
  - Map snake_case rows to camelCase objects in a `mapXRow` / `toX` function.
  - Use transactions (`BEGIN`/`COMMIT`/`ROLLBACK` on a pool client) for multi-statement writes.
  - Use `withAdvisoryLock` / `withNamedAdvisoryLock` for jobs that must not run twice.
  - bigint and numeric come back as JS numbers (type parsers in `db/pool.js`).

## Server API conventions

- **Every endpoint follows REST:**
  - URLs name resources, not actions: plural nouns, kebab-case (`/api/watchlists`, `/api/price-alerts/:id`,
    `/api/watchlists/:id/items`). No verbs in paths (`/api/getTrades`, `/api/positions/exit` are wrong).
  - Methods: `GET` list/read (no side effects), `POST` create (answer **201** with the created resource), `PUT` replace a
    whole resource (e.g. a user's config), `PATCH` partial update. State changes like exit/trigger are a `PATCH` with a
    body (`{ status: 'Closed' }`), `DELETE` removes (answer 200 with data, or 204).
  - Nest only for real ownership (`/watchlists/:id/items`), at most one level deep.
  - Filtering, sorting, paging and ranges go in query parameters (`?mode=Paper&from=…&to=…`), not the path.
  - Lists that can grow are paged or range-limited on the server (by the user's chosen range, never an invented cap).
  - The resource belongs to the logged-in user; the user id comes from the session, never from the URL or body.
- Every reply is `{ status: 'ok', data }` or `{ status: 'error', message }` (plus `code` when callers branch on it,
  e.g. `SUBSCRIPTION_REQUIRED`, rule codes), sent through `sendOk` / `sendCreated` / `sendError` (`server/replies.js`),
  never a hand-written envelope. Use 400 for bad input, 401 not logged in, 402 no subscription,
  403 not admin, 404 not found, 500 server failure.
  - A service result `{ ok, code, message }` (orders, subscription changes) is answered with `sendResult`
    (`server/routes/sendResult.js`), which maps each code to its HTTP status; add a new code to its map.
  - A route whose failure needs its own message wraps its handler in `withFailureMessage(message, handler, { status })`
    (`server/asyncRoutes.js`) instead of a try/catch; any other thrown error gets the generic 500. Keep a try/catch only
    where the route does something with the error (a Kite warning, an SSE error event).
- Middleware (`server/authMiddleware.js`): `requireAuth`, `requireSubscription` (app features), `requireAdmin`; routes use
  the `subscriber` (`[requireAuth, requireSubscription]`) and `admin` (`[requireAuth, requireAdmin]`) lists.
  Routers are built with `asyncRouter()` and mounted **before** the Kite proxy.
- Validate and parse request bodies in pure functions (in `shared/` when the browser can use them too), returning
  `{ value }`/`{ error }`-style results that routes map to HTTP status codes. Never trust server-owned fields from the body
  (e.g. a paper trade's `source` is set by the caller, never read from input).
- Business rules live as **data** in one place: trade rules in `shared/tradeRules.js`
  (`{ id, appliesTo, code, check }`), run by `server/tradeEngine/positions.js` and the order service. Change the list, don't add checks in callers.
- The server calls Kite's REST API only through `server/kiteClient.js` (`kiteClient(login).get/getText/postForm/delete`): it owns the
  base URL, headers and errors (`KiteApiError` with `status`, `errorType`, `authFailure`). Never write the URL or headers by hand.
- Kite quirks: holdings/positions replies can carry a stale `last_price`, so price from the quote API (`EXCHANGE:SYMBOL` keys)
  and live ticks. Kite 403 `PermissionException` is an ordinary error, not a logout: one rule, `isKiteAuthFailure` (`shared/kiteAuth.js`), for the server and the browser.
- Credentials (Kite API key/secret) live only in the browser; the server never stores them.

## Frontend conventions

- **API calls** go through `apiClient` (`src/services/apiClient.ts`). It unwraps `data`, throws `ApiError` with the
  server's message, and handles login expiry. One typed function per endpoint in `src/services/<area>.ts`, taking an
  optional `signal`.
- **Cancellation:** every load passes an `AbortSignal` (an `AbortController` in the effect, or `useAbortSignal()`).
  Ignore `isAbortError(err)` in catch blocks, and don't set state after abort.
- **Live prices** go through the shared engine `useLivePriced` (load → price from quotes → apply ticks while the market
  is live, re-subscribing only when the token set changes), wrapped by `useHoldings` / `useLivePositions`. Ticks come
  from the `tickerSingleton` (`tickerSubscribe`). Don't open new sockets or poll quotes per page.
- Pure logic (pricing, P&L, ranges, analysis) goes in plain functions in `services/` or a component folder's `*.ts`,
  separate from JSX, so it can be unit-tested. Formatting: `formatAmount` / `formatSignedAmount` (`src/utils/formatAmount.ts`).
  Money shows two decimals.
- Components: `React.FC` with typed props, function components and hooks only. Pages are default exports. Export small
  pieces (and pure helpers) that tests need.
- Forms: settings-style screens are full pages reached from a gear icon, with the shared `FormFooter` (Save / Cancel).
  Save stays on the page and the button turns to "Saved" (a settings page may have several tabs to change); Cancel returns to the
  parent screen. Errors stay on the page with the server's message.
- **Reusable controls: build once, use everywhere.** Any UI element that appears (or will appear) on more than one
  screen is a shared component in its own folder, like the existing ones (`src/components/AppSelect/`,
  `src/components/TabBar/`, `src/components/TradingViewLink/`), with its own styles in one shared CSS file. Pages use the component; they don't copy markup or add page-specific CSS for the same look.
  - Example: every icon-only button (the settings gear, the ⓘ info buttons) is the shared `IconButton`
    (`src/components/IconButton/`) with an icon from `Icons.tsx`, never a per-page button class or inline SVG. The same goes for status
    pills/badges, on/off switches, Save/Cancel form footers, loading/error/empty states, section headers with an action.
  - Before writing new markup or CSS, search for an existing component or class that does the job and reuse or extend it
    (add a prop/variant), rather than making a near-copy.
  - When you find two pages styling the same thing separately, mention it and offer to pull it into a shared control.
  - Shared controls take props for the variation (size, variant, label, onClick), use theme variables, and get a test.
- **UI building blocks:** reuse what exists, don't add libraries.
  - `AppSelect` instead of a native `<select>` (supports `searchable` and multi-select).
  - The shared `TabBar` for page tabs. `MarketStrip`.
  - `ToastStack` + `useToasts` for short messages after an action (an order placed or refused).
  - `Message` (`tone` `MessageTone.Error`/`Info`) for an error or notice that stays on the page; a page class adds only its margin.
  - `Shimmer` (`src/components/Shimmer/`) while content loads: placeholders in the content's own shape and layout classes
    (`shape` `ShimmerShape.Text`/`Block`/`Circle`, `width`/`height`), `ShimmerText` for a value (`loading`, `width`),
    `ShimmerTableRows` (`rows`, `columns`, `cellClassName`) under a table's real header (split the table into a
    `…Frame` that takes its rows as children, so the header is written once), `shimmerKeys(count)` to repeat a
    placeholder, and `ShimmerGroup` (`label`, read by screen readers) around a placeholder area. Size a placeholder
    with a page class; the shapes' own defaults never outweigh it. It is the only loading indicator: no spinners or
    "Loading…" text. Admin table and service rows have theirs in `src/components/AdminShimmer/`.
  - `EmptyState` when a section has nothing.
  - `Modal` (`src/components/Modal/`) for every popup: the blurred backdrop, one panel look, a title row (`title`, `eyebrow`,
    `subtitle`, `leading`, `titleExtras`, `aside`) with the close button, a scrolling body, an optional `footer`, Escape and
    focus. `size` `ModalSize.Small`/`Medium`/`Large`; a `className` adds only what that popup alone needs.
  - `IconButton` for any icon-only button (`icon`, `label` = tooltip + accessible name, `expanded` for toggles).
  - SVG icons in `src/components/icons/Icons.tsx`: add new ones there in the same style (24 viewBox, `currentColor`
    stroke, `aria-hidden`; line icons through its `StrokeIcon`, which takes a `strokeWidth`). Never an inline `<svg>` icon
    in a page: `noInlineIcons.test.ts` fails on one. A chart drawn as SVG is fine; add its file to that test's `ALLOWED`.
  - Buttons `app-btn`, `app-btn--primary|--secondary|--danger|--icon`. Cards `card`, `card__title`, `card__description`.
- **CSS:**
  - Plain CSS, one file per area in `src/styles/`, imported by the page/component.
  - BEM-style names prefixed by area (`automation-header__title`, `positions-table__source`, `automation-stage--rejected`).
  - **Every colour is defined once, in the theme block at the top of `global.css`**, so a light theme only sets the same
    names under `[data-theme='light']`. Never write a colour anywhere else (hex, `rgb()`/`rgba()` numbers, `white`/`black`), in
    CSS or code; `src/styles/themeColours.test.ts` fails on one.
    - Each palette colour is a channel triple and a solid: `--loss-rgb: 239, 68, 68` and `--loss`. Use `var(--loss)`, or
      `rgba(var(--loss-rgb), 0.12)` for a tint. Translucent white over a surface is `--tint-rgb`, black `--shade-rgb`,
      text on a coloured fill `--on-fill`.
    - Prefer the roles (`--text-primary`, `--text-secondary`, `--accent`, `--card-bg`, `--card-border`, `--content-bg`);
      profit/up is `--profit`, loss/down/error `--loss`, warning `--warn`. A new colour gets a token in the palette first.
    - Code passes the same tokens as strings (`'var(--profit)'`) to inline styles and SVG attributes; a canvas reads the
      channels with `getComputedStyle`.
  - Every page's first row is `--page-top-row-height` tall at `--page-top-offset`, lining up with the sidebar brand.
    Put page actions inside the content cards, not over the top-right strip.
- Accessibility: buttons have `type="button"`; icon-only buttons have `aria-label` and `title`; sections use
  `aria-labelledby`; form controls have labels.
- New pages: lazy route in `App.tsx`, nav entry in `Sidebar.tsx` if top-level.
- Dates/times shown to the user are IST (see rule 6).

## Clean code

- Small functions that do one thing, named for what they do; a function that needs "and" in its name is two functions.
- Single responsibility per module: routes parse/validate and map to HTTP, `db.js` does SQL, services hold the logic,
  components render. Don't mix SQL into routes or business logic into JSX.
- DRY: no copy-pasted logic, markup or styles. Extract a shared function/hook/component the second time something repeats.
- Pure functions for logic, side effects at the edges, so the logic is testable without mocks.
- Clear names over comments; no abbreviations except well-known domain ones (LTP, OI, P&L, IST).
- No magic numbers or strings: name them as constants (`FETCH_DELAY_MS`), or keep them as data (rules lists, kinds).
- Early returns instead of deep nesting; no flags that switch a function between two behaviours.
- Handle errors where you can act on them; never swallow one silently (abort errors are the expected exception).
- No dead code, commented-out code, unused exports or leftover debug logging. Delete it; git has the history.
- Keep the change focused: no unrelated refactors or reformatting in the same change; mention them instead.

## Code style

- TypeScript `strict` with `noUnusedLocals`/`noUnusedParameters`; no `any` unless unavoidable (shared JS uses JSDoc types).
- 2-space indent, single quotes, semicolons, trailing commas in multi-line literals, arrow functions for small helpers.
  Long single-line expressions are accepted; match the surrounding file.
- **Comments only when they add real value.** Clear names and small functions come first; a comment is the exception.
  - Write one only for what the code can't say: a non-obvious reason or constraint, a domain fact (IST timing, a Kite
    quirk, Zerodha's rules), a formula's source, or a deliberate trade-off. Keep it short.
  - Don't write: module headers or JSDoc that restate the file/function name, comments that narrate the next line,
    section banners, or descriptions of what a well-named function obviously does.
  - No required module headers or per-function JSDoc. JSDoc type tags (`@typedef`, `@param`, `@type` casts) stay where
    `checkJs` needs them, without prose around them unless the prose adds something.
  - When editing a file, delete comments it no longer needs; never leave a comment that has gone stale.
- Names are plain and domain-specific (`heldQuantity`, `positionPnl`, `openPosition`).
- User-facing copy is short, plain English; middle dot `·` separates status fragments ("Off · engine not built yet").
  Unavailable options are shown disabled with a reason, not hidden.
- **Line endings:** files are mixed CRLF/LF (`core.autocrlf=true`; e.g. `Dashboard.tsx` is CRLF). When editing by script,
  normalise `\r\n`, edit, and write back with the file's original EOL. Git Bash `sed`/`grep` hide `\r`.

## Testing

- Vitest, no DOM environment: test components with `renderToStaticMarkup` (wrap in `MemoryRouter` when they use the router)
  and assert on the markup. Match tags order-independently (find the tag, then check its attributes).
- Test files sit next to the code: `x.ts` → `x.test.ts`, `server/x.js` → `server/x.test.js`.
- Server tests mock `./db.js` with `vi.mock` and dynamic `await import(...)` after the mock. For mocks that reject once, use
  `mockResolvedValueOnce(...).mockRejectedValueOnce(...)`.
- Inject time (`{ now }`) instead of reading the clock. Write fixed instants with the IST meaning in a comment
  (`new Date('2026-11-05T06:30:00Z') // Thu 12:00 IST`).
- Cover boundaries and error paths. Test the frontend path with the real `apiClient` and a stubbed `fetch`.
- **Live check for API changes:** run against the dev server as a throwaway user (a session cookie signed with the dev
  session secret), exercise each new route, then delete everything it created. Mention it in the commit body.
- DB code: check SQL and migrations on a scratch database in the docker container, then drop it.
  Check query plans with synthetic rows in a rolled-back transaction.

## Domain notes

- Paper positions: `instrument_type` CE/PE/FUT/EQ, `exchange` (EQ→NSE, else NFO), `source` Manual/Auto, `mode` Paper, `horizon` Intraday/Positional.
  Same-instrument trades merge into one position at the average price, **only within the same source** (auto↔auto,
  manual↔manual, never across).
- Share count for holdings: `quantity + t1_quantity + collateral_quantity − used_quantity`.
- Live position P&L (Kite's formula): `sell_value − buy_value + quantity × ltp × multiplier`.
- **Every paper trade is an order** through the engine's order service (`server/tradeEngine/services/orders.js`, table `orders`):
  `POST /api/orders` places one (201), or exits a position with `{ positionId, exitPrice }`; `PATCH /api/orders/:id`
  `{ status: 'Cancelled' }` cancels; `GET /api/orders?status=Open` or `?from=…&to=…` lists. An exit is a filled market
  order with `closes_position`. `GET /api/positions*` only read. Settled orders placed before today are deleted nightly
  (`server/jobs/nightly/050_purge_settled_orders.js`); a fill lives on in its position and an automated trade's in `algo_trades`.
- Paper market orders fill like Zerodha's: a buy at the best ask, a sell at the best bid (`server/tradeEngine/fillPrice.js`, from a
  quote with the user's Kite session, or the server feed's for the engine; the last price when the quote has no bid / ask). Closing a position
  records Zerodha's charges (`shared/tradeCharges.js`: brokerage, STT, exchange, SEBI, stamp, GST, DP) in `positions.charges` /
  `charge_breakdown` and each automated trade's own in `algo_trades.charges`. Positions shows P&L before charges, as Kite does;
  Algo Trading too (its Closed step gives the P&L at the exit fill); the Journal, Dashboard, Win/Loss Patterns and the daily loss limit use P&L after them.
- Paper limit orders (`shared/orders.js`) work like Zerodha's: a buy fills at the limit or lower, a sell at the limit or
  higher. One that can fill when placed fills at once at the last price; otherwise it fills at its limit on the first live tick
  that reaches it, through `openPosition` with the order's source. Orders fill only in market hours; intraday ones are placed
  only then, positional ones any time. Open orders placed in a session are cancelled at its close. The order service and the
  trade monitor share one Kite feed (`server/sharedTickerFeed.js`; Kite allows 3 connections).
  Only the order popup (`src/components/OrderModal/`, opened by clicking a premium on the Option Analyzer or OI History) has Limit
  and Positional; the B/S buttons and other screens place intraday market orders (`placeMarketTrade`).
  The signals service enters through a limit order (source auto, linked by `algo_trade_id`) when the Entry limit offset entry
  rule is on: a buy that many ₹ below the LTP, a sell that many above. The trade stays validated while it waits; the order service tells
  listeners (`onSettled`) when it fills (executed) or is cancelled (rejected). Waiting auto orders count in the
  Max open positions and One position per instrument rules.
- OI snapshots are taken every minute in market hours by `oiSnapshotJob.js`, one shared row per minute. The OI chart's
  arrows and signal strip compare live OI and prices with the row 5 minutes back (`GET /api/oi-snapshots/:timestamp`);
  when those rows lack a symbol (the admin logged in late, a stock just opened) the job fills just those 5 minutes from
  Kite's 1-minute candles. The tooltip's OI pattern line has a point every 5 minutes (`GET /api/oi-series/:instrumentToken`).
  The expiry call sell and its strategy still read only the rows on a 10-minute mark (`db/oiSnapshots.js`). OI history is fetched after close.
- The Strategy card (`src/components/SellStrategy/`) is the source of truth for the strategies: the automation trades exactly
  what the card shows, from the same code; change the card's logic there, never in a strategy. It shows two signals:
  - The expiry call sell (`shared/optionAnalysis/expiryCallSell.js`, the Expiry call sell strategy): on an underlying's
    expiry day, sell the call priced nearest 0.075% of spot at the day's first 10-minute snapshot, stop at 2.5× the entry,
    else hold to the close.
  - Level trades (`shared/optionAnalysis/levelTrades.js`, the Level trades strategy), on the always-snapshot indices: buy the
    ATM call or put when the index bounces off a level it used before (yesterday's high, low, close, the opening range, an
    earlier low or high) after the future's volume and OI dried up, or breaks one on heavy future volume with new OI.
    `server/levelTrades.js` works it out once a minute (Kite 1-minute candles for the index and its future, the ATM options
    from the minute OI snapshots) for both the card (`GET /api/level-trades?underlying=`) and the strategy. Its exits are the
    user's Stop-loss / Target exit rules and the session square-off.
  Nightly jobs and the instrument sync run at 08:30 IST.
- Automation: `shared/automation.js` defines trade kinds, sides, horizons (positional later),
  execution modes (live later) and the lifecycle selected → validated → executed → closed (`canMoveTo`: no skipping
  validation; rejected only after validation, when a trade can't be placed). Automated trades go to paper trading only.
  - Entry and exit rules are plug-ins: one file per rule in `shared/entryRules/` / `shared/exitRules/`, sharing the rule
    shape and settings logic in `shared/rules/`. Add a rule by adding its file to the list; never add `if`s in callers.
  - The trade monitor service watches every open paper position, on live ticks from the server's own Kite ticker feed
    (`server/kiteTickerFeed.js`, admin session, LTP mode, one feed for all users), through one channel per source
    (`services/monitorChannels/`), never mixed: automated positions exit when an exit rule of their strategy, or a
    general rule of their owner, fires (P&L at the last traded price); manual ones at the target / stop-loss price from their order. A trailing stop-loss (the Target
    rule's Trail by ₹, or the order popup's) starts at the target instead of exiting there and exits once the
    gain falls back that much from its best (best price kept in memory while watched). The exit is an order
    (`orders.exit`, source Auto) filled at the bid / ask. It reloads a user's positions when they fill an order by hand
    or change their settings.
  - Every exit (`closePosition` in `server/tradeEngine/positions.js`) closes the automated trades behind an automated position:
    with the exit rule's reason from the monitor, or "Exited manually" (`MANUAL_EXIT`) from the Exit button. Positions are never deleted.
  - The session square-off service closes every open intraday paper position (manual and automated) its session left:
    after each close (and at startup while closed) at its last price after the close, dated at the session's end
    (`orders.squareOff`, the rules' `square-off` action, which the market-open rule doesn't cover); and every minute in
    market hours, any left from an earlier session as an ordinary exit at the bid / ask. Exit reason `session-square-off`.
  - Strategies (`server/tradeEngine/strategies/`) run on their own schedule and hand what they `prepare` to the signals
    service (`ctx.services.signals.submit`), which runs `select` (returning `{ instrumentToken, side, reason }` signals) for every
    user with automation on and the strategy active. Each strategy has its own settings (`config.strategies[id]`: active, params, execution modes, horizons, entry and exit
    rules); the account has the Algo Trading switch and the general rules over every strategy (`shared/generalRules/`:
    Maximum open positions, Max loss per day). Each signal is sized at the strategy's Max lots value (1 lot while it's off)
    × lot size, once per execution mode, checked against the strategy's settings (`checkStrategySettings`), then the
    general and the strategy's entry rules *before anything is saved* (a refused signal is only logged: entry rules decide
    whether to enter, they don't make trade records), then placed as an auto order (`orders.placeAuto`): a market order filled at
    the bid / ask, or a limit order. Each strategy keeps its own position in an instrument (`positions.strategy_id` is in
    the merge key) and exits only its own lots; the Positions page shows the legs combined, as the broker nets them. The first strategy, Expiry call sell, checks for a new OI snapshot every 30 s
    (the latest one at the open is marked seen, so a restart doesn't trade it again) and trades the Strategy card's
    signal from the day's first snapshot only, by the same code (`shared/optionAnalysis/expiryCallSell.js`).
