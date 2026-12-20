import assert from "node:assert/strict";
import { createServer } from "node:http";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import test from "node:test";
import { require } from "./helpers.mjs";

const { requestJson } = require("../../public/libs/http-json-client.js");

async function startServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

test("sanitized HTTP errors retain statusCode without exposing response details", async (t) => {
  const baseUrl = await startServer(t, (_request, response) => {
    response.writeHead(403, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ message: "forbidden", secret: "sk-response-secret" }));
  });

  await assert.rejects(
    requestJson({ url: `${baseUrl}/quota?token=sk-url-secret`, method: "GET" }, 1000, {
      sanitizeErrors: true
    }),
    (error) => {
      assert.equal(error.statusCode, 403);
      assert.equal(error.message, "请求返回非成功状态（HTTP 403）");
      assert.doesNotMatch(error.message, /sk-response-secret|sk-url-secret|forbidden/);
      return true;
    }
  );
});

test("sanitized timeouts preserve 请求超时 instead of generic network failure", async (t) => {
  const baseUrl = await startServer(t, (_request, response) => {
    const timer = setTimeout(() => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"ok":true}');
    }, 400);
    response.on("close", () => clearTimeout(timer));
  });

  await assert.rejects(
    requestJson({ url: `${baseUrl}/slow`, method: "GET" }, 60, { sanitizeErrors: true }),
    (error) => {
      assert.equal(error.message, "请求超时");
      return true;
    }
  );
});

test("decompresses gzip, deflate, and brotli JSON responses and strips UTF-8 BOM", async (t) => {
  const payload = Buffer.from('\uFEFF{"balance":42.5,"unit":"USD"}', "utf8");
  const baseUrl = await startServer(t, (request, response) => {
    if (request.url === "/gzip") {
      response.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
      response.end(gzipSync(payload));
      return;
    }
    if (request.url === "/deflate") {
      response.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "deflate" });
      response.end(deflateSync(payload));
      return;
    }
    if (request.url === "/br") {
      response.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "br" });
      response.end(brotliCompressSync(payload));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(payload);
  });

  for (const path of ["/plain", "/gzip", "/deflate", "/br"]) {
    const data = await requestJson({ url: `${baseUrl}${path}`, method: "GET" }, 2000);
    assert.deepEqual(data, { balance: 42.5, unit: "USD" }, path);
  }
});

test("enforces response size cap on both plain and compressed payloads", async (t) => {
  const bigJson = JSON.stringify({ data: "x".repeat(4096) });
  const baseUrl = await startServer(t, (request, response) => {
    if (request.url === "/gzip-big") {
      response.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
      response.end(gzipSync(Buffer.from(bigJson, "utf8")));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(bigJson);
  });

  await assert.rejects(
    requestJson({ url: `${baseUrl}/plain-big`, method: "GET" }, 2000, {
      sanitizeErrors: true,
      maxBytes: 512
    }),
    /超过限制/
  );

  await assert.rejects(
    requestJson({ url: `${baseUrl}/gzip-big`, method: "GET" }, 2000, {
      sanitizeErrors: true,
      maxBytes: 512
    }),
    /超过限制/
  );
});

test("rejects invalid JSON and handles POST request bodies", async (t) => {
  let receivedBody = "";
  const baseUrl = await startServer(t, (request, response) => {
    if (request.url === "/invalid") {
      response.writeHead(200, { "Content-Type": "text/plain" });
      response.end("not-json");
      return;
    }
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      receivedBody = Buffer.concat(chunks).toString("utf8");
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    });
  });

  await assert.rejects(
    requestJson({ url: `${baseUrl}/invalid`, method: "GET" }, 1000, { sanitizeErrors: true }),
    /不是有效的 JSON/
  );

  const res = await requestJson(
    {
      url: `${baseUrl}/post`,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hello: "world" })
    },
    1000
  );
  assert.deepEqual(res, { ok: true });
  assert.deepEqual(JSON.parse(receivedBody), { hello: "world" });
});
