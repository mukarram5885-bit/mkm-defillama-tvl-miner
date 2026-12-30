#!/usr/bin/env node
/**
 * Verification harness for the Mission 03 — Institutional Markets miner:
 *   miner:  ID 7657 (registered slug: mkm-defillama-tvl-intel)
 *   intent: FX_NOW_EUR
 *   role:   private-asset NAV / institutional reference FX conversion primitive
 *
 * What it does (Node.js v26.7.0):
 *   1. Parses miner.yaml and validates it against the Telegraph Miner YAML V2
 *      closed-set schema rules from https://anjoman.ai/docs/miners/yaml-config,
 *      plus this project's local verifier rule requiring top-level input_schema
 *      and output_schema when protocol: generic. The local rule is not claimed
 *      as an independently confirmed mandatory official Anjoman requirement.
 *   2. Asserts the exact Mission 03 profile (identity, operational settings,
 *      endpoint contract, top-level JSON Schemas, intent_mapping, semantics).
 *   3. Confirms the registered miner is Miner ID 7657 on the devnode, is
 *      active, and reports the same YAML hash as the local miner.yaml.
 *   4. Calls isCanonicalIntent("FX_NOW_EUR") on the Sepolia Diamond.
 *   5. Confirms the live intent contract (required input `currency`, scored
 *      output `rate` in EUR per USD).
 *   6. Benchmarks two paced calls to
 *      https://api.frankfurter.app/latest?from=USD&to=EUR plus one negative
 *      control (to=ZZZ) at 10 req/s, validating the JSON object and rates.EUR.
 *      This is the ECB daily reference series exposed by Frankfurter, not a
 *      live executable bid/ask quote; the evidence records real measured latencies.
 *   7. Writes evidence/upstream_live_test.json and evidence/verification_report.json.
 *   8. Asserts and prints the required 0x-prefixed SHA-256 of the raw
 *      miner.yaml bytes.
 *
 * Run: npm run verify   (or: node scripts/verify_miner_yaml.mjs)
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { decodeAbiParameters, encodeAbiParameters, keccak256, toBytes } from 'viem';
import { parseDocument } from 'yaml';

const __filename = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(__filename), '..');
const MINER_YAML_PATH = join(ROOT, 'miner.yaml');
const EVIDENCE_DIR = join(ROOT, 'evidence');
const UPSTREAM_EVIDENCE_PATH = join(EVIDENCE_DIR, 'upstream_live_test.json');
const REPORT_EVIDENCE_PATH = join(EVIDENCE_DIR, 'verification_report.json');

const CONFIG = {
  slug: 'mkm-defillama-tvl-intel',
  registrationId: 7657,
  minerAddress: '0xd109a7b307ded97b302a7db280c21ebac5c0c008',
  name: 'MKM ECB Foreign Exchange Oracle',
  description:
    'Deterministic live USD/EUR mid-market exchange rate from the European Central Bank daily reference series via the keyless Frankfurter public API: returns a tiny JSON object with amount, base, date and rates.EUR (EUR per 1 USD), read directly into the FX_NOW_EUR scored rate.',
  baseUrl: 'https://api.frankfurter.app',
  intent: 'FX_NOW_EUR',
  devnode: 'https://devnode.telegraphprotocol.com',
  diamond: '0x72a70e949362670Bf8bceAd24eFC5b8f950aa08b',
  rpc: 'https://ethereum-sepolia-rpc.publicnode.com',
  endpointPath: '/latest',
  endpointExternalPath: '/latest',
  query: { from: 'USD', to: 'EUR' },
  negativeQuery: { from: 'USD', to: 'ZZZ' },
  expectedYamlSha256: '0xf21af1ed64ffa406b9d70780692a7b78caca1287b5c324861976a3d1dde69a7c',
  maxRequestsPerSec: 10,
  // 10 req/s = one request every 100 ms; 110 ms adds a 10% safety margin.
  minRequestIntervalMs: 110,
  requestTimeoutMs: 15000,
};

const USER_AGENT = 'mkm-defillama-tvl-intel-verifier/3.0 (+Telegraph Mission 03 Institutional Markets FX_NOW_EUR)';
const EXPECTED_CASE_COUNT = 3;

// ---------------------------------------------------------------------------
// V2 schema closed sets (from https://anjoman.ai/docs/miners/yaml-config)
// ---------------------------------------------------------------------------

const ROOT_KEYS = new Set([
  'version',
  'kind',
  'id',
  'slug',
  'protocol',
  'name',
  'description',
  'base_url',
  'input_schema',
  'output_schema',
  'intent_mapping',
  'polling',
  'cache_ttl_sec',
  'rate_limit_per_sec',
  'circuit_threshold',
  'circuit_cooldown_seconds',
  'docs',
  'limitations',
  'errors',
  'auth',
  'endpoints',
  'semantics',
  'on_chain',
]);
const AUTH_KEYS = new Set(['type', 'env_var', 'header_name', 'value_prefix', 'inject']);
const INJECT_KEYS = new Set(['in', 'name', 'secret', 'env_var', 'value_prefix']);
const ENDPOINT_KEYS = new Set([
  'path',
  'external_path',
  'method',
  'description',
  'intents',
  'params',
  'endpoint_base_url',
  'content_type',
  'multipart_fields',
  'param_map',
]);
const PARAM_GROUPS = new Set(['body', 'query', 'path', 'header', 'multipart']);
const PARAM_LIST_KEYS = new Set(['required', 'optional']);
const PARAM_KEYS = new Set(['name', 'type', 'intents', 'description', 'accepted_fields']);
const ACCEPTED_FIELD_KEYS = new Set(['value', 'intents', 'description']);
const SEMANTICS_KEYS = new Set(['signal_mapping', 'supported_intents']);
const SIGNAL_MAPPING_KEYS = new Set(['confidence_field', 'label_field', 'reason_field']);
const LIMITATION_KEYS = new Set([
  'code',
  'message',
  'param',
  'property',
  'value_bytes',
  'value_num',
  'operator',
  'window_seconds',
]);
const ERRORS_KEYS = new Set(['message_path', 'code_path', 'status_path', 'success_values']);
const DOCS_KEYS = new Set(['website', 'documentation', 'repository', 'twitter', 'discord']);
const INTENT_MAPPING_KEYS = new Set(['endpoint', 'vars', 'input', 'output']);
const INPUT_MAPPING_KEYS = new Set(['from', 'value', 'add_hours_from', 'default_hours', 'time_format', 'how']);
const OUTPUT_MAPPING_KEYS = new Set(['path', 'unit', 'reduce', 'formula', 'how']);

const KINDS = new Set(['miner', 'validator', 'subnet']);
const PROTOCOLS = new Set(['bittensor', 'generic']);
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const PARAM_TYPES = new Set(['string', 'integer', 'number', 'boolean', 'array', 'object']);
const LIMIT_PROPERTIES = new Set(['size_bytes', 'value', 'length', 'count', 'rate']);
const LIMIT_OPERATORS = new Set(['lte', 'lt', 'gte', 'gt', 'eq']);
const REDUCE_OPS = new Set(['max', 'min', 'first', 'last', 'sum', 'mean']);
const TIME_FORMATS = new Set(['rfc3339', 'date']);
const JSON_SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmptyStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameSet = (a, b) => sameJson([...a].sort(), [...b].sort());
const normalizeSha256 = (value) => {
  if (typeof value !== 'string') return null;
  const match = /^(?:0x)?([0-9a-f]{64})$/i.exec(value);
  return match ? match[1].toLowerCase() : null;
};

// ---------------------------------------------------------------------------
// V2 schema validation
// ---------------------------------------------------------------------------

/**
 * Structural validation of a top-level JSON Schema object. It checks the
 * keywords this miner (and typical generic miners) use without rejecting valid
 * keywords that are not inspected here.
 */
function validateJsonSchemaObject(schema, p, err) {
  if (!isObj(schema)) {
    err(p, 'must be a JSON Schema object');
    return;
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (types.length === 0 || types.some((t) => typeof t !== 'string' || !JSON_SCHEMA_TYPES.has(t))) {
      err(`${p}.type`, `must be one of ${[...JSON_SCHEMA_TYPES].join(', ')} (or a non-empty list of them)`);
    }
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some((v) => typeof v !== 'string' || v.length === 0)) {
      err(`${p}.required`, 'must be a list of property names (non-empty strings)');
    }
  }
  if (schema.properties !== undefined) {
    if (!isObj(schema.properties)) err(`${p}.properties`, 'must be a mapping of property names to JSON Schemas');
    else {
      for (const [name, subschema] of Object.entries(schema.properties)) {
        validateJsonSchemaObject(subschema, `${p}.properties.${name}`, err);
      }
    }
  }
  for (const key of ['description', 'title', 'pattern', 'format']) {
    if (schema[key] !== undefined && typeof schema[key] !== 'string') err(`${p}.${key}`, 'must be a string');
  }
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf']) {
    if (schema[key] !== undefined && !isFiniteNumber(schema[key])) err(`${p}.${key}`, 'must be a number');
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) err(`${p}.enum`, 'must be a list');
  if (schema.items !== undefined) {
    if (Array.isArray(schema.items)) {
      schema.items.forEach((item, i) => validateJsonSchemaObject(item, `${p}.items[${i}]`, err));
    } else {
      validateJsonSchemaObject(schema.items, `${p}.items`, err);
    }
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    validateJsonSchemaObject(schema.additionalProperties, `${p}.additionalProperties`, err);
  }
  for (const key of ['allOf', 'anyOf', 'oneOf']) {
    if (schema[key] !== undefined) {
      if (!Array.isArray(schema[key])) err(`${p}.${key}`, 'must be a list of JSON Schema objects');
      else schema[key].forEach((subschema, i) => validateJsonSchemaObject(subschema, `${p}.${key}[${i}]`, err));
    }
  }
}

function validateMinerV2(root) {
  const errors = [];
  const forbidden = [];
  const warnings = [];
  const err = (p, message) => errors.push(`${p}: ${message}`);

  const checkKeys = (obj, allowed, p) => {
    for (const key of Object.keys(obj)) {
      if (!allowed.has(key)) {
        forbidden.push(p === '$' ? key : `${p}.${key}`);
        err(p, `Additional property ${key} is not allowed (not in the V2 closed set)`);
      }
    }
  };

  if (!isObj(root)) {
    err('$', 'miner.yaml must parse to a YAML mapping');
    return { errors, forbidden, warnings };
  }

  checkKeys(root, ROOT_KEYS, '$');

  // --- Root identity -------------------------------------------------------
  if (root.version === undefined) err('$', 'version is required');
  else if (root.version !== '1') err('$.version', 'must be the string "1"');

  if (root.kind === undefined) err('$', 'kind is required');
  else if (!KINDS.has(root.kind)) err('$.kind', `must be one of ${[...KINDS].join(', ')}`);

  if (root.slug === undefined) err('$', 'slug is required');
  else if (typeof root.slug !== 'string') err('$.slug', 'must be a string');
  else {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(root.slug)) {
      err('$.slug', 'must be kebab-case matching ^[a-z0-9]+(-[a-z0-9]+)*$');
    }
    if (!/[a-z]/.test(root.slug)) err('$.slug', 'must contain at least one letter (digits-only slugs are not allowed)');
  }

  if (root.name === undefined) err('$', 'name is required');
  else if (!nonEmptyStr(root.name)) err('$.name', 'must be a non-empty string');

  if (root.base_url === undefined) err('$', 'base_url is required');
  else if (!nonEmptyStr(root.base_url) || !/^https?:\/\//.test(root.base_url) || !URL.canParse(root.base_url)) {
    err('$.base_url', 'must be a valid http(s) URL starting with http:// or https://');
  }

  if (root.description !== undefined && typeof root.description !== 'string') err('$.description', 'must be a string');
  if (root.protocol !== undefined && !PROTOCOLS.has(root.protocol)) err('$.protocol', 'must be bittensor or generic');
  if (root.id !== undefined && (!Number.isInteger(root.id) || root.id < 0)) err('$.id', 'must be a whole number >= 0 (validated but ignored by V2)');
  if (root.cache_ttl_sec !== undefined && (!isFiniteNumber(root.cache_ttl_sec) || root.cache_ttl_sec < 0)) {
    err('$.cache_ttl_sec', 'must be a non-negative number');
  }
  if (root.rate_limit_per_sec !== undefined && (!isFiniteNumber(root.rate_limit_per_sec) || root.rate_limit_per_sec < 0)) {
    err('$.rate_limit_per_sec', 'must be a non-negative number');
  }
  if (root.circuit_threshold !== undefined && (!Number.isInteger(root.circuit_threshold) || root.circuit_threshold < 1)) {
    err('$.circuit_threshold', 'must be a positive integer');
  }
  if (root.circuit_cooldown_seconds !== undefined && (!isFiniteNumber(root.circuit_cooldown_seconds) || root.circuit_cooldown_seconds < 0)) {
    err('$.circuit_cooldown_seconds', 'must be a non-negative number');
  }

  // --- Top-level JSON Schemas ---------------------------------------------
  // Local verifier rule: require both blocks when protocol is "generic".
  // This is a project-local stricter rule, not a claimed official Anjoman requirement.
  for (const schemaKey of ['input_schema', 'output_schema']) {
    if (root[schemaKey] !== undefined) validateJsonSchemaObject(root[schemaKey], `$.${schemaKey}`, err);
  }
  if (root.protocol === 'generic') {
    if (root.input_schema === undefined) err('$', 'local verifier rule: input_schema is required when protocol is generic');
    if (root.output_schema === undefined) err('$', 'local verifier rule: output_schema is required when protocol is generic');
  }
  if (root.on_chain !== undefined && !isObj(root.on_chain)) err('$.on_chain', 'must be a mapping');

  // --- Auth (closed set) ---------------------------------------------------
  if (root.auth !== undefined) {
    if (!isObj(root.auth)) err('$.auth', 'must be a mapping');
    else {
      checkKeys(root.auth, AUTH_KEYS, '$.auth');
      if (root.auth.type === undefined) err('$.auth', 'type is required when auth is present');
      else if (!['bearer', 'header', 'none'].includes(root.auth.type)) err('$.auth.type', 'must be bearer, header, or none');
      for (const key of ['env_var', 'header_name', 'value_prefix']) {
        if (root.auth[key] !== undefined && typeof root.auth[key] !== 'string') err(`$.auth.${key}`, 'must be a string');
      }
      if (root.auth.inject !== undefined) {
        if (!Array.isArray(root.auth.inject)) err('$.auth.inject', 'must be an array');
        else {
          root.auth.inject.forEach((entry, i) => {
            const ip = `$.auth.inject[${i}]`;
            if (!isObj(entry)) {
              err(ip, 'must be a mapping');
              return;
            }
            checkKeys(entry, INJECT_KEYS, ip);
            if (!['header', 'query', 'body', 'multipart'].includes(entry.in)) {
              err(ip, 'in is required and must be header, query, body, or multipart');
            }
            if (!nonEmptyStr(entry.name)) err(ip, 'name is required');
            for (const key of ['secret', 'env_var', 'value_prefix']) {
              if (entry[key] !== undefined && typeof entry[key] !== 'string') err(`${ip}.${key}`, 'must be a string');
            }
          });
        }
      }
    }
  }

  // --- Limitations ---------------------------------------------------------
  if (root.limitations !== undefined) {
    if (!Array.isArray(root.limitations)) err('$.limitations', 'must be an array');
    else {
      root.limitations.forEach((lim, i) => {
        const lp = `$.limitations[${i}]`;
        if (!isObj(lim)) {
          err(lp, 'must be a mapping');
          return;
        }
        checkKeys(lim, LIMITATION_KEYS, lp);
        if (!nonEmptyStr(lim.code)) err(lp, 'code is required and must be a non-empty string');
        else if (!/^[A-Z][A-Z0-9_]*$/.test(lim.code)) err(`${lp}.code`, 'must be UPPER_SNAKE_CASE');
        if (!nonEmptyStr(lim.message)) err(lp, 'message is required and must be a non-empty string');
        if (lim.param !== undefined && !nonEmptyStr(lim.param)) err(`${lp}.param`, 'must be a non-empty string');
        if (lim.property !== undefined && !LIMIT_PROPERTIES.has(lim.property)) {
          err(`${lp}.property`, `must be one of ${[...LIMIT_PROPERTIES].join(', ')}`);
        }
        if (lim.operator !== undefined && !LIMIT_OPERATORS.has(lim.operator)) {
          err(`${lp}.operator`, `must be one of ${[...LIMIT_OPERATORS].join(', ')}`);
        }
        if (lim.value_bytes !== undefined && (!isFiniteNumber(lim.value_bytes) || lim.value_bytes < 0)) {
          err(`${lp}.value_bytes`, 'must be a non-negative number');
        }
        if (lim.value_num !== undefined && !isFiniteNumber(lim.value_num)) err(`${lp}.value_num`, 'must be a number');
        if (lim.window_seconds !== undefined && (!isFiniteNumber(lim.window_seconds) || lim.window_seconds <= 0)) {
          err(`${lp}.window_seconds`, 'must be a positive number');
        }
        if (lim.property === 'rate') {
          if (lim.value_num === undefined) err(lp, 'value_num is required when property is rate');
          if (lim.window_seconds === undefined) err(lp, 'window_seconds is required when property is rate');
        } else if (lim.window_seconds !== undefined) {
          err(lp, 'window_seconds is only allowed with property: rate');
        }
      });
    }
  }

  // --- Errors / docs / polling --------------------------------------------
  if (root.errors !== undefined) {
    if (!isObj(root.errors)) err('$.errors', 'must be a mapping');
    else {
      checkKeys(root.errors, ERRORS_KEYS, '$.errors');
      for (const key of ['message_path', 'code_path', 'status_path']) {
        if (root.errors[key] !== undefined && !nonEmptyStr(root.errors[key])) err(`$.errors.${key}`, 'must be a non-empty string');
      }
      if (root.errors.success_values !== undefined) {
        if (!Array.isArray(root.errors.success_values) || root.errors.success_values.some((v) => typeof v !== 'string')) {
          err('$.errors.success_values', 'must be a list of strings');
        }
      }
    }
  }

  if (root.docs !== undefined) {
    if (!isObj(root.docs)) err('$.docs', 'must be a mapping');
    else {
      checkKeys(root.docs, DOCS_KEYS, '$.docs');
      for (const [key, value] of Object.entries(root.docs)) {
        if (!nonEmptyStr(value)) err(`$.docs.${key}`, 'must be a non-empty string');
      }
    }
  }

  if (root.polling !== undefined) {
    if (!isObj(root.polling)) err('$.polling', 'must be a mapping');
    else {
      if (root.polling.interval_seconds !== undefined && (!isFiniteNumber(root.polling.interval_seconds) || root.polling.interval_seconds <= 0)) {
        err('$.polling.interval_seconds', 'must be a positive number');
      }
      if (root.kind === 'validator' && root.polling.interval_seconds === undefined) {
        err('$.polling', 'interval_seconds is required for kind: validator');
      }
    }
  }

  // --- Endpoints (closed set of 10 keys) ----------------------------------
  const endpointSummaries = [];
  if (root.endpoints === undefined) {
    warnings.push('$.endpoints: no endpoints declared; miner is not routable');
  } else if (!Array.isArray(root.endpoints)) {
    err('$.endpoints', 'must be an array');
  } else if (root.endpoints.length === 0) {
    err('$.endpoints', 'must contain at least one endpoint');
  } else {
    root.endpoints.forEach((ep, i) => {
      const p = `$.endpoints[${i}]`;
      if (!isObj(ep)) {
        err(p, 'must be a mapping');
        return;
      }
      checkKeys(ep, ENDPOINT_KEYS, p);

      for (const requiredKey of ['path', 'external_path', 'method', 'description']) {
        if (ep[requiredKey] === undefined) err(p, `${requiredKey} is required`);
      }
      if (ep.path !== undefined) {
        if (!nonEmptyStr(ep.path)) err(`${p}.path`, 'must be a non-empty string');
        else if (!ep.path.startsWith('/')) err(`${p}.path`, 'must start with /');
      }
      if (ep.external_path !== undefined) {
        if (!nonEmptyStr(ep.external_path)) err(`${p}.external_path`, 'must be a non-empty string');
        else if (!ep.external_path.startsWith('/')) err(`${p}.external_path`, 'must start with /');
      }
      if (ep.method !== undefined && !METHODS.has(ep.method)) {
        err(`${p}.method`, `must be one of ${[...METHODS].join(', ')}`);
      }
      if (ep.description !== undefined && !nonEmptyStr(ep.description)) {
        err(`${p}.description`, 'must be a non-empty string');
      }
      if (ep.endpoint_base_url !== undefined) {
        if (!nonEmptyStr(ep.endpoint_base_url) || !/^https?:\/\//.test(ep.endpoint_base_url) || !URL.canParse(ep.endpoint_base_url)) {
          err(`${p}.endpoint_base_url`, 'must be a valid http(s) URL');
        }
      }
      if (ep.content_type !== undefined && !nonEmptyStr(ep.content_type)) err(`${p}.content_type`, 'must be a non-empty string');
      if (ep.multipart_fields !== undefined) {
        if (!Array.isArray(ep.multipart_fields) || ep.multipart_fields.some((f) => !nonEmptyStr(f))) {
          err(`${p}.multipart_fields`, 'must be a list of non-empty strings');
        }
      }
      if (ep.param_map !== undefined) {
        if (!isObj(ep.param_map)) err(`${p}.param_map`, 'must be a mapping of incoming -> upstream names');
        else {
          for (const [key, value] of Object.entries(ep.param_map)) {
            if (!nonEmptyStr(key) || !nonEmptyStr(value)) err(`${p}.param_map`, 'keys and values must be non-empty strings');
          }
        }
      }

      const epIntents = [];
      if (ep.intents === undefined) {
        warnings.push(`${p}: endpoint declares no intents and cannot be selected by routing`);
      } else if (!Array.isArray(ep.intents) || ep.intents.length === 0) {
        err(`${p}.intents`, 'must be a non-empty list of canonical intents');
      } else {
        ep.intents.forEach((intent, j) => {
          if (!nonEmptyStr(intent)) err(`${p}.intents[${j}]`, 'must be a non-empty string');
          else epIntents.push(intent);
        });
        if (new Set(epIntents).size !== epIntents.length) err(`${p}.intents`, 'must not contain duplicates');
      }

      const paramNames = new Set();
      const pathParamNames = [];

      if (ep.params !== undefined) {
        if (!isObj(ep.params)) err(`${p}.params`, 'must be a mapping grouped by location (body, query, path, header, multipart)');
        else {
          checkKeys(ep.params, PARAM_GROUPS, `${p}.params`);
          for (const group of Object.keys(ep.params)) {
            if (!PARAM_GROUPS.has(group)) continue;
            const g = ep.params[group];
            const gp = `${p}.params.${group}`;
            if (!isObj(g)) {
              err(gp, 'must be a mapping with required and/or optional lists');
              continue;
            }
            checkKeys(g, PARAM_LIST_KEYS, gp);
            for (const bucket of Object.keys(g)) {
              if (!PARAM_LIST_KEYS.has(bucket)) continue;
              const list = g[bucket];
              const lp = `${gp}.${bucket}`;
              if (!Array.isArray(list)) {
                err(lp, 'must be a list of parameter definitions');
                continue;
              }
              list.forEach((item, j) => {
                const ip = `${lp}[${j}]`;
                if (!isObj(item)) {
                  err(ip, 'must be a mapping');
                  return;
                }
                checkKeys(item, PARAM_KEYS, ip);
                if (item.name === undefined) err(ip, 'name is required');
                else if (!nonEmptyStr(item.name)) err(`${ip}.name`, 'must be a non-empty string');
                if (item.type === undefined) err(ip, 'type is required');
                else if (!PARAM_TYPES.has(item.type)) err(`${ip}.type`, `must be one of ${[...PARAM_TYPES].join(', ')}`);
                if (item.intents === undefined) err(ip, 'intents is required');
                else if (!Array.isArray(item.intents) || item.intents.length === 0) {
                  err(`${ip}.intents`, 'must be a non-empty list, or ["*"] for all endpoint intents');
                } else {
                  item.intents.forEach((intent, k) => {
                    if (!nonEmptyStr(intent)) err(`${ip}.intents[${k}]`, 'must be a non-empty string');
                    else if (intent !== '*' && !epIntents.includes(intent)) {
                      err(`${ip}.intents[${k}]`, `intent "${intent}" is not declared on this endpoint`);
                    }
                  });
                }
                if (item.description !== undefined && typeof item.description !== 'string') err(`${ip}.description`, 'must be a string');
                if (item.accepted_fields !== undefined) {
                  if (!Array.isArray(item.accepted_fields)) err(`${ip}.accepted_fields`, 'must be a list');
                  else {
                    item.accepted_fields.forEach((af, k) => {
                      const ap = `${ip}.accepted_fields[${k}]`;
                      if (!isObj(af)) {
                        err(ap, 'must be a mapping');
                        return;
                      }
                      checkKeys(af, ACCEPTED_FIELD_KEYS, ap);
                      if (!('value' in af)) err(ap, 'value is required');
                      if (!Array.isArray(af.intents) || af.intents.length === 0) {
                        err(`${ap}.intents`, 'must be a non-empty list');
                      } else {
                        af.intents.forEach((intent, m) => {
                          if (!nonEmptyStr(intent)) err(`${ap}.intents[${m}]`, 'must be a non-empty string');
                          else if (intent !== '*' && !epIntents.includes(intent)) {
                            err(`${ap}.intents[${m}]`, `intent "${intent}" is not declared on this endpoint`);
                          }
                        });
                      }
                      if (af.description !== undefined && typeof af.description !== 'string') err(`${ap}.description`, 'must be a string');
                    });
                  }
                }
                if (nonEmptyStr(item.name)) {
                  if (paramNames.has(item.name)) err(ip, `duplicate parameter name "${item.name}"`);
                  paramNames.add(item.name);
                  if (group === 'path') pathParamNames.push(item.name);
                }
              });
            }
          }

          const placeholders = [...String(ep.external_path ?? '').matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]);
          for (const name of placeholders) {
            if (!paramNames.has(name)) err(`${p}.external_path`, `placeholder {${name}} has no matching declared parameter`);
          }
          for (const name of pathParamNames) {
            if (!placeholders.includes(name)) err(`${p}.params.path`, `path parameter "${name}" is not used as {${name}} in external_path`);
          }
        }
      }

      if (nonEmptyStr(ep.path)) {
        endpointSummaries.push({ index: i, path: ep.path, intents: epIntents, params: paramNames });
      }
    });

    if (!endpointSummaries.some((entry) => entry.intents.length > 0)) {
      err('$.endpoints', 'no endpoint declares any intents');
    }
    const seenPaths = new Set();
    for (const entry of endpointSummaries) {
      if (seenPaths.has(entry.path)) err(`$.endpoints[${entry.index}].path`, `duplicate endpoint path "${entry.path}"`);
      seenPaths.add(entry.path);
    }
  }

  // --- Semantics (closed set for signal_mapping) --------------------------
  const supportedIntents = [];
  if (root.semantics === undefined) {
    err('$.semantics', 'is required for routing (supported_intents must be declared)');
  } else if (!isObj(root.semantics)) {
    err('$.semantics', 'must be a mapping');
  } else {
    checkKeys(root.semantics, SEMANTICS_KEYS, '$.semantics');
    if (root.semantics.supported_intents === undefined) {
      err('$.semantics', 'supported_intents is required');
    } else if (!Array.isArray(root.semantics.supported_intents) || root.semantics.supported_intents.length === 0) {
      err('$.semantics.supported_intents', 'must be a non-empty list of canonical intents');
    } else {
      root.semantics.supported_intents.forEach((intent, i) => {
        if (!nonEmptyStr(intent)) err(`$.semantics.supported_intents[${i}]`, 'must be a non-empty string');
        else supportedIntents.push(intent);
      });
      if (new Set(supportedIntents).size !== supportedIntents.length) {
        err('$.semantics.supported_intents', 'must not contain duplicates');
      }
    }
    if (root.semantics.signal_mapping !== undefined) {
      if (!isObj(root.semantics.signal_mapping)) err('$.semantics.signal_mapping', 'must be a mapping');
      else {
        checkKeys(root.semantics.signal_mapping, SIGNAL_MAPPING_KEYS, '$.semantics.signal_mapping');
        for (const [key, value] of Object.entries(root.semantics.signal_mapping)) {
          if (!nonEmptyStr(value)) err(`$.semantics.signal_mapping.${key}`, 'must be a non-empty string');
        }
      }
    }
  }

  for (const ep of endpointSummaries) {
    for (const intent of ep.intents) {
      if (!supportedIntents.includes(intent)) {
        err(`$.endpoints[${ep.index}]`, `declares intent ${intent} not listed in semantics.supported_intents`);
      }
    }
  }

  // --- intent_mapping ------------------------------------------------------
  if (root.intent_mapping !== undefined) {
    if (!isObj(root.intent_mapping)) err('$.intent_mapping', 'must be a mapping keyed by intent');
    else {
      for (const [intent, mapping] of Object.entries(root.intent_mapping)) {
        const mp = `$.intent_mapping.${intent}`;
        if (!supportedIntents.includes(intent)) {
          err(mp, `intent "${intent}" is not listed in semantics.supported_intents`);
        }
        if (!isObj(mapping)) {
          err(mp, 'must be a mapping');
          continue;
        }
        checkKeys(mapping, INTENT_MAPPING_KEYS, mp);

        let epSummary;
        if (!nonEmptyStr(mapping.endpoint)) err(mp, 'endpoint is required');
        else {
          epSummary = endpointSummaries.find((entry) => entry.path === mapping.endpoint);
          if (!epSummary) err(`${mp}.endpoint`, `"${mapping.endpoint}" is not a declared endpoint path`);
          else if (!epSummary.intents.includes(intent)) {
            err(`${mp}.endpoint`, `endpoint "${mapping.endpoint}" does not declare intent "${intent}"`);
          }
        }

        if (mapping.vars !== undefined) {
          if (!isObj(mapping.vars)) err(`${mp}.vars`, 'must be a mapping of name -> description');
          else {
            for (const [key, value] of Object.entries(mapping.vars)) {
              if (!nonEmptyStr(value)) err(`${mp}.vars.${key}`, 'must be a non-empty string');
            }
          }
        }

        if (mapping.input !== undefined) {
          if (!isObj(mapping.input)) err(`${mp}.input`, 'must be a mapping of endpoint param -> source');
          else {
            for (const [param, spec] of Object.entries(mapping.input)) {
              const ip = `${mp}.input.${param}`;
              if (epSummary && !epSummary.params.has(param)) {
                err(ip, `param "${param}" is not declared on endpoint "${mapping.endpoint}"`);
              }
              if (!isObj(spec)) {
                err(ip, 'must be a mapping');
                continue;
              }
              checkKeys(spec, INPUT_MAPPING_KEYS, ip);
              const hasFrom = spec.from !== undefined;
              const hasTime = spec.add_hours_from !== undefined || spec.default_hours !== undefined;
              if (!hasFrom && !hasTime) err(ip, 'requires from (or time fields add_hours_from/default_hours)');
              if (hasFrom) {
                if (Array.isArray(spec.from)) {
                  if (spec.from.length === 0 || spec.from.some((v) => !nonEmptyStr(v))) {
                    err(ip, 'from list must contain non-empty strings');
                  }
                } else if (!nonEmptyStr(spec.from)) {
                  err(ip, 'from must be a non-empty string or non-empty list');
                }
                if (spec.from === 'const' && !('value' in spec)) err(ip, 'from: const requires value');
              }
              if (spec.add_hours_from !== undefined && !nonEmptyStr(spec.add_hours_from)) {
                err(ip, 'add_hours_from must be a non-empty string');
              }
              if (spec.default_hours !== undefined && !isFiniteNumber(spec.default_hours)) {
                err(ip, 'default_hours must be a number');
              }
              if (spec.time_format !== undefined && !TIME_FORMATS.has(spec.time_format)) {
                err(ip, 'time_format must be rfc3339 or date');
              }
              if (spec.how !== undefined && typeof spec.how !== 'string') err(ip, 'how must be a string');
            }
          }
        }

        if (mapping.output !== undefined) {
          if (!isObj(mapping.output)) err(`${mp}.output`, 'must be a mapping of intent field -> locator');
          else {
            for (const [field, spec] of Object.entries(mapping.output)) {
              const op = `${mp}.output.${field}`;
              if (!isObj(spec)) {
                err(op, 'must be a mapping');
                continue;
              }
              checkKeys(spec, OUTPUT_MAPPING_KEYS, op);
              if (spec.path === undefined && spec.formula === undefined) err(op, 'requires path (or formula)');
              if (spec.path !== undefined && !nonEmptyStr(spec.path)) err(op, 'path must be a non-empty string');
              if (spec.formula !== undefined && !nonEmptyStr(spec.formula)) err(op, 'formula must be a non-empty string');
              if (spec.unit !== undefined && !nonEmptyStr(spec.unit)) err(op, 'unit must be a non-empty string');
              if (spec.reduce !== undefined && !REDUCE_OPS.has(spec.reduce)) {
                err(op, `reduce must be one of ${[...REDUCE_OPS].join(', ')}`);
              }
              if (spec.how !== undefined && typeof spec.how !== 'string') err(op, 'how must be a string');
            }
          }
        }
      }
    }
  }

  return { errors, forbidden, warnings };
}

// ---------------------------------------------------------------------------
// Mission 03 — Institutional Markets profile assertions (exact contract required by the brief)
// ---------------------------------------------------------------------------

function runProfileChecks(root) {
  const checks = [];
  const add = (name, ok, expected, actual) => checks.push({ name, ok: Boolean(ok), expected, actual });

  const safeRoot = isObj(root) ? root : {};
  const ep = Array.isArray(safeRoot.endpoints) ? safeRoot.endpoints[0] : undefined;
  const safeEp = isObj(ep) ? ep : {};
  const mapping = isObj(safeRoot.intent_mapping) && isObj(safeRoot.intent_mapping[CONFIG.intent])
    ? safeRoot.intent_mapping[CONFIG.intent]
    : {};
  const requiredParams = Array.isArray(safeEp.params?.query?.required) ? safeEp.params.query.required : [];
  const byName = Object.fromEntries(requiredParams.filter(isObj).map((p) => [p.name, p]));
  const inputSchema = isObj(safeRoot.input_schema) ? safeRoot.input_schema : {};
  const outputSchema = isObj(safeRoot.output_schema) ? safeRoot.output_schema : {};

  const expectedRootKeys = [
    'version',
    'kind',
    'slug',
    'protocol',
    'name',
    'description',
    'base_url',
    'auth',
    'rate_limit_per_sec',
    'cache_ttl_sec',
    'circuit_threshold',
    'circuit_cooldown_seconds',
    'endpoints',
    'input_schema',
    'output_schema',
    'intent_mapping',
    'semantics',
  ];
  const expectedEpKeys = ['path', 'external_path', 'method', 'description', 'intents', 'params'];

  add('top-level keys are exactly the 17 specified fields', sameSet(Object.keys(safeRoot), expectedRootKeys), expectedRootKeys, Object.keys(safeRoot));
  add('version is the string "1"', safeRoot.version === '1', '1', safeRoot.version);
  add('kind is miner', safeRoot.kind === 'miner', 'miner', safeRoot.kind);
  add('slug is mkm-defillama-tvl-intel', safeRoot.slug === CONFIG.slug, CONFIG.slug, safeRoot.slug);
  add('protocol is generic', safeRoot.protocol === 'generic', 'generic', safeRoot.protocol);
  add('name matches the brief', safeRoot.name === CONFIG.name, CONFIG.name, safeRoot.name);
  add('description matches the FX oracle description', safeRoot.description === CONFIG.description, CONFIG.description, safeRoot.description);
  add('base_url is https://api.frankfurter.app', safeRoot.base_url === CONFIG.baseUrl, CONFIG.baseUrl, safeRoot.base_url);
  add('auth is exactly { type: none }', sameJson(safeRoot.auth, { type: 'none' }), { type: 'none' }, safeRoot.auth);
  add('rate_limit_per_sec is 10', safeRoot.rate_limit_per_sec === 10, 10, safeRoot.rate_limit_per_sec);
  add('cache_ttl_sec is 30', safeRoot.cache_ttl_sec === 30, 30, safeRoot.cache_ttl_sec);
  add('circuit_threshold is 5', safeRoot.circuit_threshold === 5, 5, safeRoot.circuit_threshold);
  add('circuit_cooldown_seconds is 30', safeRoot.circuit_cooldown_seconds === 30, 30, safeRoot.circuit_cooldown_seconds);
  add('limitations block is absent', safeRoot.limitations === undefined, 'absent', safeRoot.limitations);

  add('endpoints has exactly one endpoint', Array.isArray(safeRoot.endpoints) && safeRoot.endpoints.length === 1, 1, Array.isArray(safeRoot.endpoints) ? safeRoot.endpoints.length : null);
  add('endpoint keys are exactly the six specified fields', sameSet(Object.keys(safeEp), expectedEpKeys), expectedEpKeys, Object.keys(safeEp));
  add('endpoint path is /latest', safeEp.path === '/latest', '/latest', safeEp.path);
  add('endpoint external_path is /latest', safeEp.external_path === '/latest', '/latest', safeEp.external_path);
  add('endpoint method is GET', safeEp.method === 'GET', 'GET', safeEp.method);
  add('endpoint intents is exactly [FX_NOW_EUR]', sameJson(safeEp.intents, [CONFIG.intent]), [CONFIG.intent], safeEp.intents);
  add('endpoint description is a clear non-empty string', nonEmptyStr(safeEp.description) && safeEp.description.length >= 80, '>= 80 chars', safeEp.description);

  add('endpoint params declares only the query group', isObj(safeEp.params) && sameJson(Object.keys(safeEp.params), ['query']), ['query'], isObj(safeEp.params) ? Object.keys(safeEp.params) : null);
  add(
    'params.query.required has exactly from and to',
    sameSet(requiredParams.map((p) => p?.name).filter(Boolean), ['from', 'to']),
    ['from', 'to'],
    requiredParams.map((p) => p?.name),
  );
  for (const name of ['from', 'to']) {
    const p = byName[name] ?? {};
    add(
      `query param ${name} is a described string serving all endpoint intents`,
      p.type === 'string' && Array.isArray(p.intents) && (p.intents.includes('*') || p.intents.includes(CONFIG.intent)) && nonEmptyStr(p.description),
      { type: 'string', intents: ['*'], description: 'non-empty string' },
      { type: p.type, intents: p.intents, description: p.description },
    );
  }

  add(
    'input_schema is a JSON Schema object with required ["from","to"] and string properties',
    inputSchema.type === 'object'
      && sameJson(inputSchema.required, ['from', 'to'])
      && isObj(inputSchema.properties)
      && sameSet(Object.keys(inputSchema.properties), ['from', 'to'])
      && inputSchema.properties.from?.type === 'string'
      && inputSchema.properties.to?.type === 'string'
      && nonEmptyStr(inputSchema.properties.from?.description)
      && nonEmptyStr(inputSchema.properties.to?.description),
    { type: 'object', required: ['from', 'to'], properties: { from: { type: 'string' }, to: { type: 'string' } } },
    inputSchema,
  );
  const rateSchema = outputSchema.properties?.rates?.properties?.EUR;
  add(
    'output_schema is a JSON Schema object documenting amount/base/date/rates.EUR',
    outputSchema.type === 'object'
      && isObj(outputSchema.properties)
      && ['amount', 'base', 'date', 'rates'].every((k) => k in outputSchema.properties)
      && outputSchema.properties.amount?.type === 'number'
      && outputSchema.properties.base?.type === 'string'
      && outputSchema.properties.date?.type === 'string'
      && outputSchema.properties.rates?.type === 'object'
      && rateSchema?.type === 'number'
      && nonEmptyStr(rateSchema?.description),
    { type: 'object', properties: { amount: 'number', base: 'string', date: 'string', rates: { EUR: 'number' } } },
    outputSchema,
  );

  add('intent_mapping is keyed only by FX_NOW_EUR', isObj(safeRoot.intent_mapping) && sameJson(Object.keys(safeRoot.intent_mapping), [CONFIG.intent]), [CONFIG.intent], isObj(safeRoot.intent_mapping) ? Object.keys(safeRoot.intent_mapping) : null);
  add('intent_mapping endpoint is /latest', mapping.endpoint === '/latest', '/latest', mapping.endpoint);
  add(
    'intent_mapping input maps from=const USD and to=const EUR',
    isObj(mapping.input)
      && sameSet(Object.keys(mapping.input), ['from', 'to'])
      && mapping.input.from?.from === 'const' && mapping.input.from?.value === 'USD'
      && mapping.input.to?.from === 'const' && mapping.input.to?.value === 'EUR',
    { from: { from: 'const', value: 'USD' }, to: { from: 'const', value: 'EUR' } },
    mapping.input,
  );
  add(
    'intent_mapping output maps rate from rates.EUR with unit EUR per USD',
    isObj(mapping.output)
      && sameJson(Object.keys(mapping.output), ['rate'])
      && mapping.output.rate?.path === 'rates.EUR'
      && mapping.output.rate?.unit === 'EUR per USD'
      && nonEmptyStr(mapping.output.rate?.how),
    { rate: { path: 'rates.EUR', unit: 'EUR per USD', how: 'non-empty string' } },
    mapping.output,
  );
  add(
    'semantics is exactly { supported_intents: [FX_NOW_EUR] }',
    sameJson(safeRoot.semantics, { supported_intents: [CONFIG.intent] }),
    { supported_intents: [CONFIG.intent] },
    safeRoot.semantics,
  );

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return { passed, failed, all_passed: failed === 0, checks };
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return null;
  const rank = Math.ceil((p / 100) * sortedValues.length);
  return sortedValues[Math.min(Math.max(rank - 1, 0), sortedValues.length - 1)];
}

function summarizeLatencies(values) {
  const sorted = [...values].filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return { count: 0, min_ms: null, max_ms: null, mean_ms: null, median_ms: null, p95_ms: null };
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    min_ms: round(sorted[0], 2),
    max_ms: round(sorted[sorted.length - 1], 2),
    mean_ms: round(sum / sorted.length, 2),
    median_ms: round(percentile(sorted, 50), 2),
    p95_ms: round(percentile(sorted, 95), 2),
  };
}

async function fetchText(url, { method = 'GET', headers = {}, body, timeoutMs = 15000 } = {}) {
  const startedAt = performance.now();
  const res = await fetch(url, {
    method,
    headers: { 'User-Agent': USER_AGENT, ...headers },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  return {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
    text,
    latencyMs: round(performance.now() - startedAt, 3),
  };
}

async function fetchWithRetry(url, options = {}, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetchText(url, options);
      if (res.status >= 500 || res.status === 429) {
        lastError = new Error(`HTTP ${res.status} from ${url}`);
      } else {
        return { ...res, attempts: attempt };
      }
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) await sleep(400 * attempt);
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// Live check: slug is registered to miner 7657 on the devnode
// ---------------------------------------------------------------------------

async function checkSlugRegistration(expectedYamlSha256) {
  const url = `${CONFIG.devnode}/engine/validator/v1/miners/${CONFIG.slug}`;
  const res = await fetchWithRetry(
    url,
    { headers: { Accept: 'application/json' }, timeoutMs: 20000 },
    3,
  );
  const rawBody = res.text.trim();
  let body = null;
  try {
    body = JSON.parse(rawBody);
  } catch {
    // Keep raw text for the evidence record.
  }
  const miner = body?.miner ?? null;
  const rawRegistrationId = miner?.RegistrationID;
  const observedRegistrationId = Number.isInteger(rawRegistrationId)
    ? rawRegistrationId
    : typeof rawRegistrationId === 'string' && /^[0-9]+$/.test(rawRegistrationId)
      ? Number(rawRegistrationId)
      : null;
  const rawMinerAddress = miner?.MinerAddress;
  const observedMinerAddress = typeof rawMinerAddress === 'string' ? rawMinerAddress : null;
  const rawObservedYamlHash = miner?.YamlHash ?? null;
  const observedLiveYamlHash = normalizeSha256(rawObservedYamlHash);
  const observed = miner
    ? {
        registration_id: observedRegistrationId,
        slug: miner.Slug ?? null,
        miner_address: observedMinerAddress,
        activation_status: miner.ActivationStatus ?? null,
        yaml_hash: rawObservedYamlHash,
      }
    : null;
  const expectedLiveYamlHash = normalizeSha256(expectedYamlSha256);
  const registered = res.status === 200
    && observed !== null
    && observed.registration_id === CONFIG.registrationId
    && observed.slug === CONFIG.slug
    && observed.miner_address !== null
    && observed.miner_address.toLowerCase() === CONFIG.minerAddress.toLowerCase()
    && observed.activation_status === 'active'
    && expectedLiveYamlHash !== null
    && observedLiveYamlHash !== null
    && observedLiveYamlHash === expectedLiveYamlHash;
  return {
    url,
    method: 'GET',
    http_status: res.status,
    body: body ?? rawBody,
    expected: {
      http_status: 200,
      registration_id: CONFIG.registrationId,
      slug: CONFIG.slug,
      miner_address: CONFIG.minerAddress,
      activation_status: 'active',
      yaml_hash: expectedLiveYamlHash === null ? null : `0x${expectedLiveYamlHash}`,
    },
    observed,
    registered,
    latency_ms: res.latencyMs,
    attempts: res.attempts,
    checked_at: new Date().toISOString(),
  };
}

async function checkSlugRegistrationSafe(expectedYamlSha256) {
  try {
    return await checkSlugRegistration(expectedYamlSha256);
  } catch (error) {
    return {
      url: `${CONFIG.devnode}/engine/validator/v1/miners/${CONFIG.slug}`,
      registered: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// Live check: isCanonicalIntent(string) on the Sepolia Diamond
// ---------------------------------------------------------------------------

async function jsonRpc(rpcUrl, method, params, attempts = 4) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetchText(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        timeoutMs: 20000,
      });
      if (res.status >= 500 || res.status === 429) {
        lastError = new Error(`RPC HTTP ${res.status}`);
      } else {
        let payload;
        try {
          payload = JSON.parse(res.text);
        } catch {
          throw new Error(`RPC returned non-JSON (HTTP ${res.status}): ${res.text.slice(0, 160)}`);
        }
        if (payload.error) throw new Error(`RPC error ${payload.error.code}: ${payload.error.message}`);
        if (typeof payload.result !== 'string') throw new Error(`RPC returned no result for ${method}`);
        return { result: payload.result, latencyMs: res.latencyMs, attempts: attempt };
      }
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) await sleep(500 * 2 ** (attempt - 1));
  }
  throw lastError;
}

async function checkCanonicalIntent(intent = CONFIG.intent) {
  const selector = keccak256(toBytes('isCanonicalIntent(string)')).slice(0, 10);
  const encodedArgs = encodeAbiParameters([{ type: 'string' }], [intent]);
  const calldata = `${selector}${encodedArgs.slice(2)}`;

  const [call, block] = await Promise.all([
    jsonRpc(CONFIG.rpc, 'eth_call', [{ to: CONFIG.diamond, data: calldata }, 'latest']),
    jsonRpc(CONFIG.rpc, 'eth_blockNumber', []),
  ]);

  let decoded;
  let isCanonical = null;
  let decodeError = null;
  try {
    [decoded] = decodeAbiParameters([{ type: 'bool' }], call.result);
    isCanonical = decoded === true;
  } catch (error) {
    decodeError = error instanceof Error ? error.message : String(error);
  }

  return {
    intent,
    contract: CONFIG.diamond,
    rpc: CONFIG.rpc,
    function: 'isCanonicalIntent(string)',
    selector,
    calldata,
    block_number: Number(BigInt(block.result)),
    raw_result: call.result,
    is_canonical: isCanonical,
    expected: true,
    ok: isCanonical === true,
    rpc_latency_ms: call.latencyMs,
    checked_at: new Date().toISOString(),
    ...(decodeError ? { decode_error: decodeError } : {}),
  };
}

async function checkCanonicalIntentSafe() {
  try {
    return await checkCanonicalIntent(CONFIG.intent);
  } catch (error) {
    return {
      intent: CONFIG.intent,
      contract: CONFIG.diamond,
      rpc: CONFIG.rpc,
      function: 'isCanonicalIntent(string)',
      is_canonical: null,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// Live check: canonical intent contract matches the intent_mapping
// ---------------------------------------------------------------------------

async function checkIntentContract(intent = CONFIG.intent) {
  const url = `${CONFIG.devnode}/engine/v1/intents/${intent}`;
  const res = await fetchWithRetry(url, { headers: { Accept: 'application/json' }, timeoutMs: 20000 }, 3);
  if (res.status !== 200) throw new Error(`HTTP ${res.status} from ${url}`);
  const body = JSON.parse(res.text);

  const requestParams = Array.isArray(body.request?.params) ? body.request.params : [];
  const responseFields = Array.isArray(body.response?.fields) ? body.response.fields : [];
  const currencyParam = requestParams.find((param) => param.name === 'currency');
  const rateField = responseFields.find((field) => field.name === 'rate');

  const checks = {
    currency_is_required_input: Boolean(currencyParam) && currencyParam.required === true && currencyParam.type === 'string',
    rate_is_scored_number_output: Boolean(rateField) && rateField.type === 'number' && rateField.scored === true,
  };

  return {
    url,
    intent_id: body.intent_id ?? intent,
    family: body.family ?? null,
    class: body.class ?? null,
    request_params: requestParams,
    response_fields: responseFields.map((field) => ({
      name: field.name,
      type: field.type,
      unit: field.unit ?? null,
      scored: Boolean(field.scored),
    })),
    checks,
    ok: Object.values(checks).every(Boolean),
    latency_ms: res.latencyMs,
    checked_at: new Date().toISOString(),
  };
}

async function checkIntentContractSafe() {
  try {
    return await checkIntentContract(CONFIG.intent);
  } catch (error) {
    return {
      url: `${CONFIG.devnode}/engine/v1/intents/${CONFIG.intent}`,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// Upstream live benchmark: 2 positive Frankfurter calls + 1 negative control
// ---------------------------------------------------------------------------

class StartIntervalLimiter {
  constructor(minIntervalMs) {
    this.minIntervalMs = minIntervalMs;
    this.lastStart = Number.NEGATIVE_INFINITY;
  }

  async wait() {
    const waitMs = this.lastStart + this.minIntervalMs - performance.now();
    if (waitMs > 0) await sleep(Math.ceil(waitMs));
    this.lastStart = performance.now();
  }
}

function buildUrl(query) {
  const url = new URL(CONFIG.endpointExternalPath, CONFIG.baseUrl);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return url.toString();
}

async function runUpstreamCase(testCase) {
  const url = buildUrl(testCase.query);
  const startedAt = new Date().toISOString();
  const started = performance.now();
  let res;
  let raw;

  try {
    res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain;q=0.9, */*;q=0.1',
        'Cache-Control': 'no-cache',
        'User-Agent': USER_AGENT,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(CONFIG.requestTimeoutMs),
    });
    raw = await res.text();
  } catch (error) {
    return {
      case: testCase.case,
      kind: testCase.kind,
      query: testCase.query,
      url,
      started_at: startedAt,
      expected_http_status: testCase.expectedStatuses,
      http_status: null,
      status_text: null,
      latency_ms: round(performance.now() - started, 3),
      ok: false,
      base: null,
      date: null,
      rate_eur: null,
      raw_body: null,
      raw_body_truncated: false,
      response_bytes: 0,
      content_type: null,
      upstream_date: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const latencyMs = round(performance.now() - started, 3);
  const trimmed = raw.trim();
  const rawBodyStored = raw.length > 2000 ? raw.slice(0, 2000) : raw;
  const base = {
    case: testCase.case,
    kind: testCase.kind,
    query: testCase.query,
    url,
    started_at: startedAt,
    expected_http_status: testCase.expectedStatuses,
    http_status: res.status,
    status_text: res.statusText,
    latency_ms: latencyMs,
    raw_body: rawBodyStored,
    raw_body_truncated: raw.length > 2000,
    response_bytes: Buffer.byteLength(raw, 'utf8'),
    content_type: res.headers.get('content-type'),
    upstream_date: res.headers.get('date'),
  };

  if (testCase.kind === 'negative') {
    let parsedError = null;
    try { parsedError = JSON.parse(trimmed); } catch { /* plain-text or JSON */ }
    const ok = testCase.expectedStatuses.includes(res.status);
    return {
      ...base,
      ok,
      base: parsedError?.base ?? null,
      date: parsedError?.date ?? null,
      rate_eur: null,
      error_body: parsedError ?? trimmed,
      error: ok ? null : `expected HTTP ${testCase.expectedStatuses.join(' or ')}, got ${res.status}`,
    };
  }

  let parsed = null;
  let parseError = null;
  try { parsed = JSON.parse(trimmed); } catch (error) { parseError = error instanceof Error ? error.message : String(error); }

  const rateEur = parsed?.rates?.EUR;
  const validRate = typeof rateEur === 'number' && Number.isFinite(rateEur) && rateEur > 0 && rateEur < 100;
  const validBase = parsed?.base === 'USD';
  const validDate = typeof parsed?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date);
  const validAmount = parsed?.amount === 1 || parsed?.amount === 1.0;
  const ok = res.status === 200 && parsed !== null && validBase && validRate && validDate && validAmount;

  let error = null;
  if (!ok) {
    if (res.status !== 200) error = `expected HTTP 200, got ${res.status}`;
    else if (parsed === null) error = `expected JSON object, parse error: ${parseError ?? 'unknown'}`;
    else if (!validBase) error = `expected base "USD", got ${JSON.stringify(parsed.base)}`;
    else if (!validAmount) error = `expected amount 1.0, got ${JSON.stringify(parsed.amount)}`;
    else if (!validDate) error = `expected date YYYY-MM-DD, got ${JSON.stringify(parsed.date)}`;
    else error = `expected finite positive rates.EUR < 100, got ${JSON.stringify(rateEur)}`;
  }

  return {
    ...base,
    ok,
    base: parsed?.base ?? null,
    date: parsed?.date ?? null,
    rate_eur: validRate ? rateEur : (typeof rateEur === 'number' ? rateEur : null),
    error,
  };
}

function summarizeBenchmark(results) {
  const positives = results.filter((r) => r.kind === 'positive');
  const negatives = results.filter((r) => r.kind === 'negative');
  return {
    total: results.length,
    positive: positives.length,
    negative: negatives.length,
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    all_passed: results.length === EXPECTED_CASE_COUNT && results.every((r) => r.ok),
    latency_ms: {
      all_cases: summarizeLatencies(results.map((r) => r.latency_ms)),
      positive_cases: summarizeLatencies(positives.map((r) => r.latency_ms)),
      negative_cases: summarizeLatencies(negatives.map((r) => r.latency_ms)),
    },
  };
}

async function runBenchmark() {
  const cases = [
    { case: 1, kind: 'positive', label: 'USD->EUR (1)', query: CONFIG.query, expectedStatuses: [200] },
    { case: 2, kind: 'positive', label: 'USD->EUR (2)', query: CONFIG.query, expectedStatuses: [200] },
    { case: 3, kind: 'negative', label: 'USD->ZZZ (invalid)', query: CONFIG.negativeQuery, expectedStatuses: [404] },
  ];

  const limiter = new StartIntervalLimiter(CONFIG.minRequestIntervalMs);
  const results = [];

  console.log(`\nUpstream live benchmark (${cases.length} cases, >= ${CONFIG.minRequestIntervalMs} ms between request starts):`);
  for (const testCase of cases) {
    await limiter.wait();
    const result = await runUpstreamCase(testCase);
    results.push(result);

    const tag = result.ok ? 'PASS' : 'FAIL';
    const status = result.http_status === null ? 'ERR ' : String(result.http_status).padEnd(3);
    const value = result.kind === 'negative'
      ? `body=${JSON.stringify(result.error_body ?? result.raw_body)}`
      : `rate_eur=${result.rate_eur ?? 'null'} base=${result.base ?? 'null'} date=${result.date ?? 'null'}`;
    const note = result.error ? `  <- ${result.error}` : '';
    console.log(
      `  [${String(result.case).padStart(2)}/${cases.length}] ${tag} ${testCase.label.padEnd(20)} HTTP ${status} ${String(result.latency_ms).padStart(9)} ms  ${value}${note}`,
    );
  }

  return results;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function printCheck(ok, label, detail = '') {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  console.log(`MKM ECB Foreign Exchange Oracle — Mission 03 Institutional Markets verification harness (Node ${process.version})`);
  console.log(`Workspace: ${ROOT}`);

  await mkdir(EVIDENCE_DIR, { recursive: true });

  // 1. Raw bytes + hash + YAML parse + schema + profile
  const rawBytes = await readFile(MINER_YAML_PATH);
  const rawText = rawBytes.toString('utf8');
  const sha256 = `0x${createHash('sha256').update(rawBytes).digest('hex')}`;
  const normalizedLocalSha256 = normalizeSha256(sha256);
  const normalizedExpectedSha256 = normalizeSha256(CONFIG.expectedYamlSha256);
  const hashMatchesExpected = normalizedLocalSha256 !== null
    && normalizedExpectedSha256 !== null
    && normalizedLocalSha256 === normalizedExpectedSha256;

  const doc = parseDocument(rawText, { uniqueKeys: true, prettyErrors: true });
  const yamlErrors = doc.errors.map((error) => error.message);
  let root = null;
  if (yamlErrors.length === 0) {
    try {
      root = doc.toJS();
    } catch (error) {
      yamlErrors.push(`toJS failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const schema = root === null
    ? { errors: ['$: miner.yaml did not parse to a mapping'], forbidden: [], warnings: [] }
    : validateMinerV2(root);
  const schemaValid = yamlErrors.length === 0 && schema.errors.length === 0;

  const profile = root === null
    ? { passed: 0, failed: 0, all_passed: false, checks: [] }
    : runProfileChecks(root);
  const profileOk = profile.all_passed && profile.checks.length > 0;

  // 2. Live network checks (slug, canonical intent, intent contract)
  const [slugCheck, canonical, intentContract] = await Promise.all([
    checkSlugRegistrationSafe(sha256),
    checkCanonicalIntentSafe(),
    checkIntentContractSafe(),
  ]);

  // 3. Upstream benchmark
  const upstreamCases = await runBenchmark();
  const benchmarkSummary = summarizeBenchmark(upstreamCases);

  // 4. Evidence: upstream live test
  const upstreamEvidence = {
    schema: 'mission-03-institutional-markets/upstream-live-test/v3',
    mission: 'Mission 03 — Institutional Markets — Track 01 (Miners / Providers)',
    context: 'Private-asset NAV / institutional reference FX conversion primitive',
    reference_rate_disclosure: 'ECB daily reference mid-market rate via Frankfurter; published on ECB business days and not an executable bid/ask quote.',
    intent: CONFIG.intent,
    miner_id: CONFIG.registrationId,
    miner_slug: CONFIG.slug,
    miner_yaml_sha256: sha256,
    generated_at: new Date().toISOString(),
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    upstream: {
      base_url: CONFIG.baseUrl,
      endpoint_template: `${CONFIG.baseUrl}/latest?from=USD&to=EUR`,
      auth: 'none',
      extraction: {
        rate: 'rates.EUR',
        unit: 'EUR per USD',
      },
      positive_query: CONFIG.query,
      negative_query: CONFIG.negativeQuery,
      negative_expected_status: [404],
      request_timeout_ms: CONFIG.requestTimeoutMs,
      rate_limit_guardrail: {
        max_requests_per_sec: CONFIG.maxRequestsPerSec,
        min_interval_between_request_starts_ms: CONFIG.minRequestIntervalMs,
        execution: `sequential; each request starts at least ${CONFIG.minRequestIntervalMs} ms after the previous start (${CONFIG.maxRequestsPerSec} req/s plus a 10% safety margin)`,
      },
      client_cache: 'disabled per request (Cache-Control: no-cache, fetch cache: no-store)',
    },
    summary: benchmarkSummary,
    cases: upstreamCases,
  };
  await writeFile(UPSTREAM_EVIDENCE_PATH, `${JSON.stringify(upstreamEvidence, null, 2)}\n`, 'utf8');

  // 5. Evidence: consolidated verification report
  const allPassed = schemaValid && profileOk && hashMatchesExpected && slugCheck.registered === true && canonical.ok === true && intentContract.ok === true && benchmarkSummary.all_passed;

  const report = {
    schema: 'mission-03-institutional-markets/verification-report/v3',
    mission: 'Mission 03 — Institutional Markets — Track 01 (Miners / Providers)',
    context: 'Private-asset NAV / institutional reference FX conversion primitive',
    reference_rate_disclosure: 'ECB daily reference mid-market rate via Frankfurter; published on ECB business days and not an executable bid/ask quote.',
    intent: CONFIG.intent,
    miner_id: CONFIG.registrationId,
    miner_slug: CONFIG.slug,
    generated_at: new Date().toISOString(),
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    miner_yaml: {
      path: 'miner.yaml',
      bytes: rawBytes.length,
      newline_style: rawText.includes('\r\n') ? 'CRLF' : 'LF',
      sha256,
      expected_sha256: CONFIG.expectedYamlSha256,
      sha256_matches_expected: hashMatchesExpected,
      sha256_algorithm: 'SHA-256',
      sha256_prefixed_with_0x: sha256.startsWith('0x'),
    },
    schema_validation: {
      profile: 'Telegraph Miner YAML V2 closed-set schema, per https://anjoman.ai/docs/miners/yaml-config (updated 2026-12-08), plus the local project verifier rule requiring top-level input_schema and output_schema for protocol: generic (not presented as an independently confirmed mandatory official Anjoman requirement)',
      yaml_parse_ok: yamlErrors.length === 0,
      yaml_errors: yamlErrors,
      valid: schemaValid,
      forbidden_field_count: schema.forbidden.length,
      forbidden_fields: schema.forbidden,
      errors: schema.errors,
      warnings: schema.warnings,
      local_generic_schema_rule: {
        rule: 'local verifier rule: protocol: generic requires top-level input_schema and output_schema (not claimed as an official Anjoman requirement)',
        enforced: true,
        protocol: root?.protocol ?? null,
        applies: root?.protocol === 'generic',
        input_schema_present: root?.input_schema !== undefined,
        output_schema_present: root?.output_schema !== undefined,
        satisfied: root?.protocol !== 'generic' || (root?.input_schema !== undefined && root?.output_schema !== undefined),
      },
    },
    profile_checks: profile,
    slug_registration: slugCheck,
    onchain_canonical_intent: canonical,
    intent_contract: intentContract,
    upstream_live_test: {
      evidence_file: 'evidence/upstream_live_test.json',
      summary: benchmarkSummary,
    },
    overall_passed: allPassed,
  };
  await writeFile(REPORT_EVIDENCE_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  // 6. Console summary
  console.log('\n=== Verification summary ===');
  printCheck(yamlErrors.length === 0, 'miner.yaml parses as YAML', yamlErrors.length ? yamlErrors.join('; ') : 'no YAML errors');
  const genericSchemasDetail = root?.protocol === 'generic'
    ? `local verifier rule: protocol: generic -> input_schema ${root?.input_schema !== undefined ? 'present' : 'MISSING'}, output_schema ${root?.output_schema !== undefined ? 'present' : 'MISSING'}`
    : `protocol: ${root?.protocol ?? 'unset'} (local generic schema rule n/a)`;
  printCheck(
    schemaValid,
    'miner.yaml conforms to Telegraph Miner YAML V2 closed sets',
    `${schema.errors.length} error(s), ${schema.forbidden.length} forbidden field(s); ${genericSchemasDetail}`,
  );
  if (schema.forbidden.length > 0) console.log(`       forbidden fields: ${schema.forbidden.join(', ')}`);
  if (schema.errors.length > 0) for (const error of schema.errors) console.log(`       schema error: ${error}`);
  printCheck(profileOk, 'Mission 03 Institutional Markets profile assertions', `${profile.passed}/${profile.checks.length} passed`);
  for (const check of profile.checks.filter((c) => !c.ok)) {
    console.log(`       profile failure: ${check.name} | expected=${JSON.stringify(check.expected)} actual=${JSON.stringify(check.actual)}`);
  }
  const observedLiveYamlHash = normalizeSha256(slugCheck.observed?.yaml_hash);
  const observedLiveYamlHashDisplay = observedLiveYamlHash === null ? 'invalid' : `0x${observedLiveYamlHash}`;
  printCheck(
    slugCheck.registered === true,
    `slug "${CONFIG.slug}" is active and registered to miner ${CONFIG.registrationId} with matching YAML hash`,
    slugCheck.registered
      ? `HTTP ${slugCheck.http_status}, miner ${slugCheck.observed?.registration_id} (${slugCheck.observed?.miner_address}), status ${slugCheck.observed?.activation_status}, live yaml hash ${observedLiveYamlHashDisplay}`
      : slugCheck.error ?? `HTTP ${slugCheck.http_status}, live yaml hash ${observedLiveYamlHashDisplay} ${JSON.stringify(slugCheck.observed ?? slugCheck.body)}`,
  );
  printCheck(
    canonical.ok === true,
    `isCanonicalIntent("${CONFIG.intent}") on Sepolia Diamond`,
    canonical.ok
      ? `true at block ${canonical.block_number} (${CONFIG.diamond}, ${CONFIG.rpc})`
      : canonical.error ?? `raw result ${canonical.raw_result ?? 'n/a'}`,
  );
  printCheck(
    intentContract.ok === true,
    `intent contract exposes currency input and scored rate output`,
    intentContract.ok
      ? `input currency (required string), output rate (scored number, EUR per USD)`
      : intentContract.error ?? JSON.stringify(intentContract.checks),
  );
  printCheck(
    benchmarkSummary.all_passed,
    'upstream live benchmark (2 USD->EUR + 1 negative control)',
    `${benchmarkSummary.passed}/${benchmarkSummary.total} cases passed; latency mean ${benchmarkSummary.latency_ms.all_cases.mean_ms} ms, median ${benchmarkSummary.latency_ms.all_cases.median_ms} ms, p95 ${benchmarkSummary.latency_ms.all_cases.p95_ms} ms, max ${benchmarkSummary.latency_ms.all_cases.max_ms} ms`,
  );
  printCheck(
    hashMatchesExpected,
    'miner.yaml raw-byte SHA-256 matches expected',
    `${sha256} (${rawBytes.length} bytes)`,
  );

  console.log(`\nminer.yaml SHA-256: ${sha256}`);
  console.log(`Evidence written: evidence/upstream_live_test.json`);
  console.log(`Evidence written: evidence/verification_report.json`);
  console.log(`RESULT: ${allPassed ? 'PASS' : 'FAIL'}`);

  process.exitCode = allPassed ? 0 : 1;
}

main().catch((error) => {
  console.error(`\nVerification harness crashed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});
