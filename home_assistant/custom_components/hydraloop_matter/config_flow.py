"""Select a commissioned Hydraloop ECU."""

import voluptuous as vol

from homeassistant import config_entries
from homeassistant.core import callback

from . import CLEANING, DOMAIN


class HydraloopConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    @staticmethod
    @callback
    def async_get_options_flow(config_entry):
        return TankOptionsFlow()

    async def async_step_user(self, user_input=None):
        choices = {}
        for entry in self.hass.config_entries.async_loaded_entries("matter"):
            client = entry.runtime_data.adapter.matter_client
            for node in client.get_nodes():
                attrs = node.node_data.attributes
                if attrs.get("0/40/3") != "Hydraloop" or CLEANING not in attrs.get("1/29/1", []):
                    continue
                fabric = client.server_info.compressed_fabric_id
                key = f"{fabric:016X}-{node.node_id:016X}"
                title = f"Hydraloop {attrs.get('0/40/15') or node.node_id}"
                choices[key] = (title, {"node_id": node.node_id, "matter_entry": entry.entry_id, "fabric": fabric})
        if not choices:
            return self.async_abort(reason="no_devices")
        if user_input and user_input["ecu"] in choices:
            key = user_input["ecu"]
            await self.async_set_unique_id(key)
            self._abort_if_unique_id_configured()
            title, data = choices[key]
            return self.async_create_entry(title=title, data=data)
        return self.async_show_form(step_id="user", data_schema=vol.Schema({
            vol.Required("ecu"): vol.In({key: value[0] for key, value in choices.items()})
        }))


class TankOptionsFlow(config_entries.OptionsFlowWithReload):
    async def async_step_init(self, user_input=None):
        if user_input is not None:
            return self.async_create_entry(data=user_input)
        return self.async_show_form(step_id="init", data_schema=vol.Schema({
            vol.Required("tank_profile", default=self.config_entry.options.get("tank_profile", "V2_0")):
                vol.In({"V2_0": "2.x", "V1_5": "1.4 / 1.5"})
        }))
