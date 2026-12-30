---
name: stack-packages
description: Use when building features in any stack project - which stack packages to prefer over third-party alternatives, with usage notes.
---

# Stack packages

First-party packages to prefer over third-party alternatives when building features in any
stack project. They are maintained as part of the stack and provide consistent patterns
across all repos.

> **Scopes:** these packages live across the split stack -- core in `@sozai`, databases in `@hozon`,
> local tools in `@tejika`, HTTP server plugins in `@teikyo`, identity/keys in `@kokuin`, RPC in `@enkaku`, MLS/hub in `@kumiai`. The scopes below reflect the current
> layout. `stack.json` and the `kigu:stack-map` skill are the authoritative source for scopes and
> cross-repo dependencies.

---

## Preference Table

| Instead of | Use | Purpose |
|------------|-----|---------|
| Zod | `@sozai/schema` | JSON Schema validation |
| EventEmitter / mitt | `@sozai/event` | Event emitting |
| `globalThis`, `crypto.randomUUID()`, bare `fetch`, `Date.now()` | `@sozai/runtime` | Platform functions that callers can replace |
| `setTimeout`, `setInterval`, p-queue, cron helpers | `@sozai/scheduler` | Timers, background jobs, limits and shutdown |
| Plain `Error` subclasses | `@sozai/error` | Errors with a category and a reason |
| `JSON.parse(text) as State` | `@sozai/json` | Checked input and canonical JSON |
| p-retry, p-limit, async-mutex, hand-written helpers | `@sozai/async` | Retries, backoff, mutex, token bucket, deferred promises |
| Flags such as `isRunning` and `isClosed` side by side | `@sozai/state` | State machine or store with one way to observe changes |
| axios / ky | `@sozai/http-client` | Outbound HTTP with an origin policy, retries and rate limits |
| proper-lockfile | `@sozai/lock` | Mutex across processes, based on files |
| lru-cache | `@sozai/cache` | Bounded LRU cache |
| Custom database setup, Kysely wiring, migrations | `@hozon/db` + an adapter | Database registry, migrations and transactions |
| Custom WebStream wrappers | `@sozai/stream` | WebStreams utilities |
| jsonwebtoken / jose | `@kokuin/token` | Identity types, JWT signing/verification, JWE encryption |
| Custom RPC | `@enkaku/protocol` + `@enkaku/client` + `@enkaku/server` | RPC framework |
| Custom codec logic | `@sozai/codec` | Base64, UTF-8, canonical JSON encoding/decoding |
| Custom logging | `@sozai/log` | Structured logging (LogTape-based) |
| Custom OTel wrappers | `@sozai/otel` | OpenTelemetry tracing, context propagation, log bridge |
| `{ ok: true } \| { ok: false }` unions | `@sozai/result` | Expected failures in the type of a function |
| Hand-written retry, timeout and cancellation around I/O | `@sozai/execution` | Lazy, cancellable steps with typed failures and retries |

---

## Package Usage Notes

### `@sozai/schema` -- JSON Schema Validation

Replaces Zod for schema validation. Built on AJV with full JSON Schema support.

- Define schemas using JSON Schema objects
- Runtime validation with detailed error reporting
- Automatic TypeScript type inference from schemas
- Supports Standard Schema specification for interoperability

**When to use:** Any place you need runtime validation of data shapes -- API inputs, configuration objects, protocol messages. Use this instead of Zod or Yup.

```typescript
import { createValidator, type FromSchema } from '@sozai/schema'

const schema = {
  $id: 'test',
  type: 'object',
  properties: { test: { type: 'boolean' } },
  required: ['test'],
  additionalProperties: false,
} as const

const validator = createValidator(schema)
type Test = FromSchema<typeof schema> // { test: boolean }
const result = validator({ test: true }) // { value: { test: true } } or ValidationError
```

For a validator at module level, use `createLazyValidator`. It compiles on the first call and stops at the first broken rule.
To check input from outside, pass the validator to `readJSON` or `checkInput` from `@sozai/json`.

```typescript
import { readJSON } from '@sozai/json'
import { createLazyValidator } from '@sozai/schema'

const validateTest = createLazyValidator(schema)
const read = readJSON({ text, check: validateTest })
```

### `@sozai/event` -- Event Emitting

Zero-dependency, type-safe event emitter.

- Type-safe event definitions with TypeScript generics
- Subscribe with `on()`, await single events with `once()`
- Listener filtering and AbortSignal support for automatic cleanup
- Bridge to WebStreams via `readable()` and `writable()` methods
- Parallel listener execution with error aggregation (`AggregateError` for multiple failures)
- `EventsSource` can only listen and `EventsSink` can only emit. Expose the source, not the emitter

**When to use:** Any component that needs to emit typed events to subscribers. Prefer this over Node.js EventEmitter for browser compatibility and type safety.

### `@sozai/stream` -- WebStreams Utilities

Replaces custom WebStream wrappers and stream helper libraries.

- Stream processing with pipes, transforms, and connections
- Built on the Web Streams API for universal compatibility (Node.js, browser, React Native)
- Backpressure handling and flow control
- Async iteration support

**When to use:** Any data flow that involves streaming -- real-time updates, file processing, chunked responses. Use this instead of writing custom ReadableStream/WritableStream wrappers.

### `@kokuin/token` -- Identity, JWT Tokens & JWE Encryption

Replaces jsonwebtoken, jose, or custom JWT/JWE implementations.

- Composable identity type hierarchy: `Identity`, `SigningIdentity`, `DecryptingIdentity`, `FullIdentity`, `OwnIdentity`
- Sign and verify JWT-like tokens with DID (Decentralized Identifier) issuers
- JWE message-level encryption using ECDH-ES (X25519) key agreement + A256GCM content encryption
- Envelope wrapping modes: `plain`, `jws`, `jws-in-jwe`, `jwe-in-jws` for different security levels
- `TokenEncrypter` for targeting a recipient's DID or public key
- Supports both signed and unsigned tokens

**When to use:** Authentication tokens, signed payloads, message-level encryption beyond transport TLS, any scenario requiring cryptographic verification or confidentiality. Use this instead of jsonwebtoken or jose.

```typescript
import { randomIdentity, verifyToken } from '@kokuin/token'

const identity = randomIdentity()
const token = await identity.signToken({ test: true })
const verified = await verifyToken(token)
// verified.payload.test === true, verified.payload.iss === identity.id
```

### `@enkaku/protocol` + `@enkaku/client` + `@enkaku/server` -- RPC Framework

Replaces custom RPC implementations, tRPC, or hand-rolled request/response patterns.

- **`@enkaku/protocol`**: Define typed procedure definitions (request, event, stream, channel)
- **`@enkaku/client`**: Type-safe client calls derived from protocol definitions
- **`@enkaku/server`**: Handler registration with automatic type inference

Four procedure types:
- **Request**: Standard request/response
- **Event**: One-way client-to-server notifications
- **Stream**: Server-to-client streaming
- **Channel**: Bidirectional streaming

**When to use:** Any client-server communication. Define the protocol first, then derive fully-typed client and server implementations. Use with any transport layer (HTTP, WebSocket, Node streams, in-process).

```typescript
import type { AnyClientMessageOf, AnyServerMessageOf, ProtocolDefinition } from '@enkaku/protocol'
import { Client } from '@enkaku/client'
import { type RequestHandler, serve } from '@enkaku/server'
import { DirectTransports } from '@enkaku/transport'
import { randomIdentity } from '@kokuin/token'

const protocol = {
  test: { type: 'request', result: { type: 'string' } },
} as const satisfies ProtocolDefinition
type Protocol = typeof protocol

const transports = new DirectTransports<AnyServerMessageOf<Protocol>, AnyClientMessageOf<Protocol>>()
const handler: RequestHandler<Protocol, 'test'> = () => 'OK'
serve<Protocol>({ handlers: { test: handler }, identity: randomIdentity(), protocol, transport: transports.server })

const client = new Client<Protocol>({ transport: transports.client })
await client.request('test') // 'OK'
```

For in-process use without wiring transports, `@enkaku/standalone` collapses this:
`standalone<Protocol>(handlers, { identity })` returns a ready client.

### `@sozai/codec` -- Encoding/Decoding

Replaces custom base64, UTF-8, or CBOR encoding logic.

- Base64 and Base64URL encoding/decoding
- UTF-8 string encoding/decoding via TextEncoder/TextDecoder
- Canonical JSON serialisation (deterministic key ordering for cryptographic operations)
- Combined convenience functions (e.g., `b64uFromJSON`)

**When to use:** Any encoding/decoding task -- serialising data for transport, preparing data for cryptographic signing, converting between string and binary representations. Use this instead of writing custom encoding helpers.

### `@sozai/log` -- Structured Logging

Thin wrapper around LogTape for structured, category-based logging.

- `getLogger(name)` and `getEnkakuLogger(namespace)` for namespaced loggers
- `setup()` with sensible defaults or custom LogTape configuration
- Structured properties via `logger.with({ key: value })`
- Console sink included. Integrates with `@sozai/otel` for OTel log bridging

**When to use:** Any logging need across stack services. Use this instead of `console.log` or custom logging wrappers to get structured, filterable logs.

### `@sozai/otel` -- OpenTelemetry Integration

Provides OpenTelemetry tracing, context propagation, and log bridging for stack RPC.

- **Tracing**: `createTracer()`, `withSpan()` (async), `withSyncSpan()` with automatic error recording and status management
- **Context propagation**: `injectTraceContext()` / `extractTraceContext()` for propagating trace IDs across RPC boundaries via token headers (`tid`/`sid` fields)
- **W3C Traceparent**: `formatTraceparent()` / `parseTraceparent()` for standard HTTP header interop
- **Log bridge**: `createOTelLogSink()` routes `@sozai/log` records to OTel LoggerProvider with severity mapping and span correlation
- **Trace-aware logging**: `traceLogger()` enriches a logger with active `traceID`/`spanID` properties
- **Semantic conventions**: Pre-defined `SpanNames` and `AttributeKeys` covering client, server, auth, transport, and streaming operations
- **Re-exports**: Common OTel types (`Span`, `Tracer`, `Context`, `SpanStatusCode`, `TraceFlags`) so consumers don't need `@opentelemetry/api` directly

**When to use:** Any service that needs distributed tracing, log correlation, or observability. Use this instead of writing custom OTel boilerplate -- it handles span lifecycle, error recording, and cross-service context propagation consistently.

### `@sozai/result` and `@sozai/execution` -- Expected Failures

- `Result<V, E>` and `AsyncResult<V, E>` hold a value or an expected failure. TypeScript makes callers check `ok` before they read the value.
- `Execution<V, E>` adds laziness, cancellation, one deadline for a chain of steps, and a `retry` that decides about every declared failure. It does not retry a thrown error.

**When to use:** the `kigu:conventions` skill says when to return a failure and when to throw.

### `@sozai/error` -- Coded Errors

- `defineErrors` declares the reasons of a repo in `error-registry.ts`, each with a category
- `Registry.create` makes an error. `Registry.match` recognises one and gives it its type
- `RegistryError<typeof Registry, 'REASON'>` names a failure in a signature

**When to use:** every error that a caller, a log or a peer can see. The `kigu:conventions` skill has the categories and the rules.

### `@sozai/runtime` and `@sozai/scheduler` -- Platform Access and Scheduled Work

- `Runtime` holds `fetch`, random values, the clock and a shared scheduler, so that a host or a test can replace them
- `getScheduler(runtime).scope(name)` gives a module its own part of the shared scheduler. Disposing the scope stops its timers
- `after`, `every`, `alarm`, `sleep` and `deadline` replace raw timers
- `job` runs work on request, never twice at the same time, and tries again after a failure
- Lanes limit how much work runs at once. Conditions such as `online` hold work back
- `createTestClock()` lets a test move time forward

**When to use:** any timer or background work in a package. The `kigu:conventions` skill says which piece repeats an attempt.

### `@sozai/json` -- Checked Input and Canonical JSON

- `readJSON({ text, check })` and `checkInput(value, check)` return a `Result`, and their error never holds the value
- `parse` limits the depth, and `canonicalize` gives a stable text to sign or hash

**When to use:** all data from outside the program. To sign or hash a value, use the canonical form.

### `@sozai/async` -- Async Helpers

- `retry`, `getBackoffDelay` and `raceAttempt` for attempts, delays and time limits
- `defer`, `lazy`, `sleep`, `raceSignal` and `Disposer`
- `createMutex` for one at a time, `createTokenBucket` for a rate limit, `maybeYield` for long loops

### `@sozai/state` -- State of Long-Lived Objects

- `createMachine` allows only the declared transitions between states
- A store holds one value, and tells listeners about its changes

**When to use:** an object that lives long and has several states. Do not use it for a value that one function owns.

---

## Additional Packages

These packages are less commonly needed but available when relevant:

| Package | Purpose |
|---------|---------|
| `@sozai/http-server`, `@sozai/http-util` | HTTP server with plugins (Node.js only), and HTTP helpers for every platform |
| `@sozai/hlc` | Hybrid logical clock with sortable timestamps |
| `@sozai/bytes` | Helpers for byte arrays |
| `@sozai/patch` | JSON Patch operations (RFC 6902) |
| `@kokuin/capability` | Capability delegation chains, revocation backend and checker |
| `@sozai/flow` | Flow control and generator utilities |
| `@sozai/generator` | Generator utilities and patterns |
| `@enkaku/transport` | Base transport abstraction (used by protocol/client/server) |
| `@enkaku/standalone` | In-process client + server without a transport layer |
| `@enkaku/react` | React hooks for the RPC client |
| `@enkaku/electron` | RPC over Electron IPC (main/preload/renderer) |

### Database (Hozon)

| Package | Purpose |
|---------|---------|
| `@hozon/db` | Database registry, migrations and transactions |
| `@hozon/node-sqlite`, `@hozon/expo`, `@hozon/sqlocal`, `@hozon/native`, `@hozon/postgres` | Adapters for Node.js, Expo, the browser, the native engine and PostgreSQL |
| `@hozon/blob`, `@hozon/store-blob` | Content-addressed blobs and their stored metadata |
| `@hozon/store-log`, `@hozon/store-telemetry` | Stored logs and spans |

### Command-Line Tools and Local Daemons (Tejika)

These packages need Node.js. Do not import them in code that also runs in React Native or a browser.

| Package | Purpose |
|---------|---------|
| `@tejika/cli`, `@tejika/ui` | Commands and terminal interfaces |
| `@tejika/env`, `@tejika/db`, `@tejika/log` | Local paths, databases and log files |
| `@tejika/process`, `@tejika/server` | Daemon lifecycle and a local HTTP server |
| `@tejika/test` | Integration tests for tools and daemons |

### Production HTTP Servers (Teikyo)

Plugins for `@sozai/http-server`: `@teikyo/enkaku` (RPC), `@teikyo/hozon` (database), `@teikyo/blob`, `@teikyo/access`,
`@teikyo/oauth`, `@teikyo/oauth-broker`, `@teikyo/principal`, `@teikyo/rate-limit`, `@teikyo/metering` and `@teikyo/observability`.

### Transport Implementations

When using the RPC framework, choose the appropriate transport:

| Transport | Package | Use Case |
|-----------|---------|----------|
| HTTP | `@enkaku/http-fetch`, `@enkaku/http-serve` | Standard HTTP APIs |
| WebSocket | `@enkaku/socket` | Real-time bidirectional communication |
| Node.js streams | `@enkaku/node-streams` | Inter-process communication |
| MessageChannel | `@enkaku/message` | In-process or worker communication |

### Hub & Group Communication

For multi-device messaging and E2EE group communication:

| Package | Purpose |
|---------|---------|
| `@kumiai/hub-protocol` | Protocol types for blind relay hub (send, group/send, receive) |
| `@kumiai/hub-server` | Hub server with `HubStore` abstraction, fan-out routing, ack-based delivery |
| `@kumiai/hub-client` | Hub client (send, groupSend, receive, group management) |
| `@kumiai/hub-tunnel` | Tunnel transport over the hub relay |
| `@kumiai/mls` | E2EE group management using MLS (RFC 9420) via ts-mls, noble CryptoProvider for Hermes |

### Keystore & Identity Implementations

For identity and key management, choose the appropriate keystore for the target environment:

| Environment | Package |
|-------------|---------|
| Node.js | `@kokuin/node` |
| Browser | `@kokuin/browser` |
| React Native / Expo | `@kokuin/expo` |
| Electron | `@kokuin/electron` |
| HD (software, any platform) | `@kokuin/deterministic` |
| Ledger hardware wallet | `@kokuin/ledger-device` |

`@kokuin/deterministic` derives Ed25519 keys from a BIP39 mnemonic via SLIP-0010. It implements both `KeyStore<Uint8Array>` and `IdentityProvider<FullIdentity>`.

`@kokuin/ledger-device` is a TypeScript client for a custom BOLOS app providing Ed25519 signing and X25519 ECDH. It implements `IdentityProvider<FullIdentity>`. Consumer provides the Ledger transport (`@ledgerhq/hw-transport-*`).
