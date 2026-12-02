import SwiftUI
import simd
import Workbench3DKit

/// What the Cabinet Builder sheet is doing: a new cabinet, or editing one (by group id).
enum CabinetSheet: Identifiable, Equatable {
    case new
    case edit(Int)
    var id: String {
        switch self {
        case .new: "new"
        case .edit(let i): "edit-\(i)"
        }
    }
}

extension Editor {
    /// Shop → Cabinet Builder…, or Edit Cabinet… when a cabinet (or a part of one) is selected.
    var selectedCabinet: Group? {
        for g in selectedGroups { if let c = CabinetBuilder.cabinet(containing: g) { return c } }
        return CabinetBuilder.cabinet(containing: context)
    }

    /// Build a new cabinet next to what's already in the model (wall cabinets at 54").
    func buildCabinet(_ r: CabinetRecipe) {
        let b = doc.bounds
        let z = r.type == .wall ? 54.0 : 0
        let origin = b.isEmpty ? V3(0, 0, z) : V3(b.max.x, max(0, b.min.y), z)
        let parent = context
        do {
            let cab = try perform("Build \(r.name)") { try CabinetBuilder.insert(r, into: doc, parent: parent, at: origin) }
            select(Selection(groups: [cab.id]))
            zoomExtents()
            showToast("\(r.name) built: \(cab.children.count) parts. Shop → Cut List lays them out on sheets.")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    func rebuildCabinet(_ id: Int, _ r: CabinetRecipe) {
        guard let cab = doc.findGroup(id) else { return }
        let old = cab.name
        do {
            try perform("Edit \(old)") {
                try CabinetBuilder.build(into: cab, doc: doc, recipe: r)
                cab.name = r.name
            }
            select(Selection(groups: [id]))
            showToast("Rebuilt as \(r.name).")
        } catch {
            showToast(error.localizedDescription)
        }
    }
}

/// The Cabinet Builder: type a cabinet's sizes and see its parts; Build makes it in the model.
/// Same recipes as the web app's Cabinet Builder (Workbench3DKit/CabinetBuilder.swift).
struct CabinetBuilderView: View {
    let editor: Editor
    let mode: CabinetSheet
    @Environment(\.dismiss) private var dismiss
    @AppStorage("cabinet.last") private var lastJSON = ""
    @State private var r = CabinetRecipe.defaults(.base)

    private var units: UnitSettings { editor.doc.units }
    private func f(_ x: Double) -> String { Units.format(x, units: units) }

    var body: some View {
        let problems = CabinetBuilder.validate(r)
        VStack(spacing: 0) {
            Form {
                Section {
                    Picker("Type", selection: Binding(get: { r.type }, set: { if $0 != r.type { r = r.switched(to: $0) } })) {
                        ForEach(CabinetRecipe.Kind.allCases, id: \.self) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                }
                Section("Size (outside)") {
                    HStack(spacing: Space.lg) {
                        LengthField(label: "Width", value: $r.width, units: units)
                        LengthField(label: "Depth", value: $r.depth, units: units)
                        LengthField(label: "Height", value: $r.height, units: units)
                    }
                }
                Section("Material") {
                    HStack(spacing: Space.lg) {
                        LengthField(label: "Sheet", value: $r.thickness, units: units)
                        LengthField(label: "Back", value: $r.backThickness, units: units)
                        TextField("Material", text: Binding(get: { r.material }, set: { r.material = $0; r.backMaterial = $0 }))
                            .frame(maxWidth: 160)
                    }
                }
                Section("Inside and doors") {
                    HStack(spacing: Space.lg) {
                        Stepper("Shelves: \(r.shelves)", value: $r.shelves, in: 0...12)
                        Picker("Doors", selection: $r.doors) { ForEach(0...2, id: \.self) { Text("\($0)").tag($0) } }
                            .fixedSize()
                        LengthField(label: "Door gap", value: $r.reveal, units: units)
                    }
                    if r.type != .wall {
                        HStack(spacing: Space.lg) {
                            LengthField(label: "Toe kick", value: $r.toeKickHeight, units: units)
                            LengthField(label: "set back", value: $r.toeKickDepth, units: units)
                        }
                    }
                    if r.type == .base {
                        Toggle("Stretchers instead of a top (for a countertop)", isOn: $r.stretchers)
                    }
                }
                Section(problems.isEmpty ? "\(r.name): \(CabinetBuilder.parts(r).count) parts" : "Can't build this yet") {
                    if problems.isEmpty {
                        ForEach(partLines, id: \.name) { line in
                            HStack {
                                Text("\(line.count)").monospacedDigit().frame(width: 24, alignment: .trailing)
                                Text(line.name)
                                Spacer()
                                Text(line.size).monospacedDigit()
                                Text(line.stock).foregroundStyle(.secondary).frame(width: 110, alignment: .trailing)
                            }
                        }
                    } else {
                        ForEach(problems, id: \.self) { Label($0, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
                    }
                }
            }
            .formStyle(.grouped)
            Divider()
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(isEditing ? "Rebuild Cabinet" : "Build Cabinet") {
                    lastJSON = (try? String(data: JSONEncoder().encode(r), encoding: .utf8)) ?? ""
                    if case .edit(let id) = mode { editor.rebuildCabinet(id, r) } else { editor.buildCabinet(r) }
                    dismiss()
                }
                .keyboardShortcut(.defaultAction)
                .buttonStyle(.borderedProminent)
                .disabled(!problems.isEmpty)
            }
            .padding(Space.md)
        }
        .frame(minWidth: 680, idealWidth: 720, minHeight: 600, idealHeight: 680)
        .onAppear(perform: start)
        .noInitialFocus()
    }

    private var isEditing: Bool { if case .edit = mode { true } else { false } }

    private func start() {
        if case .edit(let id) = mode, let rec = CabinetBuilder.recipe(of: editor.doc.findGroup(id)) {
            r = rec
        } else if let data = lastJSON.data(using: .utf8), let last = try? JSONDecoder().decode(CabinetRecipe.self, from: data) {
            r = last
        }
    }

    /// Parts counted by component, with size (L × W × T) and stock.
    private var partLines: [(name: String, count: Int, size: String, stock: String)] {
        var order: [String] = []
        var lines: [String: (name: String, count: Int, size: String, stock: String)] = [:]
        for p in CabinetBuilder.parts(r) {
            let name = p.component ?? p.name
            let d = [p.size.x, p.size.y, p.size.z].sorted()
            if lines[name] == nil {
                order.append(name)
                lines[name] = (name, 0, "\(f(d[2])) × \(f(d[1])) × \(f(d[0]))", p.stock)
            }
            lines[name]!.count += 1
        }
        return order.map { lines[$0]! }
    }
}
