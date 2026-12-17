# AI Model Price Comparison

Dashboard comparing AI model prices across OpenAI, Anthropic, Google, xAI (Grok) and Meta, the US model makers Amazon, Microsoft, NVIDIA, IBM and Perplexity, and the same models' prices on AWS Bedrock.

Live: https://model-pricing.up.railway.app

- **Refresh** pulls the latest prices from the OpenRouter models API (`/api/v1/models`, no key needed).
- **Original price** columns keep the first price recorded for each model; the Change column shows the move since.
- **Labelled price strip**: every model's input price on a log scale with a short name; click a model or provider name to jump to it in the table.
- **Double-check links** to each provider's official price list and the OpenRouter page the data comes from (Meta publishes no per-token price list).
- **AWS Bedrock** columns and filter: each refresh asks OpenRouter which hosts serve each model (`/api/v1/models/{id}/endpoints`, 8 at a time) and keeps the cheapest Amazon Bedrock region. A failed lookup keeps the last known value.
- Meta covers both `meta/` (Muse) and `meta-llama/` (Llama) models.
- **Cost comparison**: monthly bill for a workload (presets or your own token volumes) drawn on log graph paper: a dot plot (cheapest or top-priced per provider, or 15 cheapest overall), a log–log price map (input vs output price) with provider-coloured, directly labelled dots, equal-monthly-cost curves and provider highlight, and list price vs AWS Bedrock.
- **Try a model**: builds a copy-and-run `curl` command for any model and prompt, through the maker's own API (OpenAI Responses, Claude Messages, Gemini, xAI, Perplexity; model ids mapped from OpenRouter's) or through OpenRouter for every model. The user runs it with their own key; the page never sees it. Logic in `public/playground.js`, tested in `test/playground.test.js`. Each table row has a **Try** link.
- **AI buddy** answers pricing questions from the table through the AI proxy (OpenAI chat-completions format).

No dependencies; Node 20+.

```sh
npm start          # http://localhost:21300 (or $PORT)
npm test           # unit + API tests
npm run refresh    # refresh data/prices.json from the command line
```

## Configuration

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default 21300) |
| `DATA_FILE` | Where the price snapshot lives, e.g. `/data/prices.json` on a Railway volume. Seeded from `data/prices.json` on first start. |
| `AI_PROXY_URL`, `AI_PROXY_KEY` | AI proxy for the buddy (same values as the value-demand project). Without them the buddy says it is not configured. |
| `AI_MODEL` | Optional model name passed to the proxy. |
| `REFRESH_COOLDOWN_MIN` | A Refresh within this many minutes of the last one returns the saved prices without calling OpenRouter (default 10). |
| `AUTO_REFRESH_HOURS` | The server refreshes by itself when prices are older than this (checked hourly; default 24, 0 turns it off). |
| `BUDDY_PER_IP_PER_HOUR`, `BUDDY_DAILY_LIMIT` | Caps on buddy questions per visitor per hour (default 20) and in total per day (default 500), so a public link can't run up the AI proxy bill. Over the cap the buddy says it is taking a break. |

## API

- `GET /api/prices` → `{ buddy, providers, source, lastRefreshed, models[] }`
- `POST /api/refresh` → same plus `changes: { added, changed, unchanged }`; `502` keeps saved prices on failure
- `POST /api/buddy` `{ message, history? }` → `{ source: "ai" | "fallback", reply }`
