import { afterAll, beforeAll, expect } from "bun:test"
import { Effect } from "effect"
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import { it } from "../../core/test/lib/effect"
import { ServerProcess } from "../src/process"

const previous = process.env.OPENCODE_SERVER_SILENT
beforeAll(() => {
  process.env.OPENCODE_SERVER_SILENT = "1"
})
afterAll(() => {
  if (previous === undefined) delete process.env.OPENCODE_SERVER_SILENT
  else process.env.OPENCODE_SERVER_SILENT = previous
})

it.live("says nothing to a request without the password when it shares its loopback", () =>
  Effect.gen(function* () {
    const server = yield* ServerProcess.start<never, never>(
      {
        hostname: "127.0.0.1",
        port: 0,
        password: "secret",
        cors: ["https://example.com"],
        app: { version: "test-version" },
        database: { path: ":memory:" },
      },
      undefined,
      // Stands in for the web shell, which is served before API authentication.
      (api) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const url = new URL(request.url, "http://localhost")
          if (url.pathname === "/api" || url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/"))
            return yield* api
          return HttpServerResponse.raw("the web shell", { contentType: "text/plain" })
        }),
    )
    const base = HttpServer.formatAddress(server.address)
    const request = (path: string, init?: RequestInit) => Effect.promise(() => fetch(new URL(path, base), init))

    const strangers: Array<[string, RequestInit]> = [
      ["/", {}],
      ["/api/info", {}],
      ["/api/info", { headers: { authorization: `Basic ${btoa("opencode:wrong")}` } }],
      ["/api/session", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }],
      ["/openapi.json", {}],
      ["/auth/connect/unknown", { headers: { accept: "text/html" } }],
      ["/anything/else", { method: "DELETE" }],
      // The cross-site refusal (a 403 with a body) would also say what listens here.
      ["/api/info", { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" } }],
      [
        "/api/info",
        {
          method: "OPTIONS",
          headers: {
            origin: "http://localhost:3000",
            "access-control-request-method": "GET",
            "access-control-request-headers": "authorization",
          },
        },
      ],
    ]
    for (const [path, init] of strangers) {
      const response = yield* request(path, init)
      expect([path, init.method ?? "GET", response.status]).toEqual([path, init.method ?? "GET", 404])
      expect(yield* Effect.promise(() => response.text())).toBe("")
      expect(response.headers.get("www-authenticate")).toBeNull()
      expect(response.headers.get("access-control-allow-origin")).toBeNull()
      expect(response.headers.get("content-type")).toBeNull()
    }

    const known = yield* request("/api/info", { headers: { authorization: `Basic ${btoa("opencode:secret")}` } })
    expect(known.status).toBe(200)
    expect(yield* Effect.promise(() => known.json())).toMatchObject({ version: "test-version" })
    const shell = yield* request("/", { headers: { authorization: `Basic ${btoa("opencode:secret")}` } })
    expect(yield* Effect.promise(() => shell.text())).toBe("the web shell")
  }),
)
