# MKM DeFiLlama TVL Intelligence

**Mission 14 (Web3 Native and DeFi) · Track 01 (Miners / Providers) · Intent `TVL_LOOKUP_GENERAL` · Telegraph Miner YAML V2**

A single-purpose Telegraph miner that returns deterministic protocol Total Value Locked (TVL) in USD from the DeFiLlama public API. It exposes one endpoint, `/tvl` → `GET /tvl/{slug}`, maps the intent's `protocol` input to DeFiLlama's `slug` path parameter, and reads DeFiLlama's bare-number response body as `tvl_usd`. It is keyless, declares its upstream rate limit, relies on the node's cache, rate cap, and circuit breaker, and declares the top-level `input_schema` and `output_schema` that the Anjoman validator requires when `protocol: generic` is set.

| | |
| --- | --- |
| Miner slug | `mkm-defillama-tvl-intel` |
| Intent | `TVL_LOOKUP_GENERAL` |
| Upstream | `https://api.llama.fi` — `GET /tvl/{slug}` |
| Auth | `none` (no API key) |
| Protocol / kind | `generic` / `miner` |
| Top-level schemas | `input_schema` (`slug`) + `output_schema` (`tvl_usd`) |
| Runtime tested | Node.js `v26.7.0` |
| `miner.yaml` SHA-256 | `0x3546206f96abd76d20e2bc133900f573a025ca166dd282bb07beb47317822593` |
| Last verified | `2026-12-29 04:07 UTC` |

## Project layout

```text
MINER 14/
├── miner.yaml                         # Telegraph Miner YAML V2 declaration
├── scripts/
│   └── verify_miner_yaml.mjs          # schema + profile + slug + Sepolia + upstream benchmark
├── evidence/
│   ├── upstream_live_test.json        # 10-case live benchmark, latencies, raw bodies
│   └── verification_report.json       # consolidated verification evidence
├── package.json                       # npm run verify; yaml + viem dependencies
├── package-lock.json
├── .gitignore
└── README.md
```

## How it works

### Request and answer contract

| Intent input | Endpoint parameter | Upstream call | Intent output | Where it comes from |
| --- | --- | --- | --- | --- |
| `protocol` (string, required) | `slug` in `params.path.required` (string, required) | `GET https://api.llama.fi/tvl/{slug}` | `tvl_usd` (number, USD, scored) | `$` — the whole response body |

`miner.yaml` declares:

- **Endpoint** `/tvl` → `external_path: /tvl/{slug}`, `method: GET`, `intents: [TVL_LOOKUP_GENERAL]`.
- **Required path parameter** `slug` (string), with guidance to pass the canonical DeFiLlama protocol slug rather than the display name.
- **Input mapping** `intent_mapping.TVL_LOOKUP_GENERAL.input.slug.from: protocol`, with `how` guidance for common name → slug conversions (`Aave` → `aave`, `Curve` → `curve-dex`, `Aave V3` → `aave-v3`, and others).
- **Output mapping** `intent_mapping.TVL_LOOKUP_GENERAL.output.tvl_usd.path: "$"`. DeFiLlama's `/tvl/{slug}` returns a bare numeric literal (for example `14197099097.530565`), not a JSON object, so `$` locates the complete numeric answer. No rounding, scaling, or unit conversion is applied.
- **Top-level `input_schema`** — JSON Schema object (`type: object`) with `required: ["slug"]` and `properties.slug` typed as `string`.
- **Top-level `output_schema`** — JSON Schema object (`type: object`) with `required: ["tvl_usd"]` and `properties.tvl_usd` typed as `number` (USD), documenting the mapped answer read from the bare-number body.
- **Semantics** `supported_intents: [TVL_LOOKUP_GENERAL]` only. The intent is canonical on-chain (verified below), not a prefix.

The Anjoman UI validator requires both top-level schema blocks when `protocol: generic` is set (`(root): input_schema is required`, `(root): output_schema is required`); the verification harness now enforces the same rule.

### Architecture

```text
Caller / agent
   │  TVL_LOOKUP_GENERAL  { protocol: "aave" }
   ▼
Telegraph node
   ├─ intent_mapping.input:  protocol ──▶ slug = "aave"
   ├─ guardrails: cache 30 s · rate cap 2 req/s · breaker 5 failures / 30 s
   ▼
GET https://api.llama.fi/tvl/aave        (auth: none)
   ▼
DeFiLlama public API
   └─ HTTP 200, body: 14197099097.530565
   ▼
Telegraph node
   └─ intent_mapping.output: tvl_usd ◀── path "$" (whole body)
   ▼
Caller receives TVL_LOOKUP_GENERAL answer: tvl_usd = 14197099097.530565
```

When `INTENT_MAPPING_ENABLED` is on at the node, `tvl_usd` is located in code at `$`; nodes with mapping disabled fall back to their normal answer parsing. Upstream values are returned as-is — the miner never estimates, backfills, or fabricates a TVL.

### Example exchange

```text
TVL_LOOKUP_GENERAL { protocol: "aave" }
  → slug = aave
  → GET https://api.llama.fi/tvl/aave
  ← 200  "14197099097.530565"
  → tvl_usd = 14197099097.530565

TVL_LOOKUP_GENERAL { protocol: "nonexistent-protocol-xyz-999" }
  → GET https://api.llama.fi/tvl/nonexistent-protocol-xyz-999
  ← 400  "Protocol not found"
  → call fails; no TVL is fabricated
```

The `aave` figure above is the value observed in the `2026-12-29 04:07 UTC` benchmark run; TVL changes over time.

## Rate-limit and cache guardrails

| Setting in `miner.yaml` | Value | Effect |
| --- | --- | --- |
| `rate_limit_per_sec` | `2` | Node-side cap on upstream calls: at most 2 requests per second, matching DeFiLlama's public rate limit. |
| `cache_ttl_sec` | `30` | Reuses an upstream response for 30 seconds; repeat lookups of the same slug inside the window do not consume upstream quota. |
| `circuit_threshold` | `5` | Opens the circuit breaker after 5 consecutive upstream failures. |
| `circuit_cooldown_seconds` | `30` | Keeps the breaker open for 30 seconds before retrying upstream. |
| `limitations[0]` | `UPSTREAM_RATE_LIMIT` · `property: rate` · `value_num: 2` · `window_seconds: 1` | Declares the real provider allowance (2 calls per 1-second window). The node checks node-wide, per-miner call counts before spending a caller's money. Rate-limit refusals from the upstream are not counted as miner failures. |
| `auth.type` | `none` | No credentials are needed or stored; nothing secret lives in the YAML. |

Additional notes:

- The declared rate limitation is **node-wide per miner**, not per caller, because the node holds one upstream identity for the miner.
- Declaring the real 2 req/s allowance means the node enforces this quota instead of relying on its default 600 calls/minute backstop for undeclared miners.
- The verification harness applies the same discipline when testing: requests are sequential, each starts at least **550 ms** after the previous start (2 req/s plus a 10% margin), and client caching is disabled per request so every value and latency is live.

## Verification results

Run on Node.js `v26.7.0` (win32 x64) at `2026-12-29 04:07 UTC`. Every gate passed.

| # | Gate | Result | Observed |
| --- | --- | --- | --- |
| 1 | YAML parse | PASS | `miner.yaml` parses with no YAML errors. |
| 2 | V2 closed-set schema | PASS | 0 schema errors, **0 forbidden fields**. Top-level keys are exactly the 18 fields specified for this miner, including the `protocol: generic`-required `input_schema` and `output_schema` (both structurally validated). |
| 3 | Mission 14 profile | PASS | 33/33 contract assertions (identity, auth, operational settings, limitation, endpoint, params, top-level schemas, intent mapping, semantics). |
| 4 | Slug availability | PASS | `GET https://devnode.telegraphprotocol.com/engine/validator/v1/miners/mkm-defillama-tvl-intel` returned HTTP **404** with `{"error":"miner not found"}`. Checked at `04:07:29Z`. |
| 5 | On-chain canonical intent | PASS | `isCanonicalIntent("TVL_LOOKUP_GENERAL")` returned **`true`** at Sepolia block **`12434270`** on Diamond `0x72a70e949362670Bf8bceAd24eFC5b8f950aa08b` via `https://ethereum-sepolia-rpc.publicnode.com` (selector `0xeb807a07`). |
| 6 | Intent contract | PASS | Live intent schema exposes required input `protocol` (string) and scored output `tvl_usd` (number, USD), matching the mapping. |
| 7 | Upstream live benchmark | PASS | **10/10** cases (9 real protocols + 1 negative control). |
| 8 | Raw-byte hash | PASS | `0x3546206f96abd76d20e2bc133900f573a025ca166dd282bb07beb47317822593` over 3,033 bytes of `miner.yaml` (LF line endings). |

### Reproduce

```bash
npm install
npm run verify
```

`npm run verify` runs `node scripts/verify_miner_yaml.mjs` and prints the `0x`-prefixed SHA-256 of the raw `miner.yaml` bytes. It requires Node.js v26.7.0 and outbound HTTPS to `api.llama.fi`, `devnode.telegraphprotocol.com`, and `ethereum-sepolia-rpc.publicnode.com`.

The harness fails schema validation if a `protocol: generic` miner omits top-level `input_schema` or `output_schema`, mirroring the Anjoman UI validator. Each run overwrites both files in `evidence/` with fresh timestamps, values, and latencies. Gate 4 is a pre-registration check: after this slug is registered, the devnode will rightly report it as claimed and that gate will fail by design.

## Upstream benchmark — 10 live cases

Run `2026-12-29 04:07:30Z`–`04:07:37Z` (first request start to final upstream `Date` header) against `https://api.llama.fi/tvl/{slug}`. Sequential requests, ≥ 550 ms between request starts, 45 s per-request timeout, no client cache.

| # | Slug | Type | Expected | HTTP | Upstream body (`tvl_usd`) | Latency (ms) | Verdict |
| ---: | --- | --- | --- | ---: | --- | ---: | --- |
| 1 | `aave` | Positive | HTTP 200 + positive number | 200 | `14197099097.530565` | 626.423 | PASS |
| 2 | `lido` | Positive | HTTP 200 + positive number | 200 | `15260321652.170214` | 161.749 | PASS |
| 3 | `uniswap` | Positive | HTTP 200 + positive number | 200 | `2676906415.5460677` | 166.111 | PASS |
| 4 | `makerdao` | Positive | HTTP 200 + positive number | 200 | `4560436824.4144535` | 165.794 | PASS |
| 5 | `eigenlayer` | Positive | HTTP 200 + positive number | 200 | `3303361217.7998023` | 161.865 | PASS |
| 6 | `ethena` | Positive | HTTP 200 + positive number | 200 | `5413903899.70054` | 168.327 | PASS |
| 7 | `morpho` | Positive | HTTP 200 + positive number | 200 | `8877825656.708036` | 161.582 | PASS |
| 8 | `pendle` | Positive | HTTP 200 + positive number | 200 | `467745153.5162555` | 174.943 | PASS |
| 9 | `curve-dex` | Positive | HTTP 200 + positive number | 200 | `860968310.2909632` | 167.661 | PASS |
| 10 | `nonexistent-protocol-xyz-999` | Negative | HTTP 400 or 404 | 400 | `Protocol not found` | 931.931 | PASS |

**Summary**

- **Result:** 10/10 passed (9 positive, 1 negative; 0 failed).
- **Latency, all 10 cases:** mean **288.64 ms**, median **166.11 ms**, p95 **931.93 ms**, min **161.58 ms**, max **931.93 ms**.
- **Latency, 9 positive cases:** mean **217.16 ms**, median **166.11 ms**, p95 **626.42 ms**, min **161.58 ms**, max **626.42 ms**.
- **Negative control:** unknown slug correctly rejected with HTTP **400** and plain-text body `Protocol not found` in **931.931 ms**.
- **Raw evidence:** `evidence/upstream_live_test.json` holds every case's URL, start time, expected/actual status, raw body, byte count, content type, upstream `Date`, latency, parsed `tvl_usd`, and the summary statistics. `evidence/verification_report.json` holds the consolidated gate results, the on-chain call details, the generic-protocol schema enforcement record, and the `miner.yaml` hash.

This is one single-shot sequential run. Latency depends on network conditions and time of day, and TVL values are point-in-time snapshots that move between runs; re-running the harness refreshes both.

## V2 schema notes

- **Closed sets only.** No `id`, `on_chain`, custom fields, or legacy keys. The validator rejects unknown keys in the root, endpoints, `auth`, `semantics.signal_mapping`, `limitations`, `params`, and `intent_mapping`, and found zero forbidden fields.
- **String version.** `version: "1"` is a string, not the number `1`.
- **Intents, not prefixes.** `TVL_LOOKUP_GENERAL` is a canonical intent, confirmed on-chain at the Diamond. It is the only member of `semantics.supported_intents`, the endpoint's `intents`, and the `intent_mapping` key; the parameter's `intents: ["*"]` covers it.
- **Complete request contract.** The endpoint declares `params.path.required` with `slug`, and `{slug}` in `external_path` matches it. The path builder does not have to guess a field name or location.
- **Generic-protocol schemas present.** Because `protocol: generic`, the Anjoman validator requires top-level `input_schema` and `output_schema`. `input_schema` is a JSON Schema object with `type: object`, `required: ["slug"]`, and `properties.slug.type: string`. `output_schema` is a JSON Schema object with `type: object`, `required: ["tvl_usd"]`, and `properties.tvl_usd.type: number` (USD), matching the mapped answer that is extracted from DeFiLlama's bare-number body at `$`.
- **Bare-number response handled explicitly.** The intent mapping sets `tvl_usd.path: "$"`, which reads the whole response body. The upstream returns a single plain number in USD.
- **Declared rate limitation.** `property: rate` is paired with both `value_num: 2` and `window_seconds: 1`, as the schema requires for rate limits.
- **Deliberately omitted blocks.** `signal_mapping` is unnecessary because the answer is a numeric field located by mapping, not a confidence/label/reason signal. `errors` is unnecessary because DeFiLlama signals failure with real HTTP status codes (`400` for an unknown slug), not a 200 body containing an error status.

## Limitations

- **Protocol-level TVL only.** `/tvl/{slug}` returns DeFiLlama's aggregate TVL for a protocol slug. Chain-level TVL, pool-level TVL, per-chain breakdowns, historical or as-of-date TVL, and TVL change are not served. Questions outside protocol TVL are outside this miner's scope.
- **Slug-sensitive input.** Answers depend on resolving the protocol to its canonical DeFiLlama slug (for example `Curve` → `curve-dex`, `Aave V3` → `aave-v3`). Renames, forks, or ambiguous names can map to the wrong protocol or to none; a wrong-but-valid slug can produce a valid-looking but incorrect figure for the question asked.
- **Unknown protocols fail closed.** An unknown slug returns HTTP `400` (`Protocol not found`) and therefore no answer; in epoch scoring, 4xx responses count as unanswered and score zero for that question. No value is estimated.
- **Upstream rate limit (2 requests/second).** Enforced by `rate_limit_per_sec: 2` and declared as `UPSTREAM_RATE_LIMIT`. The allowance is shared node-wide per miner; bursts beyond it may be refused before reaching upstream, and direct upstream overload can still return HTTP 429.
- **Up to 30 seconds of staleness.** `cache_ttl_sec: 30` means repeated identical lookups may return a response up to 30 seconds old. Not suitable for atomic, intra-block, liquidation, or MEV-sensitive decisions.
- **Public upstream dependency.** DeFiLlama's API is keyless and has no SLA. Outages, timeouts, or rate limiting cause failed calls rather than guessed values. The circuit breaker opens after 5 consecutive failures and stays open for 30 seconds.
- **No rounding or unit conversion.** `tvl_usd` is reported exactly as the upstream number returned. Values are informational only and are not investment advice.
