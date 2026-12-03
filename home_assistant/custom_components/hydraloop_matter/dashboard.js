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
    ["combined_tank_level", "Cleaning tanks", "empty_cleaning_tanks", "Empty cleaning tanks"],
    ["t3_level", "Reusable water", "empty_reusable_water_tank", "Empty reusable water tank"],
];

const METRICS = [
    ["recycled_today", "Today"],
    ["recycled_week", "This week"],
    ["recycled_month", "This month"],
    ["recycled_total", "Lifetime"],
];

const RECYCLED_HISTORY_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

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
        .status { grid-template-columns: repeat(3, minmax(0, 1fr)); }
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
        .tank-panel { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
        .tank-panel .tank { flex: 1; }
        .drain { padding: 8px 10px; font-size: 13px; }
        .drain:disabled { opacity: .65; cursor: default; }
        #drain-error { color: var(--error-color); padding-top: 6px; }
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
        #recycled-history {
            margin: 8px 0 0; padding: 10px; min-width: 0;
            border: 1px solid var(--edge); border-radius: 12px; background: var(--panel);
        }
        #recycled-history figcaption { font-size: 13px; font-weight: 650; }
        #recycled-history p { margin-top: 6px; }
        #recycled-chart { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 5px 8px; margin-top: 8px; }
        .chart-scale { display: flex; flex-direction: column; justify-content: space-between; text-align: end; }
        .daily-bars {
            display: grid; grid-template-columns: repeat(${RECYCLED_HISTORY_DAYS}, minmax(0, 1fr)); gap: 2px;
            height: 110px; margin: 0; padding: 0; list-style: none;
            border-block: 1px solid var(--edge);
        }
        .daily-bars button {
            display: block; position: relative; width: 100%; height: 100%; padding: 0;
            border: 0; border-radius: 0; background: transparent;
        }
        .daily-bars button::after {
            content: ""; position: absolute; inset: auto 0 0; height: var(--bar-height, 0%);
            border-radius: 3px 3px 0 0; background: var(--aqua);
        }
        .daily-bars button:hover, .daily-bars button:focus-visible { background: color-mix(in srgb, var(--aqua) 15%, transparent); }
        .chart-dates { grid-column: 2; display: flex; justify-content: space-between; }
        .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 10px; }
        .row .value { font-weight: 650; text-align: end; overflow-wrap: anywhere; }
        .health { display: grid; gap: 6px; }
        .health .row { width: 100%; }
        .health .status-value { display: flex; align-items: center; gap: 7px; }
        .fault-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 5px; }
        .fault-list li { padding: 8px 10px; background: var(--panel); border-inline-start: 3px solid var(--edge);
            border-radius: 4px 8px 8px 4px; overflow-wrap: anywhere; }
        .fault-list li[data-severity="critical"], .fault-list li[data-severity="error"] { border-color: var(--error-color, #c82b36); }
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
                <button data-key="cloud_logging"><ha-icon icon="mdi:cloud-upload-outline"></ha-icon>
                    <span><span class="label">Cloud logging</span><strong class="value"></strong></span></button>
                <button data-key="cloud_connected"><ha-icon icon="mdi:cloud-check-outline"></ha-icon>
                    <span><span class="label">Cloud connection</span><strong class="value"></strong></span></button>
                <button data-key="bypass_mode" hidden><ha-icon icon="mdi:water-off-outline"></ha-icon>
                    <span><span class="label">Bypass mode</span><strong class="value"></strong></span></button>
            </section>
            <button class="row" data-key="last_self_cleaning" hidden>
                <span><strong>Recent self-cleaning</strong>
                    <span class="label">Recycling may be temporarily lower while the tanks refill.</span></span>
                <span class="value"></span>
            </button>
            <section id="tank-section" aria-labelledby="tank-title">
                <h3 class="section-title" id="tank-title">Tank levels</h3>
                <div class="tanks">${TANKS.map(([key, title, action, label]) => `
                    <div class="tank-panel" hidden>
                        <button class="tank" data-key="${key}" hidden>
                            <span class="vessel" aria-hidden="true"><span></span></span>
                            <span><span class="label">${title}</span><strong class="reading value"></strong>
                                <span class="reading-sub"></span></span>
                        </button>
                        <button class="drain" data-key="${action}" data-action="${label}" hidden>
                            <span class="value"></span>
                        </button>
                    </div>`).join("")}</div>
                <p id="drain-error" role="alert" hidden></p>
            </section>
            <section id="metrics" aria-labelledby="recycled-title">
                <h3 class="section-title" id="recycled-title">Recycled water</h3>
                <div class="metrics">${METRICS.map(([key, title]) => `
                    <button class="metric" data-key="${key}" hidden>
                        <span class="label">${title}</span><strong class="reading value"></strong>
                    </button>`).join("")}</div>
                <figure id="recycled-history" hidden>
                    <figcaption>Last 30 days</figcaption>
                    <p id="recycled-history-status" class="label" role="status"></p>
                    <div id="recycled-chart" hidden>
                        <div class="chart-scale label" aria-hidden="true"><span></span><span></span></div>
                        <ol class="daily-bars" aria-label="Daily recycled water"></ol>
                        <div class="chart-dates label" aria-hidden="true"><span></span><span></span></div>
                    </div>
                    <p id="recycled-history-reading" class="label" aria-live="polite" hidden></p>
                </figure>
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

// Represent calendar days on a UTC calendar so adding a day is independent of DST.
function calendarDay(formatter, date) {
    const parts = Object.fromEntries(formatter.formatToParts(date).map(({type, value}) => [type, value]));
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
}

function available(state) {
    return state && state.state !== "unknown" && state.state !== "unavailable";
}

function findDevices(entities, devices) {
    const groups = new Map();
    for (const entry of Object.values(entities)) {
        const {device_id: deviceId, translation_key: key, entity_id: id} = entry;
        if (!deviceId || entry.platform !== DOMAIN || !key) continue;
        if (!groups.has(deviceId)) groups.set(deviceId, {});
        groups.get(deviceId)[key] = id;
    }
    return [...groups].map(([id, entities]) => {
        const device = devices[id];
        const name = device?.name_by_user || device?.name || "Hydraloop";
        return {id, name, device, entities};
    }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

class HydraloopDashboard extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({mode: "open"}).innerHTML = TEMPLATE;
        this.fields = Object.fromEntries([...this.shadowRoot.querySelectorAll("button[data-key]")]
            .map((button) => [button.dataset.key, button]));
        this.pendingDrains = new Set();
        this.select = this.shadowRoot.querySelector("select");
        this.select.onchange = () => {
            this.selected = this.select.value;
            this.render();
        };
        this.shadowRoot.addEventListener("click", (event) => {
            const button = event.target.closest("button");
            const entityId = button?.dataset.entity;
            if (entityId && button.dataset.action) {
                this.drain(button.dataset.action, entityId);
                return;
            }
            if (entityId) this.dispatchEvent(new CustomEvent("hass-more-info", {
                detail: {entityId}, bubbles: true, composed: true,
            }));
        });
    }

    connectedCallback() {
        this.refreshRecycledHistory();
        this.recycledHistoryTimer = setInterval(() => {
            this.refreshRecycledHistory();
            this.render();
        }, 5 * 60 * 1000);
    }

    disconnectedCallback() {
        clearInterval(this.recycledHistoryTimer);
        this.recycledHistoryRequest = undefined;
    }

    async drain(action, entityId) {
        if (!window.confirm(action + "?")) return;
        this.pendingDrains.add(entityId);
        this.drainError = undefined;
        this.render();
        try {
            await this.home.callService("button", "press", {entity_id: entityId});
        } catch (error) {
            this.drainError = {entityId, message: error.message || "Unable to start the tank drain."};
        } finally {
            this.pendingDrains.delete(entityId);
            this.render();
        }
    }

    static getStubConfig() { return {}; }

    setConfig(config) {
        if (config.device !== undefined && (typeof config.device !== "string" || !config.device)) {
            throw new Error("device must be a Home Assistant device ID.");
        }
        this.config = config;
        this.render();
    }

    getCardSize() { return this.recycledHistoryEntity ? 15 : 11; }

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

    setRecycledHistoryEntity(entityId, todayId) {
        this.recycledTodayEntity = todayId;
        if (entityId === this.recycledHistoryEntity) return;
        this.recycledHistoryEntity = entityId;
        this.recycledHistoryRequest = undefined;
        this.recycledDailyTotals = undefined;
        this.recycledHistoryFailed = false;
        this.recycledHistorySelection = undefined;
        this.shadowRoot.querySelector("#recycled-history").hidden = !entityId;
        this.refreshRecycledHistory();
    }

    async refreshRecycledHistory() {
        const entityId = this.recycledHistoryEntity;
        if (!this.isConnected || !entityId || this.recycledHistoryRequest) return;
        const request = {};
        this.recycledHistoryRequest = request;
        const {home} = this;
        try {
            const dayFormat = this.recycledDayFormat();
            const today = calendarDay(dayFormat, new Date());
            const first = today - (RECYCLED_HISTORY_DAYS - 1) * DAY_MS;
            // Fetch one extra day to cover midnight in every Home Assistant time zone.
            const result = await home.callWS({
                type: "recorder/statistics_during_period",
                statistic_ids: [entityId], start_time: new Date(first - DAY_MS).toISOString(),
                period: "day", types: ["change"], units: {volume: "L"},
            });
            if (this.recycledHistoryRequest !== request) return;
            this.recycledDailyTotals = new Map((result[entityId] || []).map(({start, change}) =>
                [calendarDay(dayFormat, new Date(start)), change]));
            this.recycledHistoryFailed = false;
        } catch {
            if (this.recycledHistoryRequest === request) this.recycledHistoryFailed = true;
        } finally {
            if (this.recycledHistoryRequest === request) {
                this.recycledHistoryRequest = undefined;
                this.renderRecycledHistory();
            }
        }
    }

    recycledDayFormat() {
        return new Intl.DateTimeFormat("en-CA", {
            timeZone: this.home.config.time_zone, year: "numeric", month: "2-digit", day: "2-digit",
        });
    }

    renderRecycledHistory() {
        if (!this.recycledHistoryEntity) return;
        const dayFormat = this.recycledDayFormat();
        const today = calendarDay(dayFormat, new Date());
        const first = today - (RECYCLED_HISTORY_DAYS - 1) * DAY_MS;
        const todayState = this.home.states[this.recycledTodayEntity];
        const periodStart = Date.parse(todayState?.attributes.period_start);
        const currentDay = Number.isFinite(periodStart) && calendarDay(dayFormat, new Date(periodStart)) === today;
        const liveLiters = available(todayState) && currentDay ? todayState.attributes.recycled_liters : undefined;
        const days = Array.from({length: RECYCLED_HISTORY_DAYS}, (_, index) => {
            const date = first + index * DAY_MS;
            return {date, liters: date === today ? liveLiters : this.recycledDailyTotals?.get(date)};
        });
        const recorded = days.filter(({liters}) => Number.isFinite(liters) && liters >= 0);
        const root = this.shadowRoot;
        const status = root.querySelector("#recycled-history-status");
        root.querySelector("#recycled-chart").hidden = !recorded.length;
        root.querySelector("#recycled-history-reading").hidden = !recorded.length;
        status.textContent = this.recycledHistoryFailed ? "Unable to refresh recycled-water history."
            : !this.recycledDailyTotals ? "Loading recycled-water history…"
                : !recorded.length ? "No daily recycled-water history recorded yet." : "";
        status.hidden = !status.textContent;
        if (recorded.length) this.drawRecycledHistory(days, recorded);
    }

    drawRecycledHistory(days, recorded) {
        const root = this.shadowRoot;
        const language = this.home.locale?.language;
        const dateFormat = new Intl.DateTimeFormat(language, {timeZone: "UTC", month: "short", day: "numeric"});
        const volume = new Intl.NumberFormat(language, {
            style: "unit", unit: "liter", unitDisplay: "short", maximumFractionDigits: 1,
        });
        const peak = Math.max(1, ...recorded.map(({liters}) => liters));
        const reading = root.querySelector("#recycled-history-reading");
        const describe = ({date, liters}) => dateFormat.format(date) + " · " +
            (Number.isFinite(liters) && liters >= 0 ? volume.format(liters) : "No data");
        const [upper, lower] = root.querySelectorAll(".chart-scale span");
        upper.textContent = volume.format(peak);
        lower.textContent = volume.format(0);
        const [first, last] = root.querySelectorAll(".chart-dates span");
        first.textContent = dateFormat.format(days[0].date);
        last.textContent = dateFormat.format(days.at(-1).date);
        const bars = root.querySelector(".daily-bars");
        if (!bars.childElementCount) {
            for (let index = 0; index < days.length; index++) {
                const cell = document.createElement("li");
                const bar = document.createElement("button");
                bar.type = "button";
                cell.append(bar);
                bars.append(cell);
            }
        }
        days.forEach((day, index) => {
            const bar = bars.children[index].firstElementChild;
            const label = describe(day);
            bar.title = label;
            bar.setAttribute("aria-label", label);
            if (Number.isFinite(day.liters) && day.liters >= 0) {
                bar.style.setProperty("--bar-height", Math.max(1, day.liters / peak * 100) + "%");
            } else {
                bar.style.removeProperty("--bar-height");
            }
            bar.onclick = () => {
                this.recycledHistorySelection = day.date;
                reading.textContent = label;
            };
        });
        const selected = days.find(({date}) => date === this.recycledHistorySelection);
        const label = describe(selected || recorded.at(-1));
        if (reading.textContent !== label) reading.textContent = label;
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
            this.setRecycledHistoryEntity(undefined);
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
        const {entities} = group;
        this.visibleIds = Object.keys(this.fields).map((key) => entities[key]).filter(Boolean);
        const state = (key) => home.states[entities[key]];
        const formatted = (key) => state(key) ? home.formatEntityState(state(key)) : "Unavailable";
        const value = (key) => available(state(key)) ? formatted(key) : "Unavailable";
        const update = (key, text) => this.setField(key, entities[key], text);
        const number = new Intl.NumberFormat(home.locale?.language, {maximumFractionDigits: 1});
        const isLocal = available(state("cleaning_status"));
        badge.dataset.connected = Boolean(isLocal);
        badge.textContent = isLocal ? "Matter connected" : "Matter data unavailable";

        for (const key of ["cleaning_status", "cloud_logging", "cloud_connected", "bypass_mode"]) update(key, value(key));

        const lastSelfCleaning = state("last_self_cleaning");
        const cleaningAge = Date.now() - Date.parse(lastSelfCleaning?.state);
        const recentCleaning = cleaningAge >= 0 && cleaningAge < DAY_MS;
        const notice = update("last_self_cleaning", recentCleaning ? home.formatEntityState(lastSelfCleaning) : "");
        notice.hidden = !recentCleaning;

        root.querySelector("#tank-section").hidden = !TANKS.some(([key, , action]) => entities[key] || entities[action]);
        for (const [key, , action, label] of TANKS) {
            const drainState = state(action);
            const pending = this.pendingDrains.has(entities[action]);
            const draining = drainState?.attributes.draining === true;
            const control = update(action, pending ? "Starting drain…" : draining ? "Draining…" : label);
            control.disabled = !drainState || drainState.state === "unavailable" || pending || draining;
            control.parentElement.hidden = !entities[key] && !entities[action];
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

        const error = root.querySelector("#drain-error");
        error.textContent = this.visibleIds.includes(this.drainError?.entityId) ? this.drainError.message : "";
        error.hidden = !error.textContent;

        root.querySelector("#metrics").hidden = !METRICS.some(([key]) => entities[key]);
        for (const [key] of METRICS) update(key, available(state(key)) ? formatted(key) : "—");
        this.setRecycledHistoryEntity(entities.recycled_total, entities.recycled_today);
        this.renderRecycledHistory();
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
        button.classList.toggle("alert", active && faults.some(({severity}) => severity === "critical" || severity === "error"));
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
