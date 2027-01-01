import Foundation
import simd

// Cut list and cutting layout: the parts of a model, and how to cut them from sheets and boards.
// Same rules as the web app's Cut List add-on (addons/cutlist.ts, src/core/cutlayout.ts), so a
// model gives the same parts and stock on every platform.

// MARK: - Layout

/// A piece of stock: `width` across the grain (a sheet's 48", a board's width), `length` along it.
public struct StockSize: Equatable, Sendable, Codable {
    public var width: Double
    public var length: Double
    public init(width: Double, length: Double) {
        self.width = width
        self.length = length
    }
}

public struct LayoutPart: Sendable {
    public var name: String
    public var width: Double
    public var length: Double
    public var qty: Int
    /// May the part turn 90°? (No grain to respect, or the user allows it.)
    public var canRotate: Bool
    /// An L-shaped part: the rectangle missing from one corner.
    public var notch: Notch?
    public init(name: String, width: Double, length: Double, qty: Int, canRotate: Bool, notch: Notch? = nil) {
        self.name = name
        self.width = width
        self.length = length
        self.qty = qty
        self.canRotate = canRotate
        self.notch = notch
    }
}

/// Where a part goes: x across the width, y along the length, from the stock's corner.
public struct Placement: Equatable, Sendable {
    public var name: String
    public var x: Double
    public var y: Double
    public var width: Double
    public var length: Double
    public var rotated: Bool
    /// The missing corner of an L-shaped part, on the stock. Smaller parts may be placed in it.
    public var notch: Cutout?

    public struct Cutout: Equatable, Sendable {
        public var x, y, width, length: Double
    }

    /// What the part really covers: its rectangle without the notch.
    public var area: Double { width * length - (notch.map { $0.width * $0.length } ?? 0) }

    /// The outline on the stock, as (x, y) corners. The notch is always at the blank's far corner:
    /// turning or flipping the part moves it to any other.
    public var outline: [(x: Double, y: Double)] {
        let x2 = x + width, y2 = y + length
        guard let n = notch else { return [(x, y), (x2, y), (x2, y2), (x, y2)] }
        return [(x, y), (x2, y), (x2, n.y), (n.x, n.y), (n.x, y2), (x, y2)]
    }
}

public struct StockPiece: Sendable {
    public var placements: [Placement] = []
    /// Area of the parts (without their notches) over the area of the stock, 0...1.
    public var used: Double = 0
}

public struct LayoutResult: Sendable {
    public var stock: StockSize
    public var pieces: [StockPiece]
    /// Parts that can't be cut from this stock, and why.
    public var tooBig: [(name: String, width: Double, length: Double, reason: String)]
}

/// Larger fit tolerances can place parts slightly outside the stock or its trim.
private let fitEps = 1e-9
/// Keeps a damaged or hostile file from asking for an unbounded plan.
private let maxPlacements = 10_000

/// Why a part can't be cut from this stock, including trim and grain.
/// A port of explainUnplacedPart in src/core/cutlayout.ts.
public func explainUnplacedPart(_ part: LayoutPart, stock: StockSize, margin: Double) -> String {
    func fits(_ w: Double, _ l: Double, _ width: Double, _ length: Double) -> Bool { w <= width + fitEps && l <= length + fitEps }
    let usableW = stock.width - 2 * margin, usableL = stock.length - 2 * margin
    let direct = fits(part.width, part.length, usableW, usableL), turned = fits(part.length, part.width, usableW, usableL)
    // Trim is what to change when the part would fit untrimmed stock the way it is allowed to lie.
    let fitsRaw = fits(part.width, part.length, stock.width, stock.length)
        || (part.canRotate && fits(part.length, part.width, stock.width, stock.length))
    let reason: String
    if margin > 0, fitsRaw { reason = "Part fits the stock only without the required trim margin" }
    else if !part.canRotate, !direct, turned { reason = "Part would fit rotated 90°, but grain direction prevents rotation" }
    else if !part.canRotate, part.width > usableW + fitEps, part.length > usableL + fitEps { reason = "Part exceeds both usable stock width and length" }
    else if !part.canRotate, part.width > usableW + fitEps { reason = "Part exceeds usable stock width" }
    else if !part.canRotate, part.length > usableL + fitEps { reason = "Part exceeds usable stock length" }
    else { reason = "Part exceeds usable stock dimensions in every allowed orientation" }
    return part.notch == nil ? reason : "\(reason) (an L-shaped part needs its full rectangular blank)"
}

/// Lay parts out on as few pieces of stock as it can, with guillotine cuts (every cut goes straight
/// across the piece being cut, as on a table saw or panel saw), the saw kerf between parts and a
/// trim margin along every edge. Biggest parts first, each into the free rectangle it fits best.
/// L-shaped parts are cut from a full rectangular blank; the corner left over is offered to
/// smaller parts, a kerf away from the L.
public func layoutParts(_ parts: [LayoutPart], stock: StockSize, kerf: Double, margin: Double = 0) -> LayoutResult {
    struct Free { var x, y, w, l: Double }
    let eps = fitEps
    let usableW = stock.width - 2 * margin
    let usableL = stock.length - 2 * margin
    var tooBig: [(name: String, width: Double, length: Double, reason: String)] = []

    var queue: [LayoutPart] = []
    for p in parts where p.qty > 0 {
        guard p.width.isFinite, p.length.isFinite, p.width > 0, p.length > 0 else {
            tooBig.append((p.name, p.width, p.length, "Part has no usable size"))
            continue
        }
        var p = p
        if let n = p.notch, !(n.width > 0 && n.length > 0 && n.width < p.width && n.length < p.length) { p.notch = nil }
        guard queue.count + p.qty <= maxPlacements else {
            tooBig.append((p.name, p.width, p.length, "The plan would have more than \(maxPlacements) parts"))
            continue
        }
        for _ in 0..<p.qty { queue.append(p) }
    }
    queue.sort { a, b in
        let aa = a.width * a.length, bb = b.width * b.length
        return aa != bb ? aa > bb : max(a.width, a.length) > max(b.width, b.length)
    }

    var sheets: [(free: [Free], piece: StockPiece)] = []
    func fits(_ w: Double, _ l: Double, _ f: Free) -> Bool { w <= f.w + eps && l <= f.l + eps }

    for p in queue {
        var orients: [(w: Double, l: Double, rot: Bool)] = [(p.width, p.length, false)]
        if p.canRotate, abs(p.width - p.length) > eps { orients.append((p.length, p.width, true)) }
        guard orients.contains(where: { $0.w <= usableW + eps && $0.l <= usableL + eps }) else {
            tooBig.append((p.name, p.width, p.length, explainUnplacedPart(p, stock: stock, margin: margin)))
            continue
        }
        var best: (s: Int, fi: Int, w: Double, l: Double, rot: Bool, short: Double, long: Double)?
        for (s, sh) in sheets.enumerated() {
            for (fi, f) in sh.free.enumerated() {
                for o in orients where fits(o.w, o.l, f) {
                    let short = min(f.w - o.w, f.l - o.l), long = max(f.w - o.w, f.l - o.l)
                    if best == nil || short < best!.short - eps || (abs(short - best!.short) <= eps && long < best!.long) {
                        best = (s, fi, o.w, o.l, o.rot, short, long)
                    }
                }
            }
        }
        if best == nil {
            sheets.append(([Free(x: margin, y: margin, w: usableW, l: usableL)], StockPiece()))
            let f = sheets[sheets.count - 1].free[0]
            if let o = orients.first(where: { fits($0.w, $0.l, f) }) { best = (sheets.count - 1, 0, o.w, o.l, o.rot, 0, 0) }
        }
        guard let b = best else { continue }
        let f = sheets[b.s].free.remove(at: b.fi)
        var placed = Placement(name: p.name, x: f.x, y: f.y, width: b.w, length: b.l, rotated: b.rot)
        if let n = p.notch {
            let nw = b.rot ? n.length : n.width, nl = b.rot ? n.width : n.length
            placed.notch = .init(x: f.x + b.w - nw, y: f.y + b.l - nl, width: nw, length: nl)
        }
        sheets[b.s].piece.placements.append(placed)
        // Guillotine split; cut across the shorter leftover first so the bigger offcut stays whole.
        let acrossWidth = f.w - b.w < f.l - b.l
        let right = Free(x: f.x + b.w + kerf, y: f.y, w: f.w - b.w - kerf, l: acrossWidth ? b.l : f.l)
        let top = Free(x: f.x, y: f.y + b.l + kerf, w: acrossWidth ? f.w : b.w, l: f.l - b.l - kerf)
        var spare = [right, top]
        if let n = placed.notch { spare.append(Free(x: n.x + kerf, y: n.y + kerf, w: n.width - kerf, l: n.length - kerf)) }
        for r in spare where r.w > eps && r.l > eps { sheets[b.s].free.append(r) }
    }

    let area = stock.width * stock.length
    let pieces = sheets.map { sh -> StockPiece in
        var p = sh.piece
        p.used = p.placements.reduce(0) { $0 + $1.area } / area
        return p
    }
    return LayoutResult(stock: stock, pieces: pieces, tooBig: tooBig)
}

/// Standard dressed widths of dimensional lumber.
public let boardWidths: [Double] = [1.5, 2.5, 3.5, 5.5, 7.25, 9.25, 11.25]

/// The narrowest standard board a part `width` wide can be cut from (or the width itself if wider).
public func boardWidth(for width: Double) -> Double {
    boardWidths.first { $0 >= width - 1e-6 } ?? (width * 4).rounded(.up) / 4
}

// MARK: - Cut list

/// One line of the cut list: identical parts counted together.
public struct CutRow: Identifiable, Sendable {
    public var id: String {
        "\(name)|\(material)|\(k(t))|\(k(w))|\(k(l))|\(k(band))|\(notch.map { "\(k($0.width))x\(k($0.length))" } ?? "")|\(stale)|\(machining)"
    }
    public var name: String
    public var material: String
    /// What it's cut from when an add-on made it ("2x4", "3/4\" plywood").
    public var stock: String
    /// Thickness ≤ width ≤ length; the grain runs along the length.
    public var t, w, l: Double
    public var qty: Int
    /// Inches of edge banding per piece.
    public var band: Double = 0
    /// The corner missing from an L-shaped part.
    public var notch: Notch?
    /// The joints and drilling recorded on the part, as comparable text: parts cut differently
    /// don't share a line. Empty when there are none.
    public var machining = ""
    /// The part was resized after its joinery was worked out.
    public var stale = false
    /// Board feet of the rectangular blanks the line is cut from.
    public var boardFeet: Double { t * w * l * Double(qty) / 144 }
}

private func k(_ x: Double) -> Int { Int((x * 64).rounded()) }

/// Parts of one material and thickness, cut from the same kind of stock.
public struct StockGroup: Identifiable, Sendable {
    public enum Kind: String, Codable, Sendable { case sheet, board }
    public var id: String { key }
    public var key: String
    public var material: String
    public var t: Double
    public var rows: [CutRow]
    public var kind: Kind
    public var size: StockSize
    /// MDF and the like have no grain, so parts may turn.
    public var grainless: Bool
}

/// A stock choice the user made for a group (kept per model).
public struct StockChoice: Codable, Equatable, Sendable {
    public var kind: StockGroup.Kind
    public var size: StockSize
    public init(kind: StockGroup.Kind, size: StockSize) {
        self.kind = kind
        self.size = size
    }
}

/// The text of one line, the same on screen, in the PDF and in the CSV.
public struct CutCells: Equatable, Sendable {
    public var qty, name, material, t, w, l, boardFeet, band: String
    /// Empty for rectangular parts.
    public var notch: String
}

public enum CutList {
    public static func cells(_ r: CutRow, units: UnitSettings) -> CutCells {
        func f(_ x: Double) -> String { Units.format(x, units: units) }
        return CutCells(qty: String(r.qty), name: r.name, material: r.material, t: f(r.t), w: f(r.w), l: f(r.l),
                        boardFeet: String(format: "%.2f", r.boardFeet), band: r.band > 0 ? f(r.band) : "",
                        notch: r.notch.map { "\(f($0.width)) × \(f($0.length))" } ?? "")
    }

    /// How exact the displayed sizes are.
    public static func precisionNote(_ units: UnitSettings) -> String {
        if units.system == .metric {
            let step = units.mmDecimals > 0 ? "0." + String(repeating: "0", count: units.mmDecimals - 1) + "1" : "1"
            return "Sizes are rounded to the nearest \(step) mm."
        }
        return "Sizes are shown to the nearest 1/\(units.fraction)\"; ~ marks a rounded size."
    }

    /// A part's recorded operations as comparable text (without drilling positions, which mirror
    /// between left and right parts), and whether the part is still the size they were made for.
    private static func machining(_ g: Group, size: V3) -> (key: String, stale: Bool) {
        guard case .object(let m)? = g.attributes["machining"], case .array(let ops)? = m["ops"], !ops.isEmpty,
              case .array(let saved)? = m["size"], saved.count == 3 else { return ("", false) }
        let plain = ops.map { op -> JSONValue in
            guard case .object(var o) = op else { return op }
            o["pos"] = nil
            return .object(o)
        }
        let enc = JSONEncoder()
        enc.outputFormatting = .sortedKeys
        let key = (try? enc.encode(plain)).map { String(decoding: $0, as: UTF8.self) } ?? ""
        let stale = saved.enumerated().contains { i, v in
            guard case .number(let n) = v else { return true }
            return abs(n - size[i]) >= 1e-3
        }
        return (key, stale)
    }

    /// Edge banding for every part, in feet.
    public static func bandFeet(_ rows: [CutRow]) -> Double { rows.reduce(0) { $0 + $1.band * Double($1.qty) } / 12 }

    private static func text(_ v: JSONValue?) -> String {
        switch v {
        case .string(let s): s
        case .number(let n): String(n)
        default: ""
        }
    }

    /// Every visible group with faces of its own is a part; its size is its own bounding box.
    public static func rows(_ doc: WBDocument) -> [CutRow] {
        var rows: [CutRow] = []
        for g in doc.root.all where g !== doc.root && !g.mesh.faces.isEmpty && !doc.isHidden(g) {
            let s = g.mesh.bounds().size
            let d = [s.x, s.y, s.z].sorted()
            let material = text(g.attributes["material"]), stock = text(g.attributes["stock"])
            // component copies are listed under the component's name, so twins land on one line
            let name = g.componentId.flatMap { doc.component($0)?.name } ?? g.name
            var band = 0.0
            if case .number(let b)? = g.attributes["edgeBand"] { band = b }
            let joinery = machining(g, size: s)
            let row = CutRow(name: name, material: material, stock: stock, t: d[0], w: d[1], l: d[2], qty: 1, band: band,
                             notch: Notch.find(in: g.mesh), machining: joinery.key, stale: joinery.stale)
            if let i = rows.firstIndex(where: { $0.id == row.id }) { rows[i].qty += 1 } else { rows.append(row) }
        }
        return rows.sorted { a, b in
            a.material != b.material ? a.material < b.material : a.t != b.t ? a.t > b.t : a.l > b.l
        }
    }

    /// Group rows by material and thickness, with default stock: sheets for plywood/MDF and parts
    /// wider than a 2x12, boards for solid wood, 20' sticks for steel. `choices` override.
    public static func stockGroups(_ rows: [CutRow], choices: [String: StockChoice] = [:]) -> [StockGroup] {
        var order: [String] = []
        var groups: [String: StockGroup] = [:]
        for r in rows {
            let key = "\(r.material)|\(k(r.t))"
            if groups[key] == nil {
                let words = "\(r.stock) \(r.material)"
                let sheetish = words.range(of: "plywood|mdf|osb|particle|sheet|melamine", options: [.regularExpression, .caseInsensitive]) != nil
                let grainless = words.range(of: "mdf|particle|melamine|hardboard", options: [.regularExpression, .caseInsensitive]) != nil
                groups[key] = StockGroup(key: key, material: r.material, t: r.t, rows: [], kind: sheetish ? .sheet : .board,
                                         size: StockSize(width: 48, length: 96), grainless: grainless)
                order.append(key)
            }
            groups[key]!.rows.append(r)
        }
        return order.map { key in
            var g = groups[key]!
            let words = g.rows.map { "\($0.stock) \($0.material)" }.joined(separator: " ")
            let metal = words.range(of: "steel|alumin|metal|tube|angle|channel", options: [.regularExpression, .caseInsensitive]) != nil
            let widest = g.rows.map(\.w).max() ?? 0
            let longest = g.rows.map(\.l).max() ?? 0
            if metal {
                g.kind = .board
                g.size = StockSize(width: widest, length: 240)
            } else {
                if g.kind == .board, widest > 11.25 + 1e-6 { g.kind = .sheet }
                if g.kind == .board {
                    let length = [96.0, 120, 144, 192].first { $0 >= longest - 1e-6 } ?? (longest / 12).rounded(.up) * 12
                    g.size = StockSize(width: boardWidth(for: widest), length: length)
                }
            }
            if let c = choices[key] {
                g.kind = c.kind
                g.size = c.size
            }
            return g
        }
    }

    public static func layout(_ g: StockGroup, kerf: Double, margin: Double, respectGrain: Bool) -> LayoutResult {
        layoutParts(g.rows.map { LayoutPart(name: $0.name, width: $0.w, length: $0.l, qty: $0.qty, canRotate: g.grainless || !respectGrain, notch: $0.notch) },
                    stock: g.size, kerf: kerf, margin: margin)
    }

    /// The cut list as CSV: sizes as displayed, and in decimal inches to 0.0001" whatever the
    /// display precision. The same part lines as the web app's CSV.
    public static func csv(_ rows: [CutRow], units: UnitSettings) -> String {
        func q(_ s: String) -> String { "\"\(s.replacingOccurrences(of: "\"", with: "\"\""))\"" }
        func n(_ x: Double?) -> String { x.map { String(format: "%.4f", $0) } ?? "" }
        // the banding and notch columns only appear when some part has them
        let banded = bandFeet(rows) > 0, notched = rows.contains { $0.notch != nil }
        var lines = ["Qty,Part,Material,Thickness,Width,Length,Thickness (in),Width (in),Length (in)"
            + (banded ? ",Edge band (in)" : "") + (notched ? ",Notch width (in),Notch length (in)" : "")]
        for r in rows {
            let c = cells(r, units: units)
            var line = [c.qty, q(c.name), q(c.material), q(c.t), q(c.w), q(c.l), n(r.t), n(r.w), n(r.l)]
            if banded { line.append(r.band > 0 ? n(r.band) : "") }
            if notched { line += [n(r.notch?.width), n(r.notch?.length)] }
            lines.append(line.joined(separator: ","))
        }
        lines.append("")
        if banded { lines.append("Edge banding (ft),\(String(format: "%.2f", bandFeet(rows)))") }
        lines.append("Precision,\(q("\(precisionNote(units)) The (in) columns are exact to 0.0001 in."))")
        return lines.joined(separator: "\n") + "\n"
    }
}
