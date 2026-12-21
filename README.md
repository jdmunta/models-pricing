# AI Model Price Comparison

Compare what AI models cost across **OpenAI, Anthropic, Google, xAI (Grok) and Meta**, the US model makers **Amazon, Microsoft, NVIDIA, IBM and Perplexity**, and what the same models cost on **AWS Bedrock**.

**Live:** https://model-pricing.up.railway.app

Prices are in US dollars per 1 million tokens (about 750,000 words). *Input* is the text you send; *output* is the text the model writes back.

## What it does

- **All models and prices**: current input, output and cached-input price (input read from the prompt cache, where the source lists one), the first price this dashboard recorded (so rises and drops stand out), AWS Bedrock price, context window, max output and release date. Filter by company, search, sort.
- **Prices at a glance**: every model's input price on one scale, labelled with short names. Click a model or company to jump to it in the table.
- **What would it cost per month?** Pick a workload (chat assistant, document Q&A, content writing, high-volume API, or your own token counts) and how much of the input is read from the prompt cache, and see the monthly bill per model, on log graph paper. Cached input uses each model's cached-input price; models without one pay full input price, and one-off cache-write surcharges are not included.
- **Must-haves**: show only models that read images, use tools, have open weights or a minimum context window; the table and the cost charts both follow.
- **Compare side by side**: put 2 to 4 models next to each other: monthly cost for your workload, prices, context, max output and capabilities.
- **New, ending and unlisted models**: each refresh adds newly released models, tags recent ones, shows the end date when OpenRouter gives one, and marks models it no longer lists (kept in the table, left out of the charts).
- **Copy link**: puts the current view (token volumes, cache share, comparison, must-haves, chosen models, filters, search, sort) in a link, so a colleague opens the same comparison. Their own saved settings stay as they were until they change something.
- **Input vs output price map**: every model on log–log graph paper, coloured by company and labelled in place, with dashed lines of equal monthly cost for your workload.
- **Same model, bought direct or on AWS Bedrock**: which models cost more (or less) on Bedrock.
- **Try a model yourself**: a ready-to-run `curl` command for any model and prompt, through the maker's own API (OpenAI, Claude, Gemini, xAI, Perplexity) or through OpenRouter for every model. You run it with your own key; the page never sees it.
- **Ask a question about prices**: an optional AI assistant that answers from the price table.
- **Check prices at the source**: links to each company's official price list.
- **Refresh**: pulls the latest prices on demand, and the server refreshes on its own once a day.
- Light, dark or automatic theme.
- **Usage stats** at [`/stats`](https://model-pricing.up.railway.app/stats): visitors, visits, questions and Try copies per day. No cookies or third-party trackers; a visitor is a hash of address + browser + a salt replaced every day, so people are counted per day but never identified. Saved next to the prices (`stats.json` beside `DATA_FILE`).

## Where the prices come from

Prices come from the public [OpenRouter models API](https://openrouter.ai/api/v1/models) (no key needed). For AWS Bedrock, each refresh asks OpenRouter which hosts serve each model (`/api/v1/models/{id}/endpoints`) and keeps the cheapest Bedrock region; a failed lookup keeps the last known value. OpenRouter prices normally match each company's list price but can differ from regional, batch, cached-token or enterprise rates, so check the official price list before you buy.

Meta covers both `meta/` (Muse) and `meta-llama/` (Llama) models. Variants such as `:free` and models without a token price (image, audio) are left out.

## Run it locally

Node 20 or later, no dependencies to install.

```sh
git clone https://github.com/jdmunta/models-pricing.git
cd models-pricing
npm start          # http://localhost:21300 (or $PORT)
npm test           # unit and API tests (node:test)
npm run refresh    # refresh data/prices.json from the command line
```

`data/prices.json` ships with a recent snapshot, so the page works before the first refresh.

## Configuration

All optional.

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default 21300). |
| `DATA_FILE` | Where the price snapshot is saved, e.g. `/data/prices.json` on a persistent volume. Seeded from `data/prices.json` on first start. |
| `AI_PROXY_URL`, `AI_PROXY_KEY` | An OpenAI-compatible chat-completions endpoint and key for the price assistant (`POST {AI_PROXY_URL}/v1/chat/completions`). Without them the assistant says it is not configured; everything else works. |
| `AI_MODEL` | Model name sent to that endpoint. |
| `REFRESH_COOLDOWN_MIN` | A Refresh within this many minutes of the last one returns the saved prices without calling OpenRouter (default 10). |
| `AUTO_REFRESH_HOURS` | The server refreshes by itself when prices are older than this (checked hourly; default 24, `0` turns it off). |
| `REQ_PER_IP_PER_MIN` | Site-wide requests allowed per visitor per minute before a `429` (default 240; a page load makes about 4). Visitors are identified by the `X-Real-IP` header that Railway's edge sets; behind another proxy, make sure it sets that header. |
| `BUDDY_PER_IP_PER_HOUR`, `BUDDY_DAILY_LIMIT` | Caps on assistant questions per visitor per hour (default 20) and in total per day (default 500), so a public link can't run up the AI bill. |

## Deploy

Any Node host works: `npm start`, with `PORT` set by the host. The live site runs on [Railway](https://railway.app) with a volume mounted at `/data` and `DATA_FILE=/data/prices.json`, so refreshed prices survive redeploys.

## API

- `GET /api/prices` → `{ buddy, providers, bedrock, source, lastRefreshed, models[] }`
- `POST /api/refresh` → the same plus `changes: { added, changed, unchanged }`; within the cooldown it adds `recentMinutes` and returns the saved prices; `502` keeps saved prices on failure.
- `POST /api/hit` `{ kind: "visits" | "tries" }` → `204` (bots ignored, 300 per address per hour)
- `GET /api/stats` → `{ since, today, last7, last30, all, days[] }`
- `POST /api/buddy` `{ message, history? }` → `{ source: "ai" | "fallback" | "limit", reply }`

## Project layout

| Path | What it is |
| --- | --- |
| `server.js` | HTTP server: static files, JSON API, refresh, rate limits, daily auto-refresh. |
| `lib/pricing.js` | Provider list, normalising OpenRouter data, merging snapshots (original price, history), Bedrock price pick. |
| `lib/stats.js` | Daily usage counter (privacy-friendly unique visitors). |
| `public/stats.html` | The usage stats page. |
| `lib/buddy.js` | Price assistant: builds the price table context and calls the AI endpoint. |
| `public/index.html` | The whole page: layout, charts (SVG) and behaviour, no framework. |
| `public/playground.js` | Builds the `curl` commands. |
| `test/` | Tests for all of the above. |

## Contributing

Issues and pull requests are welcome, for example a model shown under the wrong company, a maker API whose model id differs from OpenRouter's, or a provider to add (a new entry in `PROVIDERS` in `lib/pricing.js`). Please run `npm test` before opening a pull request.

## Disclaimer

A personal project, not affiliated with or endorsed by any company listed or by the author's employer. Prices are for comparison only and may be out of date. Product and company names are trademarks of their owners.

## License

[MIT](LICENSE) © 2026 Jagadesh Munta
