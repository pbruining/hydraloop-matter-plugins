'use strict';

const path = require('path');

const Homey = require('homey');
const { MatterController } = require('../../lib/matter-controller');

/**
 * Driver for the Hydraloop Matter device.
 *
 * The app runs its own Matter controller (see lib/matter-controller.js):
 * Homey's native Matter pairing maps the standard clusters it knows about,
 * but the Hydraloop's specific data points (tank levels, leak state, HDM
 * connection diagnostics) are exposed by this driver as Homey capabilities.
 *
 * Pairing (SDK v3): the Homey device is created by the pair view itself,
 * with `Homey.createDevice(...)` — the device-creation API that SDK v3
 * exposes to custom pairing views. There is no driver-side device
 * registration API in v3 (`this.homey.api.devices` does not exist).
 *
 * All status communication with the pair view uses `Homey.emit` round
 * trips initiated by the view (it polls `commission_status`), so the flow
 * keeps working even when the session cannot push events into the view:
 *   - `get_existing`      -> `{ nodeId }` of a commissioned node that has
 *                             no Homey device yet, or `null`
 *   - `commission`        -> start commissioning with the given pairing code
 *   - `commission_status` -> `{ state: 'idle' | 'working' | 'done' | 'error',
 *                             nodeId?, message? }`
 */
module.exports = class HydraloopMatterDriver extends Homey.Driver {
  async onInit() {
    // Initialize the in-memory commission state (the Driver constructor
    // must not be overwritten in SDK v3).
    this.matterController = null;
    this.commissionState = { state: 'idle' };

    // This driver lives in <app>/drivers/hydraloop-matter/
    const appDir = path.join(__dirname, '..', '..');
    const dataDir = MatterController.resolveDataDir(appDir);
    this.matterController = new MatterController({
      dataDir,
      log: (message) => this.log(message),
    });
    try {
      await this.matterController.start();
    } catch (error) {
      // Keep the app alive; pairing will surface a clear error instead.
      this.error(`Could not start the Matter controller: ${error.message}`);
      return;
    }

    // Log which commissioned nodes exist.
    try {
      const ids = this.matterController.listNodeIds();
      this.log(`Commissioned Matter node(s) in fabric: [${ids.join(', ')}]`);
    } catch (error) {
      this.log(`Could not list commissioned nodes at init: ${error.message}`);
    }

    // A node can end up commissioned in our fabric without a Homey device
    // (e.g. the pairing window was closed before the view could add it).
    // SDK v3 does not let the driver create devices itself, so report it
    // instead: the pair view offers a one-tap "add existing Hydraloop"
    // button that handles exactly this case.
    const unadopted = this.findUnadoptedNode();
    if (unadopted) {
      this.log(`Node ${unadopted} is commissioned but has no Homey device — start pairing to add it with one tap`);
    }
  }

  /**
   * @returns {string|null} The first commissioned node that has no Homey
   * device for this driver yet, or null.
   */
  findUnadoptedNode() {
    if (!this.matterController || !this.matterController.isRunning) return null;
    let nodeIds;
    try {
      nodeIds = this.matterController.listNodeIds();
    } catch (error) {
      this.log(`Could not list commissioned nodes: ${error.message}`);
      return null;
    }

    const deviceNodeIds = new Set();
    for (const device of this.getDevices()) {
      try {
        const data = device.getData();
        if (data && data.nodeId) deviceNodeIds.add(String(data.nodeId));
      } catch (error) {
        // ignore unreadable device data
      }
    }
    for (const nodeId of nodeIds) {
      if (!deviceNodeIds.has(String(nodeId))) return String(nodeId);
    }
    return null;
  }

  /**
   * Handle the custom pairing view (enter_pairing_code).
   */
  onPair(session) {
    // The view asks on load whether a Hydraloop is already commissioned
    // without a Homey device, so it can offer the one-tap fast path
    // instead of a full re-commissioning.
    session.setHandler('get_existing', async () => {
      const nodeId = this.findUnadoptedNode();
      return nodeId ? { nodeId } : null;
    });

    // Start the (potentially long) Matter commissioning in the background.
    // The view polls `commission_status` until it finishes, so this handler
    // can return immediately (no handler-timeout risk).
    session.setHandler('commission', async (pairingCode) => {
      const code = String(pairingCode || '').trim();
      this.commissionState = { state: 'working', message: 'Looking for your Hydraloop…' };
      this.log(`Commissioning Hydraloop with pairing code: ${code}`);
      this.commissionInBackground(session, code);
      return 'started';
    });

    // Polling endpoint used by the pair view.
    session.setHandler('commission_status', async () => {
      return this.commissionState || { state: 'idle' };
    });

    session.setHandler('showView', async (viewId) => {
      this.log(`Pair view changed to: ${viewId}`);
    });
  }

  /**
   * Run the Matter commissioning in the background. Reports progress and
   * the final node id (or an error) both as push events (best effort) and
   * via `this.commissionState`, which the view polls.
   */
  async commissionInBackground(session, code) {
    const emit = (event, data) => {
      try {
        session.emit(event, data);
      } catch (e) {
        /* the pairing session may already be closed */
      }
    };

    // Heartbeat: discovery can take up to 2 minutes; best-effort progress
    // updates (the view also polls, so a dead push channel is not fatal).
    const heartbeat = setInterval(() => {
      emit('progress', 'Still looking for your Hydraloop… commissioning can take up to 2 minutes.');
    }, 10000);

    try {
      const nodeId = await this.matterController.commission(code, {
        onProgress: (msg) => {
          this.log(`Commission progress: ${msg}`);
          this.commissionState = { state: 'working', message: msg };
          emit('progress', msg);
        },
      });
      this.log(`Commissioned node ${nodeId}`);
      this.commissionState = { state: 'done', nodeId: String(nodeId) };
      try {
        await session.emit('commissioned', String(nodeId));
        this.log('Pairing view acknowledged the new Hydraloop');
      } catch (error) {
        this.log(`Node ${nodeId} is commissioned, but the pairing window was closed before the device could be added — open pairing again and use the "Add existing Hydraloop" button`);
      }
    } catch (error) {
      this.log(`Commission failed: ${error.message}`);
      this.commissionState = { state: 'error', message: error.message || String(error) };
      emit('error', error.message || String(error));
    } finally {
      clearInterval(heartbeat);
    }
  }

  async onUninit() {
    if (this.matterController) {
      await this.matterController.stop();
      this.matterController = null;
    }
  }
};
