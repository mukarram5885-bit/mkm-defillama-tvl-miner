# MKM ECB Foreign Exchange Oracle

**Mission 03 — Institutional Markets · Track 01 (Miners / Providers) · Miner ID `7657` · Intent `FX_NOW_EUR` · Telegraph Miner YAML V2**

A single-purpose Telegraph miner that provides a deterministic USD/EUR institutional reference FX conversion primitive for private-asset NAV and reporting workflows. It serves the European Central Bank daily reference series through the keyless Frankfurter public API. The miner exposes one endpoint, `/latest` → `GET /latest?from=USD&to=EUR`, and extracts the scored `rate` from `rates.EUR` (EUR per 1 USD). The response is a tiny JSON object (about 71 bytes) with no API key.

| | |
| --- | --- |
| Miner ID | `7657` |
| Registered slug | `mkm-defillama-tvl-intel` (existing immutable registration identifier) |
| On-chain registration | ID `7657` · `0xd109a7b307ded97b302a7db280c21ebac5c0c008` |
| Mission | Mission 03 — Institutional Markets |
| Primitive | Private-asset NAV / institutional reference FX conversion (USD → EUR) |
| Intent | `FX_NOW_EUR` (deterministic, FX_NOW family) |
| Upstream | `https://api.frankfurter.app` — `GET /latest?from=USD&to=EUR` |
| Auth | `none` (no API key) |
| Protocol / kind | `generic` / `miner` |
| Top-level schemas | `input_schema` (`from`, `to`) + `output_schema` (`amount`, `base`, `date`, `rates.EUR`) |
| Runtime tested | Node.js `v26.7.0` |
| `miner.yaml` SHA-256 | `0xf21af1ed64ffa406b9d70780692a7b78caca1287b5c324861976a3d1dde69a7c` |
| Live registry status | `active` · `FX_NOW_EUR` approved and routable (captured `2026-12-30 03:29 UTC`) |
| Last verified | `2026-12-30 03:30 UTC` |

## Private-asset NAV and institutional reference FX conversion

Private-asset funds, SPVs and institutional reporting desks often hold assets valued in USD but report NAV or reference valuations in EUR. This miner supplies the deterministic USD/EUR reference conversion factor needed for that step: `NAV_EUR = NAV_USD × rate`, where `rate` is the ECB daily reference mid-market value of one US dollar in euros, returned unrounded as `rates.EUR` (EUR per 1 USD) together with the applicable `date`.

**Honest reference-rate disclosure.** The value is the European Central Bank daily reference mid-market rate served by Frankfurter. It is **not** a live executable bid/ask quote and is **not** a settlement, accounting, or audit opinion. ECB reference rates are published on ECB business days; weekends and holidays return the most recent reference date, which is disclosed in the response's `date` field. Consumers should verify the reference date and apply their own valuation policy and controls before using the rate for NAV reporting.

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
  ← 200  {"amount":1.0,"base":"USD","date":"2026-12-29","rates":{"EUR":0.93791}}
  → rate = 0.93791   (EUR per 1 USD, ECB reference date 2026-12-29)
```

The rate above was observed in the `2026-12-30 03:30 UTC` verification run and in the direct paid call to Miner `7657`. It is an ECB daily reference rate, not a live tradable quote; ECB reference rates change on ECB business days.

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

Run on Node.js `v26.7.0` (win32 x64) at `2026-12-30 03:30 UTC`. Every gate passed (`RESULT: PASS`).

| # | Gate | Result | Observed |
| --- | --- | --- | --- |
| 1 | YAML parse | PASS | No YAML errors. |
| 2 | V2 closed-set schema | PASS | 0 schema errors, 0 forbidden fields. `protocol: generic` → `input_schema` present, `output_schema` present. |
| 3 | Mission 03 profile | PASS | 32/32 contract assertions. |
| 4 | Miner registration | PASS | `GET https://devnode.telegraphprotocol.com/engine/validator/v1/miners/mkm-defillama-tvl-intel` returned HTTP 200 for Miner ID `7657` (`0xd109a7b307ded97b302a7db280c21ebac5c0c008`), status `active`, live YAML hash `0xf21af1ed64ffa406b9d70780692a7b78caca1287b5c324861976a3d1dde69a7c` matching the local `miner.yaml`. |
| 5 | On-chain canonical intent | PASS | `isCanonicalIntent("FX_NOW_EUR")` returned **`true`** at Sepolia block **`12440582`** on Diamond `0x72a70e949362670Bf8bceAd24eFC5b8f950aa08b`. |
| 6 | Intent contract | PASS | `FX_NOW_EUR` requires input `currency` (string) and scores output `rate` (number, EUR per USD). |
| 7 | Upstream live benchmark | PASS | 3/3 cases (2 positive + 1 negative). |
| 8 | Raw-byte hash | PASS | `0xf21af1ed64ffa406b9d70780692a7b78caca1287b5c324861976a3d1dde69a7c` (2,908 bytes, LF). |

### Live benchmark (real measured latencies, 2026-12-30 03:30 UTC)

| # | Case | HTTP | Body / extracted | Latency (ms) | Verdict |
| ---: | --- | ---: | --- | ---: | --- |
| 1 | `GET /latest?from=USD&to=EUR` | 200 | `rate_eur=0.93791`, `base=USD`, `date=2026-12-29` | 1308.651 | PASS |
| 2 | `GET /latest?from=USD&to=EUR` | 200 | `rate_eur=0.93791`, `base=USD`, `date=2026-12-29` | 383.644 | PASS |
| 3 | `GET /latest?from=USD&to=ZZZ` (negative) | 404 | `{"message":"not found"}` | 333.292 | PASS |

Measured latency across all 3 cases: mean **675.20 ms**, median **383.64 ms**, p95 **1308.65 ms**, max **1308.65 ms**. Positive USD/EUR calls: mean 846.15 ms, median 383.64 ms. The first positive call includes cold DNS/TLS; the paced second positive call measured 383.644 ms. These are actual observations from `evidence/upstream_live_test.json`, not estimates.

### Live registry snapshot

`GET https://devnode.telegraphprotocol.com/api/miners/7657` (1,257.741 ms) and `GET https://devnode.telegraphprotocol.com/api/miners/7657/validation` (1,215.566 ms) were captured at `2026-12-30 03:29 UTC` in `evidence/miner_7657_live_status.json` (sanitized; no credentials). Miner `7657` is `active`, `FX_NOW_EUR` validation is `approved` (graded 1/1, routable `true`), and the live YAML hash matches the local `miner.yaml`.

### Direct paid call to Miner 7657 (Sepolia testnet, Escrow)

A direct paid `telegraph_ask_miner` call was executed through the Telegraph MCP server (v2.4.4, stdio, API-key mode; backend route `POST https://backend.telegraphprotocol.com/engine/ask/7657`, escrow) at `2026-12-30 03:32 UTC`. The canonical `intent: FX_NOW_EUR` + `params: { "currency": "EUR" }` form consistently returned HTTP 503 (`could not route this question now`), including when invoked through `telegraph_ask_miner`, and was not charged; the live registry warning states `/latest has no field for required param(s) currency (the request builder maps it)`. The paid tool call therefore used the miner's declared native `GET /latest` form with its const-mapped `from=USD&to=EUR` query. The resulting payment receipt and payment row record serving miner `7657` and intent `FX_NOW_EUR`.

| Field | Observed |
| --- | --- |
| Serving miner | `7657` — MKM ECB Foreign Exchange Oracle |
| Receipt hash | `0x8a957987b76d9a7af9fefbeab5413a635e7bb95aee66ae16b6f3984c911bda80` |
| Signal hash | `0xdc3b6159ef750791774ef5dfe94965bb805781d5d157098b18c180aff520067c` |
| Epoch | `307` (`epoch_id: 307`, settled by epoch) |
| Rail / chain | `escrow` / `telegraph` (Sepolia testnet) |
| Cost | `$0.01` (`10000` μUSDC) |
| Latency | `8,416 ms` MCP round-trip |
| Rate | `0.93791` EUR per USD (ECB reference date `2026-12-29`) |

The complete sanitized MCP result and receipt are stored in `evidence/miner_7657_direct_receipt.json`. The historical entrant-level MCP call receipt (routed via Miner `6280` before `7657` activation) remains unchanged in `evidence/mcp_live_call_receipt.json`.

## Reproduce

```bash
npm install
npm run verify
```

`npm run verify` runs `node scripts/verify_miner_yaml.mjs`. It requires Node.js v26.7.0 and outbound HTTPS to `api.frankfurter.app`, `devnode.telegraphprotocol.com`, and `ethereum-sepolia-rpc.publicnode.com`. It needs no API key and overwrites `evidence/upstream_live_test.json` and `evidence/verification_report.json`. The sanitized live-registry snapshot, direct paid receipt, and historical entrant-level MCP receipt are kept separately in `evidence/miner_7657_live_status.json`, `evidence/miner_7657_direct_receipt.json`, and `evidence/mcp_live_call_receipt.json`.

## Limitations

- **Single pair (USD/EUR) by design.** This miner serves `FX_NOW_EUR` only. The const mapping always requests `from=USD&to=EUR`; it does not convert arbitrary currency pairs.
- **ECB daily reference rate, not a tradable quote.** Frankfurter serves ECB daily reference mid rates (not executable bid/ask). Rates update on ECB business days; weekends and holidays return the last reference date, which is exposed in `date`.
- **Up to 30 seconds of staleness.** `cache_ttl_sec: 30` means identical lookups may reuse a cached response for up to 30 seconds.
- **Public upstream dependency.** Frankfurter is keyless and has no SLA. Outages or timeouts cause failed calls rather than guessed values. The circuit breaker opens after 5 consecutive failures for 30 seconds.
- **No rounding or inversion.** `rate` is reported as `rates.EUR` exactly as returned (EUR per 1 USD), unrounded and not inverted.
- **Reference conversion only.** Suitable as a deterministic private-asset NAV / institutional reference FX conversion primitive. It is informational, not an executable quote, and not a substitute for independent valuation, accounting, or audit review.
