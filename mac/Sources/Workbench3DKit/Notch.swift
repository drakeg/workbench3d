import Foundation
import simd

/// The rectangle missing from one corner of an L-shaped part, across and along its length.
public struct Notch: Equatable, Sendable, Codable {
    public var width: Double
    public var length: Double
    public init(width: Double, length: Double) {
        self.width = width
        self.length = length
    }
}

extension Notch {
    private static let eps = 1e-5

    /// If a part is a flat L (a rectangle with one square corner cut out, the same all the way
    /// through its thickness), the size of the missing corner; otherwise nil.
    /// A port of findNotch in src/core/notch.ts.
    public static func find(in mesh: Mesh) -> Notch? {
        guard !mesh.faces.isEmpty, !mesh.verts.isEmpty else { return nil }
        let box = mesh.bounds()
        let size = box.size
        let order = [0, 1, 2].sorted { size[$0] != size[$1] ? size[$0] < size[$1] : $0 < $1 }
        let (t, w, l) = (order[0], order[1], order[2])
        guard size[t] >= eps else { return nil }

        var caps: [(inner: V2, corner: V2, level: Double)] = []
        for face in mesh.orderedFaces {
            let across = abs(mesh.normal(face)[t])
            if across < 1e-6 { continue } // an edge face, square to the caps
            guard across >= 1 - 1e-6, face.holes.isEmpty else { return nil }
            let pts = corners(mesh.loopPoints(face.outer).map { V2($0[w], $0[l]) })
            guard pts.count == 6 else { return nil }
            for i in 0..<6 {
                let a = pts[i], b = pts[(i + 1) % 6]
                if abs(a.x - b.x) > eps, abs(a.y - b.y) > eps { return nil }
            }
            // one of the six is strictly inside the bounding rectangle, and one bounding corner has no vertex
            let lo = V2(box.min[w], box.min[l]), hi = V2(box.max[w], box.max[l])
            let inside = pts.filter { $0.x > lo.x + eps && $0.x < hi.x - eps && $0.y > lo.y + eps && $0.y < hi.y - eps }
            let bounding = [V2(lo.x, lo.y), V2(lo.x, hi.y), V2(hi.x, lo.y), V2(hi.x, hi.y)]
            let missing = bounding.filter { c in !pts.contains { near($0, c) } }
            guard inside.count == 1, missing.count == 1, let first = face.outer.first else { return nil }
            caps.append((inside[0], missing[0], mesh.v(first)[t]))
        }
        guard caps.count == 2 else { return nil }
        let a = caps[0], b = caps[1]
        guard near(a.inner, b.inner), near(a.corner, b.corner), abs(abs(a.level - b.level) - size[t]) <= eps else { return nil }
        return Notch(width: abs(a.corner.x - a.inner.x), length: abs(a.corner.y - a.inner.y))
    }

    private static func near(_ a: V2, _ b: V2) -> Bool { abs(a.x - b.x) < eps && abs(a.y - b.y) < eps }

    /// The outline without points in the middle of a straight run.
    private static func corners(_ pts: [V2]) -> [V2] {
        pts.indices.filter { i in
            let p = pts[i], a = pts[(i + pts.count - 1) % pts.count], b = pts[(i + 1) % pts.count]
            let ux = p.x - a.x, uy = p.y - a.y, vx = b.x - p.x, vy = b.y - p.y
            return abs(ux * vy - uy * vx) > eps * max(1e-9, hypot(ux, uy) * hypot(vx, vy))
        }.map { pts[$0] }
    }
}
