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
    /// "slab" (one sheet) or "shaker" (stiles and rails around a panel). Optional, as on the web.
    public var doorStyle: String?
    public var stileWidth: Double?
    public var railWidth: Double?
    public var panelThickness: Double?
    public var grooveDepth: Double?
    public var frameMaterial: String?
    /// Door thickness when it isn't the carcass sheet's.
    public var doorThickness: Double?
    /// Shaker: a taller bottom rail, extra rails across the middle, the panel's sheet and its play.
    public var bottomRailWidth: Double?
    public var midRails: Int?
    public var panelMaterial: String?
    public var panelClearance: Double?
    /// Shaker rails: "stub" tongues in the panel groove, or haunched tenons in mortises ("mortise").
    public var doorJoint: String?
    public var tenonLength: Double?
    // Carcass joinery and drilling, set in the web app. Kept with the recipe; see `webOnly`.
    public var joinery: String?
    public var dadoDepth: Double?
    public var fitClearance: Double?
    public var backJoint: String?
    public var backInset: Double?
    public var shelfMount: String?
    public var hardware: Bool?
    public var hingeSide: String?
    public var hingeInset: Double?

    public var isShaker: Bool { doorStyle == "shaker" }
    /// Shaker sizes with the web app's defaults filled in.
    public struct Shaker: Sendable {
        public var stile, rail, bottomRail, panel, groove, clearance, tenon: Double
        public var midRails: Int
        public var wood, panelMaterial: String
        public var mortise: Bool
    }
    public var shaker: Shaker {
        let rail = railWidth ?? 2.25
        return Shaker(stile: stileWidth ?? 2.25, rail: rail, bottomRail: bottomRailWidth ?? rail, panel: panelThickness ?? 0.25,
                      groove: grooveDepth ?? 0.375, clearance: panelClearance ?? 1.0 / 16, tenon: tenonLength ?? 1.25,
                      midRails: midRails ?? 0, wood: frameMaterial ?? "Poplar", panelMaterial: panelMaterial ?? material,
                      mortise: doorJoint == "mortise")
    }
    public var doorStock: Double { doorThickness ?? thickness }
    var fixedShelves: Bool { shelfMount == "fixed" }

    /// What this recipe asks for that only the web app can build yet. Rebuilding here would lose it.
    public var webOnly: [String] {
        var out: [String] = []
        if joinery == "dado" { out.append("dados in the sides") }
        if backJoint == "rabbet" || backJoint == "groove" { out.append("a \(backJoint!) for the back") }
        if hardware == true { out.append("hinge and shelf-pin drilling") }
        return out
    }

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

    /// The same recipe as another type: that type's sizes, this recipe's materials and door choices.
    public func switched(to k: Kind) -> CabinetRecipe {
        let d = CabinetRecipe.defaults(k)
        var r = self
        r.type = k
        r.width = d.width
        r.depth = d.depth
        r.height = d.height
        r.shelves = d.shelves
        r.doors = d.doors
        r.toeKickHeight = d.toeKickHeight
        r.toeKickDepth = d.toeKickDepth
        r.stretchers = d.stretchers
        r.reveal = d.reveal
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
    /// An assembly (a shaker door): its pieces inside the part.
    public var pieces: [CabinetPiece]? = nil
    /// Inches of edge banding on exposed plywood edges (front edges; all four on slab doors).
    public var edgeBand: Double? = nil
}

/// One piece of an assembly: a union of boxes (position, size) at cutting size.
public struct CabinetPiece: Sendable {
    public var name: String
    public var boxes: [(at: V3, size: V3)]
    public var material: String
    public var stock: String
    /// Grooves, mortises and tenons, as the web app records them (MachiningOp in src/core/joinery.ts).
    public var ops: [JSONValue] = []
    public var bounds: V3 {
        var lo = V3(repeating: .infinity), hi = V3(repeating: -.infinity)
        for b in boxes {
            lo = simd_min(lo, b.at)
            hi = simd_max(hi, b.at + b.size)
        }
        return hi - lo
    }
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
    /// Tenon cut back at the door's outer corner, so the mortise isn't open at the end of the stile.
    static let haunch = 0.5
    /// Room for glue at the bottom of a mortise.
    static let glueSpace = 1.0 / 16

    /// Problems that make the recipe impossible; empty when it can be built.
    public static func validate(_ r: CabinetRecipe) -> [String] {
        var out: [String] = []
        for (k, v) in [("Width", r.width), ("Depth", r.depth), ("Height", r.height), ("Thickness", r.thickness), ("BackThickness", r.backThickness)] {
            if !v.isFinite || v <= 0 { out.append("\(k) must be more than 0.") }
        }
        if !out.isEmpty { return out }
        for (k, v) in [("doorThickness", r.doorThickness), ("bottomRailWidth", r.bottomRailWidth), ("panelClearance", r.panelClearance), ("tenonLength", r.tenonLength),
                       ("reveal", r.reveal), ("toeKickHeight", r.toeKickHeight), ("toeKickDepth", r.toeKickDepth)] as [(String, Double?)] {
            if let v, !v.isFinite { out.append("\(k) isn’t a number.") }
        }
        if !out.isEmpty { return out }
        if !r.webOnly.isEmpty { out.append("This cabinet has \(r.webOnly.joined(separator: " and ")), set in the web app. Edit it there: rebuilding it here would lose them.") }
        if r.backThickness > 1 { out.append("Back thickness over 1\" is unusual; check the units.") }
        if r.depth - r.backThickness < 4 { out.append("The back leaves less than 4\" of inside depth.") }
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
        if r.doors > 0 && r.isShaker {
            let d = r.shaker
            let dw = (r.width - r.reveal - Double(r.doors - 1) * r.reveal) / Double(r.doors)
            let dh = r.height - (r.type == .wall ? 0 : r.toeKickHeight) - r.reveal
            if d.stile <= 0 || d.rail <= 0 || d.bottomRail <= 0 || d.panel <= 0 || d.groove <= 0 { out.append("Stile, rail, panel and groove sizes must be more than 0.") }
            else {
                if dw < 2 * d.stile + 1 { out.append("Shaker doors need to be at least \(fraction(2 * d.stile + 1)) wide for these stiles.") }
                let rails = d.rail * Double(1 + d.midRails) + d.bottomRail
                let tall = rails + 1 + Double(d.midRails)
                if d.midRails < 0 || d.midRails > 3 { out.append("Middle rails must be 0 to 3.") }
                else if dh < tall { out.append("Shaker doors need to be at least \(fraction(tall)) tall for these rails.") }
                if d.clearance < 0 || d.clearance >= 2 * d.groove { out.append("Panel clearance must be less than both grooves together, or the panel falls out.") }
                if d.mortise {
                    if d.tenon <= d.groove { out.append("Tenons must be longer than the \(fraction(d.groove)) groove.") }
                    if d.tenon + glueSpace > d.stile - 0.25 + 1e-9 { out.append("Tenons can be at most \(fraction(d.stile - 0.25 - glueSpace)) long in these stiles.") }
                    if min(d.rail, d.bottomRail) - d.groove - haunch < 0.75 { out.append("The rails are too narrow for haunched tenons.") }
                }
                if d.groove >= min(d.stile, d.rail, d.bottomRail) / 2 { out.append("The groove is too deep for the stiles and rails.") }
                if d.panel >= r.doorStock { out.append("The panel must be thinner than the door frame.") }
            }
        }
        if r.doors > 0, let dt = r.doorThickness, dt <= 0 || dt > 2 { out.append("Door thickness must be more than 0 and at most 2\".") }
        return out
    }

    /// Things to check before cutting, for a recipe that can be built.
    public static func notes(_ r: CabinetRecipe) -> [String] {
        guard validate(r).isEmpty else { return [] }
        var out: [String] = []
        if r.joinery != nil { out.append("Butt joints: the panels need screws, dowels or pocket screws. None are listed.") }
        if r.fixedShelves, r.shelves > 0 { out.append("Fixed shelves without dados need their own fasteners.") }
        if parts(r).contains(where: { ($0.edgeBand ?? 0) > 0 }) { out.append("Edge banding thickness is not taken off part sizes.") }
        if r.doors > 0, r.isShaker, r.shaker.mortise, r.shaker.panel < r.doorStock / 4 {
            out.append("The tenons are as thick as the panel, under a quarter of the frame: thin for a strong joint.")
        }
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
        func add(_ name: String, _ comp: String?, _ at: V3, _ size: V3, _ mat: String? = nil, _ stock: String? = nil, band: Double? = nil) {
            p.append(CabinetPart(name: name, component: comp, at: at, size: size, material: mat ?? m, stock: stock ?? sheet, edgeBand: band))
        }
        add("Left side", "Side", V3(0, 0, z0), V3(t, r.depth, hc), band: hc)
        add("Right side", "Side", V3(r.width - t, 0, z0), V3(t, r.depth, hc), band: hc)
        add("Bottom", nil, V3(t, 0, z0), V3(inW, inD, t), band: inW)
        if r.type == .base && r.stretchers {
            add("Front stretcher", "Stretcher", V3(t, 0, z0 + hc - t), V3(inW, stretcher, t), band: inW)
            add("Back stretcher", "Stretcher", V3(t, inD - stretcher, z0 + hc - t), V3(inW, stretcher, t))
        } else {
            add("Top", nil, V3(t, 0, z0 + hc - t), V3(inW, inD, t), band: inW)
        }
        add("Back", nil, V3(t, inD, z0), V3(inW, bt, hc), r.backMaterial, backStock)
        let opening = hc - 2 * t
        if r.shelves > 0 {
            for i in 1...r.shelves {
                let z = z0 + t + opening * Double(i) / Double(r.shelves + 1) - t / 2
                if r.fixedShelves {
                    add(r.shelves == 1 ? "Shelf" : "Shelf \(i)", "Shelf", V3(t, 0, z), V3(inW, inD, t), band: inW)
                    continue
                }
                add(r.shelves == 1 ? "Shelf" : "Shelf \(i)", "Shelf", V3(t + shelfClearance, shelfSetback, z),
                    V3(inW - 2 * shelfClearance, inD - shelfSetback, t), band: inW - 2 * shelfClearance)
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
            let dt = r.doorStock
            for i in 0..<r.doors {
                add(r.doors == 1 ? "Door" : i == 0 ? "Left door" : "Right door", "Door",
                    V3(g / 2 + Double(i) * (dw + g), -dt, z0 + g / 2), V3(dw, dt, hc - g), nil, "\(fraction(dt)) \(m.lowercased())")
                if r.isShaker { p[p.count - 1].pieces = shakerPieces(r, w: dw, t: dt, h: hc - g) }
                else { p[p.count - 1].edgeBand = 2 * (dw + hc - g) }
            }
        }
        return p
    }

    /// Each rail of a shaker door from the bottom up: where it is, its tongue and its tenon.
    private struct RailSpot {
        var name: String
        var z, width: Double
        var tongue, tenon: (low: Double, high: Double)
    }

    private static func railSpots(_ d: CabinetRecipe.Shaker, h: Double) -> [RailSpot] {
        let gd = d.groove, n = d.midRails
        let opening = (h - d.bottomRail - d.rail * Double(1 + n)) / Double(n + 1)
        var out = [RailSpot(name: "Rail", z: 0, width: d.bottomRail, tongue: (0, d.bottomRail - gd), tenon: (haunch, d.bottomRail - gd))]
        for i in 0..<max(0, n) {
            let z = d.bottomRail + Double(i + 1) * opening + Double(i) * d.rail
            let inner = (low: z + gd, high: z + d.rail - gd)
            out.append(RailSpot(name: "Middle rail", z: z, width: d.rail, tongue: inner, tenon: inner))
        }
        let z = h - d.rail
        out.append(RailSpot(name: "Rail", z: z, width: d.rail, tongue: (z + gd, h), tenon: (z + gd, h - haunch)))
        return out
    }

    /// A shaker door w × t × h, at cutting sizes: two full-height stiles, rails between them with
    /// tongues or tenons into the stiles, and panels floating in the grooves (port of shakerPieces
    /// in src/core/cabinetBuilder.ts).
    public static func shakerPieces(_ r: CabinetRecipe, w: Double, t: Double, h: Double) -> [CabinetPiece] {
        let d = r.shaker
        let s = d.stile, gd = d.groove, pt = d.panel, c = d.clearance
        let y0 = (t - pt) / 2 // grooves are centred in the frame's thickness
        let frame = "\(fraction(t)) \(d.wood.lowercased())"
        let panelStock = "\(fraction(pt)) \(d.panelMaterial.lowercased())"
        let spots = railSpots(d, h: h)
        func op(_ kind: String, _ face: String, depth: Double, length: Double, note: String, from2: (String, Double)? = nil, through: Bool = false) -> JSONValue {
            var o: [String: JSONValue] = ["kind": .string(kind), "face": .string(face), "width": .number(pt), "depth": .number(depth), "length": .number(length),
                                          "from": .string("front face"), "offset": .number(y0), "note": .string(note)]
            if through { o["through"] = .bool(true) }
            if let from2 {
                o["from2"] = .string(from2.0)
                o["offset2"] = .number(from2.1)
            }
            return .object(o)
        }
        func groove(_ face: String, _ length: Double) -> JSONValue { op("groove", face, depth: gd, length: length, note: "panel", through: true) }
        // Operations are listed when the recipe asks for mortises; plain doors stay as they were.
        func stile(_ x: Double) -> CabinetPiece {
            var ops: [JSONValue] = []
            if d.mortise {
                ops.append(groove("inside edge", h))
                for p in spots {
                    ops.append(op("mortise", "inside edge", depth: d.tenon + glueSpace, length: p.tenon.high - p.tenon.low, note: p.name, from2: ("bottom edge", p.tenon.low)))
                }
            }
            return CabinetPiece(name: "Stile", boxes: [(V3(x, 0, 0), V3(s, t, h))], material: d.wood, stock: frame, ops: ops)
        }
        func rail(_ p: RailSpot) -> CabinetPiece {
            let tongue = p.tongue.high - p.tongue.low
            var boxes: [(at: V3, size: V3)] = [(V3(s, 0, p.z), V3(w - 2 * s, t, p.width)),
                                               (V3(s - gd, y0, p.tongue.low), V3(gd, pt, tongue)),
                                               (V3(w - s, y0, p.tongue.low), V3(gd, pt, tongue))]
            var ops: [JSONValue] = []
            if d.mortise {
                let high = p.tenon.high - p.tenon.low
                for x in [s - d.tenon, w - s + gd] { boxes.append((V3(x, y0, p.tenon.low), V3(d.tenon - gd, pt, high))) }
                let middle = p.name == "Middle rail", top = p.z > 0 && !middle
                // measured from the outside edge, so a top and a bottom rail of one width are the same part
                ops = [groove(middle ? "top and bottom edges" : "inside edge", w - 2 * s + 2 * d.tenon),
                       op("tenon", "both ends", depth: d.tenon, length: high, note: middle ? "Stile" : "haunched, \(fraction(gd)) long over the full tongue",
                          from2: (middle ? "bottom edge" : "outside edge", top ? p.z + p.width - p.tenon.high : p.tenon.low - p.z))]
            }
            return CabinetPiece(name: p.name, boxes: boxes, material: d.wood, stock: frame, ops: ops)
        }
        var out = [stile(0), stile(w - s)] + spots.map(rail)
        for i in 0..<(spots.count - 1) {
            let low = spots[i].z + spots[i].width - gd, high = spots[i + 1].z + gd
            out.append(CabinetPiece(name: "Panel", boxes: [(V3(s - gd + c / 2, y0, low + c / 2), V3(w - 2 * s + 2 * gd - c, pt, high - low - c))],
                                    material: d.panelMaterial, stock: panelStock))
        }
        return out
    }

    /// Several boxes in one mesh, kept as separate solids.
    private static func boxes(_ list: [(at: V3, size: V3)]) -> Mesh {
        let out = Mesh()
        for b in list {
            let one = box(b.size)
            var ids: [Int: Int] = [:]
            for (id, p) in one.verts { ids[id] = out.newVertex(p + b.at) }
            for f in one.faces.values { out.addFace(f.outer.map { ids[$0]! }, holes: f.holes.map { $0.map { ids[$0]! } }) }
        }
        return out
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
                for c in first.children {
                    let copy = doc.newGroup(c.name)
                    copy.mesh = c.mesh.copy()
                    copy.matrix = c.matrix
                    copy.attributes = c.attributes
                    g.add(copy)
                }
            } else if let pieces = part.pieces {
                for piece in pieces {
                    let c = doc.newGroup(piece.name)
                    c.mesh = boxes(piece.boxes)
                    for id in Array(c.mesh.faces.keys) { c.mesh.faces[id]?.color = piece.name == "Panel" ? "#c9ad7c" : "#d9bd8c" }
                    c.attributes = ["material": .string(piece.material), "stock": .string(piece.stock)]
                    if !piece.ops.isEmpty {
                        let size = c.mesh.bounds().size
                        c.attributes["machining"] = .object(["size": .array([.number(size.x), .number(size.y), .number(size.z)]), "ops": .array(piece.ops)])
                    }
                    g.add(c)
                }
                if let comp = part.component {
                    let def = ComponentDef(id: doc.nextItemId, name: comp)
                    doc.nextItemId += 1
                    doc.components.append(def)
                    g.componentId = def.id
                    firsts[comp] = g
                }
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
            if part.pieces == nil {
                g.attributes = ["material": .string(part.material), "stock": .string(part.stock)]
                if let b = part.edgeBand { g.attributes["edgeBand"] = .number(b) }
            }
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

    /// A run of cabinets side by side, optionally with matching wall cabinets above (backs flush,
    /// bottoms at `wallBottom`). Port of insertRun in src/core/cabinetBuilder.ts.
    @discardableResult
    public static func insertRun(_ base: CabinetRecipe, widths: [Double], wall: CabinetRecipe? = nil, wallBottom: Double = 54,
                                 into doc: WBDocument, parent: Group? = nil, at origin: V3 = .zero) throws -> Group {
        guard !widths.isEmpty else { throw NSError(domain: "Workbench3D", code: 1, userInfo: [NSLocalizedDescriptionKey: "Give at least one cabinet width."]) }
        var problems: [String] = []
        for w in widths {
            var b = base
            b.width = w
            problems += validate(b).map { "\(fraction(w)) \(base.type.title.lowercased()): \($0)" }
            if var u = wall {
                u.type = .wall
                u.width = w
                problems += validate(u).map { "\(fraction(w)) wall cabinet: \($0)" }
            }
        }
        if !problems.isEmpty { throw NSError(domain: "Workbench3D", code: 1, userInfo: [NSLocalizedDescriptionKey: problems.joined(separator: " ")]) }
        let run = doc.newGroup("Cabinet run " + widths.map { fraction($0).replacingOccurrences(of: "\"", with: "") }.joined(separator: " + "))
        run.matrix = .translation(origin)
        (parent ?? doc.root).add(run)
        var x = 0.0
        for w in widths {
            var b = base
            b.width = w
            try insert(b, into: doc, parent: run, at: V3(x, 0, 0))
            if var u = wall {
                u.type = .wall
                u.width = w
                try insert(u, into: doc, parent: run, at: V3(x, base.depth - u.depth, wallBottom))
            }
            x += w
        }
        run.attributes["cabinetRun"] = .object(["widths": .array(widths.map { .number($0) }), "uppers": .bool(wall != nil)])
        return run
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
