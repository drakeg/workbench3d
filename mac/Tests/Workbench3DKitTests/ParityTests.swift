import Foundation
import Testing
import simd
@testable import Workbench3DKit

/// The Mac app gives the same sizes, cut lists, layouts and cabinets as the web app.
/// Fixtures/parity.json and parity-model.wb3d are written by tests/macParity.test.ts.
@Suite struct ParityTests {
    struct Expected: Decodable {
        struct Units: Decodable {
            struct Length: Decodable { var inches: Double; var text: String }
            var units: UnitSettings
            var note: String
            var lengths: [Length]
        }
        struct Cells: Decodable { var qty, name, material, t, w, l, boardFeet, band, notch: String }
        struct CutListCase: Decodable {
            var units: UnitSettings
            var cells: [Cells]
            var csv: [String]
        }
        struct Layout: Decodable {
            struct Part: Decodable {
                var name: String
                var width, length: Double
                var qty: Int
                var canRotate: Bool
                var notch: Notch?
            }
            struct Cutout: Decodable { var x, y, width, length: Double }
            struct Placed: Decodable {
                var name: String
                var x, y, width, length: Double
                var rotated: Bool
                var notch: Cutout?
            }
            struct Piece: Decodable { var used: Double; var placements: [Placed] }
            struct Unplaced: Decodable { var name: String; var width, length: Double; var reason: String }
            var margin, kerf: Double
            var parts: [Part]
            var pieces: [Piece]
            var tooBig: [Unplaced]
        }
        struct Cabinet: Decodable {
            struct Box: Decodable { var at, size: [Double] }
            struct Piece: Decodable {
                var name: String
                var boxes: [Box]
                var material, stock: String
                var ops: [JSONValue]?
            }
            struct Part: Decodable {
                var name: String
                var component: String?
                var at, size: [Double]
                var material, stock: String
                var edgeBand: Double?
                var pieces: [Piece]?
            }
            var name: String
            var recipe: CabinetRecipe
            var problems, notes: [String]
            var parts: [Part]
        }
        var units: [Units]
        var cutList: [CutListCase]
        var layouts: [Layout]
        var cabinets: [Cabinet]
    }

    private func fixture(_ name: String) throws -> Data {
        try Data(contentsOf: #require(Bundle.module.url(forResource: "Fixtures/\(name)", withExtension: nil)))
    }
    private func expected() throws -> Expected { try JSONDecoder().decode(Expected.self, from: fixture("parity.json")) }
    private func near(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 1e-9 }
    private func near(_ a: V3, _ b: [Double]) -> Bool { b.count == 3 && near(a.x, b[0]) && near(a.y, b[1]) && near(a.z, b[2]) }

    /// Equal apart from rounding in the last digits.
    private func same(_ a: JSONValue, _ b: JSONValue) -> Bool {
        switch (a, b) {
        case (.number(let x), .number(let y)): near(x, y)
        case (.array(let x), .array(let y)): x.count == y.count && zip(x, y).allSatisfy { same($0, $1) }
        case (.object(let x), .object(let y)): x.count == y.count && x.allSatisfy { key, v in y[key].map { same(v, $0) } ?? false }
        default: a == b
        }
    }

    @Test func lengthsReadTheSame() throws {
        for u in try expected().units {
            #expect(CutList.precisionNote(u.units) == u.note)
            for l in u.lengths { #expect(Units.format(l.inches, units: u.units) == l.text) }
        }
    }

    @Test func cutListAndCSVReadTheSame() throws {
        let doc = try WBDocument(data: fixture("parity-model.wb3d"))
        let rows = CutList.rows(doc)
        for c in try expected().cutList {
            try #require(rows.count == c.cells.count)
            for (r, want) in zip(rows, c.cells) {
                let got = CutList.cells(r, units: c.units)
                let w = CutCells(qty: want.qty, name: want.name, material: want.material, t: want.t, w: want.w, l: want.l,
                                 boardFeet: want.boardFeet, band: want.band, notch: want.notch)
                #expect(got == w)
            }
            let csv = CutList.csv(rows, units: c.units).components(separatedBy: "\n")
            try #require(csv.count >= c.csv.count)
            for (got, want) in zip(csv, c.csv) { #expect(got == want) }
        }
    }

    @Test func layoutsPlaceEveryPartTheSame() throws {
        for l in try expected().layouts {
            let parts = l.parts.map { LayoutPart(name: $0.name, width: $0.width, length: $0.length, qty: $0.qty, canRotate: $0.canRotate, notch: $0.notch) }
            let r = layoutParts(parts, stock: StockSize(width: 48, length: 96), kerf: l.kerf, margin: l.margin)
            #expect(r.tooBig.map(\.name) == l.tooBig.map(\.name))
            #expect(r.tooBig.map(\.reason) == l.tooBig.map(\.reason))
            try #require(r.pieces.count == l.pieces.count)
            for (got, want) in zip(r.pieces, l.pieces) {
                #expect(near(got.used, want.used))
                try #require(got.placements.count == want.placements.count)
                for (p, q) in zip(got.placements, want.placements) {
                    #expect(p.name == q.name && p.rotated == q.rotated && near(p.x, q.x) && near(p.y, q.y) && near(p.width, q.width) && near(p.length, q.length))
                    #expect((p.notch == nil) == (q.notch == nil))
                    if let a = p.notch, let b = q.notch {
                        #expect(near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width) && near(a.length, b.length))
                        #expect(p.outline.count == 6)
                    }
                }
            }
        }
    }

    @Test func cabinetsHaveTheSamePartsAndMessages() throws {
        for c in try expected().cabinets {
            #expect(CabinetBuilder.validate(c.recipe) == c.problems, "\(c.name)")
            if !c.problems.isEmpty { continue }
            #expect(CabinetBuilder.notes(c.recipe) == c.notes, "\(c.name)")
            let parts = CabinetBuilder.parts(c.recipe)
            try #require(parts.map(\.name) == c.parts.map(\.name), "\(c.name)")
            for (p, q) in zip(parts, c.parts) {
                let at = "\(c.name): \(p.name)"
                #expect(near(p.at, q.at) && near(p.size, q.size), "\(at)")
                #expect(p.component == q.component && p.material == q.material && p.stock == q.stock, "\(at)")
                #expect(near(p.edgeBand ?? 0, q.edgeBand ?? 0), "\(at)")
                let got = p.pieces ?? [], want = q.pieces ?? []
                try #require(got.map(\.name) == want.map(\.name), "\(at)")
                for (a, b) in zip(got, want) {
                    #expect(a.material == b.material && a.stock == b.stock, "\(at) \(a.name)")
                    try #require(a.boxes.count == b.boxes.count, "\(at) \(a.name)")
                    for (x, y) in zip(a.boxes, b.boxes) { #expect(near(x.at, y.at) && near(x.size, y.size), "\(at) \(a.name)") }
                    #expect(same(.array(a.ops), .array(b.ops ?? [])), "\(at) \(a.name)")
                }
            }
        }
    }

    @Test func rebuildingNeverDropsWebOnlyJoinery() throws {
        let doc = WBDocument()
        let cab = try CabinetBuilder.insert(.defaults(.base), into: doc)
        var r = CabinetRecipe.defaults(.base)
        r.joinery = "dado"
        r.hardware = true
        cab.attributes["cabinet"] = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(r))
        let read = try #require(CabinetBuilder.recipe(of: cab))
        #expect(read == r)
        #expect(CabinetBuilder.validate(read).first?.contains("Edit it there") == true)
        let parts = cab.children.count
        #expect(throws: (any Error).self) { try CabinetBuilder.build(into: cab, doc: doc, recipe: read) }
        #expect(cab.children.count == parts)
    }

    @Test func aWebMortiseDoorAndTheSameOneBuiltHereCountTogether() throws {
        let doc = try WBDocument(data: fixture("parity-model.wb3d"))
        let web = try #require(doc.root.children.first { CabinetBuilder.recipe(of: $0) != nil })
        let before = CutList.rows(doc).first { $0.name == "Stile" }?.qty
        try CabinetBuilder.insert(#require(CabinetBuilder.recipe(of: web)), into: doc, at: V3(100, 0, 0))
        let stiles = CutList.rows(doc).filter { $0.name == "Stile" }
        #expect(stiles.count == 1 && stiles[0].qty == 2 * (before ?? 0) && !stiles[0].stale)
    }

    @Test func partsWithHolesOrStepsAreNotCalledLShaped() {
        let m = Mesh()
        let u = [V3(0, 0, 0), V3(9, 0, 0), V3(9, 9, 0), V3(6, 9, 0), V3(6, 3, 0), V3(3, 3, 0), V3(3, 9, 0), V3(0, 9, 0)]
        _ = m.pushPull(m.addPolygon(u)!, -1)
        #expect(Notch.find(in: m) == nil)
        let l = Mesh()
        _ = l.pushPull(l.addPolygon([V3(0, 0, 0), V3(10, 0, 0), V3(10, 20, 0), V3(4, 20, 0), V3(4, 12, 0), V3(0, 12, 0)])!, -0.75)
        #expect(Notch.find(in: l) == Notch(width: 4, length: 8))
    }
}

/// Dimensions follow the geometry they were attached to (WB-018).
@Suite struct AttachedDimensions {
    private func board() -> (doc: WBDocument, g: Group, d: Int) {
        let doc = WBDocument()
        let g = doc.newGroup("Board")
        _ = g.mesh.pushPull(g.mesh.addPolygon([V3(0, 0, 0), V3(24, 0, 0), V3(24, 6, 0), V3(0, 6, 0)])!, -1)
        doc.root.add(g)
        let a = g.mesh.findVertex(V3(0, 0, 0))!, b = g.mesh.findVertex(V3(24, 0, 0))!
        doc.dimensions = [Dimension(id: 1, a: [0, 0, 0], b: [24, 0, 0], offset: [0, -3, 0],
                                    refA: doc.vertexRef(group: g.id, vertex: a), refB: doc.vertexRef(group: g.id, vertex: b))]
        return (doc, g, 0)
    }

    @Test func followMovesAndStretches() {
        let (doc, g, i) = board()
        g.matrix = .translation(V3(5, 0, 2))
        g.mesh.translate(g.mesh.verts.filter { $0.value.x > 20 }.map(\.key), by: V3(6, 0, 0))
        doc.refreshDimensions()
        #expect(doc.dimensions[i].a == [5, 0, 2] && doc.dimensions[i].b == [35, 0, 2] && !doc.dimensions[i].isDetached)
    }

    @Test func warnWhenTheGeometryIsGoneAndRecover() {
        let (doc, g, i) = board()
        doc.root.remove(g)
        doc.refreshDimensions()
        #expect(doc.dimensions[i].isDetached && doc.dimensions[i].b == [24, 0, 0])
        doc.root.add(g)
        doc.refreshDimensions()
        #expect(!doc.dimensions[i].isDetached)
    }

    @Test func midpointsFollowTheirEdge() {
        let (doc, g, i) = board()
        let m = g.mesh
        let e = EdgeKey(m.findVertex(V3(24, 0, 0))!, m.findVertex(V3(24, 6, 0))!)
        doc.dimensions[i].refB = doc.midpointRef(group: g.id, edge: e)
        m.translate([m.findVertex(V3(24, 6, 0))!], by: V3(0, 4, 0))
        doc.refreshDimensions()
        #expect(doc.dimensions[i].b == [24, 5, 0])
    }

    @Test func openWebFilesAndSaveThemWhole() throws {
        let url = try #require(Bundle.module.url(forResource: "Fixtures/parity-model.wb3d", withExtension: nil))
        let doc = try WBDocument(data: Data(contentsOf: url))
        let d = try #require(doc.dimensions.first)
        #expect(d.refA?.vertex != nil && d.refB?.edge?.count == 2 && d.label("30\"") == "Shelf 30\"")
        let again = try WBDocument(data: doc.data())
        #expect(again.dimensions == doc.dimensions)
        // a damaged attachment is dropped, and the dimension kept
        let json = #"{"id":1,"a":[0,0,0],"b":[1,0,0],"offset":[0,1,0],"refA":{"group":3,"vertex":"x","local":[0,0,0]},"refB":{"group":3,"local":[0,0,0]}}"#
        let bad = try JSONDecoder().decode(Dimension.self, from: Data(json.utf8))
        #expect(bad.refA == nil && bad.refB == nil && bad.b == [1, 0, 0])
    }

    @Test func partsInsideComponentCopiesStayAttached() {
        let (doc, g, i) = board()
        let first = doc.makeComponent(in: doc.root, faces: [], edges: [], groups: [g], name: "Box")
        let copy = doc.duplicate(first)
        let inner = copy.children[0]
        let v = inner.mesh.findVertex(V3(24, 0, 0))!
        doc.dimensions[i].refB = doc.vertexRef(group: inner.id, vertex: v)
        g.mesh.translate(g.mesh.verts.filter { $0.value.x > 20 }.map(\.key), by: V3(6, 0, 0))
        doc.syncComponent(from: first)
        doc.refreshDimensions()
        #expect(!doc.dimensions[i].isDetached && doc.dimensions[i].b == [30, 0, 0])
    }
}
