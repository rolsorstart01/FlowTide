## Performance pass, 2026-12-31, branch perf-pass-2026-12-31

Measured with `staticimg.py measure .` (local image bytes per page, no browser available).

| Page | Images before | After |
|---|---|---|
| Home, main, pricing | 429 KB | 37 KB |
| Contact | 488 KB | 96 KB |

Kept: the logo was a 1536 x 692 PNG (429 KB) shown at 35 to 50 px tall. Pages now use `logo-opt.png` (444 x 200, still sharp on 3x screens): 429 KB to 37 KB on every page. Original kept.

Not changed: `pages/main.html` loads the Phosphor icon script from unpkg without `defer` in `<head>`, which blocks first paint. Deferring it could make icons pop in a moment later, so it is left for you to decide.
