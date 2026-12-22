# Vendored sources

These files are copied unchanged (byte for byte) from three MIT-licensed, zero-dependency
projects by Kunal Yadav. They are UMD/CommonJS; `vendor/package.json` (`{"type":"commonjs"}`)
lets them load under the ESM root package.

Licence for all: MIT, Copyright (c) 2026 Kunal Yadav.

| File | Source repo | Commit | sha256 |
| --- | --- | --- | --- |
| links.js | https://github.com/kunal-martech/campaign-link-builder | e0771340b52d6abd362356709476e88db357d6f7 | 815f6e47e48a7db38b9ad6ed04a4afa4beaebba9ba74a6ca46b50095024b6470 |
| checker.js | https://github.com/kunal-martech/snippet-checker | 20a9706ce0368e33f68d36f282520ce54d84b59f | 2fcb10181bd9323a5f55ad3a4a62d68f1a6eb8f80d9568126df08ad2612a12e4 |
| widths.js | https://github.com/kunal-martech/snippet-checker | 20a9706ce0368e33f68d36f282520ce54d84b59f | 56d43fe0d54491795554e7050ec9719bb2d79e3926f93405e3ee6b5a8cf5af71 |
| report.js | https://github.com/kunal-martech/search-report-explainer | 54d2673d7f53e5c98ff9ba1ba92ddc78680f81a0 | 76d111924af6e99b7546e2f5eca839f0ee0e8578ab75cce81d14aa9d2ca532a4 |

## How to update

1. Check out the new commit of the source repo and copy the file(s) over without editing them.
2. Run `shasum -a 256 vendor/<file>` and update the commit hash and sha256 above.
3. Run `npm test` (the fixtures assert real computed values, so behaviour changes show up).
4. Never patch files in this directory; send changes upstream.
