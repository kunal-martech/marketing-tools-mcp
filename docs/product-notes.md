# Product notes: marketing-tools-mcp

Author: Kunal Yadav. Status: v0.1.0, public on GitHub, installable with npx from GitHub (not on npm). Everything below about outcomes is a plan, not a result: no one outside the author has used this yet.

## Problem and users

**Marketer working inside an AI assistant.** They already ask Claude to draft copy or summarise a report. When the question is "tag these links correctly" or "why did clicks fall", the model tends to answer fluently from guesswork. The mistakes are small and costly: a mixed-case `utm_source` that splits a GA4 report in two, a title that gets cut off in results, a period comparison with a wrong percentage.

**Agency analyst.** Runs the same checks across many clients every month, from exports and spreadsheets. Wants consistent rules and an answer in minutes, in a form that can be pasted into a report.

## Why expose existing tools to an AI agent

- **Deterministic where the model is not.** Pixel width of a title, UTM normalisation rules, GA4 channel classification and period-over-period deltas are calculations. A tool returns the same answer every time; the model is left to explain it.
- **Reuse of tested code.** The logic already exists as three small web apps of mine. The server vendors them unchanged (commit and checksum pinned, a test enforces it), so behaviour is not re-implemented and not re-invented.
- **Structured output the agent can chain.** Each tool returns text for the person and structured data for the model, for example audit links, then rebuild the failing ones, then hand back a CSV.

## Alternatives considered

| Option | Why not (or why not alone) |
| --- | --- |
| Paste the data into a chat and ask | No guarantee the arithmetic or rules are applied; results vary between runs. This is the baseline the tools are meant to improve on. |
| Use the standalone web apps | They exist and work. The gap is the workflow: copy data out of the chat, into the app, and back. The MCP server removes that step; the apps stay for people who do not use an assistant. |
| Remote HTTP server | Would need hosting, authentication and a decision on storing client data. A local stdio server needs none of these and keeps data on the machine. |

## What was cut, and why

- **ZIP and Compare-mode Search Console exports.** Extra parsing paths with more ways to be wrong. The tool says what to do instead (unzip, export each period). Available in the web app.
- **HTTP transport and hosting.** Cost, security surface and data-handling questions out of proportion to a first version.
- **MCP resources and prompts.** Tools alone cover the use cases; prompts can be added once real usage shows which are worth shipping.
- **Writing files.** Keeps the server read-only, which makes it simple to explain and to trust. Results come back inline, including a CSV string.
- **Live Search Console API and sign-in.** Adds OAuth, tokens and account risk. Exports are enough to answer "what changed".
- **v2 SDK.** Its server package needs Node 20 or newer; v1.x supports Node 18, so more people can run it.

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Model misreads or embellishes tool output | Output carries explicit counts, status per row, warnings and caveats; summaries are written in plain language; the structured data is available to check against. Residual risk remains and is stated in the README. |
| Truncation hides rows | A `truncated` flag and total counts are returned; summary counts cover every row. |
| File access reads something it should not | Read-only; `.csv`, `.tsv`, `.txt` only; size cap; symlinks resolved; optional folder confinement and a switch to disable files. |
| Sensitive client data reaches a model provider | The server itself makes no network calls, but the AI client sends conversation content to its provider. Stated in the README; use paths and a folder root to keep raw files out of the chat where policy requires it. |
| Estimates presented as facts (pixel width) | Described as an Arial estimate in the tool description and README. |

## Success metrics (targets to set and measure after launch, not results)

| Metric | Definition | How it would be measured without telemetry |
| --- | --- | --- |
| Activation | A new user completes one successful tool call within their first session. | Short opt-in feedback form linked from the README; GitHub issue template asking "did your first call work?". |
| Tool-call error rate | Share of calls returning an error. | Users paste the error text in issues; the server's error messages are specific enough to classify. Optionally, an opt-in local log counter could be added later, off by default. |
| Repeat usage | Same person uses it again in a later week. | Feedback form question ("how many times last month?"); repository stars and issue follow-ups as weak signals. |
| Time to answer | Minutes from export to usable answer, versus the manual route. | A small timed comparison with a handful of volunteers on the same task, recorded by hand. |
| Correctness | Tool output matches a manual check on sample files. | Already partly covered by the test suite (55 tests on fixtures); extend with user-submitted anonymised cases. |

Targets (for example an activation rate or an error-rate ceiling) should be set before the first outside users, so the numbers can be judged honestly afterwards.

## Next steps

1. Publish the repository and confirm the `npx` install from GitHub.
2. Run the timed comparison with a few marketers and one agency analyst.
3. Review feedback and issues after four weeks; decide whether to add prompts, Node 20+ features, or a hosted option.
