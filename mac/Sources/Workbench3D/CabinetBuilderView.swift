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

    /// Several cabinets side by side (a kitchen wall), optionally with matching uppers.
    func buildRun(_ r: CabinetRecipe, widths: [Double], uppers: Bool) {
        let b = doc.bounds
        let origin = b.isEmpty ? V3(0, 0, r.type == .wall ? 54 : 0) : V3(b.max.x, max(0, b.min.y), r.type == .wall ? 54 : 0)
        var wall: CabinetRecipe?
        if uppers && r.type == .base {
            let w = r.switched(to: .wall)
            wall = w
        }
        let parent = context
        do {
            let run = try perform("Build cabinet run") { try CabinetBuilder.insertRun(r, widths: widths, wall: wall, into: doc, parent: parent, at: origin) }
            select(Selection(groups: [run.id]))
            zoomExtents()
            showToast("\(run.children.count) cabinets built. Shop → Cut List gives one cutting plan for the whole run.")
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
    @State private var runText = ""
    @State private var uppers = false

    private var units: UnitSettings { editor.doc.units }
    private func f(_ x: Double) -> String { Units.format(x, units: units) }

    /// Widths typed for a run, or nil when the field is empty; [] when it can't be read.
    private var runWidths: [Double]? {
        let parts = runText.split(whereSeparator: { ",;+".contains($0) }).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if parts.isEmpty { return nil }
        let ws = parts.compactMap { Units.parse($0, units: units) }.filter { $0 > 0 }
        return ws.count == parts.count ? ws : []
    }

    /// A form row: label on the left, the length box on the right.
    private func row(_ label: String, _ value: Binding<Double>, help: String? = nil) -> some View {
        LabeledContent(label) { LengthInput(label: label, value: value, units: units) }
            .help(help ?? "")
    }

    private func shakerBinding(_ key: WritableKeyPath<CabinetRecipe, Double?>, _ fallback: Double) -> Binding<Double> {
        Binding(get: { r[keyPath: key] ?? fallback }, set: { r[keyPath: key] = $0 })
    }

    /// Everything wrong with the recipe, and with each cabinet of a run.
    private var allProblems: [String] {
        var problems = CabinetBuilder.validate(r)
        if let ws = runWidths {
            if ws.isEmpty { problems.append("Run widths must be lengths separated by commas, like 15, 24, 36.") }
            for w in ws {
                var x = r
                x.width = w
                problems += CabinetBuilder.validate(x).map { "\(f(w)): \($0)" }
            }
        }
        return problems
    }

    var body: some View {
        let problems = allProblems
        VStack(spacing: 0) {
            Form {
                Section {
                    Picker("Type", selection: Binding(get: { r.type }, set: { if $0 != r.type { r = r.switched(to: $0) } })) {
                        ForEach(CabinetRecipe.Kind.allCases, id: \.self) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                }
                Section("Size (outside)") {
                    row("Width", $r.width)
                    row("Depth", $r.depth, help: "Carcass depth, not counting the doors")
                    row("Height", $r.height, help: r.type == .wall ? nil : "Including the toe kick")
                }
                Section("Material") {
                    row("Sheet thickness", $r.thickness, help: "3/4\" plywood is often 23/32\"")
                    row("Back thickness", $r.backThickness)
                    // the back follows the carcass until it is given its own material
                    TextField("Material", text: Binding(get: { r.material }, set: {
                        if r.backMaterial == r.material { r.backMaterial = $0 }
                        r.material = $0
                    }))
                    TextField("Back material", text: $r.backMaterial)
                }
                Section("Inside and doors") {
                    Stepper("Shelves: \(r.shelves)", value: $r.shelves, in: 0...12)
                    Picker("Doors", selection: $r.doors) { ForEach(0...2, id: \.self) { Text("\($0)").tag($0) } }
                    if r.doors > 0 { row("Door gap", $r.reveal) }
                    if r.type != .wall {
                        row("Toe kick height", $r.toeKickHeight)
                        row("Toe kick set back", $r.toeKickDepth)
                    }
                    if r.type == .base {
                        Toggle("Stretchers instead of a top (for a countertop)", isOn: $r.stretchers)
                    }
                }
                if r.doors > 0 {
                    Section("Door style") {
                        Picker("Style", selection: Binding(get: { r.isShaker ? "shaker" : "slab" }, set: { r.doorStyle = $0 })) {
                            Text("Slab").tag("slab")
                            Text("Shaker (frame and panel)").tag("shaker")
                        }
                        row("Door thickness", shakerBinding(\.doorThickness, r.thickness))
                        if r.isShaker {
                            row("Stile width", shakerBinding(\.stileWidth, 2.25))
                            row("Rail width", shakerBinding(\.railWidth, 2.25))
                            row("Bottom rail width", shakerBinding(\.bottomRailWidth, r.railWidth ?? 2.25))
                            Stepper("Middle rails: \(r.midRails ?? 0)", value: Binding(get: { r.midRails ?? 0 }, set: { r.midRails = $0 }), in: 0...3)
                            Picker("Rail joint", selection: Binding(get: { r.doorJoint ?? "stub" }, set: { r.doorJoint = $0 })) {
                                Text("Stub tongues").tag("stub")
                                Text("Mortise and tenon").tag("mortise")
                            }
                            if r.doorJoint == "mortise" { row("Tenon length", shakerBinding(\.tenonLength, 1.25)) }
                            row("Panel thickness", shakerBinding(\.panelThickness, 0.25))
                            row("Panel play", shakerBinding(\.panelClearance, 1.0 / 16), help: "Total, so the panel can move with the seasons")
                            row("Groove depth", shakerBinding(\.grooveDepth, 0.375))
                            TextField("Panel material", text: Binding(get: { r.panelMaterial ?? r.material },
                                                                      set: { r.panelMaterial = $0.isEmpty || $0 == r.material ? nil : $0 }))
                            TextField("Frame wood", text: Binding(get: { r.frameMaterial ?? "Poplar" }, set: { r.frameMaterial = $0 }))
                        }
                    }
                }
                if !isEditing {
                    Section("Run (optional)") {
                        TextField("Widths", text: $runText, prompt: Text("15, 24, 36"))
                            .help("Build several cabinets side by side, one per width")
                        if r.type == .base { Toggle("Matching wall cabinets above", isOn: $uppers) }
                    }
                }
                Section(problems.isEmpty ? (runWidths.map { "\($0.count) cabinets side by side (\($0.map(f).joined(separator: " + ")))\(uppers && r.type == .base ? " with uppers" : ""). Parts of the first:" } ?? "\(r.name): \(CabinetBuilder.parts(r).count) parts") : "Can't build this yet") {
                    if problems.isEmpty {
                        ForEach(partLines, id: \.key) { line in
                            HStack {
                                Text("\(line.count)").monospacedDigit().frame(width: 24, alignment: .trailing)
                                Text(line.name)
                                Spacer()
                                Text(line.size).monospacedDigit()
                                Text(line.stock).foregroundStyle(.secondary).frame(width: 110, alignment: .trailing)
                            }
                        }
                        ForEach(CabinetBuilder.notes(r), id: \.self) { Label($0, systemImage: "info.circle").foregroundStyle(.secondary) }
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
                    if case .edit(let id) = mode { editor.rebuildCabinet(id, r) }
                    else if let ws = runWidths, !ws.isEmpty { editor.buildRun(r, widths: ws, uppers: uppers) }
                    else { editor.buildCabinet(r) }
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
    private var partLines: [(key: String, name: String, count: Int, size: String, stock: String)] {
        var order: [String] = []
        var lines: [String: (name: String, count: Int, size: String, stock: String)] = [:]
        var shown = r
        if let ws = runWidths, let first = ws.first { shown.width = first }
        func count(_ name: String, _ size: V3, _ stock: String) {
            let d = [size.x, size.y, size.z].sorted()
            let key = "\(name)|\(f(d[2]))|\(f(d[1]))"
            if lines[key] == nil {
                order.append(key)
                lines[key] = (name, 0, "\(f(d[2])) × \(f(d[1])) × \(f(d[0]))", stock)
            }
            lines[key]!.count += 1
        }
        for p in CabinetBuilder.parts(shown) {
            if let pieces = p.pieces { for piece in pieces { count(piece.name, piece.bounds, piece.stock) } }
            else { count(p.component ?? p.name, p.size, p.stock) }
        }
        return order.map { k in let l = lines[k]!; return (k, l.name, l.count, l.size, l.stock) }
    }
}
