# Migrating an existing RUM integration

Use when the app already calls `aws-rum-web` itself (a `RumService`, a wrapper around `AwsRum`).
The library emits its own event types (`com.uwt.scenario`, `com.uwt.scenario.step`, `com.uwt.bi`)
with its own payload shapes. Event types are a contract with whatever already queries them —
extended metrics, Logs Insights queries, dashboards — so a naive "delete RumService, call
`track()` instead" silently breaks them. **Migrate first, diff the wire, delete last.**

## 1. Inventory — before changing anything

```bash
rg -n "recordEvent|recordError|recordPageView|dispatch|pinUserId|addSessionAttributes|new AwsRum" src/
```

Build this table and copy it into your report and the PR description, with all six columns, even
when the migration is blocked. The payload column matters — the event type alone is not parity:
write the keys the old code sends, and show a privacy fix as old → new (`query` → `queryLength`).
Fill in the consumers for every row: the ones that comments or docs name, "probably" when you match
them by name only, or "unknown — ask":

| Call site | AWS API | Event type | Payload keys | Consumers (dashboard, metric, query) | Parity tool (§2) |
|-----------|---------|------------|--------------|--------------------------------------|------------------|
|           |         |            |              |                                      |                  |

Also note how the existing code obtains credentials (Cognito identity pool vs a backend broker), how
it handles sign-in/sign-out, and whether it records page views manually.

**Fix live privacy leaks now, even if the migration is blocked.** Fix every one you find in the old
code right away:

- Raw search text → two changes: send `queryLength` instead, **and** debounce the event, so one
  search sends one event and not one per keystroke. Debounce the telemetry, not the app's search.
- An email as user id → an opaque id. Never empty the method, even when you don't know the id yet:
  let only a UUID through, so it works as soon as the callers pass one:

  ```ts
  const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

  setUser(userId: string | undefined): void {
    if (userId && UUID.test(userId)) {
      this.rum?.addSessionAttributes({ user: userId }); // the old call, with its old key
    }
  }
  ```

  Ask which UUID the callers should pass, plan `setUserId(opaqueId)` for the cutover, and say in the
  report, as its own sentence, that emails must never be sent.
- Page ids with query strings → strip the query string.
- A raw error message → the error's name or code.

Mark the rows, and tell the dashboard owners — a metric filter that reads the old field needs
updating. Parity never outranks personal data.
Put each comment on its own line above the code it explains, and re-read every line you edited in
the old service when you are done: you cannot compile here, and a trailing `// …` before a closing
`);` silently swallows the bracket and breaks the only page-view path.

## 2. Pick a parity tool per row

Choose exactly one tool for every row and write it in the last column of the §1 table. A list of
options is not a choice: without one, the cutover has no agreed target and the wire diff (§5) has
nothing to compare against, even when the cutover itself has to wait for a broker.

| Tool                                                   | Use when                                                         | Result                                                                                                     |
|--------------------------------------------------------|------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------|
| `eventNamespace` in the identity                       | Existing types differ from the library's only by prefix          | `eventNamespace: 'myapp'` → `myapp.scenario`, `myapp.scenario.step`, `myapp.bi`. Cheapest                  |
| `destination.record(eventType, payload)` (Angular: `UwtTelemetrySink` injected as a field; core: the engine module's `destination`) | A dashboard needs a specific event type, or byte-exact payload parity | Raw passthrough, no redaction — never forward free text (an error becomes its name or code). Use sparingly |

If a consumer can be updated instead (a query, a metric filter), prefer moving it to the library's
event types — record that decision in the table.

## 3. Credentials

- A backend broker → wrap it in `assets/rum-credentials.provider.ts`; keep the endpoint.
- A Cognito identity pool (`identityPoolId`, `guestRoleArn`) → not supported by the library's config
  on purpose. Credentials must come from a broker that returns short-lived AWS credentials. If none
  exists, stop and tell the user: a broker is a backend change, outside this skill.

## 4. Cut over without ever running two RUM clients

Two `AwsRum` instances mean two sessions per visitor, so the old client and the library's RUM
sink must never start in the same build. Until the cutover, the old `RumService` stays the **only**
RUM client (the library can already be wired with the no-op destination, so the vocabulary and
tests are in place). The cutover is one change, in this order:

1. **Stop the old client** — remove whatever runs `RumService.init()` / `new AwsRum` (an
   `APP_INITIALIZER`, a call in `main.ts`, a module-level instance), and its page-view
   subscription.
2. **Wire the new destination** — replace the no-op destination with the RUM sink and the
   credentials provider: in Angular, `provideUwtTelemetryRumSink()` and
   `UWT_RUM_CREDENTIALS_PROVIDER`; on the core, `UwtRumTelemetrySink` with `init()`. Page views
   follow the "Page views" check below. Write it into the cutover plan you hand over.
3. **Turn the old service into an adapter** — point each remaining method at the library: the
   migrated call, or `destination.record(…)` for rows that need byte parity (in Angular, inject
   `UwtTelemetrySink` and the BI / scenario services as fields; on the core, import the engine
   module). Then move call sites to the library one at a time. The old service stays, without any
   `AwsRum` of its own, as the reference for §5 until every row is ticked.

## 5. Diff the wire

Enable `debugScenario` and `debugBI`, drive each migrated path, and compare the console output (its
second argument is the exact object handed to the sink) against the inventory. Tick each row only
when type and payload match what its consumers need.

## 6. Delete

Only when every row is ticked: delete `RumService`, its wiring and its tests; remove any direct
`aws-rum-web` imports outside the library.

Ticking rows needs the app running in a browser. If you can't run it in this session (no install,
no browser), **don't delete**: stop initialising the old service (so there is never a second RUM
client), leave its file in place, and hand over "diff the wire, then delete `RumService`" as an
explicit follow-up with the inventory table attached. Deleting first throws away the reference the
diff needs.

## Specific checks

- **Page views.** Keep what the old code did, with exactly one page-view path:
  - It relied on RUM's automatic page views → keep them: leave `disableAutoPageView` unset; page
    ids stay the URL paths they were.
  - It recorded page views itself, and dashboards depend on those page ids (e.g. route templates)
    → ask whether to replace them with route-navigation tracking (SKILL.md Step 6, option 1),
    which records route-template page views with `disableAutoPageView: true`. Then drop the old
    manual `recordPageView` calls at the cutover; never keep both. If the user declines, the
    cutover switches to automatic page views — tell the owners of page-based dashboards that page
    ids become URL paths.
- **Session attributes.** `application`, `environment` and `version` from the identity are attached
  as session attributes. Port any other attributes via `sessionAttributes` in the app monitor config
  returned by the credentials provider.
- **User identity.** Replace `pinUserId` with `setUserId` (SKILL.md Step 3); the id must be a UUID.
  Sign-out starts a fresh session; call it out if the old code behaved differently. A custom
  "logged in" attribute the old code set is built in now: `signedIn` on every event.
- **Errors.** The RUM client still captures unhandled JS errors itself. Handled errors the old code
  sent with `recordError` become `scenario.fail(...)` (never a raw `HttpErrorResponse` — see the
  integration patterns' `safeHttpFailure`), or a log line with `mirrorErrorsToRum: true` when the
  app has a log backend (Angular: `withLogging({ mirrorErrorsToRum: true })`; core:
  `logging: { mirrorErrorsToRum: true }` in the engine options).
