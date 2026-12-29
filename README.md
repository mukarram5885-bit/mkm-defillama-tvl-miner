# MKM ECB Foreign Exchange Oracle

**Mission 14 (Web3 Native and DeFi) · Track 01 (Miners / Providers) · Intent `FX_NOW_EUR` · Telegraph Miner YAML V2**

A single-purpose Telegraph miner that returns the deterministic mid-market USD/EUR exchange rate from the European Central Bank daily reference series, served by the keyless Frankfurter public API. It exposes one endpoint, `/latest` → `GET /latest?from=USD&to=EUR`, and extracts `rate` from `rates.EUR` (EUR per 1 USD). The response is a tiny JSON object (~71 bytes) with no API key.

| | |
| --- | --- |
| Miner slug | `mkm-defillama-tvl-intel` (existing registration) |
| On-chain registration | ID `7651` · `0xd109a7b307ded97b302a7db280c21ebac5c0c008` |
| Intent | `FX_NOW_EUR` (deterministic, FX_NOW family) |
| Upstream | `https://api.frankfurter.app` — `GET /latest?from=USD&to=EUR` |
| Auth | `none` (no API key) |
| Protocol / kind | `generic` / `miner` |
| Top-level schemas | `input_schema` (`from`, `to`) + `output_schema` (`amount`, `base`, `date`, `rates.EUR`) |
| Runtime tested | Node.js `v26.7.0` |
| `miner.yaml` SHA-256 | `0xf21af1ed64ffa406b9d70780692a7b78caca1287b5c324861976a3d1dde69a7c` |
| Last verified | `2026-12-29 07:00 UTC` |

## Why this fixes the previous rejection

Miner `7651` was previously rejected for `TVL_LOOKUP_GENERAL` (`answered 4 of 5; 0 of 5 graded`). The TVL approach used `/protocol/{slug}`, which returned 11–75 MB payloads and did not support chain-TVL questions in the corpus. This version switches to `FX_NOW_EUR` and the Frankfurter ECB reference API (`/latest?from=USD&to=EUR`), which returns a ~71-byte JSON object in well under 1 second and matches the canonical V2 FX reference pattern used by active passing miners (e.g. `7320 listingdesk-fx`).

## Request and answer contract

| Intent input | Endpoint params | Upstream call | Intent output | Where it comes from |
| --- | --- | --- | --- | --- |
| `currency` (string, required by intent contract; EUR for this intent) | `from=USD`, `to=EUR` (const mapping) | `GET https://api.frankfurter.app/latest?from=USD&to=EUR` | `rate` (number, EUR per USD, scored) | `rates.EUR` |

`miner.yaml` declares:

- **Endpoint** `/latest` → `external_path: /latest`, `method: GET`, `intents: [FX_NOW_EUR]`.
- **Required query params** `from` and `to` (strings), with `intents: ["*"]`.
- **Input mapping** (const, deterministic): `from = "USD"`, `to = "EUR"`.
- **Output mapping**: `rate.path = "rates.EUR"`, `unit = "EUR per USD"`, with guidance not to invert.
- **Top-level `input_schema`**: object with required `from` and `to` string properties.
- **Top-level `output_schema`**: object documenting `amount` (number), `base` (string), `date` (string, YYYY-MM-DD), and `rates.EUR` (number).
- **Semantics**: `supported_intents: [FX_NOW_EUR]` only.

## Example exchange

```text
FX_NOW_EUR { currency: "EUR" }
  → GET https://api.frankfurter.app/latest?from=USD&to=EUR
  ← 200  {"amount":1.0,"base":"USD","date":"2026-12-28","rates":{"EUR":0.93659}}
  → rate = 0.93659   (EUR per 1 USD)
```

The rate above is the value observed in the `2026-12-29 07:00 UTC` verification run; ECB reference rates change on ECB business days.

## Guardrails

| Setting | Value | Effect |
| --- | --- | --- |
| `rate_limit_per_sec` | `10` | Node-side cap (10 req/s). |
| `cache_ttl_sec` | `30` | Reuse response for 30 s; avoids unnecessary upstream calls. |
| `circuit_threshold` | `5` | Open breaker after 5 consecutive upstream failures. |
| `circuit_cooldown_seconds` | `30` | Keep breaker open 30 s before retry. |
| `auth.type` | `none` | No credentials. |
| `limitations` | *absent* | No declared upstream limitation block. |

## Verification results

Run on Node.js `v26.7.0` (win32 x64) at `2026-12-29 07:00 UTC`. Every gate passed.

| # | Gate | Result | Observed |
| --- | --- | --- | --- |
| 1 | YAML parse | PASS | No YAML errors. |
| 2 | V2 closed-set schema | PASS | 0 schema errors, 0 forbidden fields. `protocol: generic` -> `input_schema` present, `output_schema` present. |
| 3 | Mission 14 profile | PASS | 32/32 contract assertions. |
| 4 | Slug registration | PASS | `GET .../engine/validator/v1/miners/mkm-defillama-tvl-intel` returned HTTP 200 for miner `7651` (`0xd109a7b307ded97b302a7db280c21ebac5c0c008`), status `rejected`, live on-chain YAML hash `0x571c0142692a02b53f6f2fb018fc8f14e7387addc7fa4be1922f9afa054ac53b` (the previous TVL YAML, not this one). |
| 5 | On-chain canonical intent | PASS | `isCanonicalIntent("FX_NOW_EUR")` returned **`true`** at Sepolia block **`12435088`** on Diamond `0x72a70e949362670Bf8bceAd24eFC5b8f950aa08b`. |
| 6 | Intent contract | PASS | `FX_NOW_EUR` requires input `currency` (string) and scores output `rate` (number, EUR per USD). |
| 7 | Upstream live benchmark | PASS | 3/3 cases (2 positive + 1 negative). |
| 8 | Raw-byte hash | PASS | `0xf21af1ed64ffa406b9d70780692a7b78caca1287b5c324861976a3d1dde69a7c` (2,908 bytes, LF). |

### Live benchmark (2026-12-29 07:00 UTC)

| # | Case | HTTP | Body / extracted | Latency (ms) | Verdict |
| ---: | --- | ---: | --- | ---: | --- |
| 1 | `GET /latest?from=USD&to=EUR` | 200 | `rate_eur=0.93659`, `base=USD`, `date=2026-12-28` | 1322.694 | PASS |
| 2 | `GET /latest?from=USD&to=EUR` | 200 | `rate_eur=0.93659`, `base=USD`, `date=2026-12-28` | 326.302 | PASS |
| 3 | `GET /latest?from=USD&to=ZZZ` (negative) | 404 | `{"message":"not found"}` | 365.116 | PASS |

Latency: mean 671.37 ms, median 365.12 ms, p95 1322.69 ms, max 1322.69 ms (3 cases). The first call includes cold DNS/TLS; subsequent calls were ~326–365 ms.

## Reproduce

```bash
npm install
npm run verify
```

`npm run verify` runs `node scripts/verify_miner_yaml.mjs`. It requires Node.js v26.7.0 and outbound HTTPS to `api.frankfurter.app`, `devnode.telegraphprotocol.com`, and `ethereum-sepolia-rpc.publicnode.com`. It overwrites `evidence/upstream_live_test.json` and `evidence/verification_report.json`.

## On-chain update needed

The local YAML/hash is new, but miner `7651` is still registered with the previous YAML hash and is `rejected`. To activate:

1. Push this `miner.yaml` to the raw URL already registered for miner 7651: `https://raw.githubusercontent.com/mukarram5885-bit/mkm-defillama-tvl-miner/main/miner.yaml`.
2. Call on-chain `updateMiner()` for registration ID `7651` with the new YAML URL/hash (`0xf21af1ed64ffa406b9d70780692a7b78caca1287b5c324861976a3d1dde69a7c`).
3. Wait for node re-validation (`GET https://devnode.telegraphprotocol.com/api/miners/7651/validation`) until `active`/passed.

## Limitations

- **Single pair (USD/EUR) by design.** This miner serves `FX_NOW_EUR` only. The const mapping always requests `from=USD&to=EUR`; it does not convert arbitrary pairs.
- **ECB reference rate, not a tradable quote.** Frankfurter serves ECB daily reference mid rates (not executable bid/ask). Rates update on ECB business days; weekends/holidays return the last reference date.
- **Up to 30 seconds of staleness.** `cache_ttl_sec: 30` means identical lookups may reuse a cached response for up to 30 seconds.
- **Public upstream dependency.** Frankfurter is keyless and has no SLA. Outages/timeouts cause failed calls rather than guessed values. The circuit breaker opens after 5 consecutive failures for 30 seconds.
- **No rounding or inversion.** `rate` is reported as `rates.EUR` exactly as returned (EUR per 1 USD). Values are informational only.