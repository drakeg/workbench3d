import Foundation
import Testing
import simd
@testable import Workbench3DKit

/// Mirrors tests/cabinetBuilder.test.ts: the same recipe gives the same parts on web and Mac.
@Suite struct CabinetBuilderTests {
    private func overlaps(_ ps: [CabinetPart]) -> [String] {
        var out: [String] = []
        for i in ps.indices {
            for j in ps.indices where j > i {
                let a = ps[i], b = ps[j]
                let ix = min(a.at.x + a.size.x, b.at.x + b.size.x) - max(a.at.x, b.at.x)
                let iy = min(a.at.y + a.size.y, b.at.y + b.size.y) - max(a.at.y, b.at.y)
                let iz = min(a.at.z + a.size.z, b.at.z + b.size.z) - max(a.at.z, b.at.z)
                if ix > 1e-9 && iy > 1e-9 && iz > 1e-9 { out.append("\(a.name)/\(b.name)") }
            }
        }
        return out
    }

    @Test(arguments: CabinetRecipe.Kind.allCases) func defaultsHaveNoOverlaps(_ k: CabinetRecipe.Kind) {
        let r = CabinetRecipe.defaults(k)
        #expect(CabinetBuilder.validate(r).isEmpty)
        #expect(overlaps(CabinetBuilder.parts(r)).isEmpty)
    }

    @Test func baseCabinetPartSizes() {
        let ps = CabinetBuilder.parts(.defaults(.base))
        func p(_ n: String) -> CabinetPart { ps.first { $0.name == n }! }
        #expect(p("Left side").size == V3(0.75, 24, 30.5))
        #expect(p("Bottom").size == V3(22.5, 23.75, 0.75))
        #expect(p("Back").size == V3(22.5, 0.25, 30.5))
        #expect(p("Back").stock == "1/4\" plywood" && p("Left side").stock == "3/4\" plywood")
        #expect(abs(p("Door").size.x - (24 - 0.125)) < 1e-9)
        #expect(!ps.contains { $0.name == "Top" })
    }

    @Test func refusesImpossibleNumbers() {
        var r = CabinetRecipe.defaults(.base)
        r.width = 2
        #expect(CabinetBuilder.validate(r).first?.hasPrefix("Width must be at least") == true)
        let doc = WBDocument()
        #expect(throws: (any Error).self) { try CabinetBuilder.insert(r, into: doc) }
        #expect(doc.root.children.isEmpty)
    }

    @Test func buildsComponentsAndACutList() throws {
        let doc = WBDocument()
        let cab = try CabinetBuilder.insert(.defaults(.base), into: doc)
        #expect(cab.name == "Base cabinet 24 × 24 × 34 1/2")
        func by(_ n: String) -> Group { cab.children.first { $0.name == n }! }
        #expect(by("Left side").componentId != nil && by("Left side").componentId == by("Right side").componentId)
        let rows = CutList.rows(doc)
        #expect(rows.first { $0.name == "Side" }?.qty == 2)
        #expect(rows.reduce(0) { $0 + $1.qty } == cab.children.count)
    }

    @Test func rebuildsInPlaceAndRoundTripsTheRecipe() throws {
        let doc = WBDocument()
        let cab = try CabinetBuilder.insert(.defaults(.base), into: doc, at: V3(5, 6, 0))
        let comps = doc.components.count
        var r = try #require(CabinetBuilder.recipe(of: cab))
        #expect(r == .defaults(.base))
        r.width = 36
        r.doors = 2
        try CabinetBuilder.build(into: cab, doc: doc, recipe: r)
        #expect(abs(doc.bounds.max.x - 41) < 1e-9)
        #expect(doc.components.count == comps + 0)
        let again = try WBDocument(data: doc.data())
        #expect(CabinetBuilder.recipe(of: again.root.children[0]) == r)
    }

    @Test func readsARecipeSavedByTheWebApp() throws {
        // the web app stores the same field names; a partial recipe takes the type's defaults
        let g = Group(id: 1, name: "Cab")
        g.attributes["cabinet"] = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"type":"wall","width":36,"doors":1}"#.utf8))
        let r = try #require(CabinetBuilder.recipe(of: g))
        #expect(r.type == .wall && r.width == 36 && r.doors == 1 && r.depth == 12)
    }

    @Test func reparentKeepsTheWorldPosition() throws {
        let doc = WBDocument()
        let cab = try CabinetBuilder.insert(.defaults(.base), into: doc, at: V3(10, 5, 2))
        let shelf = try #require(cab.children.first { $0.name == "Shelf" })
        let before = shelf.worldMatrix
        #expect(doc.reparent(shelf, to: doc.root))
        #expect(shelf.parent === doc.root)
        #expect(shelf.worldMatrix.isClose(to: before))
        #expect(!doc.canReparent(cab, to: cab.children[0]))
        let left = try #require(cab.children.first { $0.name == "Left side" })
        let right = try #require(cab.children.first { $0.name == "Right side" })
        #expect(!doc.canReparent(left, to: right))
    }

    @Test func shakerDoorsAtCuttingSize() throws {
        var r = CabinetRecipe.defaults(.base)
        r.doorStyle = "shaker"
        r.doors = 2
        r.width = 30
        let pieces = CabinetBuilder.shakerPieces(r, w: 23.875, t: 0.75, h: 30.375)
        #expect(pieces.map(\.name) == ["Stile", "Stile", "Rail", "Rail", "Panel"])
        #expect(abs(pieces[2].bounds.x - (23.875 - 4.5 + 0.75)) < 1e-9)
        #expect(abs(pieces[4].bounds.x - (23.875 - 4.5 + 0.75 - 1.0 / 16)) < 1e-9 && abs(pieces[4].bounds.y - 0.25) < 1e-9)
        let doc = WBDocument()
        let cab = try CabinetBuilder.insert(r, into: doc)
        let rows = CutList.rows(doc)
        #expect(!rows.contains { $0.name == "Door" })
        #expect(rows.first { $0.name == "Stile" }?.qty == 4 && rows.first { $0.name == "Stile" }?.material == "Poplar")
        #expect(rows.first { $0.name == "Panel" }?.qty == 2)
        let doors = cab.children.filter { $0.name.hasSuffix("door") }
        #expect(doors.count == 2 && doors[0].componentId == doors[1].componentId && doors[1].children.count == 5)
    }

    @Test func aRunWithUppers() throws {
        let doc = WBDocument()
        let run = try CabinetBuilder.insertRun(.defaults(.base), widths: [15, 24, 36], wall: .defaults(.wall), into: doc)
        #expect(run.children.count == 6)
        let walls = run.children.filter { CabinetBuilder.recipe(of: $0)?.type == .wall }
        #expect(walls.map { CabinetBuilder.recipe(of: $0)!.width } == [15, 24, 36])
        #expect(abs(walls[0].worldBounds.min.z - 54) < 1e-9 && abs(walls[0].worldBounds.max.y - 24) < 1e-9)
        #expect(abs(doc.bounds.size.x - 75) < 1e-9)
        #expect(CutList.rows(doc).filter { $0.name == "Side" }.reduce(0) { $0 + $1.qty } == 12)
        #expect(throws: (any Error).self) { try CabinetBuilder.insertRun(.defaults(.base), widths: [24, 2], into: doc) }
    }

    @Test func edgeBanding() throws {
        var r = CabinetRecipe.defaults(.base)
        r.doors = 1
        r.stretchers = true
        let parts = Dictionary(uniqueKeysWithValues: CabinetBuilder.parts(r).map { ($0.name, $0) })
        #expect(abs((parts["Left side"]?.edgeBand ?? 0) - (r.height - r.toeKickHeight)) < 1e-9)
        #expect(parts["Back stretcher"]?.edgeBand == nil)
        #expect(parts["Back"]?.edgeBand == nil)
        let d = try #require(parts["Door"])
        #expect(abs((d.edgeBand ?? 0) - 2 * (d.size.x + d.size.z)) < 1e-9)
        let doc = WBDocument()
        _ = try CabinetBuilder.insert(r, into: doc)
        let rows = CutList.rows(doc)
        #expect(rows.filter { $0.name == "Stretcher" }.map { $0.band > 0 }.sorted { !$0 && $1 } == [false, true])
        #expect(CutList.bandFeet(rows) > 0)
    }
}
