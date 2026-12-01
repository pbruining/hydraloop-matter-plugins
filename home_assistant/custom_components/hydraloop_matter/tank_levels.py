"""Hydraloop dashboard's leveled T2 calibration and per-tank pressure estimates."""

from bisect import bisect_left
from math import floor
from decimal import Decimal, ROUND_HALF_UP

TANK = 0x0079
PROCESS_TANKS = 0xFFF1FC05

# T1T2LevelsService measured 0 L, 25 L, then 5 L steps through 185 L.
PROFILES = {
    "V1_5": (0, 56, 76, 95, 114, 133, 152, 171, 191, 210, 230, 249, 267, 285, 304,
             322, 341, 359, 377, 395, 412, 429, 447, 464, 482, 499, 515, 533, 550,
             568, 585, 603, 621, 645),
    "V2_0": (0, 57, 80, 102, 123, 145, 165, 188, 209, 231, 251, 271, 291, 311, 330,
             349, 368, 388, 407, 427, 446, 464, 482, 502, 521, 539, 559, 577, 596,
             615, 634, 654, 674, 703),
}
LITERS = (0, *range(25, 186, 5))
FULL_PRESSURE = {"V1_5": 590, "V2_0": 596}


def liters(profile, pressure):
    points = PROFILES[profile]
    upper = bisect_left(points, pressure)
    if upper == 0:
        return 0
    if upper == len(points):
        return LITERS[-1]
    fraction = (pressure - points[upper - 1]) / (points[upper] - points[upper - 1])
    volume = LITERS[upper - 1] + fraction * (LITERS[upper] - LITERS[upper - 1])
    return floor(volume * 100 + 0.5) / 100


def display_liters(value):
    """One decimal place, including the dashboard's half-up rounding."""
    return float(Decimal(value).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def tank_readings(data, endpoints, profile):
    def reading(endpoint, cluster, attr):
        value = data.get(f"{endpoint}/{cluster}/{attr}")
        return value if type(value) is int and value >= 0 else None

    minimum = liters(profile, 80)
    maximum = liters(profile, FULL_PRESSURE[profile])
    details = {}
    percentages = {}
    volumes = []
    for endpoint in endpoints:
        suffix = ("_a" if endpoint == 6 else "_b") if len(endpoints) > 1 else ""
        ratio = reading(endpoint, PROCESS_TANKS, 3)
        for index, tank in enumerate(("t1", "t2")):
            percent = reading(endpoint - 1 + index, TANK, 0)
            pressure = reading(endpoint, PROCESS_TANKS, index)
            details[f"{tank}{suffix}_percent"] = percent if percent is not None and percent <= 100 else None
            volume = None
            if pressure is not None and ratio:
                share = (100 if index == 0 else ratio) / (100 + ratio)
                volume = display_liters(liters(profile, pressure) * share)
            details[f"{tank}{suffix}_estimated_liters"] = volume
        leveled = reading(endpoint, PROCESS_TANKS, 2)
        if leveled is not None:
            volume = liters(profile, leveled)
            volumes.append(volume)
            percentages[endpoint] = max(0, min(100, floor((volume - minimum) * 100 / (maximum - minimum) + 0.5)))
            if suffix:
                details[f"leveled{suffix}_liters"] = display_liters(volume)
                details[f"leveled{suffix}_percent"] = percentages[endpoint]
    details["leveled_liters"] = display_liters(sum(volumes)) if len(volumes) == len(endpoints) else None
    percent = percentages.get(6)
    if percent is not None and 8 in percentages:
        percent = (percent + percentages[8] + 1) // 2
    return percent, details
