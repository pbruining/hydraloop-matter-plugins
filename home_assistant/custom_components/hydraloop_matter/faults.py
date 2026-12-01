"""Decode the Hydraloop controller's vendor-defined Matter fault structure."""

SEVERITIES = {1: "error", 2: "warning", 3: "silent_problem"}
DISPLAY_NAMES = {
    1: "UV lamp fault",
    2: "Water transfer to the storage tank failed",
    104: "Water leak",
}


def fault_summary(faults, max_length):
    """Keep the full list in attributes even when the entity state is too short."""
    if not faults:
        return "No active faults"
    labels = []
    for fault in faults:
        severity = str(fault["severity"]).replace("_", " ").capitalize()
        labels.append(f"{severity}: {fault['display_name']}")
    summary = " · ".join(labels)
    if len(summary) <= max_length:
        return summary
    for shown in range(len(labels) - 1, 0, -1):
        summary = " · ".join(labels[:shown]) + f" (+{len(labels) - shown} more)"
        if len(summary) <= max_length:
            return summary
    suffix = f" (+{len(labels) - 1} more)" if len(labels) > 1 else ""
    return labels[0][:max_length - len(suffix) - 1] + "…" + suffix


def decode_fault(data):
    if not isinstance(data, dict):
        return None
    # Attributes use TLV tag keys. The server relays events with named fields.
    code, name, severity = (data.get(str(tag), data.get(key)) for tag, key in
                            enumerate(("code", "name", "severity")))
    if type(code) is not int or not isinstance(name, str) or type(severity) is not int:
        return None
    return {"code": code, "name": name, "display_name": DISPLAY_NAMES.get(code, name),
            "severity": SEVERITIES.get(severity, severity)}
