'use strict';
/*
 * Verifies the FileJsonStorage fix for the
 * "CachedClientNodeStore unavailable due to initialization error" bug.
 *
 * Run: node test-storage-fix.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { StorageManager } = require('@matter/general');
const { FileJsonStorage } = require('./lib/storage');

let failures = 0;
function check(label, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}: ${label}`);
  if (!cond) failures++;
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hydraloop-storage-test-'));
}

// ---------------------------------------------------------------------------
// Test 1: nested context round-trip + contexts() at node level
// (mirrors LegacyControllerStore + CachedClientNodeStore)
// ---------------------------------------------------------------------------
{
  const dir = tempDir();
  const file = path.join(dir, 'matter-fabric.json');
  const storage = new FileJsonStorage(file);
  storage.initialize();
  const manager = new StorageManager(storage);
  manager.initialize();

  // Build the same hierarchy matter.js uses:
  //   Commissioner -> MatterController -> node-<id> -> <endpoint>
  const commissioner = manager.createContext('Commissioner');
  const nodes = commissioner.createContext('MatterController');
  const node123 = nodes.createContext('node-123');

  // Node-level leaf value.
  node123.set('__maxEventNumber__', 42);
  check('node-level get round-trip', node123.get('__maxEventNumber__') === 42);

  // Endpoint sub-contexts (partId = endpoint number as string).
  const ep0 = node123.createContext('0');
  ep0.set('attrA', 'hello');
  ep0.set('bytes', new Uint8Array([1, 2, 3]));
  const ep1 = node123.createContext('1');
  ep1.set('attrB', 7);

  // The critical assertion: contexts() at the node level must return the
  // endpoint partIds, NOT sibling context names.
  const parts = node123.contexts();
  check(`contexts(node) returns endpoint partIds (got [${parts}])`,
    parts.includes('0') && parts.includes('1') && !parts.includes('MatterController') && !parts.includes('node-123'));

  // Each partId must parseInt cleanly (the old bug produced NaN here).
  check('all partIds are numeric', parts.every((p) => Number.isInteger(parseInt(p, 10))));

  // Round-trip endpoint data through a fresh context (as CachedClientNodeStore does).
  const ep0b = node123.createContext('0');
  check('endpoint attr round-trip', ep0b.get('attrA') === 'hello');
  check('endpoint bytes round-trip', Buffer.from(ep0b.get('bytes')).equals(Buffer.from([1, 2, 3])));

  // contexts() higher up the tree.
  const nodeParts = nodes.contexts();
  check('contexts(MatterController) returns node-123', nodeParts.includes('node-123'));
  const topParts = commissioner.contexts();
  check('contexts(Commissioner) returns MatterController', topParts.includes('MatterController'));

  // clearAll of a node removes the node + its endpoints.
  node123.clearAll();
  check('clearAll(node) removed node data', node123.get('__maxEventNumber__', 0) === 0);
  check('clearAll(node) removed endpoints', node123.contexts().length === 0);
  check('sibling nodes intact', nodes.contexts().length === 0); // only node-123 existed

  // Persistence: reload from disk and verify.
  storage.close();
  const storage2 = new FileJsonStorage(file);
  storage2.initialize();
  const manager2 = new StorageManager(storage2);
  manager2.initialize();
  const commission2 = manager2.createContext('Commissioner');
  const nodes2 = commission2.createContext('MatterController');
  const node456 = nodes2.createContext('node-456');
  node456.set('x', 1);
  storage2.close();

  const storage3 = new FileJsonStorage(file);
  storage3.initialize();
  const manager3 = new StorageManager(storage3);
  manager3.initialize();
  const node456b = manager3.createContext('Commissioner').createContext('MatterController').createContext('node-456');
  check('persists across reload', node456b.get('x') === 1);
}

// ---------------------------------------------------------------------------
// Test 2: legacy (old broken) format is detected and reset
// ---------------------------------------------------------------------------
{
  const dir = tempDir();
  const file = path.join(dir, 'matter-fabric.json');
  // Old format: bare top-level keys (no dots).
  fs.writeFileSync(file, JSON.stringify({
    MatterController: { fabricLabel: 'old' },
    'node-999': { a: 1 },
    SessionManager: {},
  }));
  let warned = false;
  const storage = new FileJsonStorage(file, (msg) => { warned = /legacy/.test(msg); });
  storage.initialize();
  check('legacy file triggers warning', warned);
  check('legacy file reset to empty', Object.keys(storage.data).length === 0);
}

// ---------------------------------------------------------------------------
// Test 3: current (dot-joined) format is preserved (no false reset)
// ---------------------------------------------------------------------------
{
  const dir = tempDir();
  const file = path.join(dir, 'matter-fabric.json');
  fs.writeFileSync(file, JSON.stringify({
    'Commissioner.MatterController': { fabricLabel: 'new' },
    'Commissioner.MatterController.node-5': { b: 2 },
  }));
  let warned = false;
  const storage = new FileJsonStorage(file, (msg) => { warned = /legacy/.test(msg); });
  storage.initialize();
  check('current format does NOT warn', !warned);
  check('current format preserved', storage.data['Commissioner.MatterController'].fabricLabel === 'new');
}

console.log(failures === 0 ? '\nAll tests passed.' : `\n${failures} test(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
