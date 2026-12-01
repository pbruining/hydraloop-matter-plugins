'use strict';

/**
 * JSON-file backed synchronous storage implementing the matter.js `Storage`
 * interface (see @matter/general storage/Storage.d.ts).
 *
 * The Matter fabric state (root certificates, per-device operational
 * certificates, the commissioned node list) is small (a few KB at most), so a
 * single JSON file with debounced writes is a practical persistence target.
 *
 * Values follow the matter.js `SupportedStorageTypes` contract:
 *   string | number | boolean | bigint | Uint8Array
 *   plus (nested) arrays and objects of those, Map, null and undefined.
 *
 * The on-disk layout is:
 *   { "<context>": { "<key>": <json-safe value>, ... }, ... }
 */

const fs = require('fs');
const path = require('path');

const MARKER = '__hydraloop_matter_type__';

function toJsonSafe(value) {
  if (value === null || value === undefined) return value;
  if (value instanceof Uint8Array) {
    return { [MARKER]: 'uint8', v: Buffer.from(value).toString('base64') };
  }
  if (typeof value === 'bigint') {
    return { [MARKER]: 'bigint', v: value.toString() };
  }
  if (value instanceof Map) {
    const entries = [];
    value.forEach((v, k) => entries.push([toJsonSafe(k), toJsonSafe(v)]));
    return { [MARKER]: 'map', v: entries };
  }
  if (Array.isArray(value)) {
    return value.map(toJsonSafe);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = toJsonSafe(v);
    return out;
  }
  // string | number | boolean
  return value;
}

function fromJsonSafe(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(fromJsonSafe);
  if (typeof value === 'object') {
    if (value[MARKER] === 'uint8') {
      return new Uint8Array(Buffer.from(value.v, 'base64'));
    }
    if (value[MARKER] === 'bigint') {
      return BigInt(value.v);
    }
    if (value[MARKER] === 'map') {
      const map = new Map();
      for (const [k, v] of value.v) map.set(fromJsonSafe(k), fromJsonSafe(v));
      return map;
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = fromJsonSafe(v);
    return out;
  }
  return value;
}

class FileJsonStorage {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = {};
    this.initialized = false;
    this.writeTimer = null;
  }

  initialize() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (raw && typeof raw === 'object') this.data = raw;
      } catch (error) {
        // Corrupt state must not kill the app; start fresh.
        this.data = {};
        this.scheduleSave(true);
      }
    }
    this.initialized = true;
  }

  close() {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    this.saveNow();
    this.initialized = false;
  }

  /**
   * matter.js calls set() with either (contexts, valuesObject) or
   * (contexts, key, value).
   */
  set(contexts, keyOrValues, maybeValue) {
    const context = contexts[contexts.length - 1];
    this.data[context] = this.data[context] || {};
    if (maybeValue === undefined) {
      // values object
      for (const [k, v] of Object.entries(keyOrValues)) {
        this.data[context][k] = toJsonSafe(v);
      }
    } else {
      this.data[context][keyOrValues] = toJsonSafe(maybeValue);
    }
    this.scheduleSave();
  }

  get(contexts, key) {
    const context = this.data[contexts[contexts.length - 1]];
    if (!context) return undefined;
    return fromJsonSafe(context[key]);
  }

  delete(contexts, key) {
    const context = this.data[contexts[contexts.length - 1]];
    if (context && key in context) {
      delete context[key];
      this.scheduleSave();
    }
  }

  keys(contexts) {
    const context = this.data[contexts[contexts.length - 1]];
    return context ? Object.keys(context) : [];
  }

  values(contexts) {
    const context = this.data[contexts[contexts.length - 1]];
    const out = {};
    if (context) {
      for (const [k, v] of Object.entries(context)) out[k] = fromJsonSafe(v);
    }
    return out;
  }

  contexts() {
    return Object.keys(this.data);
  }

  clearAll(contexts) {
    if (contexts && contexts.length) {
      for (const context of contexts) delete this.data[context];
    } else {
      this.data = {};
    }
    this.scheduleSave();
  }

  /**
   * Matter.js writes many small values during commissioning and subscription
   * handling. Debounce the actual disk write so we do not hammer the Homey's
   * storage for every attribute.
   */
  scheduleSave(immediate) {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    if (immediate) {
      this.writeTimer = null;
      this.saveNow();
      return;
    }
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.saveNow();
    }, 1000);
  }

  saveNow() {
    try {
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data));
      fs.renameSync(tmpPath, this.filePath);
    } catch (error) {
      // Logging from inside the storage layer is not available here; the error
      // will surface when matter.js next reads the state.
    }
  }
}

module.exports = { FileJsonStorage };
