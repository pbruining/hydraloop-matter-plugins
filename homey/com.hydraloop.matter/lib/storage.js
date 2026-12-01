'use strict';

/**
 * JSON-file backed synchronous storage implementing the matter.js `Storage`
 * interface (see @matter/general storage/Storage.d.ts).
 *
 * Context model
 * -------------
 * matter.js addresses values through a *path* of context names (an array of
 * strings), e.g. `["Commissioner", "MatterController", "node-123"]`. Every
 * storage method receives that path as its first argument. `contexts(path)`
 * must return the immediate sub-context names beneath `path`.
 *
 * To implement that we follow the convention of matter.js's own reference
 * backend (`StorageBackendMemory`): the in-memory/file document is a flat map
 * whose keys are the context path joined with "." (matter.js guarantees
 * context names never contain a dot) and whose values are plain key/value
 * objects holding the (JSON-safe) leaf values for that context.
 *
 *   {
 *     "Commissioner.MatterController":        { <key>: <value>, ... },
 *     "Commissioner.MatterController.node-123": { <key>: <value>, ... },
 *     "Commissioner.MatterController.node-123.0": { <key>: <value>, ... }
 *   }
 *
 * `contexts(["Commissioner","MatterController","node-123"])` is therefore a
 * prefix match over the flat keys, returning `["0", ...]` (the endpoint
 * sub-contexts) — NOT the sibling context names of the root. Getting this
 * wrong (e.g. returning bare top-level names) makes `CachedClientNodeStore`
 * try `EndpointNumber(parseInt("node-123"))` and crash the node store.
 *
 * Values follow the matter.js `SupportedStorageTypes` contract:
 *   string | number | boolean | bigint | Uint8Array
 *   plus (nested) arrays and objects of those, Map, null and undefined.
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
  /**
   * @param {string} filePath Path of the JSON document.
   * @param {function(string): void} [log] Optional warning logger.
   */
  constructor(filePath, log) {
    this.filePath = filePath;
    this.log = typeof log === 'function' ? log : () => {};
    this.data = {};
    this.initialized = false;
    this.writeTimer = null;
  }

  /**
   * Build the flat document key for a context path.
   * @param {string[]} contexts
   */
  static contextKey(contexts) {
    return contexts.join('.');
  }

  initialize() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          // Detect the legacy (broken) layout where context paths were
          // flattened to their last element, producing bare top-level keys
          // without a dot (e.g. "MatterController", "node-123"). The current
          // layout always keys on dot-joined paths, so any dot-less top-level
          // key means the file predates the fix and cannot be trusted. Reset
          // so the controller starts from a clean, consistent fabric state.
          const legacy = Object.keys(raw).some((key) => !key.includes('.'));
          if (legacy) {
            this.log('Detected legacy Matter storage format; resetting fabric state.');
            this.data = {};
            this.scheduleSave(true);
          } else {
            this.data = raw;
          }
        } else {
          // Corrupt state must not kill the app; start fresh.
          this.data = {};
          this.scheduleSave(true);
        }
      } catch (error) {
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
    const contextKey = FileJsonStorage.contextKey(contexts);
    this.data[contextKey] = this.data[contextKey] || {};
    if (maybeValue === undefined) {
      // values object
      for (const [k, v] of Object.entries(keyOrValues)) {
        this.data[contextKey][k] = toJsonSafe(v);
      }
    } else {
      this.data[contextKey][keyOrValues] = toJsonSafe(maybeValue);
    }
    this.scheduleSave();
  }

  get(contexts, key) {
    const context = this.data[FileJsonStorage.contextKey(contexts)];
    if (!context) return undefined;
    return fromJsonSafe(context[key]);
  }

  delete(contexts, key) {
    const contextKey = FileJsonStorage.contextKey(contexts);
    const context = this.data[contextKey];
    if (context && key in context) {
      delete context[key];
      this.scheduleSave();
    }
  }

  keys(contexts) {
    const context = this.data[FileJsonStorage.contextKey(contexts)];
    return context ? Object.keys(context) : [];
  }

  values(contexts) {
    const context = this.data[FileJsonStorage.contextKey(contexts)];
    const out = {};
    if (context) {
      for (const [k, v] of Object.entries(context)) out[k] = fromJsonSafe(v);
    }
    return out;
  }

  /**
   * Immediate sub-context names beneath the given path, via prefix match on
   * the dot-joined flat keys (same convention as StorageBackendMemory).
   */
  contexts(contexts) {
    const contextKey = contexts.length ? FileJsonStorage.contextKey(contexts) : '';
    const startKey = contextKey.length ? `${contextKey}.` : '';
    const found = new Set();
    for (const key of Object.keys(this.data)) {
      if (key.startsWith(startKey)) {
        const rest = key.substring(startKey.length);
        const context = rest.split('.')[0];
        if (context) found.add(context);
      }
    }
    return [...found];
  }

  /**
   * Clear the context at `contexts` and every sub-context beneath it.
   */
  clearAll(contexts) {
    const contextKey = contexts.length ? FileJsonStorage.contextKey(contexts) : '';
    if (contextKey) delete this.data[contextKey];
    const startKey = contextKey.length ? `${contextKey}.` : '';
    for (const key of Object.keys(this.data)) {
      if (key.startsWith(startKey)) delete this.data[key];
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
      this.log(`Failed to persist Matter storage: ${error.message}`);
    }
  }
}

module.exports = { FileJsonStorage };
