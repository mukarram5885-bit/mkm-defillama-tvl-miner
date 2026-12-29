# MKM DeFiLlama TVL Intelligence

**Mission 14 (Web3 Native and DeFi) · Track 01 (Miners / Providers) · Intent `TVL_LOOKUP_GENERAL` · Telegraph Miner YAML V2**

A single-purpose Telegraph miner that returns deterministic protocol Total Value Locked (TVL) in USD from the DeFiLlama public API. It exposes one endpoint, `/tvl` → `GET /protocol/{slug}`, maps the intent's `protocol` input to DeFiLlama's `slug` path parameter, and extracts a JSON object answer: `protocol_or_chain` from the response's `name` field and `tvl_usd` as the last (most recent) `totalLiquidityUSD` value in the response's `tvl` history array. It is keyless, runs at 10 requests/second with no declared upstream-rate limitation, relies on the node's cache and circuit breaker, and declares the top-level `input_schema` and `output_schema` that the Anjoman validator requires when `protocol: generic` is set.

| | |
| --- | --- |
| Miner slug | `mkm-defillama-tvl-intel` |
| On-chain registration | ID `7651` · `0xd109a7b307ded97b302a7db280c21ebac5c0c008` |
| Intent | `TVL_LOOKUP_GENERAL` |
| Upstream | `https://api.llama.fi` — `GET /protocol/{slug}` |
| Auth | `none` (no API key) |
| Protocol / kind | `generic` / `miner` |
| Top-level schemas | `input_schema` (`slug`) + `output_schema` (`protocol_or_chain`, `tvl_usd`) |
| Runtime tested | Node.js `v26.7.0` |
| `miner.yaml` SHA-256 | `0x571c0142692a02b53f6f2fb018fc8f14e7387addc7fa4be1922f9afa054ac53b` |
| Last verified | `2026-12-29 05:32 UTC` |

## Project layout

```text
MINER 14/
├── miner.yaml                         # Telegraph Miner YAML V2 declaration
├── scripts/
│   └── verify_miner_yaml.mjs          # schema + profile + registration + Sepolia + upstream benchmark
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
| `protocol` (string, required) | `slug` in `params.path.required` (string, required) | `GET https://api.llama.fi/protocol/{slug}` | `protocol_or_chain` (string) | `name` |
| | | | `tvl_usd` (number, USD, scored) | `tvl[].totalLiquidityUSD`, `reduce: last` |

`miner.yaml` declares:

- **Endpoint** `/tvl` → `external_path: /protocol/{slug}`, `method: GET`, `intents: [TVL_LOOKUP_GENERAL]`.
- **Required path parameter** `slug` (string), with guidance to pass the canonical DeFiLlama protocol slug rather than the display name.
- **Input mapping** `intent_mapping.TVL_LOOKUP_GENERAL.input.slug.from: protocol`, with `how` guidance for common name → slug conversions (`Aave` → `aave`, `Lido` → `lido`, `Sky`/`MakerDAO` → `sky`, `Compound Finance` → `compound-finance`, `Curve`/`Curve DEX` → `curve-dex`, `Pendle` → `pendle`, `Ethena` → `ethena`, `Morpho` → `morpho`, `Aave V3` → `aave-v3`, `Balancer` → `balancer`). Slugs are lower case with hyphens.
- **Output mapping** `intent_mapping.TVL_LOOKUP_GENERAL.output`:
  - `protocol_or_chain.path: name` — reads the protocol display name from the JSON object.
  - `tvl_usd.path: "tvl[].totalLiquidityUSD"` with `reduce: last` — selects `totalLiquidityUSD` from every point in the chronological `tvl` history array and takes the last (most recent) value, unrounded, in USD. `reduce: last` is required because the path selects several numbers.
- **Top-level `input_schema`** — JSON Schema object (`type: object`) with `required: ["slug"]` and `properties.slug` typed as `string`.
- **Top-level `output_schema`** — JSON Schema object (`type: object`) describing `protocol_or_chain` (`string`) and `tvl_usd` (`type: [number, "null"]`), without a `required` list, so a null or absent `tvl_usd` is reported as a missing field rather than a schema failure. This matches the object-answer pattern used by currently active, passing `TVL_LOOKUP_GENERAL` miners.
- **Semantics** `supported_intents: [TVL_LOOKUP_GENERAL]` only. The intent is canonical on-chain (verified below), not a prefix.

The Anjoman UI validator requires both top-level schema blocks when `protocol: generic` is set (`(root): input_schema is required`, `(root): output_schema is required`); the verification harness enforces the same rule.

### Architecture

```text
Caller / agent
   │  TVL_LOOKUP_GENERAL  { protocol: "aave" }
   ▼
Telegraph node
   ├─ intent_mapping.input:  protocol ──▶ slug = "aave"
   ├─ guardrails: cache 30 s · rate cap 10 req/s · breaker 5 failures / 30 s
   ▼
GET https://api.llama.fi/protocol/aave        (auth: none)
   ▼
DeFiLlama public API
   └─ HTTP 200, JSON object:
        { "name": "Aave", "tvl": [ ... { "date": ..., "totalLiquidityUSD": ... } ], ... }
   ▼
Telegraph node
   ├─ protocol_or_chain ◀── path "name"                        = "Aave"
   └─ tvl_usd           ◀── path "tvl[].totalLiquidityUSD", reduce last = 14270606240
   ▼
Caller receives TVL_LOOKUP_GENERAL answer:
   protocol_or_chain = "Aave", tvl_usd = 14270606240
```

Upstream values are returned as-is — the miner never estimates, backfills, or fabricates a TVL.

### Example exchange

```text
TVL_LOOKUP_GENERAL { protocol: "aave" }
  → slug = aave
  → GET https://api.llama.fi/protocol/aave
  ← 200  { "name": "Aave", "tvl": [ ..., { "date": 1798519307, "totalLiquidityUSD": 14270606240 } ], ... }
  → protocol_or_chain = "Aave", tvl_usd = 14270606240

TVL_LOOKUP_GENERAL { protocol: "nonexistent-protocol-xyz-999" }
  → GET https://api.llama.fi/protocol/nonexistent-protocol-xyz-999
  ← 400  "Protocol not found"
  → call fails; no TVL is fabricated
```

The `aave` figure above is the value observed in the `2026-12-29 05:32 UTC` benchmark run; TVL changes over time.

## Rate-limit and cache guardrails

| Setting in `miner.yaml` | Value | Effect |
| --- | --- | --- |
| `rate_limit_per_sec` | `10` | Node-side cap on incoming/upstream calls: at most 10 requests per second. |
| `cache_ttl_sec` | `30` | Reuses an upstream response for 30 seconds; repeat lookups of the same slug inside the window do not consume upstream quota. |
| `circuit_threshold` | `5` | Opens the circuit breaker after 5 consecutive upstream failures. |
| `circuit_cooldown_seconds` | `30` | Keeps the breaker open for 30 seconds before retrying upstream. |
| `limitations` | *removed* | No `UPSTREAM_RATE_LIMIT` limitation is declared; the previous 2 req/s declaration is gone. |
| `auth.type` | `none` | No credentials are needed or stored; nothing secret lives in the YAML. |

Additional notes:

- The 10 req/s node-side cap gives validation and normal traffic headroom; DeFiLlama's public API is keyless and has no published per-caller quota.
- The verification harness applies pacing discipline when testing: requests are sequential, each starts at least **110 ms** after the previous start (10 req/s plus a 10% margin), and client caching is disabled per request so every value and latency is live.

## Verification results

Run on Node.js `v26.7.0` (win32 x64) at `2026-12-29 05:32 UTC`. Every gate passed.

| # | Gate | Result | Observed |
| --- | --- | --- | --- |
| 1 | YAML parse | PASS | `miner.yaml` parses with no YAML errors. |
| 2 | V2 closed-set schema | PASS | 0 schema errors, **0 forbidden fields**. Top-level keys are exactly the 17 fields specified for this miner, including the `protocol: generic`-required `input_schema` and `output_schema` (both structurally validated). |
| 3 | Mission 14 profile | PASS | 31/31 contract assertions (identity, auth, operational settings, limitations absent, endpoint, params, top-level schemas, intent mapping, semantics). |
| 4 | Slug registration | PASS | `GET https://devnode.telegraphprotocol.com/engine/validator/v1/miners/mkm-defillama-tvl-intel` returned HTTP **200** for miner **7651** (`0xd109a7b307ded97b302a7db280c21ebac5c0c008`). Checked at `05:32:01Z`; node status is still `rejected` and the live on-chain YAML hash is still the old `0x3546206f96abd76d20e2bc133900f573a025ca166dd282bb07beb47317822593` until `updateMiner()` is sent with the new YAML URL/hash. |
| 5 | On-chain canonical intent | PASS | `isCanonicalIntent("TVL_LOOKUP_GENERAL")` returned **`true`** at Sepolia block **`12434664`** on Diamond `0x72a70e949362670Bf8bceAd24eFC5b8f950aa08b` via `https://ethereum-sepolia-rpc.publicnode.com` (selector `0xeb807a07`). |
| 6 | Intent contract | PASS | Live intent schema exposes required input `protocol` (string) and scored output `tvl_usd` (number, USD), matching the mapping. |
| 7 | Upstream live benchmark | PASS | **10/10** cases (9 real protocols + 1 negative control). |
| 8 | Raw-byte hash | PASS | `0x571c0142692a02b53f6f2fb018fc8f14e7387addc7fa4be1922f9afa054ac53b` over 3,621 bytes of `miner.yaml` (LF line endings). |

### Reproduce

```bash
npm install
npm run verify
```

`npm run verify` runs `node scripts/verify_miner_yaml.mjs` and prints the `0x`-prefixed SHA-256 of the raw `miner.yaml` bytes. It requires Node.js v26.7.0 and outbound HTTPS to `api.llama.fi`, `devnode.telegraphprotocol.com`, and `ethereum-sepolia-rpc.publicnode.com`.

The harness fails schema validation if a `protocol: generic` miner omits top-level `input_schema` or `output_schema`, mirroring the Anjoman UI validator. Each run overwrites both files in `evidence/` with fresh timestamps, values, and latencies. Gate 4 now verifies the slug is registered to miner `7651` (it is post-registration); the earlier pre-registration "slug unused" check has been retired.

## Upstream benchmark — 10 live cases

Run `2026-12-29 05:32:02Z`–`05:32:23Z` (first request start to final upstream `Date` header) against `https://api.llama.fi/protocol/{slug}`. Sequential requests, ≥ 110 ms between request starts, 60 s per-request timeout, no client cache.

| # | Slug | Type | HTTP | Body (`name` / last `tvl[].totalLiquidityUSD`) | Bytes | Latency (ms) | Verdict |
| ---: | --- | --- | ---: | --- | ---: | ---: | --- |
| 1 | `aave` | Positive | 200 | `Aave` / `14270606240` | 11,455,359 | 4797.414 | PASS |
| 2 | `lido` | Positive | 200 | `Lido` / `15257849464` | 2,146,384 | 668.542 | PASS |
| 3 | `eigenlayer` | Positive | 200 | `EigenCloud` / `3315462214` | 3,044,175 | 1018.501 | PASS |
| 4 | `uniswap` | Positive | 200 | `Uniswap` / `2676915013` | 2,111,588 | 465.529 | PASS |
| 5 | `sky` | Positive | 200 | `Sky` / `4706180606` | 2,798,475 | 935.946 | PASS |
| 6 | `compound-finance` | Positive | 200 | `Compound Finance` / `1026770527` | 4,757,647 | 1931.143 | PASS |
| 7 | `pendle` | Positive | 200 | `Pendle` / `467715785` | 9,491,934 | 3744.565 | PASS |
| 8 | `ethena` | Positive | 200 | `Ethena` / `5414602490.04319` | 677,830 | 454.858 | PASS |
| 9 | `morpho` | Positive | 200 | `Morpho` / `8915102239` | 15,467,133 | 5128.72 | PASS |
| 10 | `nonexistent-protocol-xyz-999` | Negative | 400 | `Protocol not found` | 18 | 156.795 | PASS |

**Summary**

- **Result:** 10/10 passed (9 positive, 1 negative; 0 failed).
- **Latency, all 10 cases:** mean **1930.20 ms**, median **935.95 ms**, p95 **5128.72 ms**, min **156.79 ms**, max **5128.72 ms**.
- **Latency, 9 positive cases:** mean **2127.25 ms**, median **1018.50 ms**, p95 **5128.72 ms**, min **454.86 ms**, max **5128.72 ms**.
- **Negative control:** unknown slug correctly rejected with HTTP **400** and plain-text body `Protocol not found` in **156.795 ms**.
- **Raw evidence:** `evidence/upstream_live_test.json` holds every case's URL, start time, expected/actual status, truncated raw body, byte count, content type, upstream `Date`, latency, parsed `protocol_or_chain`/`tvl_usd`/`tvl_points`, and the summary statistics. `evidence/verification_report.json` holds the consolidated gate results, the on-chain call details, the generic-protocol schema enforcement record, and the `miner.yaml` hash.

This is one single-shot sequential run. Latency depends on network conditions, payload size (Aave and Morpho are 11–15 MB), and time of day, and TVL values are point-in-time snapshots that move between runs; re-running the harness refreshes both.

## V2 schema notes

- **Closed sets only.** No `id`, `on_chain`, custom fields, or legacy keys. The validator rejects unknown keys in the root, endpoints, `auth`, `semantics.signal_mapping`, `limitations`, `params`, and `intent_mapping`, and found zero forbidden fields.
- **String version.** `version: "1"` is a string, not the number `1`.
- **Intents, not prefixes.** `TVL_LOOKUP_GENERAL` is a canonical intent, confirmed on-chain at the Diamond. It is the only member of `semantics.supported_intents`, the endpoint's `intents`, and the `intent_mapping` key; the parameter's `intents: ["*"]` covers it.
- **Complete request contract.** The endpoint declares `params.path.required` with `slug`, and `{slug}` in `external_path` matches it. The path builder does not have to guess a field name or location.
- **Generic-protocol schemas present.** Because `protocol: generic`, the Anjoman validator requires top-level `input_schema` and `output_schema`. `input_schema` is a JSON Schema object with `type: object`, `required: ["slug"]`, and `properties.slug.type: string`. `output_schema` documents `protocol_or_chain` (`string`) and `tvl_usd` (`type: [number, "null"]`), mirroring active passing object-answer miners.
- **Object answer with explicit extraction.** `intent_mapping.output.protocol_or_chain.path` is `name`; `tvl_usd.path` is `tvl[].totalLiquidityUSD` with `reduce: last`, which reduces the history series to its most recent value in code.
- **Rate limitation removed.** The former `limitations[0]` (`UPSTREAM_RATE_LIMIT`, 2 req/s) and the 18th root key were removed, and `rate_limit_per_sec` is now `10`.
- **Deliberately omitted blocks.** `signal_mapping` is unnecessary because the answer is a numeric field located by mapping, not a confidence/label/reason signal. `errors` is unnecessary because DeFiLlama signals failure with real HTTP status codes (`400` for an unknown slug), not a 200 body containing an error status.

## Limitations

- **Protocol-level TVL only; no chain TVL.** `/protocol/{slug}` serves DeFiLlama protocol data. Chain names do not work: `/protocol/ethereum` returns an object whose `tvl` array is empty (no numeric `totalLiquidityUSD` to reduce) and `/protocol/Base` returns HTTP 400. The `TVL_LOOKUP_GENERAL` public corpus contains 10 protocol questions and 2 chain questions (Ethereum, Base); chain questions are outside this miner's scope and will be unanswered. Node validation allows at most 2 unanswered of 5 questions and requires 3 graded passes, so this only works if at least 3 of the sampled questions are protocol questions with resolvable slugs.
- **Large payloads and variable latency.** `/protocol/{slug}` returns the protocol's full historical TVL series and per-chain breakdown: 0.7–15.5 MB for the benchmarked protocols (0.45–5.1 s here), and **~75 MB / ~29 s standalone for `curve-dex`**. `curve-dex` is excluded from the paced 10-case harness because in repeated runs its transfer stalled or disrupted subsequent cases; under load the node's 90 s answer window may time out on it. No response-size cap exists in this YAML.
- **Slug-sensitive input.** Answers depend on resolving the protocol to its canonical DeFiLlama slug (for example `Curve` → `curve-dex`, `Aave V3` → `aave-v3`, `EigenLayer` → `eigenlayer`, display name `EigenCloud`). Renames, forks, or ambiguous names can map to the wrong protocol or to none; a wrong-but-valid slug can produce a valid-looking but incorrect figure for the question asked.
- **Unknown protocols fail closed.** An unknown slug returns HTTP `400` (`Protocol not found`) and therefore no answer; in epoch scoring, 4xx responses count as unanswered and score zero for that question. No value is estimated.
- **Up to 30 seconds of staleness.** `cache_ttl_sec: 30` means repeated identical lookups may return a response up to 30 seconds old. Not suitable for atomic, intra-block, liquidation, or MEV-sensitive decisions.
- **Public upstream dependency.** DeFiLlama's API is keyless and has no SLA. Outages, timeouts, or rate limiting cause failed calls rather than guessed values. The circuit breaker opens after 5 consecutive failures and stays open for 30 seconds.
- **No rounding or unit conversion.** `tvl_usd` is reported exactly as the upstream number returned. Values are informational only and are not investment advice.
