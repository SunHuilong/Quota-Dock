"use strict";

const REFRESH_CACHE_FILE = "refresh-cache.json";
const REFRESH_CACHE_VERSION = 1;

function timestamp(value) {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

function sanitizeEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const snapshot =
    raw.snapshot && typeof raw.snapshot === "object" && !Array.isArray(raw.snapshot)
      ? raw.snapshot
      : null;
  const lastCheckedAt = raw.lastCheckedAt ? String(raw.lastCheckedAt) : null;
  const lastError =
    typeof raw.lastError === "string"
      ? raw.lastError
      : raw.lastError
        ? String(raw.lastError)
        : "";
  const updatedAt = raw.updatedAt ? String(raw.updatedAt) : lastCheckedAt;
  if (!snapshot && !lastCheckedAt && !lastError) {
    return null;
  }
  return {
    snapshot,
    lastCheckedAt,
    lastError,
    updatedAt
  };
}

function createRefreshCache(options) {
  const settings = options || {};
  const localStorage = settings.localStorage;
  const now = typeof settings.now === "function" ? settings.now : () => Date.now();

  function emptyStore() {
    return { version: REFRESH_CACHE_VERSION, providers: {} };
  }

  function readStore() {
    if (!localStorage) {
      return emptyStore();
    }
    const raw = localStorage.readJson(REFRESH_CACHE_FILE, emptyStore());
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || !raw.providers || typeof raw.providers !== "object" || Array.isArray(raw.providers)) {
      return emptyStore();
    }
    const sanitized = {};
    for (const [id, entry] of Object.entries(raw.providers)) {
      const cleanId = String(id || "").trim();
      if (!cleanId) {
        continue;
      }
      const normalized = sanitizeEntry(entry);
      if (normalized) {
        sanitized[cleanId] = normalized;
      }
    }
    return {
      version: REFRESH_CACHE_VERSION,
      providers: sanitized
    };
  }

  function writeStore(store) {
    if (localStorage) {
      localStorage.writeJson(REFRESH_CACHE_FILE, store);
    }
  }

  function readAll() {
    return readStore().providers;
  }

  function get(id) {
    const cleanId = String(id || "").trim();
    if (!cleanId) {
      return null;
    }
    return readStore().providers[cleanId] || null;
  }

  function setResult(id, checkedAt, patch) {
    const cleanId = String(id || "").trim();
    if (!cleanId) {
      throw new Error("站点 ID 不能为空");
    }
    const source = patch && typeof patch === "object" ? patch : {};
    const store = readStore();
    const existing = store.providers[cleanId] || null;

    if (existing && timestamp(existing.lastCheckedAt) > timestamp(checkedAt)) {
      return existing;
    }

    const nextEntry = {
      snapshot: Object.prototype.hasOwnProperty.call(source, "snapshot")
        ? source.snapshot || null
        : existing
          ? existing.snapshot
          : null,
      lastCheckedAt: checkedAt ? String(checkedAt) : null,
      lastError: Object.prototype.hasOwnProperty.call(source, "lastError")
        ? String(source.lastError || "")
        : existing
          ? existing.lastError
          : "",
      updatedAt: checkedAt ? String(checkedAt) : new Date(now()).toISOString()
    };

    store.providers[cleanId] = nextEntry;
    writeStore(store);
    return nextEntry;
  }

  function seedIfAbsent(id, entry) {
    const cleanId = String(id || "").trim();
    if (!cleanId) {
      return null;
    }
    const store = readStore();
    if (store.providers[cleanId]) {
      return store.providers[cleanId];
    }
    const normalized = sanitizeEntry(entry);
    if (!normalized) {
      return null;
    }
    if (!normalized.updatedAt) {
      normalized.updatedAt = normalized.lastCheckedAt || new Date(now()).toISOString();
    }
    store.providers[cleanId] = normalized;
    writeStore(store);
    return normalized;
  }

  function remove(id) {
    const cleanId = String(id || "").trim();
    if (!cleanId) {
      return false;
    }
    const store = readStore();
    if (!Object.prototype.hasOwnProperty.call(store.providers, cleanId)) {
      return false;
    }
    delete store.providers[cleanId];
    writeStore(store);
    return true;
  }

  return {
    readAll,
    get,
    setResult,
    seedIfAbsent,
    delete: remove
  };
}

module.exports = {
  REFRESH_CACHE_FILE,
  REFRESH_CACHE_VERSION,
  createRefreshCache
};
