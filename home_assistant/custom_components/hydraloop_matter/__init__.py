"""Hydraloop entities on Home Assistant's existing Matter fabric."""

import asyncio
from datetime import timedelta
import logging
from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig

from homeassistant.components.matter.helpers import get_node_device_identifier
from homeassistant.const import Platform
from homeassistant.exceptions import ConfigEntryNotReady, HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .recycled_water import RecycledWaterPeriods
from .tank_levels import PROCESS_TANKS, TANK

DOMAIN = "hydraloop_matter"
PLATFORMS = [Platform.SENSOR, Platform.BINARY_SENSOR, Platform.SWITCH, Platform.EVENT, Platform.BUTTON]
FAULTS = 0xFFF1FC04
FAULT_PATH = f"1/{FAULTS}/0"
DIAGNOSTICS = 0xFFF1FC01
CLEANING = 0xFFF1FC02
RECYCLED_WATER = 0xFFF1FC07
RECYCLED_WATER_PATH = f"1/{RECYCLED_WATER}/0"
CLOUD = 0x0006
CLOUD_PATH = f"3/{CLOUD}/0"
ON_OFF = CLOUD
BYPASS_DEVICE_TYPE = 0xFFF10004
VALVE = 0x0081
VALVE_STATE = 4


async def async_setup(hass, config):
    scripts = {"tank-details.js": "1.3.1", "dashboard.js": "1.9.0"}
    await hass.http.async_register_static_paths([
        StaticPathConfig(f"/{DOMAIN}/{script}", str(Path(__file__).with_name(script)), True)
        for script in scripts
    ])
    for script, version in scripts.items():
        add_extra_js_url(hass, f"/{DOMAIN}/{script}?v={version}")
    return True


def matter_client(hass, entry_id):
    entries = hass.config_entries.async_loaded_entries("matter")
    return next((e.runtime_data.adapter.matter_client for e in entries if e.entry_id == entry_id), None)


class HydraloopCoordinator(DataUpdateCoordinator):
    """Batch local reads, including the ECU's on-demand connection diagnostics."""

    def __init__(self, hass, entry):
        super().__init__(hass, logging.getLogger(__name__), name="Hydraloop",
                         config_entry=entry, update_interval=timedelta(seconds=30))
        self.node_id = entry.data["node_id"]
        self.matter_entry = entry.data["matter_entry"]
        self.fabric = entry.data["fabric"]
        self.identifier = None
        self.recycled_water = RecycledWaterPeriods()

    def client(self):
        client = matter_client(self.hass, self.matter_entry)
        if not client or not client.server_info or client.server_info.compressed_fabric_id != self.fabric:
            raise HomeAssistantError("The configured Matter fabric is unavailable")
        return client

    async def _async_update_data(self):
        try:
            client = self.client()
            self.identifier = get_node_device_identifier(client.server_info, self.node_id)
            async with asyncio.timeout(20):
                data = await client.read_attribute(self.node_id, [
                    "*/29/0", "*/29/1", f"*/{TANK}/0", f"*/{PROCESS_TANKS}/*", FAULT_PATH,
                    f"1/{CLEANING}/*", f"1/{DIAGNOSTICS}/*", f"*/{ON_OFF}/0",
                    RECYCLED_WATER_PATH, f"*/{VALVE}/{VALVE_STATE}",
                ])
        except Exception as err:
            raise UpdateFailed(f"Could not read Hydraloop node {self.node_id}: {err}") from err
        total = data.get(RECYCLED_WATER_PATH)
        if type(total) is int and 0 <= total <= 0xFFFFFFFF:
            registry = er.async_get(self.hass)
            unique_id = f"{self.identifier[1]}-{RECYCLED_WATER_PATH}"
            entity_id = registry.async_get_entity_id("sensor", DOMAIN, unique_id)
            try:
                data.update(await self.recycled_water.async_update(self.hass, entity_id, total))
            except Exception:
                self.logger.debug("Could not calculate recycled water period totals", exc_info=True)
        return data

    def supports(self, path):
        endpoint, cluster, _ = path.split("/")
        return int(cluster) in (self.data.get(f"{endpoint}/29/1") or [])


async def async_setup_entry(hass, entry):
    coordinator = HydraloopCoordinator(hass, entry)
    await coordinator.async_config_entry_first_refresh()
    if not coordinator.supports(f"1/{CLEANING}/0"):
        raise ConfigEntryNotReady("Hydraloop controller cluster is unavailable")
    if not coordinator.supports(FAULT_PATH):
        raise ConfigEntryNotReady("Update the ECU firmware to expose the Hydraloop faults cluster")
    registry = er.async_get(hass)
    for endpoint in (4, 7, 8):
        unique_id = f"{coordinator.identifier[1]}-{endpoint}/69/0"
        entity_id = registry.async_get_entity_id("binary_sensor", DOMAIN, unique_id)
        if entity_id and registry.async_get(entity_id).config_entry_id == entry.entry_id:
            registry.async_remove(entity_id)
    entry.runtime_data = coordinator
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass, entry):
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
