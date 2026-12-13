# @real-life/json-connector

Read-only connector for JSON documents over HTTP. It loads one or more documents, checks them, and serves their items behind the `DataInterface` of [`@real-life/data-interface`](../data-interface), with relations and user lookup. It does not write, has no groups and no sign-in.

The contract (format, validity, collisions, errors, `loaded`) is [docs/spec/13-json-connector.md](../../docs/spec/13-json-connector.md).

## Install

```bash
npm install --save-exact @real-life/data-interface @real-life/json-connector
```

## Use

```ts
import { JsonConnector } from "@real-life/json-connector"

const connector = new JsonConnector({
  sources: [
    { id: "strategy", url: "/data/strategy.items.json" },
    { id: "rooms", url: "/feeds/rooms.json", transform: roomsToItems, intervalMs: 60_000 },
  ],
})
await connector.init() // starts the requests, does not wait for them

connector.observe({ type: "adventure" })      // like any connector
connector.observeSourceStatus()               // per source: loading | ok | stale | failed, with the error
await connector.refresh("rooms")              // load one source again (or all without an id)
```

Without `init()` nothing loads: getters called before it wait until `init()` has run and the first picture stands, or until `dispose()`; no data observable (`observe`, `observeItem`, `observeRelatedItems`) is `loaded`, while `observeSourceStatus()` is loaded from the start; and `refresh()` rejects with an error that asks for `init()` first.

All sources form one space. Lists, related items included, follow the shared order of `@real-life/data-interface` before `limit` and `offset` apply: newest `createdAt` first, ties by id in code-point order. `createdAt` and `updatedAt` must be RFC 3339 date-times with a zone and without second 60 (`instantOf`); otherwise the document is rejected. Every item carries the id of its source in `_source`, and the filter `{ source: "rooms" }` selects it. While someone subscribes, the same query returns the same observable, whatever the order of its fields. Observables follow rule 7 of spec 02 (Observable): the same reference between changes, immutable values, changed items replaced, notifications bundled; each subscriber is told when `current` or `loaded` differs from what it saw last.

When two sources bring the same id (spec 13):

- **First load.** Nothing shows until every source has ended its first attempt. Then one pass in configuration order over the first answers: a document applies unless it brings an id an earlier source already has; otherwise it waits. The first picture depends only on the configuration and the first answers.
- **Afterwards, whoever shows an id keeps it.** A new document applies as a whole when no other source shows one of its ids; otherwise it waits and its source keeps what it shows.
- **Moving up.** Whenever what a source shows changes, waiting documents are tried again in configuration order.

## The format `rls-items/1`

```json
{
  "format": "rls-items/1",
  "items": [
    {
      "id": "adventure:m0",
      "type": "adventure",
      "createdAt": "2026-11-19T00:00:00Z",
      "createdBy": "reallife-lab",
      "@context": ["https://real-life-stack.org/vocab/base/v1"],
      "data": { "title": "M0 Basics" },
      "relations": [{ "predicate": "advances", "target": "item:card-06" }]
    }
  ],
  "users": [{ "id": "reallife-lab", "displayName": "RealLife Lab" }]
}
```

Items have the shape of spec 02. A document applies as a whole or not at all; until a new one passes the check, the last good state stays visible. `validateDocument(raw)` is exported, so a producer can check its output with the same function.

## `transform`

A source whose server speaks its own JSON brings a pure function from that JSON to an `rls-items/1` document. The connector calls it after parsing and checks the result like a document from the wire. It is called as a plain function, without `this`. A transform that throws is an error of that source. The mapping belongs to the app; the connector knows no foreign format.

## Loading

- **Once by default.** Without `intervalMs` a source is loaded by `init()` and afterwards only by `refresh()`.
- **Interval.** With `intervalMs` (10 000 to 2 147 483 647) the next request follows that long after the previous one ended. The first interval of a source that finished its first attempt early begins with the common first picture.
- **Hidden page.** While `document.visibilityState` is `hidden`, the interval rests; when the page becomes visible, every source with an interval is asked at once. Without a `document` (Node) the interval runs on. If the page cannot be watched (no working `document` or `addEventListener`), the interval runs without checking visibility and one warning says so.
- **No HTTP cache.** Every request goes with `cache: "no-store"`, so the browser's HTTP cache never answers in place of the source; a reload always reaches it.
- **Conditional requests.** Requests carry `If-None-Match` and `If-Modified-Since` from the `ETag` and `Last-Modified` of the state the source shows; validators of a document that waits are not sent. A `304` confirms the state whose validators were sent and notifies no item observer; if the source no longer shows that state, it is loaded again without validators. For a source on another origin these headers are not CORS-safelisted: the browser sends a preflight, so the server has to answer `OPTIONS` and allow `If-None-Match` and `If-Modified-Since` in `Access-Control-Allow-Headers`.
- **One request per source.** `refresh()` during a request waits for it instead of starting a second one, also when called from inside `fetch`. Each request ends once, whatever is thrown: by its answer, its timeout (`timeoutMs` of the connector, default 15 s, or of the source) or `dispose()`. During the first load a `refresh()` of a source that has already answered runs after the first picture. After the timeout or `dispose()` a late answer is not read and `transform` is not called.
- **Size.** `maxBytes` (default 5 MiB) is counted while the body is read, also without `Content-Length`.
- **Configuration.** The connector checks its whole configuration when it is made and refuses, with field, value and bound, anything outside these bounds: `intervalMs` 10 000 to 2 147 483 647, `timeoutMs` (of the connector or a source) 1 to 2 147 483 647, `maxBytes` 1 to `Number.MAX_SAFE_INTEGER`, whole numbers only; unknown fields are refused too, and so is every place of `sources` that holds no source (also an empty place in the list) and any options or source that is not a plain object. The configuration is read once and copied; changing the objects afterwards changes nothing. 2 147 483 647 ms (about 24.8 days) is the longest delay a timer holds; a longer one would run after 1 ms.

## Errors and `loaded`

An error never changes a state; `observeSourceStatus()` names it (`network`, `http`, `size`, `parse`, `transform`, `format`, `unsupported`, `item`, `collision`) with index, id and field where there are any, and `console.warn` reports each new error once. Every observable is `loaded` once the first picture stands, with or without errors of single sources. A source that does not answer holds the first picture back until its timeout; give a slow source its own, shorter `timeoutMs`. `observeSourceStatus()` itself is loaded from the start; `loading` says that the first picture is not drawn yet, `failed` that a source's first attempt failed. A source whose document waits reports `collision`; when a later attempt of it fails, it reports that error instead, and the document keeps waiting. Show the status next to the data to tell "empty" from "could not load".

## What it does not do

- **Write.** There is no `ItemWriter`; surfaces that ask `isWritable` offer no writing.
- **Groups.** There is no `GroupManager`; all sources are one space.
- **Sign-in.** There is no `Authenticatable` and no current user. Access to the documents is the business of the server serving them.
- **Relation records and claims.** Embedded relations are read; `relation` items stay ordinary items.
