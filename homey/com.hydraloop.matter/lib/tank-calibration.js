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

module.exports = {
  PROFILES,
  FULL_PRESSURE,
  liters,
  displayLiters,
  tankReadings,
};
