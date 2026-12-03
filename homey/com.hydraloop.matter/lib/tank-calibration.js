'use strict';

/**
 * Pressure-to-volume calibration for the Hydraloop process tanks (T1 + T2).
 *
 * Ported from the Home Assistant integration (home_assistant/
 * custom_components/hydraloop_matter/tank_levels.py). The Hydraloop
 * dashboard measures the tank at 0 L, 25 L, then every 5 L up to 185 L, and
 * the same measurements were logged against the tank pressure for each
 * hardware profile; between measurement points the volume is linearly
 * interpolated.
 */

const PROFILES = {
  V1_5: [
    0, 56, 76, 95, 114, 133, 152, 171, 191, 210,
    230, 249, 267, 285, 304, 322, 341, 359, 377, 395,
    412, 429, 447, 464, 482, 499, 515, 533, 550, 568,
    585, 603, 621, 645
  ],
  V2_0: [
    0, 57, 80, 102, 123, 145, 165, 188, 209, 231,
    251, 271, 291, 311, 330, 349, 368, 388, 407, 427,
    446, 464, 482, 502, 521, 539, 559, 577, 596, 615,
    634, 654, 674, 703
  ],
};

// Measured volumes: 0, then 25 L .. 185 L in 5 L steps (34 points).
const LITERS = [0, ...Array.from({ length: 33 }, (_, index) => 25 + index * 5)];

/**
 * Upper end of the dashboard's leveled scale, per profile (the pressure the
 * dashboard treats as the 100 % reference for the T1 + T2 tank).
 */
const FULL_PRESSURE = {
  V1_5: 590,
  V2_0: 596,
};

/**
 * Convert a tank pressure to liters by linear interpolation.
 * The pressure axis is the calibration profile; the volume axis is LITERS.
 *
 * @param {string} profile One of PROFILES (V1_5 / V2_0).
 * @param {number} pressure Tank pressure.
 * @returns {number} Volume in liters (2-decimal floor, 0 below the first point).
 */
function liters(profile, pressure) {
  const points = PROFILES[profile];
  if (!points) return NaN;

  // bisect_left: first index with points[upper] >= pressure
  let upper = 0;
  while (upper < points.length && points[upper] < pressure) upper += 1;
  if (upper === 0) return 0;
  if (upper === points.length) return LITERS[LITERS.length - 1];

  const fraction = (pressure - points[upper - 1]) / (points[upper] - points[upper - 1]);
  const volume = LITERS[upper - 1] + fraction * (LITERS[upper] - LITERS[upper - 1]);
  // 2-decimal floor
  return Math.floor(volume * 100 + 0.5) / 100;
}

/**
 * Round a liter value to 1 decimal place (ROUND_HALF_UP), like the dashboard.
 *
 * @param {number} value Liters.
 * @returns {number}
 */
function displayLiters(value) {
  if (!Number.isFinite(value)) return null;
  return Math.floor(value * 10 + 0.5) / 10;
}

/**
 * Read a non-negative integer attribute from the attribute data map
 * (`endpoint/cluster/attribute` keys). Returns null when absent or invalid,
 * matching the Python `type(value) is int and value >= 0` check.
 */
function readInt(data, key) {
  const value = data[key];
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Compute the process tank readings for one or both tank sides.
 *
 * @param {object} data Attribute map keyed by `endpoint/cluster/attribute`.
 * @param {number[]} endpoints Process-tank endpoints, e.g. [6] or [6, 8].
 * @param {string} profile Calibration profile (V1_5 / V2_0).
 * @returns {{ percent: number|null, details: object }}
 *   percent      - combined T1+T2 percent (0-100) when leveled data is
 *                  available for all endpoints, else null.
 *   details      - per-tank percent / estimated liters / leveled values.
 */
function tankReadings(data, endpoints, profile) {
  const minimum = liters(profile, 80);
  const maximum = liters(profile, FULL_PRESSURE[profile]);

  const details = {};
  const percentages = {};
  const volumes = [];

  for (const endpoint of endpoints) {
    const suffix = endpoints.length > 1 ? (endpoint === 6 ? '_a' : '_b') : '';
    const ratio = readInt(data, `${endpoint}/${CLUSTER_PROCESS_TANKS}/${PROCESS_TANK_ATTRIBUTES.volumeRatio}`);

    for (let index = 0; index < 2; index += 1) {
      const tank = index === 0 ? 't1' : 't2';
      const percent = readInt(data, `${endpoint - 1 + index}/${CLUSTER_TANKS}/${TANK_ATTRIBUTES.condition}`);
      const pressure = readInt(data, `${endpoint}/${CLUSTER_PROCESS_TANKS}/${PROCESS_TANK_ATTRIBUTES.t1Pressure + index}`);

      details[`${tank}${suffix}_percent`] =
        percent !== null && percent <= 100 ? percent : null;

      let volume = null;
      // Python parity: `if pressure is not None and ratio:` - a ratio of 0
      // means no split data at all, so both estimates stay null.
      if (pressure !== null && ratio > 0) {
        // T1 gets the first 100 parts of the split, T2 gets `ratio` parts.
        const share = (index === 0 ? 100 : ratio) / (100 + ratio);
        volume = displayLiters(liters(profile, pressure) * share);
      }
      details[`${tank}${suffix}_estimated_liters`] = volume;
    }

    const leveled = readInt(data, `${endpoint}/${CLUSTER_PROCESS_TANKS}/${PROCESS_TANK_ATTRIBUTES.leveledT2}`);
    if (leveled !== null) {
      const volume = liters(profile, leveled);
      volumes.push(volume);
      percentages[endpoint] = Math.max(0, Math.min(100, Math.floor(((volume - minimum) * 100) / (maximum - minimum) + 0.5)));
      if (suffix) {
        details[`leveled${suffix}_liters`] = displayLiters(volume);
        details[`leveled${suffix}_percent`] = percentages[endpoint];
      }
    }
  }

  if (volumes.length === endpoints.length) {
    details.leveled_liters = displayLiters(volumes.reduce((sum, volume) => sum + volume, 0));
  }

  let percent = Object.prototype.hasOwnProperty.call(percentages, 6) ? percentages[6] : null;
  if (percent !== null && Object.prototype.hasOwnProperty.call(percentages, 8)) {
    // H600: average of both sides (rounded up at a half).
    percent = Math.floor((percent + percentages[8] + 1) / 2);
  }

  return { percent, details };
}

const CLUSTER_PROCESS_TANKS = 0xfff1fc05;
const CLUSTER_TANKS = 0x0079;
const TANK_ATTRIBUTES = { condition: 0 };
const PROCESS_TANK_ATTRIBUTES = { t1Pressure: 0, t2Pressure: 1, leveledT2: 2, volumeRatio: 3 };

/**
 * T3 (lower/storage tank) pressure-to-liter calibration, per hardware
 * profile. Ported from the HDM backend `T3LevelsService` (measured
 * pressure → liter curves) and `TANK_HEIGHT_PROFILES` (usable window).
 *
 * Profile keys combine the device type (H300/H600) and the hardware
 * version (V1_5/V2_0):
 *   - `V1_5`   hardware (1.4/1.5) → H300_V1_5
 *   - `V2_0` + H300               → H300_V2_0
 *   - `V2_0` + H600               → H600_V2_0
 */
const T3_PROFILES = {
  H300_V1_5: {
    pressure: [0, 68, 76, 125, 176, 225, 275, 323, 365, 401, 437, 472, 516, 564],
    liters: [0, 8, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120],
  },
  H300_V2_0: {
    pressure: [0, 59, 82, 105, 127, 151, 175, 198, 221, 243, 267, 290, 313, 334, 356, 376, 393, 410, 426, 444, 461, 478, 495, 514, 535, 553, 574],
    liters: [0, 4.5, 9, 13.5, 18, 22.5, 27, 31.5, 36, 40.5, 45, 49.5, 54, 58.5, 63, 67.5, 72, 76.5, 81, 85.5, 90, 94.5, 99, 103.5, 108, 112.5, 117],
  },
  H600_V2_0: {
    pressure: [0, 58, 74, 93, 112, 132, 155, 179, 203, 228, 253, 280, 307, 334, 356, 376, 394, 412, 430, 448, 466, 484, 502, 522, 543, 564, 587, 613, 707],
    liters: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 240, 250, 260, 270, 280],
  },
};

/**
 * Usable T3 pressure window per profile, from `TANK_HEIGHT_PROFILES`:
 * `tank3Min` (backwash/bottom allowance) and `tank3DashboardFull` (the
 * pressure the dashboard treats as the 100 % reference).
 */
const T3_WINDOW = {
  H300_V1_5: { min: 87, full: 510 },
  H300_V2_0: { min: 87, full: 530 },
  H600_V2_0: { min: 87, full: 530 },
};

/**
 * Linear interpolation of the T3 pressure → liters curve.
 *
 * @param {string} profile One of T3_PROFILES.
 * @param {number} pressure Tank pressure.
 * @returns {number} Liters (2-decimal), clamped to the curve's range.
 */
function t3PressureToLiters(profile, pressure) {
  const curve = T3_PROFILES[profile];
  if (!curve) return NaN;
  const { pressure: xs, liters: ys } = curve;

  if (pressure <= xs[0]) return ys[0];
  if (pressure >= xs[xs.length - 1]) return ys[ys.length - 1];

  let upper = 1;
  while (upper < xs.length && xs[upper] < pressure) upper += 1;
  const fraction = (pressure - xs[upper - 1]) / (xs[upper] - xs[upper - 1]);
  const value = ys[upper - 1] + fraction * (ys[upper] - ys[upper - 1]);
  return Math.floor(value * 100 + 0.5) / 100;
}

/**
 * Convert the T3 fill percentage (as reported by the Matter device) to the
 * total water in the tank, in liters.
 *
 * The percentage spans the usable window `[min, max]` (liters), so:
 *   liters = min + percent × (max - min) / 100
 *
 * @param {string} profile One of T3_PROFILES (e.g. `H600_V2_0`).
 * @param {number} percent Fill percentage 0-100.
 * @returns {number|null} Total liters (1-decimal), or null when invalid.
 */
function t3Volume(profile, percent) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return null;
  const clamped = Math.max(0, Math.min(100, percent));
  const window = T3_WINDOW[profile];
  if (!window) return null;
  const min = t3PressureToLiters(profile, window.min);
  const max = t3PressureToLiters(profile, window.full);
  if (Number.isNaN(min) || Number.isNaN(max) || max <= min) return null;
  return displayLiters(min + (clamped / 100) * (max - min));
}

/**
 * Map the app's `tank_profile` setting + tank model to a T3 profile key.
 *   - `V1_5`                → H300_V1_5 (older 1.4/1.5 hardware is H300)
 *   - `V2_0` + H300         → H300_V2_0
 *   - `V2_0` + H600         → H600_V2_0
 *
 * @param {string} tankProfile The `tank_profile` setting (V1_5 / V2_0).
 * @param {string} tankModel   The T3 tank model (H300 / H600).
 * @returns {string|null} A T3_PROFILES key, or null when unknown.
 */
function t3ProfileKey(tankProfile, tankModel) {
  const profile = tankProfile === 'V1_5' ? 'H300_V1_5' : null;
  if (profile) return profile;
  if (tankProfile !== 'V2_0') return null;
  const model = tankModel === 'H600' ? 'H600_V2_0' : 'H300_V2_0';
  return T3_PROFILES[model] ? model : null;
}

module.exports = {
  PROFILES,
  FULL_PRESSURE,
  T3_PROFILES,
  T3_WINDOW,
  t3Volume,
  t3ProfileKey,
  t3PressureToLiters,
  liters,
  displayLiters,
  tankReadings,
};
