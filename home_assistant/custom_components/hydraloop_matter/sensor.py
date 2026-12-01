"""Tank, recycled water, cleaning and connection diagnostic sensors."""

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.helpers import entity_registry as er
from homeassistant.const import EntityCategory, MAX_LENGTH_STATE_STATE, PERCENTAGE, UnitOfVolume

from . import CLEANING, DIAGNOSTICS, FAULT_PATH, PROCESS_TANKS, RECYCLED_WATER, TANK
from .faults import decode_fault, fault_summary
from .entity import HydraloopEntity
from .tank_levels import tank_readings

DIAGNOSTIC_NAMES = (
    "Last connection error", "Connection attempts", "Last attempt start",
    "Last attempt completion", "Connection phase", "Free internal RAM",
    "Largest free RAM block", "Free RAM before connection", "Largest block before connection",
    "Last transport error", "Minimum RAM during connection", "Failed allocation size",
    "Failed allocation capabilities", "Cloud logging endpoint RAM",
)


class HydraloopSensor(HydraloopEntity, SensorEntity):
    @property
    def native_value(self):
        return self.value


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
        super().__init__(coordinator, FAULT_PATH, "Active faults")
        self._attr_unique_id += "-summary"

    @property
    def faults(self):
        faults = super().faults
        if faults is None:
            return None
        priority = {"error": 0, "warning": 1}
        return sorted(faults, key=lambda fault: (priority.get(fault["severity"], 2), fault["code"]))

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

    def __init__(self, coordinator, attribute, name):
        super().__init__(coordinator, f"1/{RECYCLED_WATER}/{attribute}", name)
        self._attr_state_class = SensorStateClass.TOTAL if attribute == 0 else SensorStateClass.TOTAL_INCREASING

    @property
    def native_value(self):
        value = self.value
        return value if type(value) is int and 0 <= value <= 0xFFFFFFFF else None

    @property
    def available(self):
        return super().available and self.native_value is not None


class CombinedTankSensor(HydraloopSensor):
    _attr_native_unit_of_measurement = PERCENTAGE
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_icon = "mdi:water-percent"

    def __init__(self, coordinator, endpoints, profile):
        super().__init__(coordinator, f"6/{PROCESS_TANKS}/2", "T1 + T2 level")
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
    cleaning = HydraloopSensor(coord, f"1/{CLEANING}/0", "Cleaning status")
    cleaning._attr_icon = "mdi:water-sync"
    entities = [cleaning,
                FaultCountSensor(coord, FAULT_PATH, "Fault count"), ActiveFaultsSensor(coord)]
    if coord.supports(f"1/{RECYCLED_WATER}/0"):
        names = ("Total recycled water", "Recycled water today",
                 "Recycled water this week", "Recycled water this month")
        entities.extend(RecycledWaterSensor(coord, attr, name) for attr, name in enumerate(names))
    process_endpoints = [ep for ep in (6, 8) if coord.supports(f"{ep}/{PROCESS_TANKS}/2")]
    registry = er.async_get(hass)
    new_combined = False
    if 6 in process_endpoints:
        combined = CombinedTankSensor(coord, process_endpoints, entry.options.get("tank_profile", "V2_0"))
        new_combined = not registry.async_get_entity_id("sensor", entry.domain, combined.unique_id)
        entities.append(combined)
    for endpoint, name in ((2, "T3 tank level"), (5, "T1 tank level"), (6, "T2 tank level"),
                           (7, "T1 tank level B"), (8, "T2 tank level B")):
        path = f"{endpoint}/{TANK}/0"
        if coord.supports(path):
            tank = TankSensor(coord, path, name)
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
    for attr, name in enumerate(DIAGNOSTIC_NAMES, start=2):
        sensor = HydraloopSensor(coord, f"1/{DIAGNOSTICS}/{attr}", name)
        sensor._attr_entity_category = EntityCategory.DIAGNOSTIC
        if attr in (4, 5):
            sensor._attr_native_unit_of_measurement = "ms"
        elif attr in (7, 8, 9, 10, 12, 13, 15):
            sensor._attr_native_unit_of_measurement = "B"
        entities.append(sensor)
    async_add_entities(entities)
