/**
 * An injected `fetch` for the tests. Every request waits until the test
 * answers it (`reply`), unless a route answers on its own (`serve`). The
 * fake records what it was asked and keeps answering after an abort, like a
 * server that does not notice: the connector must not rely on the signal.
 */

export interface Reply {
  status?: number
  body?: string | Uint8Array | null
  headers?: Record<string, string>
  /** Deliver the body in pieces of this many bytes. */
  chunkBytes?: number
  /** After the bytes, let reading the body fail with this value. */
  failWith?: { value: unknown }
  /** The body arrives only once this promise resolves. */
  bodyGate?: Promise<void>
  /** Deliver one piece per pull, each after this promise resolves; count the pulls. */
  paced?: { next: () => Promise<void>; pulls: number; cancelled?: boolean }
}

export interface RecordedRequest {
  url: string
  headers: Headers
  signal: AbortSignal | undefined
  /** The cache mode the request asked for. */
  cache: RequestCache | undefined
  answered: boolean
  /** The Response handed out, to see whether its body was read. */
  response?: Response
}

interface Pending {
  request: RecordedRequest
  resolve: (response: Response) => void
  reject: (error: unknown) => void
}

type Route = Reply | Error | (() => Reply | Error)

export class FakeHttp {
  readonly requests: RecordedRequest[] = []
  readonly #pending: Pending[] = []
  readonly #routes = new Map<string, Route>()

  readonly fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const request: RecordedRequest = { url, headers: new Headers(init?.headers), signal: init?.signal ?? undefined, cache: init?.cache, answered: false }
    this.requests.push(request)
    const route = this.#routes.get(url)
    if (route !== undefined) {
      request.answered = true
      const answer = typeof route === "function" ? route() : route
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(toResponse(answer))
    }
    return new Promise<Response>((resolve, reject) => this.#pending.push({ request, resolve, reject }))
  }

  /** Answer every request to `url` from now on. */
  serve(url: string, route: Route): void {
    this.#routes.set(url, route)
  }

  /** Requests to `url` (all, or only unanswered ones). */
  requestsTo(url: string, onlyOpen = false): RecordedRequest[] {
    return this.requests.filter((r) => r.url === url && (!onlyOpen || !r.answered))
  }

  /** Answer the oldest open request to `url`. */
  reply(url: string, answer: Reply | Error): void {
    this.replyTo(this.#oldest(url), answer)
  }

  /** Answer a specific request (to answer them out of order). */
  replyTo(request: RecordedRequest, answer: Reply | Error): void {
    const index = this.#pending.findIndex((p) => p.request === request)
    if (index < 0) throw new Error(`request to ${request.url} is not open`)
    const [pending] = this.#pending.splice(index, 1)
    pending.request.answered = true
    if (answer instanceof Error) pending.reject(answer)
    else pending.resolve(pending.request.response = toResponse(answer))
  }

  /** Let `fetch` reject with any value, also one that is not an Error. */
  rejectTo(request: RecordedRequest, value: unknown): void {
    const index = this.#pending.findIndex((p) => p.request === request)
    if (index < 0) throw new Error(`request to ${request.url} is not open`)
    const [pending] = this.#pending.splice(index, 1)
    pending.request.answered = true
    pending.reject(value)
  }

  /** Let `fetch` resolve with any value in place of a Response. */
  resolveTo(request: RecordedRequest, value: unknown): void {
    const index = this.#pending.findIndex((p) => p.request === request)
    if (index < 0) throw new Error(`request to ${request.url} is not open`)
    const [pending] = this.#pending.splice(index, 1)
    pending.request.answered = true
    pending.resolve(value as Response)
  }

  #oldest(url: string): RecordedRequest {
    const pending = this.#pending.find((p) => p.request.url === url)
    if (!pending) throw new Error(`no open request to ${url}`)
    return pending.request
  }
}

export function json(document: unknown, headers: Record<string, string> = {}): Reply {
  return { status: 200, body: JSON.stringify(document), headers: { "content-type": "application/json", ...headers } }
}

function toResponse(reply: Reply): Response {
  const status = reply.status ?? 200
  const body = status === 304 || status === 204 ? null : reply.body ?? ""
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body
  const chunk = reply.chunkBytes
  const stream = bytes === null
    ? null
    : reply.paced
    ? pacedStream(bytes, chunk ?? 1, reply.paced)
    : new ReadableStream<Uint8Array>({
      async pull(controller) {
        await reply.bodyGate
        const step = chunk ?? Math.max(bytes.byteLength, 1)
        for (let at = 0; at < bytes.byteLength; at += step) controller.enqueue(bytes.slice(at, at + step))
        if (reply.failWith) controller.error(reply.failWith.value)
        else controller.close()
      },
    })
  return new Response(stream, { status, headers: reply.headers })
}

function pacedStream(bytes: Uint8Array, step: number, paced: { next: () => Promise<void>; pulls: number; cancelled?: boolean }): ReadableStream<Uint8Array> {
  let at = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      paced.pulls++
      await paced.next()
      if (at >= bytes.byteLength) {
        controller.close()
        return
      }
      controller.enqueue(bytes.slice(at, at + step))
      at += step
    },
    cancel() {
      paced.cancelled = true
    },
  }, { highWaterMark: 0 })
}

/** Let pending promises, stream reads and the connector's notification run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve))
}
