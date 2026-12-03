// Load into the Matter Server process before it builds its cluster lookup tables.
const { Matter, ClusterModel } = await import(
    import.meta.resolve("@matter/model", "file:///app/package.json")
);

const field = (id, name, type) => ({ tag: "field", id, name, type, conformance: "M" });
const faultFields = () => [
    field(0, "Code", "uint8"),
    field(1, "Name", "string"),
    field(2, "Severity", "uint8"),
];

Matter.children.push(new ClusterModel({
    id: 0xfff1fc04,
    name: "HydraloopFaults",
    classification: "application",
    children: [
        { tag: "attribute", id: 0xfffd, name: "ClusterRevision", type: "ClusterRevision", default: 2 },
        { tag: "datatype", name: "FaultStruct", type: "struct", children: faultFields() },
        {
            tag: "attribute", id: 0, name: "ActiveFaults", type: "list",
            access: "R V", conformance: "M",
            children: [{ tag: "field", name: "entry", type: "FaultStruct" }],
        },
        {
            tag: "event", id: 0, name: "FaultChanged", priority: "info",
            access: "V", conformance: "M",
            children: [...faultFields(), field(3, "Active", "bool")],
        },
        {
            tag: "event", id: 1, name: "CriticalFaultChanged", priority: "critical",
            access: "V", conformance: "O",
            children: [...faultFields(), field(3, "Active", "bool")],
        },
    ],
}));
