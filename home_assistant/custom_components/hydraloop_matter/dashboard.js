// Discover entities using their Home Assistant registry keys so renames preserve the dashboard.
const DOMAIN = "hydraloop_matter";
const DIAGNOSTICS = [
    ["connection_phase", "Connection phase"],
    ["connection_attempts", "Connection attempts"],
    ["last_connection_error", "Last connection error"],
    ["last_transport_error", "Last transport error"],
    ["last_attempt_start", "Last attempt start"],
    ["last_attempt_completion", "Last attempt completion"],
    ["free_internal_ram", "Free internal RAM"],
    ["largest_free_ram_block", "Largest free RAM block"],
    ["free_ram_before_connection", "Free RAM before connection"],
    ["largest_block_before_connection", "Largest block before connection"],
    ["minimum_ram_during_connection", "Minimum RAM during connection"],
    ["failed_allocation_size", "Failed allocation size"],
    ["failed_allocation_capabilities", "Failed allocation capabilities"],
    ["cloud_logging_endpoint_ram", "Cloud logging endpoint RAM"],
];
const PHASES = ["Never attempted", "Connecting", "Connected", "Failed", "Cancelled"];

const TANKS = [
    ["combined_tank_level", "Cleaning tanks"],
    ["t3_level", "Reusable water"],
];

const METRICS = [
    ["recycled_today", "Today"],
    ["recycled_week", "This week"],
    ["recycled_month", "This month"],
    ["recycled_total", "Lifetime"],
];

const TEMPLATE = `
    <style>
        :host { display: block; container-type: inline-size; }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }
        ha-card {
            display: block;
            --aqua: light-dark(#087f77, #70dbcb);
            --blue: light-dark(#286eb7, #8bc2fc);
            --edge: var(--divider-color, #acbfbd);
            --surface: var(--ha-card-background, var(--card-background-color, white));
            --panel: color-mix(in srgb, var(--primary-text-color) 3%, var(--surface));
            color: var(--primary-text-color); overflow: hidden;
        }
        h2, h3, p { margin: 0; }
        h3 { font-size: 15px; font-weight: 650; }
        button, select { font: inherit; color: inherit; }
        button {
            cursor: pointer; text-align: start; border: 1px solid var(--edge);
            border-radius: 12px; background: var(--panel); min-width: 0;
        }
        button:hover { border-color: var(--aqua); }
        button:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid var(--aqua); outline-offset: 3px; }
        ha-icon { --mdc-icon-size: 20px; vertical-align: middle; }
        .hero {
            display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap;
            padding: 22px; color: #effdfa; min-height: 100px;
            background: radial-gradient(ellipse at 98% 175%, #389289 0 42%, transparent 42.5%),
                        radial-gradient(ellipse at 107% 150%, #226d6a 0 58%, transparent 58.5%),
                        linear-gradient(110deg, #102d38, #125457);
        }
        .identity { display: flex; align-items: center; gap: 12px; min-width: 0; }
        .mark { padding: 9px; border-radius: 12px; background: #e4fffa20; color: #a4f2dc; }
        .mark ha-icon { --mdc-icon-size: 26px; }
        h2 { font-size: 24px; font-weight: 700; line-height: 1.15; letter-spacing: -.025em; }
        .identity p { color: #c4e6e2; font-size: 12px; margin-top: 5px; overflow-wrap: anywhere; }
        .badge { display: flex; align-items: center; gap: 6px; white-space: nowrap; border-radius: 24px;
            background: #0e333cd9; padding: 6px 10px; font-size: 12px; font-weight: 550; }
        .badge::before { content: ""; height: 7px; width: 7px; border-radius: 50%; background: #a7bbc3; }
        .badge[data-connected="true"]::before { background: #7ee8b7; }
        select { background: var(--surface); color: var(--primary-text-color); border: 1px solid var(--edge);
            border-radius: 8px; padding: 5px 8px; margin-top: 6px; max-width: 100%; }
        .body { display: grid; gap: 18px; padding: 18px 22px 22px; }
        .status, .tanks, .metrics { display: grid; gap: 8px; }
        .status { grid-template-columns: repeat(4, minmax(0, 1fr)); }
        .tanks { grid-template-columns: repeat(auto-fit, minmax(min(122px, 100%), 1fr)); }
        .metrics { grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(0, 1.4fr); }
        .section-title { margin-bottom: 8px; }
        .status button, .metric { padding: 9px 10px; }
        .status button { display: flex; align-items: flex-start; gap: 7px; }
        .status ha-icon { color: var(--aqua); --mdc-icon-size: 17px; margin-top: 2px; }
        .label, .hint, .reading-sub, .event-time { color: var(--secondary-text-color); font-size: 12px; }
        .status strong, .row strong { display: block; margin-top: 2px; overflow-wrap: anywhere; }
        .tank {
            --water: var(--aqua);
            display: grid; grid-template-columns: 30px minmax(0, 1fr); align-items: center;
            gap: 9px; min-height: 92px; padding: 10px;
        }
        .tank[data-key="t3_level"] { --water: var(--blue); }
        .vessel { position: relative; height: 59px; overflow: hidden; border: 1px solid var(--water);
            border-radius: 8px 8px 12px 12px; background: color-mix(in srgb, var(--water) 12%, var(--surface)); }
        .vessel::after { content: ""; position: absolute; inset: 14px 0 auto auto; width: 6px; height: 1px;
            background: var(--water); box-shadow: 0 14px var(--water), 0 28px var(--water); }
        .vessel span {
            position: absolute; inset: auto 0 0; height: var(--level, 0%);
            border-radius: 40% 40% 0 0 / 3px 4px 0 0;
            background: linear-gradient(145deg, color-mix(in srgb, var(--water) 62%, #a5eae2), var(--water));
            transition: height 450ms ease;
        }
        .vessel[data-unknown="true"] { border-color: var(--edge); opacity: .65; }
        .reading { display: block; margin: 2px 0; font-size: 20px; line-height: 1.1;
            font-weight: 700; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
        .metric .reading { margin-top: 5px; }
        .metric[data-key="recycled_total"] { background: color-mix(in srgb, var(--aqua) 12%, var(--surface)); }
        .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 10px; }
        .row .value { font-weight: 650; text-align: end; overflow-wrap: anywhere; }
        .health { display: grid; gap: 6px; }
        .health .row { width: 100%; }
        .health .status-value { display: flex; align-items: center; gap: 7px; }
        .fault-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 5px; }
        .fault-list li { padding: 8px 10px; background: var(--panel); border-inline-start: 3px solid var(--edge);
            border-radius: 4px 8px 8px 4px; overflow-wrap: anywhere; }
        .fault-list li[data-severity="error"] { border-color: var(--error-color, #c82b36); }
        .fault-list li[data-severity="warning"] { border-color: var(--warning-color, #d49524); }
        .fault-list strong { margin-inline-end: 8px; }
        .alert { color: var(--error-color, #ba2731); }
        details { border-top: 1px solid var(--edge); padding-top: 10px; }
        summary { font-weight: 650; cursor: pointer; }
        .diagnostics { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); gap: 6px; margin-top: 8px; }
        .device-info { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; margin: 10px 0 2px; }
        .device-info a { color: var(--aqua); }
        @container (max-width: 640px) {
            .metrics { grid-template-columns: repeat(3, minmax(0, 1fr)); }
            .metric[data-key="recycled_total"] {
                grid-column: 1 / -1; display: flex; align-items: baseline; justify-content: space-between; gap: 10px;
            }
        }
        @container (max-width: 555px) {
            .status { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @container (max-width: 380px) {
            .hero { padding: 16px; }
            .body { padding: 14px 16px 16px; }
            .metric .reading { font-size: 17px; }
        }
        @media (prefers-reduced-motion: reduce) { .vessel span { transition: none; } }
    </style>
    <ha-card>
        <header class="hero">
            <div class="identity">
                <div class="mark"><ha-icon icon="mdi:water-sync"></ha-icon></div>
                <div>
                    <h2>Hydraloop</h2>
                    <p id="device-name" hidden></p>
                    <select aria-label="Hydraloop device" hidden></select>
                </div>
            </div>
            <span class="badge" hidden></span>
        </header>
        <p id="empty" class="body">Loading Hydraloop devices…</p>
        <div class="body" id="dashboard" hidden>
            <section class="status" aria-label="Operation">
                <button data-key="cleaning_status"><ha-icon icon="mdi:water-sync"></ha-icon>
                    <span><span class="label">Cleaning status</span><strong class="value"></strong></span></button>
                <button data-key="leak"><ha-icon icon="mdi:water-alert-outline"></ha-icon>
                    <span><span class="label">Leak detector</span><strong class="value"></strong></span></button>
                <button data-key="cloud_logging"><ha-icon icon="mdi:cloud-upload-outline"></ha-icon>
                    <span><span class="label">Cloud logging</span><strong class="value"></strong></span></button>
                <button data-key="cloud_connected"><ha-icon icon="mdi:cloud-check-outline"></ha-icon>
                    <span><span class="label">Cloud connection</span><strong class="value"></strong></span></button>
            </section>
            <section id="tank-section" aria-labelledby="tank-title">
                <h3 class="section-title" id="tank-title">Tank levels</h3>
                <div class="tanks">${TANKS.map(([key, title]) => `
                    <button class="tank" data-key="${key}" hidden>
                        <span class="vessel" aria-hidden="true"><span></span></span>
                        <span><span class="label">${title}</span><strong class="reading value"></strong>
                            <span class="reading-sub"></span></span>
                    </button>`).join("")}</div>
            </section>
            <section id="metrics" aria-labelledby="recycled-title">
                <h3 class="section-title" id="recycled-title">Recycled water</h3>
                <div class="metrics">${METRICS.map(([key, title]) => `
                    <button class="metric" data-key="${key}" hidden>
                        <span class="label">${title}</span><strong class="reading value"></strong>
                    </button>`).join("")}</div>
            </section>
            <section class="health" aria-labelledby="health-title">
                <h3 id="health-title">System health</h3>
                <button class="row" data-key="active_faults" hidden>
                    <span class="status-value"><ha-icon></ha-icon><strong class="value"></strong></span>
                    <span class="hint">Fault history</span>
                </button>
                <ul class="fault-list" hidden></ul>
                <button class="row" data-key="fault_changed" hidden>
                    <span><span class="label">Last fault change</span><strong class="event-label"></strong></span>
                    <time class="event-time"></time>
                </button>
            </section>
            <details>
                <summary>Diagnostics</summary>
                <p class="device-info"><a>Device details</a><span class="label"></span></p>
                <div class="diagnostics">${[["fault_count", "Fault count"], ...DIAGNOSTICS].map(([key, title]) => `
                    <button class="row" data-key="${key}" hidden>
                        <span class="label">${title}</span><span class="value"></span>
                    </button>`).join("")}</div>
            </details>
        </div>
    </ha-card>`;

function available(state) {
    return state && state.state !== "unknown" && state.state !== "unavailable";
}

function findDevices(entities, devices) {
    const groups = new Map();
    const binarySensors = new Map();
    for (const entry of Object.values(entities)) {
        const {device_id: deviceId, translation_key: key, entity_id: id} = entry;
        if (!deviceId) continue;
        if (entry.platform === DOMAIN && key) {
            if (!groups.has(deviceId)) groups.set(deviceId, {});
            groups.get(deviceId)[key] = id;
        } else if (entry.platform === "matter" && id.startsWith("binary_sensor.")) {
            if (!binarySensors.has(deviceId)) binarySensors.set(deviceId, []);
            binarySensors.get(deviceId).push(id);
        }
    }
    return [...groups].map(([id, entities]) => {
        const device = devices[id];
        const name = device?.name_by_user || device?.name || "Hydraloop";
        const leakCandidates = [
            ...(binarySensors.get(id) || []),
            ...(binarySensors.get(device?.via_device_id) || []),
        ];
        return {id, name, device, entities, leakCandidates};
    }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

class HydraloopDashboard extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({mode: "open"}).innerHTML = TEMPLATE;
        this.fields = Object.fromEntries([...this.shadowRoot.querySelectorAll("button[data-key]")]
            .map((button) => [button.dataset.key, button]));
        this.select = this.shadowRoot.querySelector("select");
        this.select.onchange = () => {
            this.selected = this.select.value;
            this.render();
        };
        this.shadowRoot.addEventListener("click", (event) => {
            const entityId = event.target.closest("button")?.dataset.entity;
            if (entityId) this.dispatchEvent(new CustomEvent("hass-more-info", {
                detail: {entityId}, bubbles: true, composed: true,
            }));
        });
    }

    static getStubConfig() { return {}; }

    setConfig(config) {
        if (config.device !== undefined && (typeof config.device !== "string" || !config.device)) {
            throw new Error("device must be a Home Assistant device ID.");
        }
        this.config = config;
        this.render();
    }

    getCardSize() { return 11; }

    getGridOptions() { return {columns: 12, rows: "auto"}; }

    set hass(home) {
        const previous = this.home;
        this.home = home;
        if (!home.entities || !home.devices) return;
        const registryChanged = home.entities !== previous?.entities || home.devices !== previous?.devices;
        if (registryChanged) {
            this.devices = findDevices(home.entities, home.devices);
            this.select.replaceChildren(...this.devices.map(({id, name}) => new Option(name, id)));
        }
        if (registryChanged || home.locale !== previous?.locale || home.config !== previous?.config ||
            this.visibleIds?.some((id) => home.states[id] !== previous.states[id])) this.render();
    }

    setField(key, entity, value) {
        const button = this.fields[key];
        button.hidden = !entity;
        button.dataset.entity = entity || "";
        const field = button.querySelector(".value");
        if (field && field.textContent !== value) field.textContent = value;
        return button;
    }

    render() {
        if (!this.config || !this.devices) return;
        const root = this.shadowRoot;
        const group = this.config.device ? this.devices.find(({id}) => id === this.config.device)
            : this.devices.find(({id}) => id === this.selected) || this.devices[0];
        const empty = root.querySelector("#empty");
        const badge = root.querySelector(".badge");
        const name = root.querySelector("#device-name");
        root.querySelector("#dashboard").hidden = !group;
        empty.hidden = Boolean(group);
        badge.hidden = !group;
        name.hidden = true;
        this.select.hidden = true;
        this.visibleIds = [];
        if (!group) {
            empty.textContent = this.config.device ? "This Hydraloop device was not found."
                : "Set up the Hydraloop Matter integration to see your device.";
            return;
        }
        const {home} = this;
        this.select.hidden = Boolean(this.config.device) || this.devices.length < 2;
        this.select.value = group.id;
        const detail = group.name === "Hydraloop" ? group.device?.serial_number : group.name.replace(/^Hydraloop\s+/i, "");
        name.textContent = detail || "";
        name.hidden = !detail || !this.select.hidden;
        const entities = {...group.entities};
        this.visibleIds = [...Object.keys(this.fields).map((key) => entities[key]).filter(Boolean), ...group.leakCandidates];
        entities.leak = group.leakCandidates.find((id) => home.states[id]?.attributes.device_class === "moisture");
        const state = (key) => home.states[entities[key]];
        const formatted = (key) => state(key) ? home.formatEntityState(state(key)) : "Unavailable";
        const value = (key) => available(state(key)) ? formatted(key) : "Unavailable";
        const update = (key, text) => this.setField(key, entities[key], text);
        const number = new Intl.NumberFormat(home.locale?.language, {maximumFractionDigits: 1});
        const isLocal = available(state("cleaning_status"));
        badge.dataset.connected = Boolean(isLocal);
        badge.textContent = isLocal ? "Matter connected" : "Matter data unavailable";

        for (const key of ["cleaning_status", "cloud_logging", "cloud_connected", "leak"]) update(key, value(key));
        this.fields.leak.classList.toggle("alert", state("leak")?.state === "on");

        root.querySelector("#tank-section").hidden = !TANKS.some(([key]) => entities[key]);
        for (const [key] of TANKS) {
            const tankState = state(key);
            const level = available(tankState) ? Number(tankState.state) : NaN;
            const valid = Number.isFinite(level) && level >= 0 && level <= 100;
            const button = update(key, valid ? number.format(level) + "%" : "—");
            let description = "T3";
            if (key === "combined_tank_level") {
                const liters = tankState?.attributes.leveled_liters;
                description = isLocal ? "Awaiting leveled reading" : "Unavailable";
                if (valid) {
                    description = Number.isFinite(liters) ? number.format(liters) + " L leveled" : "Total volume unavailable";
                }
            }
            button.querySelector(".reading-sub").textContent = description;
            const vessel = button.querySelector(".vessel");
            vessel.dataset.unknown = !valid;
            vessel.style.setProperty("--level", valid ? level + "%" : "0%");
        }

        root.querySelector("#metrics").hidden = !METRICS.some(([key]) => entities[key]);
        for (const [key] of METRICS) update(key, available(state(key)) ? formatted(key) : "—");
        this.renderHealth(entities, state);
        for (const key of ["fault_count", ...DIAGNOSTICS.map(([key]) => key)]) {
            const phase = key === "connection_phase" && available(state(key)) ? PHASES[state(key).state] : undefined;
            update(key, phase ?? value(key));
        }
        const nativeId = group.device?.via_device_id || group.id;
        const device = home.devices[nativeId] || group.device;
        const info = root.querySelector(".device-info");
        info.hidden = !device;
        info.querySelector("a").href = "/config/devices/device/" + encodeURIComponent(nativeId);
        info.querySelector(".label").textContent = [device?.model, device?.sw_version && "Firmware " + device.sw_version]
            .filter(Boolean).join(" · ");
    }

    renderHealth(entities, state) {
        const faultState = state("active_faults");
        const faults = available(faultState) ? faultState.attributes.active_faults : undefined;
        const known = Array.isArray(faults);
        const active = known && faults.length > 0;
        const countLabel = active ? faults.length + (faults.length === 1 ? " active fault" : " active faults") : "No active faults";
        const button = this.setField("active_faults", entities.active_faults, known ? countLabel : "Fault status unavailable");
        let icon = "mdi:help-circle-outline";
        if (known) icon = active ? "mdi:alert-circle-outline" : "mdi:check-circle-outline";
        button.querySelector("ha-icon").setAttribute("icon", icon);
        button.classList.toggle("alert", active && faults.some(({severity}) => severity === "error"));
        const list = this.shadowRoot.querySelector(".fault-list");
        list.hidden = !active;
        if (faultState !== this.previousFaultState) {
            list.replaceChildren(...(active ? faults.map((fault) => {
                const row = document.createElement("li");
                row.dataset.severity = fault.severity;
                const severity = document.createElement("strong");
                const label = String(fault.severity).replaceAll("_", " ");
                severity.textContent = label.charAt(0).toUpperCase() + label.slice(1);
                row.append(severity, " ", fault.display_name || fault.name);
                return row;
            }) : []));
            this.previousFaultState = faultState;
        }

        const event = state("fault_changed");
        const when = Date.parse(event?.state);
        const action = {raised: "Raised", cleared: "Cleared"}[event?.attributes.event_type];
        const fault = event?.attributes.display_name || event?.attributes.name;
        const eventButton = this.setField("fault_changed", entities.fault_changed);
        let eventLabel = event?.state === "unavailable" ? "Unavailable" : "No fault changes recorded";
        if (action && fault) eventLabel = action + " · " + fault;
        eventButton.querySelector(".event-label").textContent = eventLabel;
        const time = eventButton.querySelector("time");
        time.hidden = !Number.isFinite(when);
        if (!time.hidden) {
            time.dateTime = event.state;
            time.textContent = new Intl.DateTimeFormat(this.home.locale?.language, {
                month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
                timeZone: this.home.config.time_zone,
            }).format(when);
        }
    }
}

if (!customElements.get("hydraloop-dashboard")) {
    customElements.define("hydraloop-dashboard", HydraloopDashboard);
    window.customCards = window.customCards || [];
    window.customCards.push({
        type: "hydraloop-dashboard",
        name: "Hydraloop Matter",
        description: "Tank levels, recycled water, faults and controls for your Hydraloop.",
        preview: true,
    });
}
