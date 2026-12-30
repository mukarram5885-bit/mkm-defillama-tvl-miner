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
| Live registry status | `active` · `FX_NOW_EUR` approved and routable; snapshot began `2026-12-30 03:29:58 UTC` and completed `03:30:01 UTC`; `/api/miners/7657` carries the `currency` mapping warning shown below |
| Last verification-script run | `2026-12-30 03:30 UTC` (paid native-form MCP call started `03:32:13 UTC`; final canonical MCP 503 attempt started `03:33:48 UTC`) |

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

## Example mapping and direct upstream response

```text
FX_NOW_EUR { currency: "EUR" }
  → GET https://api.frankfurter.app/latest?from=USD&to=EUR
  ← 200  {"amount":1.0,"base":"USD","date":"2026-12-29","rates":{"EUR":0.93791}}
  → rate = 0.93791   (EUR per 1 USD, ECB reference date 2026-12-29)
```

This illustrates the declared `FX_NOW_EUR` mapping and the direct upstream response; it is **not** evidence that a canonical `intent+params` request routes through Miner `7657`, which is recorded as returning HTTP 503 below. The rate shown was observed in the `2026-12-30 03:30 UTC` direct-upstream verification run and in the native-form direct paid call to Miner `7657`. It is an ECB daily reference rate, not a live tradable quote; ECB reference rates change on ECB business days.

## Guardrails

| Setting | Value | Effect |
| --- | --- | --- |
| `rate_limit_per_sec` | `10` | Node-side cap (10 req/s). |
| `cache_ttl_sec` | `30` | Reuse response for 30 s; avoids unnecessary upstream calls. |
| `circuit_threshold` | `5` | Open breaker after 5 consecutive upstream failures. |
| `circuit_cooldown_seconds` | `30` | Keep breaker open 30 s before retry. |
| `auth.type` | `none` | No credentials. |
| `limitations` | *absent* | No declared upstream limitation block. |

These are YAML-declared guardrail settings; the verification script does not exercise rate limiting, caching, or the circuit breaker at runtime.

## Verification results

The verification script ran on Node.js `v26.7.0` (win32 x64) at `2026-12-30 03:30 UTC` and printed `RESULT: PASS` for the seven `[PASS]` checks it performed then. The stored report predates a local harness hardening and was not regenerated because rerunning the harness would overwrite existing evidence files. The current harness additionally asserts the required raw-byte SHA-256 and requires registration status `active` plus live YAML-hash equality, giving eight `[PASS]` checks on a successful run. It still does **not** test live canonical routing through Miner `7657` or the paid MCP path. The canonical `FX_NOW_EUR` request failure and the separate native-form paid call are documented below.

| # | Gate | Result | Observed |
| --- | --- | --- | --- |
| 1 | YAML parse | PASS | No YAML errors. |
| 2 | V2 closed-set schema | PASS | 0 schema errors, 0 forbidden fields under the verifier's local V2 closed-set rules. `protocol: generic` → `input_schema` present, `output_schema` present. |
| 3 | Mission 03 profile | PASS | 32/32 local profile assertions (hard-coded in the verifier; not independent official validation). |
| 4 | Miner registration | PASS | `GET https://devnode.telegraphprotocol.com/engine/validator/v1/miners/mkm-defillama-tvl-intel` returned HTTP 200 for Miner ID `7657` (`0xd109a7b307ded97b302a7db280c21ebac5c0c008`). The stored response recorded status `active` and live YAML hash `0xf21af1ed64ffa406b9d70780692a7b78caca1287b5c324861976a3d1dde69a7c` matching local `miner.yaml`. The stored `03:30 UTC` run's pass condition checked only HTTP 200, registration ID, slug, and miner address; the current harness additionally requires `activation_status: active` and live YAML-hash equality. |
| 5 | On-chain canonical intent | PASS | `isCanonicalIntent("FX_NOW_EUR")` returned **`true`** at Sepolia block **`12440582`** on Diamond `0x72a70e949362670Bf8bceAd24eFC5b8f950aa08b`. This proves on-chain canonical-intent registration only; it does not prove that a canonical request routes through Miner `7657`. |
| 6 | Intent contract | PASS | `FX_NOW_EUR` requires input `currency` (string) and scores output `rate` (number, EUR per USD). |
| 7 | Direct upstream benchmark | PASS | 3/3 direct `api.frankfurter.app` cases (2 positive + 1 negative); this is not a Miner `7657` or Telegraph route test. |
| 8 | Raw-byte SHA-256 | OBSERVED in stored run | `0xf21af1ed64ffa406b9d70780692a7b78caca1287b5c324861976a3d1dde69a7c` (2,908 bytes, LF). This matches the required hash. The stored `03:30 UTC` run only computed and printed it; the current harness asserts hash equality and includes it in the pass condition, but has not been rerun so the stored report remains unchanged. |

### Direct upstream Frankfurter benchmark (real measured latencies, 2026-12-30 03:30 UTC)

| # | Case | HTTP | Body / extracted | Latency (ms) | Verdict |
| ---: | --- | ---: | --- | ---: | --- |
| 1 | `GET /latest?from=USD&to=EUR` | 200 | `rate_eur=0.93791`, `base=USD`, `date=2026-12-29` | 1308.651 | PASS |
| 2 | `GET /latest?from=USD&to=EUR` | 200 | `rate_eur=0.93791`, `base=USD`, `date=2026-12-29` | 383.644 | PASS |
| 3 | `GET /latest?from=USD&to=ZZZ` (negative) | 404 | `{"message":"not found"}` | 333.292 | PASS |

Measured latency across all 3 cases: mean **675.20 ms**, median **383.64 ms**, p95 **1308.65 ms**, max **1308.65 ms**. Positive USD/EUR calls: mean 846.15 ms, median 383.64 ms. These are actual observations from `evidence/upstream_live_test.json` of direct calls to `api.frankfurter.app`, not calls through Telegraph or Miner `7657`. The first positive call measured 1308.651 ms and the second 383.644 ms; the evidence does not record DNS/TLS or connection-reuse state, so the reason for the difference is not established.

### Live registry snapshot

`GET https://devnode.telegraphprotocol.com/api/miners/7657` (1,257.741 ms) and `GET https://devnode.telegraphprotocol.com/api/miners/7657/validation` (1,215.566 ms) were fetched at `2026-12-30T03:29:59.840Z` and `2026-12-30T03:30:01.058Z` and stored in `evidence/miner_7657_live_status.json` (sanitized; no credentials). The file's `captured_at` (`2026-12-30T03:29:58.562Z`) is the snapshot start, not the completion time. Miner `7657` is `active`, `FX_NOW_EUR` validation is `approved` (graded 1/1, routable `true`), and the live YAML hash matches local `miner.yaml`. The `/api/miners/7657` response also carries the warning `FX_NOW_EUR: /latest has no field for required param(s) currency (the request builder maps it)`. The separate validator-endpoint call recorded in `verification_report.json` at `2026-12-30T03:30:42.559Z` returned `Warnings: null`; why the two endpoints differ is not established.

### Direct paid call to Miner 7657 (Sepolia testnet, Escrow)

A paid `telegraph_ask_miner` call through the Telegraph MCP server (v2.4.4, stdio, API-key mode; backend route `POST https://backend.telegraphprotocol.com/engine/ask/7657`, escrow) succeeded using the miner's **native** request form, not the canonical `intent+params` form. The paid call started at `2026-12-30T03:32:13.671Z`, ran 8,416 ms, and returned the rate for ECB reference date `2026-12-29`.

The separate canonical request `intent: FX_NOW_EUR` + `params: { "currency": "EUR" }` failed. `evidence/miner_7657_direct_receipt.json` records one direct backend attempt as HTTP 503 (`could not route this question now`) and one actual `telegraph_ask_miner` canonical-argument attempt that started at `2026-12-30T03:33:48.420Z`, ran 13,313 ms, and returned `isError: true` with `503 from /engine/ask/mkm-defillama-tvl-intel: could not route this question now, try again later`. No canonical receipt was issued. The file records `charged: false`, but its only escrow balance snapshot is described as taken after the successful paid call and has no timestamp establishing whether it was taken before or after the final canonical attempt. Non-billing of that final attempt is therefore not independently shown. The registry warning is quoted in the previous section.

| Field | Observed |
| --- | --- |
| Request form | native direct form: `method: GET`, `endpoint: /latest`, `payload: {"from":"USD","to":"EUR"}` |
| Serving miner | `7657` — MKM ECB Foreign Exchange Oracle |
| Intent in receipt | `FX_NOW_EUR` |
| Receipt hash | `0x8a957987b76d9a7af9fefbeab5413a635e7bb95aee66ae16b6f3984c911bda80` |
| Signal hash | `0xdc3b6159ef750791774ef5dfe94965bb805781d5d157098b18c180aff520067c` |
| Epoch | `307` (`epoch_id: 307`, settled by epoch) |
| Rail / chain | `escrow` / `telegraph` (Sepolia testnet) |
| Cost | `$0.01` (`10000` μUSDC) |
| Latency | `8,416 ms` MCP round-trip |
| Rate | `0.93791` EUR per USD (ECB reference date `2026-12-29`) |

The receipt records numeric miner `7657`; the payment row records slug `mkm-defillama-tvl-intel`; both record intent `FX_NOW_EUR`. The raw embedded MCP text contains no top-level `intent` field. The file's `parsed_output` matches the embedded MCP text. `http_status: 200`, `server`, `protocolVersion`, `elapsed_ms`, and the escrow balance note are harness-recorded metadata, not fields in the embedded MCP text. The file's top-level `captured_at` (`2026-12-30T03:32:13.671Z`) is the paid call start time, not the assembly time; the file was last modified at `2026-12-30T03:34:13Z`, after the later canonical MCP attempt.

The historical entrant-level MCP receipt in `evidence/mcp_live_call_receipt.json` is unchanged: it records a generic `telegraph_ask` call served by Miner `6280` (epoch `301`, rate `0.93659`), alongside a `2026-12-29` snapshot of Miner `7657` marked `pending` and `routable: false`. It is not evidence of a call served by Miner `7657`.

## Reproduce

```bash
npm install
npm run verify
```

`npm run verify` runs `node scripts/verify_miner_yaml.mjs`. It requires Node.js `>=26.7.0` (tested on `v26.7.0`) and outbound HTTPS to `api.frankfurter.app`, `devnode.telegraphprotocol.com`, and `ethereum-sepolia-rpc.publicnode.com`. It needs no API key and overwrites only `evidence/upstream_live_test.json` and `evidence/verification_report.json`; it does not read or verify existing evidence files. A successful run currently reports eight `[PASS]` checks, including the required YAML SHA-256, `active` registration status, and live YAML-hash equality. It still does not reproduce the live-registry snapshot, the paid MCP call, the canonical-request tests, or the historical MCP receipt. The live snapshot, paid receipt, and historical receipt are kept separately in `evidence/miner_7657_live_status.json`, `evidence/miner_7657_direct_receipt.json`, and `evidence/mcp_live_call_receipt.json`.

## Limitations

- **Single pair (USD/EUR) by design.** This miner serves `FX_NOW_EUR` only. The const mapping always requests `from=USD&to=EUR`; it does not convert arbitrary currency pairs.
- **ECB daily reference rate, not a tradable quote.** Frankfurter serves ECB daily reference mid rates (not executable bid/ask). Rates update on ECB business days; weekends and holidays return the last reference date, which is exposed in `date`.
- **Up to 30 seconds of staleness.** `cache_ttl_sec: 30` means identical lookups may reuse a cached response for up to 30 seconds.
- **Public upstream dependency.** Frankfurter is keyless and has no SLA. Outages or timeouts cause failed calls rather than guessed values. The circuit breaker opens after 5 consecutive failures for 30 seconds.
- **No rounding or inversion.** `rate` is reported as `rates.EUR` exactly as returned (EUR per 1 USD), unrounded and not inverted.
- **Reference conversion only.** Suitable as a deterministic private-asset NAV / institutional reference FX conversion primitive. It is informational, not an executable quote, and not a substitute for independent valuation, accounting, or audit review.
- **Canonical `intent+params` routing is unresolved.** Recorded canonical calls for `FX_NOW_EUR` with `{ "currency": "EUR" }` returned HTTP 503, while the native `GET /latest?from=USD&to=EUR` form succeeded. The exact request-builder or node cause is not established by the repository evidence.
