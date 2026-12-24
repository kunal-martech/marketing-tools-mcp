# Decision log: marketing-tools-mcp

Seven product decisions behind this server. Each one lists the problem, the options, the choice and the cost. Metrics are proposed. None has been measured, because no one outside the author has used the server yet.

## 1. Run locally over stdio, not as a hosted server

- **Context:** A marketer wants their AI assistant to check campaign links and titles. Their files are often client exports.
- **Options considered:** (a) a hosted HTTP server; (b) a local stdio server; (c) no server, just paste data into chat.
- **Chosen:** A local stdio server, installed with npx from GitHub.
- **Why:** A hosted server needs hosting, sign-in and a plan for storing client data. Stdio needs none of these. The server makes no network calls.
- **Trade-off accepted:** Each user must install Node and edit their client config. There is no one-click setup.
- **How we'd measure it (proposed):** Share of new users who finish one successful tool call in their first session.
- **Evidence:** `docs/product-notes.md` ("Alternatives considered", "What was cut"). Test `the server never imports network modules` in `test/inputs.test.js`. The README says "stdio only".

## 2. All four tools are read-only

- **Context:** Users must trust a tool that an AI model can call on its own.
- **Options considered:** (a) tools that write result files; (b) tools that only return results.
- **Chosen:** Return everything inline, including a CSV string. Never write files.
- **Why:** Read-only is simple to explain and safe to approve.
- **Trade-off accepted:** The user must copy or save the CSV themselves.
- **How we'd measure it (proposed):** Count of issues reporting unwanted changes (target: zero). Also the share of users who say they were comfortable approving the tools.
- **Evidence:** `ANNOTATIONS` in `src/common.js` (read-only, non-destructive, idempotent). Test `e2e: listTools returns exactly the four tools with schemas and read-only annotations` in `test/e2e.test.js`.

## 3. Reuse the original code unchanged, pinned by checksum

- **Context:** The checking logic already existed as three small web apps. Rewriting it would risk new bugs and different answers.
- **Options considered:** (a) rewrite the logic inside the server; (b) depend on the three repos as packages; (c) copy the files unchanged into `vendor/` and pin them.
- **Chosen:** Copy the files unchanged. Record each source commit and sha256 in `vendor/SOURCES.md`.
- **Why:** The web apps and the server give the same answers. A test fails if anyone edits a vendored file.
- **Trade-off accepted:** Fixes must go upstream first, then be copied over by hand. The vendored files use a different module style, so `vendor/package.json` marks them as CommonJS.
- **How we'd measure it (proposed):** Number of mismatches between the web apps and the server on the same input (target: zero).
- **Evidence:** `vendor/SOURCES.md`. Test `vendored files match the sha256 recorded in vendor/SOURCES.md` in `test/vendor.test.js`.

## 4. Use SDK v1 so Node 18 still works

- **Context:** The newer MCP SDK package is a different, newer release line.
- **Options considered:** (a) the v2 package `@modelcontextprotocol/server`; (b) `@modelcontextprotocol/sdk` v1.x.
- **Chosen:** v1.x (`^1.32.3`).
- **Why:** v1 declares Node 18 or newer. v2 declares Node 20 or newer (checked with `npm view @modelcontextprotocol/server engines`), so it would shut out some users.
- **Trade-off accepted:** We build on the older line and will need to migrate later.
- **How we'd measure it (proposed):** Install failures caused by the Node version, counted from user issues.
- **Evidence:** README "For developers" and `docs/product-notes.md` ("What was cut"). The README also says Node 18 and 20 were not tested, so this is a declared minimum, not a verified one.

## 5. Limit what files the server can read

- **Context:** The tools accept a file path. A model could be asked, or tricked, into reading a file that is not a marketing export.
- **Options considered:** (a) accept any path; (b) inline text only; (c) allow paths, with strict limits.
- **Chosen:** Allow paths with limits. Only `.csv`, `.tsv` and `.txt`. Size cap of 5 MB by default. Symlinks are resolved before checking. Optional `MARKETING_TOOLS_FILE_ROOT` confines reads to one folder. `MARKETING_TOOLS_DISABLE_FILES=1` turns file reads off.
- **Why:** Large exports are awkward to paste into chat. The limits keep the risk small.
- **Trade-off accepted:** Excel files and files outside the allowed folder are refused. The user must save as CSV first.
- **How we'd measure it (proposed):** Share of file-path calls that fail on a limit, and whether users find the error messages clear enough to fix the problem.
- **Evidence:** `readTextFile` in `src/inputs.js`. Tests in `test/inputs.test.js`: `file read: extension allow-list`, `file read: symlink with allowed name pointing at a disallowed file is refused`, `MARKETING_TOOLS_FILE_ROOT confines realpath, including via symlink and ..`, `MARKETING_TOOLS_DISABLE_FILES=1 disables path inputs but not inline text`.

## 6. Cap structured results at 200 rows

- **Context:** A model has a limited context window. A 10,000-row result would crowd out the conversation.
- **Options considered:** (a) return every row; (b) cap the rows and say so.
- **Chosen:** Return at most 200 rows in structured data. Summary counts cover every row. A `truncated` flag and a total count say when rows were cut. Inputs up to 10,000 rows are still accepted.
- **Why:** The user still sees the full picture in the counts and the worst rows.
- **Trade-off accepted:** The `csv` field of the link tools covers only the returned rows. To get every row, the user must run the tool in batches.
- **How we'd measure it (proposed):** Share of calls where `truncated` is true, and how many users then ask for the rest.
- **Evidence:** `MAX_STRUCTURED_ROWS` in `src/common.js`. Tests `build: large input is truncated in text (50) and structured data (200)` and `audit: truncation caps structured results at 200` in `test/links.test.js`. README "Limitations".

## 7. Return a short text summary and full structured JSON

- **Context:** A person reads the text reply. The model can chain the structured data into the next step, such as audit links, then rebuild the failing ones.
- **Options considered:** (a) text only; (b) JSON only; (c) both.
- **Chosen:** Both. The text lists the first 50 links or 25 problem pages. `structuredContent` carries the full data up to 200 rows, with an output schema.
- **Why:** Short text is easy to read. Structured data is easy to check and reuse.
- **Trade-off accepted:** The two views differ on purpose. The model may quote the shorter one and miss rows. The README says the model can misread output and numbers should be checked against the structured data.
- **How we'd measure it (proposed):** Spot-check sample conversations: does the model's answer match the structured data? Target set before launch.
- **Evidence:** `ok()` in `src/common.js`. `TEXT_ROWS` and `MAX_TEXT_ITEMS` in `src/tools/check_snippets.js` and `src/common.js`. Test `snippets: truncation caps structured rows at 200 and text rows at 25, summary covers all` in `test/snippets.test.js`.
