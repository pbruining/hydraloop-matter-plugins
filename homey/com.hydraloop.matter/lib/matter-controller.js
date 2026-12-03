'use strict';

/**
 * Shared Matter controller for this app.
 *
 * Homey's built-in Matter support pairs a Matter device into the Homey's own
 * fabric and maps the standard clusters it knows about. The Hydraloop exposes
 * data points that Homey's native mapping does not (yet) cover, so this app
 * runs its own Matter controller (matter.js) on the Homey:
 *
 *   - It maintains a Matter fabric of its own ("Hydraloop Homey") persisted in
 *     a local JSON file.
 *   - Adding a device in Homey commissions the Hydraloop into that fabric via
 *     the standard Matter commissioning flow (QR setup payload or the 11-digit
 *     manual pairing code) over the local network (mDNS + UDP/IP).
 *   - After commissioning the node is connected and its attributes are
 *     subscribed; the device driver maps the reported values onto Homey
 *     capabilities.
 *
 * The Hydraloop supports multiple Matter fabrics, so it can stay paired to
 * Homey's native Matter support while this app pairs to it in parallel.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { MatterServer, CommissioningController } = require('@project-chip/matter.js');
const { StorageManager } = require('@matter/general');
const { QrPairingCodeCodec, ManualPairingCodeCodec } = require('@matter/types');

const { FileJsonStorage } = require('./storage');

const APP_ID = 'com.hydraloop.matter';
const FABRIC_LABEL = 'Hydraloop Homey';

class MatterControllerError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'MatterControllerError';
    if (cause) this.cause = cause;
  }
}

class MatterController {
  static nodeJsPlatformRegistered = false;
  static hydraloopModelRegistered = false;
  /**
   * @param {object} options
   * @param {string} options.dataDir Directory for the fabric storage file.
   * @param {function(string): void} options.log Logger.
   */
  constructor({ dataDir, log }) {
    this.dataDir = dataDir;
    this.log = log;
    this.storage = null;
    this.storageManager = null;
    this.server = null;
    this.controller = null;
  }

  get isRunning() {
    return this.controller !== null;
  }

  /**
   * Pick the first writable candidate data directory.
   * On a Homey Pro this is /userdata/<appId>; in the local Docker dev
   * environment /userdata does not exist, so fall back to the app folder or
   * the system temp directory.
   */
  static resolveDataDir(appPath) {
    const candidates = [
      path.join('/userdata', APP_ID),
      path.join(appPath, 'data'),
      path.join(os.tmpdir(), APP_ID),
    ];
    for (const candidate of candidates) {
      try {
        fs.mkdirSync(candidate, { recursive: true });
        const probe = path.join(candidate, '.write-probe');
        fs.writeFileSync(probe, 'ok');
        fs.unlinkSync(probe);
        return candidate;
      } catch (error) {
        // try next candidate
      }
    }
    // Should not happen; use tmpdir without probing.
    return path.join(os.tmpdir(), APP_ID);
  }

  /**
   * Install the Node.js platform providers (UDP network stack, crypto
   * backend, environment) that matter.js 0.12 requires before a
   * MatterServer is started. `@matter/nodejs` ships them as internal
   * "register" modules that are not part of its public exports map, so
   * resolve them relative to the package entry point.
   */
  static registerNodeJsPlatform() {
    if (MatterController.nodeJsPlatformRegistered) return;
    const entry = require.resolve('@matter/nodejs');
    const base = path.dirname(entry);
    for (const rel of [
      'net/register.js',
      'crypto/register.js',
      'environment/register.js',
      'behavior/register.js',
    ]) {
      const file = path.join(base, rel);
      if (fs.existsSync(file)) require(file);
    }
    MatterController.nodeJsPlatformRegistered = true;
  }

  /**
   * Register the Hydraloop vendor "faults" cluster model so matter.js can
   * decode the FaultChanged event fields (code / name / severity / active)
   * by name. Mirrors the model the Home Assistant matter-server integration
   * loads (home_assistant/matter_server/hydraloop-faults.mjs).
   *
   * Best effort: if the model API differs the event data simply falls back
   * to positional decoding in the device driver.
   */
  static registerHydraloopModel() {
    if (MatterController.hydraloopModelRegistered) return;
    MatterController.hydraloopModelRegistered = true;

    try {
      const { Matter, ClusterModel } = require('@matter/model');

      const field = (id, name, type) => ({ tag: 'field', id, name, type, conformance: 'M' });
      const faultFields = () => [
        field(0, 'Code', 'uint8'),
        field(1, 'Name', 'string'),
        field(2, 'Severity', 'uint8'),
      ];

      Matter.children.push(
        new ClusterModel({
          id: 0xfff1fc04,
          name: 'HydraloopFaults',
          classification: 'application',
          children: [
            { tag: 'attribute', id: 0xfffd, name: 'ClusterRevision', type: 'ClusterRevision', default: 1 },
            { tag: 'datatype', name: 'FaultStruct', type: 'struct', children: faultFields() },
            {
              tag: 'attribute',
              id: 0,
              name: 'ActiveFaults',
              type: 'list',
              access: 'R V',
              conformance: 'M',
              children: [{ tag: 'field', name: 'entry', type: 'FaultStruct' }],
            },
            {
              tag: 'event',
              id: 0,
              name: 'FaultChanged',
              priority: 'info',
              access: 'V',
              conformance: 'M',
              children: [...faultFields(), field(3, 'Active', 'bool')],
            },
          ],
        }),
      );
    } catch (error) {
      // Decoding degrades to positional values; not fatal.
      console.log(`Could not register the Hydraloop faults model: ${error.message}`);
    }
  }

  async start() {
    if (this.isRunning) return;

    MatterController.registerNodeJsPlatform();
    MatterController.registerHydraloopModel();

    this.storage = new FileJsonStorage(
      path.join(this.dataDir, 'matter-fabric.json'),
      (msg) => this.log(msg),
    );
    this.storage.initialize();
    this.storageManager = new StorageManager(this.storage);
    await this.storageManager.initialize();

    this.controller = new CommissioningController({
      adminFabricLabel: FABRIC_LABEL,
      // Defaults: autoConnect true, autoSubscribe true (all attributes and
      // events of connected devices are subscribed and cached).
    });

    this.server = new MatterServer(this.storageManager);
    await this.server.addCommissioningController(this.controller, {
      uniqueStorageKey: 'hydraloop-homey-controller',
    });
    await this.server.start();

    this.log(`Matter controller started (fabric "${FABRIC_LABEL}", storage ${this.dataDir})`);
  }

  /**
   * Parse the user's pairing input into discovery identifiers + passcode.
   *
   * Accepts either:
   *  - the full QR setup payload ("MatterSetupCode://..."), or
   *  - the 11-digit Matter manual pairing code.
   *
   * @returns {{ identifierData: object, passcode: number, source: string }}
   */
  parsePairingInput(input) {
    const raw = String(input || '').trim();
    if (!raw) {
      throw new MatterControllerError('No pairing code provided');
    }

    if (/^mattersetupcode:\/\//i.test(raw)) {
      let decoded;
      try {
        decoded = QrPairingCodeCodec.decode(raw);
      } catch (error) {
        throw new MatterControllerError('Invalid Matter QR setup payload', error);
      }
      const data = Array.isArray(decoded) ? decoded[0] : decoded;
      if (!data || typeof data.discriminator !== 'number' || typeof data.passcode !== 'number') {
        throw new MatterControllerError('Matter QR setup payload is missing discriminator or passcode');
      }
      // Prefer vendor/product when present (exact match), otherwise the
      // discriminator from the payload.
      const identifierData =
        typeof data.vendorId === 'number' && typeof data.productId === 'number'
          ? { vendorId: data.vendorId, productId: data.productId }
          : { longDiscriminator: data.discriminator };
      return { identifierData, passcode: data.passcode, source: 'QR setup payload' };
    }

    const digits = raw.replace(/\D/g, '');
    if (digits.length !== 11) {
      throw new MatterControllerError(
        'Enter the 11-digit Matter manual pairing code or the full "MatterSetupCode://..." QR payload',
      );
    }
    let decoded;
    try {
      decoded = ManualPairingCodeCodec.decode(digits);
    } catch (error) {
      throw new MatterControllerError('Invalid Matter pairing code (checksum mismatch)', error);
    }
    if (typeof decoded.shortDiscriminator !== 'number' || typeof decoded.passcode !== 'number') {
      throw new MatterControllerError('Matter pairing code is missing discriminator or passcode');
    }
    return {
      identifierData: { shortDiscriminator: decoded.shortDiscriminator },
      passcode: decoded.passcode,
      source: 'manual pairing code',
    };
  }

  /**
   * Commission a Hydraloop into the controller fabric.
   *
   * The device must be reachable on the network (same LAN as the Homey). If it
   * is not yet commissioned to any fabric it advertises itself permanently; if
   * it is already on another fabric the user must open a 5-minute basic
   * commissioning window on the device first.
   *
   * @param {string} input Pairing code input from the pair view.
   * @param {object} [callbacks]
   * @param {function(string): void} [callbacks.onProgress]
   * @returns {Promise<number>} the commissioned node id.
   */
  async commission(input, { onProgress } = {}) {
    if (!this.isRunning) {
      throw new MatterControllerError('Matter controller is not running');
    }

    const { identifierData, passcode } = this.parsePairingInput(input);
    onProgress?.('Searching for the Hydraloop on the network...');

    let nodeId;
    try {
      nodeId = await this.controller.commissionNode(
        {
          commissioning: {},
          discovery: {
            identifierData,
            // The user is standing in front of the Homey; give discovery a
            // generous budget before failing.
            timeoutSeconds: 120,
          },
          passcode,
        },
        true, // connect the node right after commissioning
      );
    } catch (error) {
      const msg = error.message || String(error);
      // If Matter reports the device is already commissioned into this fabric,
      // it is already paired — there is nothing left to commission. Adopt the
      // existing node so the front-end can create its Homey device with the
      // correct config.
      if (/already commissioned/i.test(msg)) {
        const ids = this.listNodeIds();
        if (ids.length) {
          this.log(`Hydraloop is already commissioned into the fabric; adopting existing node ${ids[0]}`);
          return String(ids[0]);
        }
      }
      throw new MatterControllerError(
        `Commissioning failed: ${msg}. ` +
          'Check that the Hydraloop is on the same network as the Homey, that the pairing code is correct, ' +
          'and that a commissioning window is open if the device is already paired to another controller.',
        error,
      );
    }

    // Node ids are 64-bit and can exceed Number.MAX_SAFE_INTEGER, so matter.js
    // returns them as BigInt. Convert to a string so the value is JSON-safe when
    // it is emitted to the front-end or stored in the Homey device data.
    const nodeIdStr = String(nodeId);
    this.log(`Hydraloop commissioned as node ${nodeIdStr}`);
    return nodeIdStr;
  }

  /**
   * List the node ids currently in the fabric by reading the persisted
   * storage. matter.js does not expose a public "list nodes" API on the
   * CommissioningController, but the node store keys follow a fixed, known
   * pattern (<uniqueStorageKey>.MatterController.node-<id>), so this is a
   * reliable way to enumerate them (e.g. to adopt nodes that were
   * commissioned before a crash or an app update).
   *
   * @returns {string[]} node ids (as strings).
   */
  listNodeIds() {
    const file = path.join(this.dataDir, 'matter-fabric.json');
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const allKeys = Object.keys(raw);
      const prefix = 'hydraloop-homey-controller.MatterController.node-';
      // Only the bare node key (no further dot segments): the endpoint/cluster
      // sub-keys (node-<id>.<ep>.<cluster>) must be excluded.
      const ids = allKeys
        .filter((k) => typeof k === 'string' && k.startsWith(prefix))
        .map((k) => k.substring(prefix.length))
        .filter((id) => id.indexOf('.') === -1);
      this.log(`listNodeIds: ${file} has ${allKeys.length} key(s), node ids: [${ids.join(', ')}]`);
      return ids;
    } catch (error) {
      this.log(`listNodeIds: could not read ${file}: ${error.message}`);
      return [];
    }
  }

  /**
   * Get (and connect) the PairedNode for a commissioned node id.
   */
  async getNode(nodeId) {
    if (!this.isRunning) {
      throw new MatterControllerError('Matter controller is not running');
    }
    return this.controller.getNode(nodeId);
  }

  /**
   * Remove the node from the fabric (decommission when possible). Called when
   * the device is removed from Homey.
   */
  async removeNode(nodeId) {
    if (!this.isRunning) return;
    try {
      await this.controller.removeNode(BigInt(nodeId), true);
      this.log(`Removed node ${nodeId} from the fabric`);
    } catch (error) {
      this.log(`Could not remove node ${nodeId} from the fabric: ${error.message}`);
    }
  }

  async stop() {
    if (!this.server) return;
    try {
      await this.server.close();
    } finally {
      this.server = null;
      this.controller = null;
      this.storageManager = null;
      if (this.storage) {
        this.storage.close();
        this.storage = null;
      }
    }
    this.log('Matter controller stopped');
  }
}

module.exports = { MatterController, MatterControllerError, APP_ID };
