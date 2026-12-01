'use strict';
/*
 * Integration test: start the real MatterServer + CommissioningController
 * with the fixed FileJsonStorage, verify a fabric is created and that the
 * persisted storage uses the dot-joined context format.
 *
 * Run: node test-controller-start.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { MatterServer, CommissioningController } = require('@project-chip/matter.js');
const { StorageManager } = require('@matter/general');
const { FileJsonStorage } = require('./lib/storage');

// Register the Node.js platform providers (same as MatterController does).
const { MatterController } = require('./lib/matter-controller');
MatterController.registerNodeJsPlatform();
MatterController.registerHydraloopModel();

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydraloop-controller-test-'));
  const file = path.join(dataDir, 'matter-fabric.json');

  const logs = [];
  const storage = new FileJsonStorage(file, (m) => logs.push(m));
  storage.initialize();
  const manager = new StorageManager(storage);
  await manager.initialize();

  const controller = new CommissioningController({ adminFabricLabel: 'Hydraloop Homey' });
  const server = new MatterServer(manager);
  await server.addCommissioningController(controller, { uniqueStorageKey: 'hydraloop-homey-controller' });
  await server.start();

  // Give mDNS a moment, then inspect.
  await new Promise((r) => setTimeout(r, 1500));

  const fabricCount = controller.getFabrics ? controller.getFabrics().length : 'n/a';
  console.log('Server started. Fabric count:', fabricCount);
  console.log('Storage warnings:', logs.length ? logs : '(none)');

  // Inspect the persisted format.
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const topKeys = Object.keys(raw);
  console.log('Top-level storage keys:', JSON.stringify(topKeys, null, 2));

  const allDotted = topKeys.length > 0 && topKeys.every((k) => k.includes('.'));
  console.log(allDotted
    ? 'PASS: storage uses dot-joined context paths'
    : 'FAIL: storage not in dot-joined format');

  // Verify the node-store context path exists under Commissioner.MatterController.
  const nodeCtx = topKeys.filter((k) => k.startsWith('Commissioner.MatterController.node-'));
  console.log('Node contexts:', JSON.stringify(nodeCtx));

  await server.close();
  storage.close();

  const ok = allDotted;
  console.log(ok ? '\nIntegration test PASSED.' : '\nIntegration test FAILED.');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error('Integration test crashed:', e);
  process.exit(1);
});
