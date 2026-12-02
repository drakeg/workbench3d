import Foundation
import simd

// Cabinet Builder: a frameless cabinet from a few numbers. A port of src/core/cabinetBuilder.ts,
// so a recipe builds the same parts in the web app and the Mac app, and a cabinet made in one can
// be edited in the other (the recipe is stored on the group as the `cabinet` attribute).

public struct CabinetRecipe: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, CaseIterable, Sendable {
        case base, wall, tall
        public var title: String {
            switch self {
            case .base: "Base cabinet"
            case .wall: "Wall cabinet"
            case .tall: "Tall cabinet"
            }
        }
    }
    public var type: Kind
    public var width: Double
    public var depth: Double
    public var height: Double
    public var thickness: Double
    public var backThickness: Double
    public var shelves: Int
    public var doors: Int
    public var toeKickHeight: Double
    public var toeKickDepth: Double
    public var stretchers: Bool
    public var reveal: Double
    public var material: String
    public var backMaterial: String

    public static func defaults(_ k: Kind) -> CabinetRecipe {
        switch k {
        case .base:
            CabinetRecipe(type: .base, width: 24, depth: 24, height: 34.5, thickness: 0.75, backThickness: 0.25, shelves: 1, doors: 1,
                          toeKickHeight: 4, toeKickDepth: 3, stretchers: true, reveal: 0.125, material: "Plywood", backMaterial: "Plywood")
        case .wall:
            CabinetRecipe(type: .wall, width: 30, depth: 12, height: 30, thickness: 0.75, backThickness: 0.25, shelves: 2, doors: 2,
                          toeKickHeight: 0, toeKickDepth: 0, stretchers: false, reveal: 0.125, material: "Plywood", backMaterial: "Plywood")
        case .tall:
            CabinetRecipe(type: .tall, width: 24, depth: 24, height: 84, thickness: 0.75, backThickness: 0.25, shelves: 4, doors: 2,
                          toeKickHeight: 4, toeKickDepth: 3, stretchers: false, reveal: 0.125, material: "Plywood", backMaterial: "Plywood")
        }
    }

    /// The same recipe as another type: that type's sizes, this recipe's materials.
    public func switched(to k: Kind) -> CabinetRecipe {
        var r = CabinetRecipe.defaults(k)
        r.thickness = thickness
        r.backThickness = backThickness
        r.material = material
        r.backMaterial = backMaterial
        return r
    }

    public var name: String {
        func n(_ v: Double) -> String { v == v.rounded() ? String(Int(v)) : fraction(v).replacingOccurrences(of: "\"", with: "") }
        return "\(type.title) \(n(width)) × \(n(depth)) × \(n(height))"
    }
}

public struct CabinetPart: Sendable {
    public var name: String
    public var component: String?
    public var at: V3
    public var size: V3
    public var material: String
    public var stock: String
}

/// 0.75 -> 3/4", 1.5 -> 1 1/2", to the nearest 1/16".
func fraction(_ n: Double) -> String {
    let sixteenths = Int((n * 16).rounded())
    let whole = sixteenths / 16
    var num = sixteenths % 16, den = 16
    while num != 0 && num % 2 == 0 { num /= 2; den /= 2 }
    var s = whole != 0 ? "\(whole)" : ""
    if num != 0 { s += (whole != 0 ? " " : "") + "\(num)/\(den)" }
    return (s.isEmpty ? "0" : s) + "\""
}

public enum CabinetBuilder {
    static let stretcher = 4.0
    static let shelfSetback = 0.5
    static let shelfClearance = 1.0 / 32

    /// Problems that make the recipe impossible; empty when it can be built.
    public static func validate(_ r: CabinetRecipe) -> [String] {
        var out: [String] = []
        for (k, v) in [("Width", r.width), ("Depth", r.depth), ("Height", r.height), ("Thickness", r.thickness), ("BackThickness", r.backThickness)] {
            if !v.isFinite || v <= 0 { out.append("\(k) must be more than 0.") }
        }
        if !out.isEmpty { return out }
        if r.thickness > 2 { out.append("Sheet thickness over 2\" is unusual; check the units.") }
        if r.width < 2 * r.thickness + 2 { out.append("Width must be at least \(fraction(2 * r.thickness + 2)) (two sides plus 2\").") }
        if r.depth < r.backThickness + 4 { out.append("Depth must be at least \(fraction(r.backThickness + 4)).") }
        let kick = r.type == .wall ? 0 : r.toeKickHeight
        if kick < 0 || r.toeKickDepth < 0 { out.append("Toe kick sizes can’t be negative.") }
        if r.type != .wall && r.toeKickDepth >= r.depth - r.backThickness - 2 { out.append("The toe kick is set back deeper than the cabinet.") }
        let inside = r.height - kick - 2 * r.thickness
        if inside < 2 { out.append("Height is too small for the toe kick and the top and bottom panels.") }
        if r.shelves < 0 { out.append("Shelves must be a whole number, 0 or more.") }
        else if Double(r.shelves) * (r.thickness + 2) > inside { out.append("\(r.shelves) shelves don't fit in \(fraction(max(0, inside))) of inside height.") }
        if ![0, 1, 2].contains(r.doors) { out.append("Doors must be 0, 1 or 2.") }
        if r.reveal < 0 || r.reveal > 1 { out.append("Door gap must be between 0 and 1\".") }
        if r.doors > 0 && (r.width - 2 * r.reveal - Double(r.doors - 1) * r.reveal) / Double(r.doors) < 2 { out.append("The doors would be under 2\" wide.") }
        return out
    }

    /// The parts, carcass front-left-bottom corner at the origin; doors hang in front (negative y).
    public static func parts(_ r: CabinetRecipe) -> [CabinetPart] {
        let t = r.thickness, bt = r.backThickness
        let kick = r.type == .wall ? 0 : r.toeKickHeight
        let z0 = kick, hc = r.height - kick, inW = r.width - 2 * t, inD = r.depth - bt
        let sheet = "\(fraction(t)) \(r.material.lowercased())"
        let backStock = "\(fraction(bt)) \(r.backMaterial.lowercased())"
        let m = r.material
        var p: [CabinetPart] = []
        func add(_ name: String, _ comp: String?, _ at: V3, _ size: V3, _ mat: String? = nil, _ stock: String? = nil) {
            p.append(CabinetPart(name: name, component: comp, at: at, size: size, material: mat ?? m, stock: stock ?? sheet))
        }
        add("Left side", "Side", V3(0, 0, z0), V3(t, r.depth, hc))
        add("Right side", "Side", V3(r.width - t, 0, z0), V3(t, r.depth, hc))
        add("Bottom", nil, V3(t, 0, z0), V3(inW, inD, t))
        if r.type == .base && r.stretchers {
            add("Front stretcher", "Stretcher", V3(t, 0, z0 + hc - t), V3(inW, stretcher, t))
            add("Back stretcher", "Stretcher", V3(t, inD - stretcher, z0 + hc - t), V3(inW, stretcher, t))
        } else {
            add("Top", nil, V3(t, 0, z0 + hc - t), V3(inW, inD, t))
        }
        add("Back", nil, V3(t, inD, z0), V3(inW, bt, hc), r.backMaterial, backStock)
        let opening = hc - 2 * t
        if r.shelves > 0 {
            for i in 1...r.shelves {
                let z = z0 + t + opening * Double(i) / Double(r.shelves + 1) - t / 2
                add(r.shelves == 1 ? "Shelf" : "Shelf \(i)", "Shelf", V3(t + shelfClearance, shelfSetback, z),
                    V3(inW - 2 * shelfClearance, inD - shelfSetback, t))
            }
        }
        if kick > 0 {
            let pd = r.depth - bt - r.toeKickDepth
            add("Toe kick", "Plinth rail", V3(t, r.toeKickDepth, 0), V3(inW, t, kick))
            add("Plinth back rail", "Plinth rail", V3(t, r.toeKickDepth + pd - t, 0), V3(inW, t, kick))
            add("Left plinth end", "Plinth end", V3(0, r.toeKickDepth, 0), V3(t, pd, kick))
            add("Right plinth end", "Plinth end", V3(r.width - t, r.toeKickDepth, 0), V3(t, pd, kick))
        }
        if r.doors > 0 {
            let g = max(0, r.reveal)
            let dw = (r.width - g - Double(r.doors - 1) * g) / Double(r.doors)
            for i in 0..<r.doors {
                add(r.doors == 1 ? "Door" : i == 0 ? "Left door" : "Right door", "Door",
                    V3(g / 2 + Double(i) * (dw + g), -t, z0 + g / 2), V3(dw, t, hc - g))
            }
        }
        return p
    }

    private static func box(_ s: V3) -> Mesh {
        let mesh = Mesh()
        if let f = mesh.addPolygon([V3(0, 0, 0), V3(s.x, 0, 0), V3(s.x, s.y, 0), V3(0, s.y, 0)]) { _ = mesh.pushPull(f, -s.z) }
        return mesh
    }

    /// Fill `cabinet` with the recipe's parts, replacing what it held. Throws a readable error for
    /// an impossible recipe. Call inside an undo step.
    public static func build(into cabinet: Group, doc: WBDocument, recipe r: CabinetRecipe) throws {
        let problems = validate(r)
        if !problems.isEmpty { throw NSError(domain: "Workbench3D", code: 1, userInfo: [NSLocalizedDescriptionKey: problems.joined(separator: " ")]) }
        for c in cabinet.children { cabinet.remove(c) }
        cabinet.mesh = Mesh()
        var firsts: [String: Group] = [:]
        for part in parts(r) {
            let g = doc.newGroup(part.name)
            if let comp = part.component, let first = firsts[comp] {
                g.mesh = first.mesh.copy()
                g.componentId = first.componentId
            } else {
                g.mesh = box(part.size)
                for id in Array(g.mesh.faces.keys) { g.mesh.faces[id]?.color = part.name == "Back" ? "#c9ad7c" : "#d9bd8c" }
                if let comp = part.component {
                    let def = ComponentDef(id: doc.nextItemId, name: comp)
                    doc.nextItemId += 1
                    doc.components.append(def)
                    g.componentId = def.id
                    firsts[comp] = g
                }
            }
            g.matrix = .translation(part.at)
            g.attributes = ["material": .string(part.material), "stock": .string(part.stock)]
            cabinet.add(g)
        }
        if let data = try? JSONEncoder().encode(r), let v = try? JSONDecoder().decode(JSONValue.self, from: data) {
            cabinet.attributes["cabinet"] = v
        }
        pruneUnusedComponents(doc)
    }

    /// A new cabinet group in `parent` at `origin`.
    @discardableResult
    public static func insert(_ r: CabinetRecipe, into doc: WBDocument, parent: Group? = nil, at origin: V3 = .zero) throws -> Group {
        let problems = validate(r)
        if !problems.isEmpty { throw NSError(domain: "Workbench3D", code: 1, userInfo: [NSLocalizedDescriptionKey: problems.joined(separator: " ")]) }
        let cab = doc.newGroup(r.name)
        cab.matrix = .translation(origin)
        // in the model first, so its components count as used
        (parent ?? doc.root).add(cab)
        try build(into: cab, doc: doc, recipe: r)
        return cab
    }

    /// The recipe a cabinet group was built from (by either app), if it was.
    public static func recipe(of g: Group?) -> CabinetRecipe? {
        guard let v = g?.attributes["cabinet"], let data = try? JSONEncoder().encode(v),
              let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let kind = (raw["type"] as? String).flatMap(CabinetRecipe.Kind.init(rawValue:)) else { return nil }
        // fill anything missing from the type's defaults, as the web app does
        var merged = (try? JSONSerialization.jsonObject(with: JSONEncoder().encode(CabinetRecipe.defaults(kind)))) as? [String: Any] ?? [:]
        for (k, x) in raw { merged[k] = x }
        guard let full = try? JSONSerialization.data(withJSONObject: merged) else { return nil }
        return try? JSONDecoder().decode(CabinetRecipe.self, from: full)
    }

    /// The cabinet a group belongs to (itself or a parent), if any.
    public static func cabinet(containing g: Group?) -> Group? {
        var x = g
        while let c = x {
            if recipe(of: c) != nil { return c }
            x = c.parent
        }
        return nil
    }

    public static func pruneUnusedComponents(_ doc: WBDocument) {
        let used = Set(doc.root.all.compactMap(\.componentId))
        doc.components.removeAll { !used.contains($0.id) }
    }
}

extension WBDocument {
    /// Whether `reparent(_:to:)` would do anything: not into itself, its own contents, its
    /// current parent, or a copy of the same component.
    public func canReparent(_ g: Group, to newParent: Group) -> Bool {
        guard let old = g.parent, old !== newParent, g !== newParent, !g.isAncestor(of: newParent) else { return false }
        if let cid = g.componentId {
            var p: Group? = newParent
            while let x = p {
                if x.componentId == cid { return false }
                p = x.parent
            }
        }
        return true
    }

    /// Move `g` into `newParent` without moving it in the world. Changing a component copy's
    /// contents updates its other copies. A port of reparent in src/core/document.ts.
    @discardableResult
    public func reparent(_ g: Group, to newParent: Group) -> Bool {
        guard canReparent(g, to: newParent), let old = g.parent else { return false }
        let world = g.worldMatrix
        old.remove(g)
        newParent.add(g)
        g.matrix = newParent.worldMatrix.inverse * world
        for a in [old, newParent] {
            var p: Group? = a
            while let x = p {
                if x.componentId != nil {
                    syncComponent(from: x)
                    break
                }
                p = x.parent
            }
        }
        return true
    }
}
