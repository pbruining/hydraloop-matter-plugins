"""Tank, recycled water, cleaning and connection diagnostic sensors."""

from datetime import UTC, datetime

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.helpers import entity_registry as er
from homeassistant.const import EntityCategory, MAX_LENGTH_STATE_STATE, PERCENTAGE, UnitOfVolume

from . import CLEANING, DIAGNOSTICS, FAULT_PATH, PROCESS_TANKS, RECYCLED_WATER, RECYCLED_WATER_PATH, TANK
from .faults import decode_fault, fault_summary
from .entity import HydraloopEntity
from .recycled_water import PERIOD_KEYS
from .tank_levels import tank_readings

DIAGNOSTIC_KEYS = (
    "last_connection_error", "connection_attempts", "last_attempt_start",
    "last_attempt_completion", "connection_phase", "free_internal_ram",
    "largest_free_ram_block", "free_ram_before_connection", "largest_block_before_connection",
    "last_transport_error", "minimum_ram_during_connection", "failed_allocation_size",
    "failed_allocation_capabilities", "cloud_logging_endpoint_ram",
)


class HydraloopSensor(HydraloopEntity, SensorEntity):
    @property
    def native_value(self):
        return self.value


class LastSelfCleaningSensor(HydraloopSensor):
    _attr_device_class = SensorDeviceClass.TIMESTAMP
    _attr_icon = "mdi:water-sync"

    @property
    def native_value(self):
        timestamp = self.value
        if type(timestamp) is int and 0 < timestamp <= 0xFFFFFFFF:
            return datetime.fromtimestamp(timestamp, UTC)
        return None


class FaultListSensor(HydraloopSensor):
    @property
    def faults(self):
        if not isinstance(self.value, list):
            return None
        faults = [decode_fault(item) for item in self.value]
        if any(fault is None for fault in faults):
            return None
        return faults

    @property
    def available(self):
        return super().available and self.faults is not None

    @property
    def extra_state_attributes(self):
        return {"active_faults": self.faults}


class ActiveFaultsSensor(FaultListSensor):
    def __init__(self, coordinator):
        super().__init__(coordinator, FAULT_PATH, "active_faults")
        self._attr_unique_id += "-summary"

    @property
    def faults(self):
        faults = super().faults
        if faults is None:
            return None
        priority = {"critical": 0, "error": 1, "warning": 2}
        return sorted(faults, key=lambda fault: (priority.get(fault["severity"], 3), fault["code"]))

    @property
    def native_value(self):
        faults = self.faults
        return fault_summary(faults, MAX_LENGTH_STATE_STATE) if faults is not None else None

    @property
    def icon(self):
        if not self.available:
            return "mdi:help-circle-outline"
        return "mdi:alert-circle-outline" if self.faults else "mdi:check-circle-outline"


class FaultCountSensor(FaultListSensor):
    """Keep the original numeric entity ID, state and attributes for automations."""

    _attr_entity_category = EntityCategory.DIAGNOSTIC

    @property
    def native_value(self):
        faults = self.faults
        return len(faults) if faults is not None else None


class TankSensor(HydraloopSensor):
    _attr_icon = "mdi:cup-water"
    _attr_native_unit_of_measurement = PERCENTAGE
    _attr_state_class = SensorStateClass.MEASUREMENT

    @property
    def native_value(self):
        value = self.value
        return value if type(value) is int and 0 <= value <= 100 else None

    @property
    def available(self):
        return super().available and self.native_value is not None


class RecycledWaterSensor(HydraloopSensor):
    _attr_device_class = SensorDeviceClass.WATER
    _attr_native_unit_of_measurement = UnitOfVolume.LITERS

    _attr_state_class = SensorStateClass.TOTAL

    def __init__(self, coordinator):
        super().__init__(coordinator, RECYCLED_WATER_PATH, "recycled_total")

    @property
    def native_value(self):
        value = self.value
        return value if type(value) is int and 0 <= value <= 0xFFFFFFFF else None

    @property
    def available(self):
        return super().available and self.native_value is not None


class RecycledWaterPeriodSensor(HydraloopSensor):
    _attr_device_class = SensorDeviceClass.WATER
    _attr_native_unit_of_measurement = UnitOfVolume.LITERS
    _attr_state_class = SensorStateClass.TOTAL_INCREASING

    def __init__(self, coordinator, index, key):
        # Retain registry IDs and history for the existing Home Assistant period sensors.
        super().__init__(coordinator, f"1/{RECYCLED_WATER}/{index}", key)
        self.path = key

    @property
    def native_value(self):
        return self.value[0] if self.value is not None else None

    @property
    def extra_state_attributes(self):
        if self.value is None:
            return None
        liters, start = self.value
        return {"recycled_liters": liters, "period_start": start.isoformat()}


class CombinedTankSensor(HydraloopSensor):
    _attr_native_unit_of_measurement = PERCENTAGE
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_icon = "mdi:water-percent"

    def __init__(self, coordinator, endpoints, profile):
        super().__init__(coordinator, f"6/{PROCESS_TANKS}/2", "combined_tank_level")
        self.endpoints = endpoints
        self.profile = profile

    @property
    def readings(self):
        return tank_readings(self.coordinator.data, self.endpoints, self.profile)

    @property
    def native_value(self):
        return self.readings[0]

    @property
    def extra_state_attributes(self):
        return {**self.readings[1], "custom_ui_more_info": "hydraloop-tank-details"}


async def async_setup_entry(hass, entry, async_add_entities):
    coord = entry.runtime_data
    cleaning = HydraloopSensor(coord, f"1/{CLEANING}/0", "cleaning_status")
    cleaning._attr_icon = "mdi:water-sync"
    entities = [cleaning,
                FaultCountSensor(coord, FAULT_PATH, "fault_count"), ActiveFaultsSensor(coord)]
    last_self_cleaning = f"1/{CLEANING}/1"
    if last_self_cleaning in coord.data:
        entities.append(LastSelfCleaningSensor(coord, last_self_cleaning, "last_self_cleaning"))
    if coord.supports(RECYCLED_WATER_PATH):
        entities.append(RecycledWaterSensor(coord))
        entities.extend(RecycledWaterPeriodSensor(coord, index, key)
                        for index, key in enumerate(PERIOD_KEYS, start=1))
    process_endpoints = [ep for ep in (6, 8) if coord.supports(f"{ep}/{PROCESS_TANKS}/2")]
    registry = er.async_get(hass)
    new_combined = False
    if 6 in process_endpoints:
        combined = CombinedTankSensor(coord, process_endpoints, entry.options.get("tank_profile", "V2_0"))
        new_combined = not registry.async_get_entity_id("sensor", entry.domain, combined.unique_id)
        entities.append(combined)
    for endpoint, key in ((2, "t3_level"), (5, "t1_level"), (6, "t2_level"),
                          (7, "t1_level_b"), (8, "t2_level_b")):
        path = f"{endpoint}/{TANK}/0"
        if coord.supports(path):
            tank = TankSensor(coord, path, key)
            if endpoint in (7, 8):
                # Preserve existing H600 entity IDs and history across the endpoint move.
                tank._attr_unique_id = f"{coord.identifier[1]}-{endpoint + 2}/{TANK}/0"
            if endpoint != 2:
                grouped = (6 if endpoint in (5, 6) else 8) in process_endpoints
                if grouped:
                    tank._attr_entity_category = EntityCategory.DIAGNOSTIC
                    tank._attr_entity_registry_visible_default = False
                entity_id = registry.async_get_entity_id("sensor", entry.domain, tank.unique_id)
                if entity_id and (existing := registry.async_get(entity_id)):
                    if grouped and new_combined and existing.hidden_by is None:
                        registry.async_update_entity(entity_id, hidden_by=er.RegistryEntryHider.INTEGRATION)
                    elif not grouped and existing.hidden_by == er.RegistryEntryHider.INTEGRATION:
                        registry.async_update_entity(entity_id, hidden_by=None)
            entities.append(tank)
    for attr, key in enumerate(DIAGNOSTIC_KEYS, start=2):
        sensor = HydraloopSensor(coord, f"1/{DIAGNOSTICS}/{attr}", key)
        sensor._attr_entity_category = EntityCategory.DIAGNOSTIC
        if attr in (4, 5):
            sensor._attr_native_unit_of_measurement = "ms"
        elif attr in (7, 8, 9, 10, 12, 13, 15):
            sensor._attr_native_unit_of_measurement = "B"
        entities.append(sensor)
    async_add_entities(entities)
