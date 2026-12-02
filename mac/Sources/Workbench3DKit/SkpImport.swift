import Foundation
import simd

// SketchUp import for the native Mac app. The app reads the .skp file with openskp in
// JavaScriptCore (Resources/skp-parser.js), which hands over this JSON description; this file
// turns it into Workbench3D groups and components. A port of src/core/importSkp.ts, so a file
// imports the same on the web and on the Mac.
//
// SketchUp and Workbench3D agree on the basics: inches, Z up, planar faces with holes, groups and
// components that place shared geometry. Not yet: textures (faces get the material's average
// colour), soft/smooth edges, text, dimensions, section planes, images.

/// What the JavaScript reader returns (mac/skp/entry.mjs).
public struct SkpFile: Decodable, Sendable {
    public struct Material: Decodable, Sendable {
        public var id: Int?
        public var color: [Double]
        public var textured: Bool
    }
    public struct Layer: Decodable, Sendable {
        public var name: String
        public var hidden: Bool
        public var color: [Double]
    }
    public struct Face: Decodable, Sendable {
        public var n: [Double]?
        public var m: Int?
        /// Each loop: [edgeId, orientation] pairs.
        public var loops: [[[Int]]]
    }
    public struct Instance: Decodable, Sendable {
        public var ref: Int
        public var name: String
        public var matrix: [Double]
        public var hidden: Bool
        public var layer: String
        public var m: Int?
        public var props: [String: String]
    }
    public struct Definition: Decodable, Sendable {
        public var id: Int
        public var name: String
        public var isGroup: Bool
        public var isImage: Bool
        /// [id, x, y, z]
        public var vertices: [[Double]]
        /// [id, v1, v2, hidden]
        public var edges: [[Int]]
        public var faces: [Face]
        public var instances: [Instance]
        public var texts: Int
        public var dimensions: Int
        public var sections: Int
        public var guideLines: [[[Double]?]]
        public var guidePoints: [[Double]?]
    }
    public struct Page: Decodable, Sendable {
        public var name: String
        public var eye: [Double]?
        public var target: [Double]?
        public var parallel: Bool
        public var hidden: [String]
    }
    public var version: String
    public var units: String
    public var materials: [Material]
    public var layers: [Layer]
    public var root: Definition
    public var definitions: [Definition]
    public var pages: [Page]
    public var dimensions: Int

    public init(json: Data) throws {
        self = try JSONDecoder().decode(SkpFile.self, from: json)
    }
}

public struct SkpImportResult: Sendable {
    /// The id of the group that holds everything from the file.
    public var groupId: Int
    public var faces = 0
    public var groups = 0
    public var components = 0
    public var tags = 0
    public var scenes = 0
    /// What the file had that didn't come across, for a message to the user.
    public var skipped: [String] = []
}

public enum SkpImport {
    /// SketchUp's default tag; geometry on it is "untagged".
    static let defaultLayers: Set<String> = ["Layer0", "Untagged"]

    /// A placement's transform. openskp gives 13 numbers: a 3×3 matrix in rows (world = R·local),
    /// the translation, and a homogeneous scale that divides the result.
    public static func matrix(_ m: [Double]) -> Mat4 {
        if m.count >= 16 { return Mat4(array: m) }
        guard m.count >= 12 else { return .identity }
        let w = m.count > 12 && m[12] != 0 ? m[12] : 1
        // simd matrices are built from columns
        return Mat4(columns: (
            SIMD4(m[0] / w, m[3] / w, m[6] / w, 0),
            SIMD4(m[1] / w, m[4] / w, m[7] / w, 0),
            SIMD4(m[2] / w, m[5] / w, m[8] / w, 0),
            SIMD4(m[9] / w, m[10] / w, m[11] / w, 1)
        ))
    }

    static func hex(_ c: [Double]) -> String {
        func h(_ v: Double) -> String { String(format: "%02x", Int(max(0, min(255, v.rounded())))) }
        return c.count >= 3 ? "#\(h(c[0]))\(h(c[1]))\(h(c[2]))" : "#cccccc"
    }

    /// The mesh of one definition in its own coordinates. Faces without a material get `inherited`.
    static func mesh(_ def: SkpFile.Definition, colorOf: (Int?) -> String?, inherited: String?) -> Mesh {
        let mesh = Mesh()
        var pos: [Int: V3] = [:]
        for v in def.vertices where v.count >= 4 { pos[Int(v[0])] = V3(v[1], v[2], v[3]) }
        var vid: [Int: Int] = [:]
        func vertex(_ id: Int) -> Int? {
            if let v = vid[id] { return v }
            guard let p = pos[id] else { return nil }
            let v = mesh.newVertex(p)
            vid[id] = v
            return v
        }
        var edges: [Int: [Int]] = [:]
        for e in def.edges where e.count >= 3 { edges[e[0]] = e }
        var used = Set<Int>()

        for f in def.faces {
            var loops: [[Int]] = []
            for loop in f.loops {
                var ids: [Int] = []
                for ce in loop where ce.count >= 2 {
                    guard let e = edges[ce[0]] else { continue }
                    used.insert(e[0])
                    guard let v = vertex(ce[1] >= 0 ? e[1] : e[2]) else { continue }
                    if ids.last != v { ids.append(v) }
                }
                if ids.count > 1, ids.first == ids.last { ids.removeLast() }
                if ids.count >= 3 { loops.append(ids) }
            }
            guard !loops.isEmpty else { continue }
            let n = f.n.map { V3($0[0], $0[1], $0[2]) } ?? polygonNormal(loops[0].map { mesh.v($0) })
            func area(_ l: [Int]) -> Double {
                var s = V3.zero
                let pts = l.map { mesh.v($0) }
                for i in pts.indices { s += simd_cross(pts[i], pts[(i + 1) % pts.count]) }
                return simd_dot(s, n) / 2
            }
            // the outer loop is the biggest; the rest are holes
            let outerIdx = loops.indices.max { abs(area(loops[$0])) < abs(area(loops[$1])) } ?? 0
            var outer = loops[outerIdx]
            if area(outer) < 0 { outer.reverse() }
            let holes = loops.enumerated().filter { $0.offset != outerIdx }.map(\.element)
            mesh.addFace(outer, holes: holes, color: colorOf(f.m) ?? inherited)
        }
        // edges that bound no face are loose lines
        for e in def.edges where e.count >= 3 && !used.contains(e[0]) && (e.count < 4 || e[3] == 0) {
            if let a = vertex(e[1]), let b = vertex(e[2]), a != b { mesh.lines.insert(EdgeKey(a, b)) }
        }
        return mesh
    }

    /// Add everything in `file` to `doc`, inside one new group named `name` placed in `parent`
    /// (the model root by default). Call it inside an undo step.
    @discardableResult
    public static func run(_ file: SkpFile, into doc: WBDocument, name: String, parent: Group? = nil) -> SkpImportResult {
        var colors: [Int: String] = [:]
        for m in file.materials { if let id = m.id { colors[id] = hex(m.color) } }
        let colorOf = { (id: Int?) -> String? in id.flatMap { colors[$0] } }
        let top = doc.newGroup(name)
        var r = SkpImportResult(groupId: top.id)
        var skipped = Set<String>()

        for l in file.layers where !defaultLayers.contains(l.name) && !doc.tags.contains(where: { $0.name == l.name }) {
            doc.tags.append(Tag(name: l.name, visible: !l.hidden, color: hex(l.color)))
            r.tags += 1
        }
        let tagOf = { (layer: String) -> String in
            !layer.isEmpty && !defaultLayers.contains(layer) && doc.tags.contains { $0.name == layer } ? layer : ""
        }

        var defs: [Int: SkpFile.Definition] = [:]
        for d in file.definitions { defs[d.id] = d }
        var componentIds: [Int: Int] = [:]
        func component(for def: SkpFile.Definition) -> Int {
            if let id = componentIds[def.id] { return id }
            let id = doc.nextItemId
            doc.nextItemId += 1
            doc.components.append(ComponentDef(id: id, name: def.name.isEmpty ? "Component" : def.name))
            componentIds[def.id] = id
            r.components += 1
            return id
        }
        var cache: [String: Mesh] = [:]
        func meshOf(_ def: SkpFile.Definition, _ inherited: String?) -> Mesh {
            let key = "\(def.id)|\(inherited ?? "")"
            if cache[key] == nil { cache[key] = mesh(def, colorOf: colorOf, inherited: inherited) }
            return cache[key]!.copy()
        }
        func note(_ def: SkpFile.Definition) {
            if def.texts > 0 { skipped.insert("text") }
            if def.dimensions > 0 { skipped.insert("dimensions") }
            if def.sections > 0 { skipped.insert("section planes") }
        }
        func place(_ inst: SkpFile.Instance, into: Group, inherited: String?, depth: Int) {
            guard let def = defs[inst.ref] else { return }
            if def.isImage {
                skipped.insert("images")
                return
            }
            if depth > 64 {
                skipped.insert("components nested more than 64 deep")
                return
            }
            let paint = colorOf(inst.m) ?? inherited
            let g = doc.newGroup(!inst.name.isEmpty ? inst.name : !def.name.isEmpty ? def.name : def.isGroup ? "Group" : "Component")
            g.matrix = matrix(inst.matrix)
            g.mesh = meshOf(def, paint)
            g.hidden = inst.hidden
            g.tag = tagOf(inst.layer)
            if !def.isGroup { g.componentId = component(for: def) }
            if !inst.props.isEmpty { g.attributes["sketchup"] = .object(inst.props.mapValues { .string($0) }) }
            r.groups += 1
            r.faces += g.mesh.faces.count
            into.add(g)
            for child in def.instances { place(child, into: g, inherited: paint, depth: depth + 1) }
            note(def)
        }

        top.mesh = mesh(file.root, colorOf: colorOf, inherited: nil)
        r.faces += top.mesh.faces.count
        for inst in file.root.instances { place(inst, into: top, inherited: nil, depth: 0) }
        note(file.root)
        if file.dimensions > 0 { skipped.insert("dimensions") }
        if file.materials.contains(where: \.textured) { skipped.insert("textures (faces use the average colour)") }
        (parent ?? doc.root).add(top)

        for g in file.root.guideLines {
            guard g.count == 2, let p = g[0], let d = g[1] else { continue }
            doc.guides.append(Guide(id: doc.nextItemId, point: p, dir: d))
            doc.nextItemId += 1
        }
        for p in file.root.guidePoints {
            guard let p else { continue }
            doc.guides.append(Guide(id: doc.nextItemId, point: p))
            doc.nextItemId += 1
        }

        // scenes only into a model with none, so they don't mix with the user's own
        if doc.scenes.isEmpty {
            for p in file.pages {
                guard let eye = p.eye, let target = p.target else { continue }
                doc.scenes.append(Scene(name: p.name.isEmpty ? "Scene \(doc.scenes.count + 1)" : p.name,
                                        camera: .init(position: eye, target: target, perspective: !p.parallel),
                                        hiddenTags: p.hidden.filter { n in doc.tags.contains { $0.name == n } }))
                r.scenes += 1
            }
        }
        r.skipped = skipped.sorted()
        return r
    }
}
