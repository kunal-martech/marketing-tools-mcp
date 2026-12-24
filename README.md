# marketing-tools-mcp

Four marketing checks your AI assistant can run for you: build and audit GA4 campaign links, check page titles and meta descriptions, and explain a month-on-month Search Console change.

**What MCP is.** The Model Context Protocol (MCP) is an open-source standard for connecting AI applications such as Claude to external tools and data ([modelcontextprotocol.io](https://modelcontextprotocol.io)). This package is an MCP server: once connected, your assistant can call these tools instead of guessing the answer.

Status: version 0.1.0. Runs on your own machine over stdio. Install from GitHub with npx; not on npm.

## What you can ask

Paste text or CSV into the chat, or give a path to a `.csv` / `.tsv` / `.txt` file on your computer.

**Build campaign links** (`build_campaign_links`)
- "Build UTM links for these 5 URLs for our Diwali email campaign. Source is newsletter, medium is email, campaign is diwali-2026." (then paste the URLs)
- "Here is a CSV with url, source, medium, campaign. Tag every row and tell me which ones will land in the wrong GA4 channel."
- "Tag these links, but only allow the sources google, meta and newsletter, and treat anything else as an error."

**Audit existing links** (`audit_campaign_links`)
- "Check these tagged links before we send the campaign." (paste URLs, one per line)
- "Audit `~/Downloads/live-links.csv` (a leading `~` is expanded to your home folder, subject to the file rules above). Are any tags missing, misspelt or placed after a #?"

**Check titles and descriptions** (`check_snippets`)
- "Check these page titles and descriptions. Our brand is Acme Legal." (paste a CSV with URL, Title, Description)
- "Which of these 200 pages have titles that will be cut off in Google or duplicate descriptions?"
- "Check this sheet against a 55-character title limit and 150-character descriptions."

**Explain a Search Console change** (`explain_search_report`)
- "Here are my Search Console exports for this month and last month (Queries tab). What changed?"
- "Compare these two Pages exports and list the biggest losers and any pages with low CTR for their position."
- "Which queries are stuck between positions 8 and 20 and could reach page one?"

## Tools

All four tools are read-only. They do not change files, call websites or send anything anywhere.

| Tool | What it does | Main inputs | Output |
| --- | --- | --- | --- |
| `build_campaign_links` | Adds `utm_*` tags to URLs, normalises values (spaces to a separator, lowercase), checks sources and mediums against allowed lists, shows the GA4 default channel group, flags duplicates and inconsistent spelling across the list. | One of `rows` (objects with url, source, medium, campaign; optional term, content, id), `csv` (text) or `csv_path` (file). Optional `convention`: `separator`, `lowercase`, `allowedSources`, `allowedMediums`, `enforceAllowed` (`warn`, `error`, `off`). | Counts, each tagged URL with status and issues, list-level issues, a result CSV, notes. |
| `audit_campaign_links` | Checks URLs that already have tags: missing source/medium/campaign, typos such as `utm_campain`, duplicate or conflicting parameters, uppercase, spaces, broken `%` encoding, tags after a `#`, `&amp;` copied from HTML, unknown sources/mediums, source/medium pairs that land in the wrong channel. | One of `urls` (list), `text` (one URL per line, or CSV with a `url` column) or `file_path`. Optional `convention` as above. | Counts, each URL with status, parameters found, channel and issues, list-level issues, a result CSV, notes. |
| `check_snippets` | Scores page titles and meta descriptions (0 to 100, pass / warn / fail): length, estimated pixel width, missing, duplicate and near-duplicate text, generic titles, brand placement and separator, hype words, HTML entities, main-keyword coverage. | One of `rows` (url, title, description, keyword), `csv` or `csv_path`. Optional `brand`, `title_max_chars` (60), `title_min_chars` (30), `title_max_px` (600), `desc_max_chars` (160), `desc_min_chars` (70), and column overrides `url_col`, `keyword_col`, `title_col`, `desc_col`. | Summary counts, the lowest-scoring pages with issues, all rows in structured data, which columns were detected. |
| `explain_search_report` | Compares two Google Search Console performance exports (current vs previous period, both Queries or both Pages) and explains the change: clicks, impressions, CTR, average position, top gainers and losers, new and lost items, queries at positions 8 to 20, pages with low CTR for their position. | `current_csv` or `current_path`, and `previous_csv` or `previous_path`. Optional `kind` (`queries` or `pages`, auto-detected otherwise) and `top` (1 to 100). | A plain-English summary with bullets, warnings and caveats, plus the full comparison in structured data. |

For each input, give exactly one source. Giving none, or more than one, returns an error that says so.

## Tested in Claude Code (25 Dec 2026)

Run with Claude Code 2.1.355 (headless `-p`, `--model sonnet`, `--output-format json`), on macOS, with only this server's tools allowed. Four prompts, one per tool, using the repo's fixtures. Each answer was compared with the tool's output called directly.

| Prompt | Tool called | Call succeeded | Answer correct | Wall time |
| --- | --- | --- | --- | --- |
| Build links for 3 URLs (newsletter / email / dec-sale) | `build_campaign_links` | yes | yes: 3 links, channel Email | 19 s |
| Audit 5 tagged links from a file | `audit_campaign_links` | yes | yes: 1 ok, 1 warning, 3 errors; every issue matched the tool output | 22 s |
| Check titles and descriptions in `snippets.csv` | `check_snippets` | yes | yes: 5 of 7 fail, scores matched | 21 s |
| Explain the two Queries exports | `explain_search_report` | yes | yes: clicks +5.7%, impressions -2.4%, gainers and losers matched | 23 s |

- Each run called the right tool once, with no MCP errors. The four runs were started at the same time, so the times are indicative, not a single-run benchmark; the model's own time was 14 to 18 s per run.
- Claude Code also tried to read the input file directly in some runs. Those reads were denied because only this server's tools were allowed, and Claude then used the tool.
- One run reported a "build log not saved" permission message. That is Claude's own housekeeping in this machine's setup, not a server fault.
- One run per prompt only. Results from a model can differ between runs.

The temporary config that worked, passed with `--mcp-config` (and `--strict-mcp-config`) so no Claude settings were changed:

```json
{
  "mcpServers": {
    "marketing-tools": {
      "command": "node",
      "args": ["/path/to/marketing-tools-mcp/bin/server.js"]
    }
  }
}
```

```bash
claude -p "Build UTM links for ..." --mcp-config /path/to/config.json --strict-mcp-config \
  --allowedTools "mcp__marketing-tools__*" --model sonnet --output-format json
```

Claude Desktop is still untested.

## Install

Requirements: Node.js 18 or newer. (Tested here only on Node 25.9.0; see Measured facts.)

### Option 1: from a local clone (works now)

```bash
git clone https://github.com/kunal-martech/marketing-tools-mcp.git
cd marketing-tools-mcp
npm install
```

The server entry point is `bin/server.js` in that folder. Use its absolute path below, for example `/path/to/marketing-tools-mcp/bin/server.js`.

Check it starts:

```bash
node bin/server.js
```

It prints `[marketing-tools-mcp] ready on stdio` to stderr and then waits for an MCP client on stdin. Press Ctrl+C to stop.

### Option 2: npx from GitHub

```bash
npx -y github:kunal-martech/marketing-tools-mcp
```

Tested on 23 Dec 2026: `npx -y github:kunal-martech/marketing-tools-mcp` installs the server, starts it and answers an `initialize` request.

### Claude Desktop

Open Claude Desktop, then the Claude menu, Settings, Developer, Edit Config. The file is:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

Add the server under `mcpServers`, using the absolute path to `bin/server.js`:

```json
{
  "mcpServers": {
    "marketing-tools": {
      "command": "node",
      "args": ["/path/to/marketing-tools-mcp/bin/server.js"]
    }
  }
}
```

With options (see below):

```json
{
  "mcpServers": {
    "marketing-tools": {
      "command": "node",
      "args": ["/path/to/marketing-tools-mcp/bin/server.js"],
      "env": {
        "MARKETING_TOOLS_FILE_ROOT": "/path/to/marketing-exports"
      }
    }
  }
}
```

The npx form is:

```json
{
  "mcpServers": {
    "marketing-tools": {
      "command": "npx",
      "args": ["-y", "github:kunal-martech/marketing-tools-mcp"]
    }
  }
}
```

Save the file, fully quit Claude Desktop and start it again. On Windows, use double backslashes in paths inside JSON (`C:\\Users\\you\\marketing-tools-mcp\\bin\\server.js`). The MCP documentation's Windows examples call `npx` directly and do not mention `cmd /c`; the `node` form above avoids `npx` altogether. Logs are in `~/Library/Logs/Claude` on macOS and `%APPDATA%\Claude\logs` on Windows (`mcp-server-<name>.log` holds the server's stderr).

### Claude Code

```bash
claude mcp add --transport stdio marketing-tools -- node /path/to/marketing-tools-mcp/bin/server.js
```

With an environment variable and user-wide scope (options go before the server name; `--` separates Claude's options from the server command):

```bash
claude mcp add --scope user --env MARKETING_TOOLS_FILE_ROOT=/path/to/marketing-exports --transport stdio marketing-tools -- node /path/to/marketing-tools-mcp/bin/server.js
```

`--scope` accepts `local` (default), `project` or `user`. Put another option such as `--transport stdio` between `--env` and the server name, otherwise the name is read as another `KEY=value`. The npx form:

```bash
claude mcp add --transport stdio marketing-tools -- npx -y github:kunal-martech/marketing-tools-mcp
```

Check it with `claude mcp list` (shows Connected or Failed) or `/mcp` inside a session.

### Other MCP clients

Any client that can launch a stdio server needs only a command: `node /absolute/path/to/marketing-tools-mcp/bin/server.js`. The server speaks MCP over stdin/stdout and writes diagnostics to stderr only.

## Options (environment variables)

Read on every call. All are optional.

| Variable | Effect | Default |
| --- | --- | --- |
| `MARKETING_TOOLS_MAX_BYTES` | Largest allowed text input or file, in bytes. Must be a positive whole number; anything else is ignored. | 5 MB (5,242,880) |
| `MARKETING_TOOLS_FILE_ROOT` | If set, every file path must resolve (after following symlinks) inside this folder. | not set |
| `MARKETING_TOOLS_DISABLE_FILES` | Set to `1` to turn off every `*_path` / `file_path` input; data must then be pasted inline. | off |

Note: the schema-level limit on pasted text is fixed when the server starts, so restart the server after changing `MARKETING_TOOLS_MAX_BYTES`.

### File safety

- Files are only read, never written, moved or deleted.
- Only `.csv`, `.tsv` and `.txt` files are accepted (checked on the given name and on the real file after symlinks).
- Size is checked before reading; files over the cap are refused.
- Excel/zip files are refused with a message to save as "CSV UTF-8". Files that are not valid UTF-8 are read as Windows-1252 and the tool says so.
- Relative paths resolve against the folder the server was started from. Use absolute paths.
- Set `MARKETING_TOOLS_FILE_ROOT` to confine reads to one folder, or `MARKETING_TOOLS_DISABLE_FILES=1` to switch file access off.

## Privacy

- The server runs on your machine. It makes no network calls, has no telemetry and keeps no logs of your data. Its own diagnostics go to stderr.
- Your AI client is a separate matter. Whatever you paste, and whatever the tools return, is part of the conversation and is sent by the client to its model provider under that provider's terms. Do not paste data you are not allowed to share with it.

## Measured facts

Measured on Apple M1, macOS 27.2.1, Node v25.9.0, on 23 December 2026.

- `npm test`: 55 tests, 55 passed, 0 failed (about 0.8 s).
- `npm run bench` (median of 21 runs; cold start median of 5):

| Benchmark | Median | Min | Max |
| --- | --- | --- | --- |
| build_campaign_links (12-row csv) | 0.29 ms | 0.20 ms | 1.46 ms |
| build_campaign_links (1000 rows) | 4.23 ms | 3.57 ms | 6.57 ms |
| audit_campaign_links (3 urls) | 0.09 ms | 0.06 ms | 0.62 ms |
| check_snippets (7-row csv) | 0.30 ms | 0.26 ms | 0.43 ms |
| check_snippets (1000 rows) | 75.61 ms | 62.19 ms | 109.68 ms |
| explain_search_report (queries, 51 rows) | 0.26 ms | 0.22 ms | 0.45 ms |
| explain_search_report (pages, 22 rows) | 0.16 ms | 0.16 ms | 0.19 ms |
| e2e cold start (spawn to listTools) | 137.27 ms | 114.02 ms | 152.21 ms |

These time the handlers on the test fixtures, not the AI model's response time. Measured on an Apple M1 with Node 25.9.0 while the machine was busy (load average about 4), so treat the numbers as indicative. Node 18 and 20 were not tested.

## Limitations

- Structured results are capped at 200 rows per call; the summary counts cover all rows, and `truncated` says when rows were cut. The `csv` field of the link tools covers only the returned (capped) rows. The text reply is a human summary that lists the first 50 links (campaign tools) or 25 problem pages (title checker), while `structuredContent` carries the full data up to the 200-row cap. The two intentionally differ.
- Search Console exports must have English headers: Top queries or Top pages, then Clicks, Impressions, CTR, Position. Exports in other languages are not recognised.
- Row numbering: in `check_snippets`, CSV rows use spreadsheet numbering (the header is row 1, so data starts at row 2) while `rows` input is numbered from 1; the link tools number rows from 1.
- An Excel `sep=;` first line in CSV text or files is ignored; the delimiter is auto-detected.
- Pixel width is an estimate from Arial character widths at 20px, against a default 600px cut-off. Google's real cut-off varies with device and font.
- The title and description checker looks at the text you give it. It does not fetch pages.
- Search Console exports are limited to 1,000 rows per table, so "new" and "lost" items may only have crossed that limit.
- `explain_search_report` takes one CSV per period. ZIP downloads are not read (unzip and use Queries.csv or Pages.csv), and Compare-mode exports are rejected. Both periods must be the same table type.
- No live Search Console, GA4 or ad-platform connection; no sign-in. You supply exports.
- Channel classification follows the built-in GA4 default channel group rules and cannot see custom channel groups.
- Large inputs are accepted up to 10,000 rows for `rows`/`urls`, but only 200 come back in structured form.
- The AI may still misread or over-explain tool output. Check important numbers against the structured data.
- stdio only: no hosted or HTTP version; no MCP resources or prompts.

## For developers

```
bin/server.js        stdio entry point (logs "ready" to stderr)
src/server.js        registers the four tools
src/inputs.js        one-source-of-input rule, safe file reading, env limits
src/common.js        shared schemas, caps (200 rows, 50 text items), annotations
src/tools/           one file per tool: name, zod schema, handler
vendor/              unchanged copies of three earlier projects (see vendor/SOURCES.md)
scripts/bench.js     timing script behind `npm run bench`
test/                node:test suites and CSV fixtures
docs/                product notes
```

- Run tests: `npm test` (Node's built-in test runner). Benchmarks: `npm run bench`. Start: `npm start`.
- Vendored modules (`links.js`, `checker.js`, `widths.js`, `report.js`) come from my own MIT-licensed projects at pinned commits. `vendor/SOURCES.md` lists commit and sha256 for each; a test fails if a file is edited.
- All tools carry read-only, non-destructive, idempotent annotations, and return both text and structured content with an output schema.
- SDK: `@modelcontextprotocol/sdk` v1.x (^1.32.3), which declares Node >=18. The v2 package `@modelcontextprotocol/server` declares Node >=20 (checked with `npm view @modelcontextprotocol/server engines`), so using it would raise the minimum Node version.

Why the server is built this way: see [docs/decisions.md](docs/decisions.md).

## Licence

MIT. Copyright (c) 2026 Kunal Yadav. See `LICENSE`.

Built with AI coding assistance.
