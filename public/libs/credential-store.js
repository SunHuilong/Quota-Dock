"use strict";

const API_KEY_PREFIX = "quota-api-key/";
const CREDENTIAL_ENVELOPE_VERSION = 3;

function normalizeSecret(value) {
  return String(value === undefined || value === null ? "" : value).trim();
}

function decodeStoredCredential(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return { primary: "", secondary: "", boundTarget: "" };
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { primary: "", secondary: "", boundTarget: "" };
    }
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (
          parsed &&
          typeof parsed === "object" &&
          !Array.isArray(parsed) &&
          Number(parsed.v) === CREDENTIAL_ENVELOPE_VERSION &&
          Object.prototype.hasOwnProperty.call(parsed, "primary")
        ) {
          return {
            primary: normalizeSecret(parsed.primary),
            secondary: normalizeSecret(parsed.secondary),
            boundTarget: normalizeSecret(parsed.boundTarget)
          };
        }
      } catch {
        // Legacy raw token that happens to start/end with braces.
      }
    }
    return { primary: trimmed, secondary: "", boundTarget: "" };
  }

  if (typeof raw === "object" && !Array.isArray(raw)) {
    return {
      primary: normalizeSecret(raw.primary ?? raw.apiKey),
      secondary: normalizeSecret(raw.secondary ?? raw.secondaryCredential),
      boundTarget: normalizeSecret(raw.boundTarget)
    };
  }

  return { primary: "", secondary: "", boundTarget: "" };
}

function encodeStoredCredential(primary, secondary, boundTarget) {
  const cleanPrimary = normalizeSecret(primary);
  const cleanSecondary = normalizeSecret(secondary);
  const cleanBoundTarget = normalizeSecret(boundTarget);

  if (!cleanPrimary && !cleanSecondary) {
    return null;
  }

  // Keep 1-field unbound credentials as plain strings for legacy compatibility.
  if (!cleanSecondary && !cleanBoundTarget) {
    return cleanPrimary;
  }

  return {
    v: CREDENTIAL_ENVELOPE_VERSION,
    primary: cleanPrimary,
    secondary: cleanSecondary,
    ...(cleanBoundTarget ? { boundTarget: cleanBoundTarget } : {})
  };
}

function isCredentialConfigured(presence, presetSummary) {
  const hasPrimary = Boolean(presence && presence.hasApiKey);
  if (!hasPrimary) {
    return false;
  }
  const secondarySpec = presetSummary && presetSummary.secondaryCredential;
  if (secondarySpec && secondarySpec.required) {
    return Boolean(presence && presence.hasSecondaryCredential);
  }
  return true;
}

function createCredentialStore(getCryptoStorage) {
  if (typeof getCryptoStorage !== "function") {
    throw new TypeError("getCryptoStorage 必须是函数");
  }

  function storage() {
    const value = getCryptoStorage();
    if (!value || typeof value.getItem !== "function" || typeof value.setItem !== "function") {
      throw new Error("当前环境未检测到 uTools 加密存储 API");
    }
    return value;
  }

  function storageKey(id) {
    return `${API_KEY_PREFIX}${String(id || "").trim()}`;
  }

  function getCredentialRecord(id) {
    const key = storageKey(id);
    return decodeStoredCredential(storage().getItem(key));
  }

  function getCredentials(id) {
    const record = getCredentialRecord(id);
    return {
      primary: record.primary,
      secondary: record.secondary
    };
  }

  function getCredentialPresence(id) {
    const creds = getCredentialRecord(id);
    return {
      hasApiKey: Boolean(creds.primary),
      hasSecondaryCredential: Boolean(creds.secondary)
    };
  }

  function mergeCredentials(id, input, expectedTarget) {
    const existing = id ? getCredentialRecord(id) : { primary: "", secondary: "", boundTarget: "" };
    const cleanExpectedTarget = normalizeSecret(expectedTarget);
    const targetMismatch = Boolean(
      cleanExpectedTarget && existing.boundTarget && existing.boundTarget !== cleanExpectedTarget
    );
    const source = input && typeof input === "object" ? input : {};
    const primaryInput = normalizeSecret(source.primary ?? source.apiKey);
    const secondaryInput = normalizeSecret(source.secondary ?? source.secondaryCredential);
    const primary = targetMismatch ? primaryInput : primaryInput || existing.primary;
    const secondary =
      source.clearSecondary || source.clearSecondaryCredential
        ? ""
        : targetMismatch
          ? secondaryInput
          : secondaryInput || existing.secondary;
    return { primary, secondary };
  }

  function saveCredentials(id, input) {
    const source = input && typeof input === "object" ? input : {};
    const primaryInput = normalizeSecret(source.primary ?? source.apiKey);
    const secondaryInput = normalizeSecret(source.secondary ?? source.secondaryCredential);
    const hasPrimaryInput = Boolean(primaryInput);
    const hasSecondaryInput = Boolean(secondaryInput);
    const clearSecondary = Boolean(source.clearSecondary || source.clearSecondaryCredential);
    const boundTarget = normalizeSecret(source.boundTarget);
    const replace = Boolean(source.replace);
    const existing = id ? getCredentialRecord(id) : { primary: "", secondary: "", boundTarget: "" };

    if (boundTarget && existing.boundTarget && existing.boundTarget !== boundTarget && !replace) {
      throw new Error("站点目标已变更，请重新填写密钥");
    }

    const needsTargetUpgrade = Boolean(
      boundTarget && existing.primary && existing.boundTarget !== boundTarget
    );

    if (!hasPrimaryInput && !hasSecondaryInput && !clearSecondary && !replace && !needsTargetUpgrade) {
      return {
        primary: existing.primary,
        secondary: existing.secondary,
        boundTarget: existing.boundTarget
      };
    }

    const nextPrimary = replace ? primaryInput : primaryInput || existing.primary;
    const nextSecondary = clearSecondary
      ? ""
      : replace
        ? secondaryInput
        : secondaryInput || existing.secondary;
    const nextBoundTarget = boundTarget || (!replace ? existing.boundTarget : "");
    const encoded = encodeStoredCredential(nextPrimary, nextSecondary, nextBoundTarget);
    const key = storageKey(id);

    if (encoded === null) {
      if (typeof storage().removeItem === "function") {
        storage().removeItem(key);
      }
      return { primary: "", secondary: "", boundTarget: "" };
    }

    storage().setItem(key, encoded);
    return {
      primary: nextPrimary,
      secondary: nextSecondary,
      boundTarget: nextBoundTarget
    };
  }

  async function deleteCredentials(id) {
    const store = storage();
    const key = storageKey(id);
    if (store.getItem(key) !== null && store.getItem(key) !== undefined) {
      await store.removeItem(key);
    }
  }

  return {
    storageKey,
    getCredentialRecord,
    getCredentials,
    getCredentialPresence,
    mergeCredentials,
    saveCredentials,
    deleteCredentials
  };
}

module.exports = {
  API_KEY_PREFIX,
  CREDENTIAL_ENVELOPE_VERSION,
  decodeStoredCredential,
  encodeStoredCredential,
  isCredentialConfigured,
  createCredentialStore
};
