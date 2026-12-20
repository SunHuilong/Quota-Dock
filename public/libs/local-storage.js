"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_FALLBACK_DIR_NAME = "quota-dock-local";

function resolveLocalDataDir(utoolsApi, explicitDir) {
  if (explicitDir && typeof explicitDir === "string") {
    return explicitDir;
  }
  if (utoolsApi && typeof utoolsApi.getPluginLocalDataPath === "function") {
    try {
      const dir = utoolsApi.getPluginLocalDataPath();
      if (dir && typeof dir === "string") {
        return dir;
      }
    } catch {
      // Fall through to v7 fallback.
    }
  }
  if (utoolsApi && typeof utoolsApi.getPath === "function") {
    try {
      const userData = utoolsApi.getPath("userData");
      if (userData && typeof userData === "string") {
        return path.join(userData, DEFAULT_FALLBACK_DIR_NAME);
      }
    } catch {
      // Fall through to in-memory fallback.
    }
  }
  return null;
}

function sanitizeFileName(name) {
  const safe = String(name || "").trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!safe || safe === "." || safe === "..") {
    throw new TypeError("本地存储文件名无效");
  }
  return safe;
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createLocalStorage(options) {
  const settings = options || {};
  const baseDir = resolveLocalDataDir(settings.utools, settings.baseDir);
  const memoryStore = settings.memoryStore instanceof Map ? settings.memoryStore : new Map();

  function filePathFor(name) {
    if (!baseDir) {
      return null;
    }
    return path.join(baseDir, sanitizeFileName(name));
  }

  function ensureBaseDir() {
    if (baseDir) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
  }

  function readJson(name, fallback) {
    const key = sanitizeFileName(name);
    const targetPath = filePathFor(key);

    if (!targetPath) {
      if (!memoryStore.has(key)) {
        return cloneJson(fallback);
      }
      return cloneJson(memoryStore.get(key));
    }

    try {
      if (!fs.existsSync(targetPath)) {
        return cloneJson(fallback);
      }
      const raw = fs.readFileSync(targetPath, "utf8");
      if (!raw || !raw.trim()) {
        return cloneJson(fallback);
      }
      return JSON.parse(raw);
    } catch {
      return cloneJson(fallback);
    }
  }

  function writeJson(name, data) {
    const key = sanitizeFileName(name);
    const snapshot = cloneJson(data);
    const targetPath = filePathFor(key);

    if (!targetPath) {
      memoryStore.set(key, snapshot);
      return true;
    }

    try {
      ensureBaseDir();
      const serialized = JSON.stringify(snapshot, null, 2);
      const tempPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
      fs.writeFileSync(tempPath, serialized, "utf8");
      try {
        fs.renameSync(tempPath, targetPath);
      } catch {
        fs.writeFileSync(targetPath, serialized, "utf8");
        try {
          fs.unlinkSync(tempPath);
        } catch {
          // Best-effort cleanup of temp file.
        }
      }
      return true;
    } catch {
      memoryStore.set(key, snapshot);
      return false;
    }
  }

  function removeFile(name) {
    const key = sanitizeFileName(name);
    const targetPath = filePathFor(key);
    memoryStore.delete(key);

    if (!targetPath) {
      return true;
    }

    try {
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      return true;
    } catch {
      return false;
    }
  }

  return {
    baseDir,
    isPersistent: Boolean(baseDir),
    readJson,
    writeJson,
    removeFile
  };
}

module.exports = {
  DEFAULT_FALLBACK_DIR_NAME,
  resolveLocalDataDir,
  createLocalStorage
};
