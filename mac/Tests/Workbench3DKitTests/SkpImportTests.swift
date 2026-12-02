import Foundation
import Testing
import simd
@testable import Workbench3DKit

/// Fixtures/sample-skp.json is what the Mac app's SketchUp reader (openskp in JavaScriptCore)
/// returns for tests/fixtures/sample.skp; tests/macSkpBundle.test.ts keeps the two in step.
/// These mirror the web importer's tests in tests/importSkp.test.ts.
@Suite struct SkpImportTests {
    private func load() throws -> (WBDocument, SkpImportResult, Group) {
        let url = try #require(Bundle.module.url(forResource: "sample-skp", withExtension: "json", subdirectory: "Fixtures"))
        let file = try SkpFile(json: Data(contentsOf: url))
        let doc = WBDocument()
        let r = SkpImport.run(file, into: doc, name: "sample")
        let top = try #require(doc.findGroup(r.groupId))
        return (doc, r, top)
    }

    @Test func keepsTheStructure() throws {
        let (doc, r, top) = try load()
        #expect(doc.root.children.map(\.id) == [top.id])
        #expect(top.name == "sample")
        #expect(top.children.map(\.name).sorted() == ["Leg A", "Leg B", "Tri"])
        let legs = top.children.filter { $0.name.hasPrefix("Leg") }
        #expect(legs[0].componentId != nil)
        #expect(legs[0].componentId == legs[1].componentId)
        #expect(doc.component(legs[0].componentId!)?.name == "Leg")
        #expect(top.children.first { $0.name == "Tri" }?.componentId == nil)
        #expect(r.components == 1 && r.groups == 3)
    }

    @Test func keepsFacesWithHolesAndColours() throws {
        let (_, _, top) = try load()
        let faces = Array(top.mesh.faces.values)
        #expect(faces.count == 1)
        #expect(faces[0].holes.count == 1)
        #expect(faces[0].color == "#c81e1e")
        #expect(abs(top.mesh.area(faces[0]) - (100 - 16)) < 1e-9)
        #expect(abs(top.mesh.normal(faces[0]).z - 1) < 1e-9)
    }

    @Test func turnsARotatedCopyTheRightWay() throws {
        let (_, _, top) = try load()
        let legB = try #require(top.children.first { $0.name == "Leg B" })
        // local +X goes to world -Y under the file's 90° turn
        let p = legB.worldMatrix.transformPoint(V3(2, 0, 0))
        #expect(abs(p.x - 30) < 1e-9 && abs(p.y - 3) < 1e-9)
        #expect(legB.tag == "Cabinets")
    }

    @Test func bringsTagsAndSurvivesSaveAndReopen() throws {
        let (doc, r, _) = try load()
        #expect(doc.tags.map(\.name) == ["Cabinets"] && r.tags == 1)
        let again = try WBDocument(data: doc.data())
        #expect(Export.triangles(again).count == Export.triangles(doc).count)
        #expect(again.root.all.count == doc.root.all.count)
    }

    @Test func readsThePlacementMatrixLayout() {
        let m = SkpImport.matrix([0, 1, 0, -1, 0, 0, 0, 0, 1, 30, 5, 0, 1])
        let p = m.transformPoint(V3(1, 0, 0))
        #expect(abs(p.x - 30) < 1e-9 && abs(p.y - 4) < 1e-9 && abs(p.z) < 1e-9)
    }
}
