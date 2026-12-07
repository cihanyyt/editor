# Vendored dependencies

Everything the app loads lives here so it works with no network. Files are copied
unmodified from the npm packages (and Google Fonts) — there is no build step.

| File | Package | Source in package | Licence |
|---|---|---|---|
| `quill.min.js`, `quill.snow.css` | quill@1.3.7 | `dist/` | BSD-3-Clause |
| `marked.min.js` | marked@9.1.6 | `marked.min.js` | MIT |
| `turndown.js` | turndown@7.1.2 | `dist/turndown.js` (browser build, unminified) | MIT |
| `jszip.min.js` | jszip@3.10.1 | `dist/jszip.min.js` | MIT or GPLv3 |
| `purify.min.js` | dompurify@3.5.1 | `dist/purify.min.js` | Apache-2.0 or MPL-2.0 |
| `fonts/*.woff2`, `fonts/fonts.css` | Google Fonts: Inter, JetBrains Mono, Merriweather, Syne | `fonts.googleapis.com/css2` (woff2, all subsets) | SIL OFL 1.1 |

`quill.min.js`, `marked.min.js` and `jszip.min.js` are byte-identical to the cdnjs files
the app used before (same SRI hashes). `purify.min.js` was updated to 3.5.1 from the npm
package (3.4.16 is covered by an advisory for versions before 3.5.0).

Licence texts are in `licenses/`.

## Updating a library

1. `npm pack <name>@<version>` in a scratch folder, extract, copy the file from the path above.
2. Update the version in `CLAUDE.md` / `README.md` and this table.
3. If a file name changes, update `index.html` and the `PRECACHE` list in `../sw.js`.
4. Bump `CACHE` in `../sw.js` so installed copies download the new file.
5. `bash tests/run-tests.sh` (it fails if `sw.js` doesn't list every file in `vendor/`).
