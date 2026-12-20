"use strict";

const http = require("http");
const https = require("https");
const zlib = require("zlib");
const { URL } = require("url");
const { createResponseErrorMessage, normalizeBodyForJson } = require("./quota-core.js");

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function createResponseError(message, detail, sanitize) {
  let error;
  if (sanitize) {
    const status = detail && detail.statusCode ? `（HTTP ${detail.statusCode}）` : "";
    error = new Error(`${message}${status}`);
  } else {
    error = new Error(createResponseErrorMessage(message, detail));
  }

  if (detail && Number.isInteger(detail.statusCode)) {
    error.statusCode = detail.statusCode;
  }
  return error;
}

function createDecompressStream(contentEncoding) {
  const normalized = String(contentEncoding || "")
    .split(",")[0]
    .trim()
    .toLowerCase();

  if (!normalized || normalized === "identity") {
    return null;
  }
  if (normalized === "gzip" || normalized === "x-gzip") {
    return zlib.createGunzip();
  }
  if (normalized === "deflate") {
    return zlib.createInflate();
  }
  if (normalized === "br" && typeof zlib.createBrotliDecompress === "function") {
    return zlib.createBrotliDecompress();
  }
  return null;
}

function requestJson(config, timeoutMs, options) {
  const sanitize = Boolean(options && options.sanitizeErrors);
  const maxBytes =
    options && Number.isFinite(Number(options.maxBytes)) && Number(options.maxBytes) > 0
      ? Number(options.maxBytes)
      : MAX_RESPONSE_BYTES;

  return new Promise((resolve, reject) => {
    let settled = false;
    function finishResolve(value) {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    }
    function finishReject(error) {
      if (!settled) {
        settled = true;
        reject(error);
      }
    }

    let parsed;
    try {
      parsed = new URL(config.url);
    } catch (error) {
      finishReject(sanitize ? new Error("请求地址格式不正确") : error);
      return;
    }

    const client = parsed.protocol === "http:" ? http : https;
    const request = client.request(
      parsed,
      {
        method: config.method || "GET",
        headers: config.headers || {}
      },
      (response) => {
        const chunks = [];
        let compressedBytes = 0;
        let bodyBytes = 0;
        const detail = {
          url: config.url,
          statusCode: response.statusCode,
          contentType: response.headers["content-type"],
          body: ""
        };

        const decompress = createDecompressStream(response.headers["content-encoding"]);
        const bodyStream = decompress || response;

        function failSizeLimit() {
          const limitError = sanitize
            ? new Error("响应体积超过限制")
            : createResponseError("响应体积超过限制", detail, false);
          limitError.code = "EMAXBYTES";
          response.destroy();
          if (decompress) {
            decompress.destroy();
          }
          request.destroy();
          finishReject(limitError);
        }

        if (decompress) {
          response.on("data", (chunk) => {
            compressedBytes += chunk.length;
            if (compressedBytes > maxBytes) {
              failSizeLimit();
            }
          });
          response.on("error", (error) => {
            decompress.destroy();
            if (sanitize) {
              const code = error && error.code ? `（${error.code}）` : "";
              finishReject(new Error(`网络请求失败${code}`));
              return;
            }
            finishReject(error);
          });
          response.pipe(decompress);
        }

        bodyStream.on("data", (chunk) => {
          const buffer = Buffer.from(chunk);
          bodyBytes += buffer.length;
          if (bodyBytes > maxBytes) {
            failSizeLimit();
            return;
          }
          chunks.push(buffer);
        });

        bodyStream.on("error", (error) => {
          if (sanitize) {
            const code = error && error.code ? `（${error.code}）` : "";
            finishReject(new Error(`响应读取失败${code}`));
            return;
          }
          finishReject(error);
        });

        bodyStream.on("end", () => {
          if (settled) {
            return;
          }
          const body = Buffer.concat(chunks).toString("utf8");
          detail.body = body;

          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
            finishReject(createResponseError("请求返回非成功状态", detail, sanitize));
            return;
          }

          try {
            finishResolve(JSON.parse(normalizeBodyForJson(body)));
          } catch {
            finishReject(createResponseError("响应不是有效的 JSON", detail, sanitize));
          }
        });
      }
    );

    request.on("error", (error) => {
      if (sanitize) {
        if (error && error.code === "ETIMEDOUT") {
          finishReject(new Error("请求超时"));
          return;
        }
        const code = error && error.code ? `（${error.code}）` : "";
        finishReject(new Error(`网络请求失败${code}`));
        return;
      }
      finishReject(error);
    });

    request.setTimeout(timeoutMs, () => {
      const timeoutError = new Error("请求超时");
      timeoutError.code = "ETIMEDOUT";
      request.destroy(timeoutError);
    });

    if (config.body) {
      request.write(config.body);
    }
    request.end();
  });
}

module.exports = {
  MAX_RESPONSE_BYTES,
  requestJson
};
