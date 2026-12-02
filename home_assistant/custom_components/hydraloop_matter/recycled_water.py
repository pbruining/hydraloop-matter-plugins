"""Calendar-period recycling volumes derived from the recorded lifetime meter."""

from bisect import bisect_right
from datetime import timedelta
import math

from homeassistant.components.recorder import get_instance, history
from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT, UnitOfVolume
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import VolumeConverter

PERIOD_KEYS = ("recycled_today", "recycled_week", "recycled_month")


def _recorded_baselines(hass, entity_id, starts, now):
    states = history.get_significant_states(
        hass, starts[0], now, [entity_id], include_start_time_state=True
    ).get(entity_id, ())
    samples = []
    for state in states:
        unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT, UnitOfVolume.LITERS)
        if unit not in VolumeConverter.VALID_UNITS:
            continue
        try:
            liters = VolumeConverter.convert(float(state.state), unit, UnitOfVolume.LITERS)
        except ValueError:
            continue
        if math.isfinite(liters) and liters >= 0:
            samples.append((state.last_updated.timestamp(), liters))

    sample_times = [timestamp for timestamp, _ in samples]
    baselines = {}
    for start in starts:
        index = bisect_right(sample_times, start.timestamp()) - 1
        if index >= 0:
            baselines[start] = samples[index][1]

    if len(baselines) == len(starts):
        return baselines

    # Older boundaries can outlive event history. Recorder retains hourly meter readings.
    rows = statistics_during_period(
        hass, starts[0] - timedelta(days=1), now, {entity_id}, "hour",
        {"volume": UnitOfVolume.LITERS}, {"state"},
    ).get(entity_id, ())
    hourly = [(row["end"], row["state"]) for row in rows if row.get("state") is not None]
    hourly_times = [timestamp for timestamp, _ in hourly]
    for start in starts:
        if start in baselines:
            continue
        index = bisect_right(hourly_times, start.timestamp()) - 1
        if index >= 0:
            baselines[start] = hourly[index][1]
        else:
            # Start counting with the earliest recorded reading when a period predates setup.
            earliest = min(hourly[:1] + samples[:1], default=None)
            if earliest is not None:
                baselines[start] = earliest[1]
    return baselines


class RecycledWaterPeriods:
    """Cache each boundary until the Home Assistant calendar rolls over."""

    def __init__(self):
        self.baselines = {}
        self.last_total = None

    async def async_update(self, hass, entity_id, total):
        now = dt_util.now()
        today = now.replace(hour=0, minute=0, second=0, microsecond=0, fold=0)
        starts = (today, today - timedelta(days=today.weekday()), today.replace(day=1))
        baselines = {start: self.baselines[start] for start in starts if start in self.baselines}
        pending = sorted(set(starts) - baselines.keys())
        if pending and entity_id:
            baselines.update(await get_instance(hass).async_add_executor_job(
                _recorded_baselines, hass, entity_id, pending, now,
            ))
        for start in pending:
            baselines.setdefault(start, self.last_total if self.last_total is not None else total)

        # A replaced or reset meter starts a new reading without subtracting previously counted water.
        if self.last_total is not None and total < self.last_total:
            for start in baselines:
                baselines[start] += total - self.last_total
        elif self.last_total is None:
            baselines = {start: min(baseline, total) for start, baseline in baselines.items()}

        self.last_total = total
        self.baselines = baselines
        return {
            key: (max(0, round(total - baselines[start], 3)), start)
            for key, start in zip(PERIOD_KEYS, starts, strict=True)
        }
