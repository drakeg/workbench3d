import AppKit
import JavaScriptCore
import UniformTypeIdentifiers
import Workbench3DKit

/// Reads SketchUp .skp files with the same MIT-licensed reader as the web app (openskp), bundled
/// for JavaScriptCore by scripts/build-mac-skp.mjs into Resources/skp-parser.js. The script turns
/// the file into a JSON description; Workbench3DKit's SkpImport builds the groups from it.
nonisolated enum SkpReader {
    enum Failure: LocalizedError {
        case readerMissing, readerBroken(String), notSketchUp(String)
        var errorDescription: String? {
            switch self {
            case .readerMissing: "The SketchUp reader is missing from the app. Reinstall Workbench3D."
            case .readerBroken(let why): "The SketchUp reader didn't start: \(why)"
            case .notSketchUp(let why): "This doesn't look like a SketchUp file Workbench3D can read (SketchUp 2013 or later). \(why)"
            }
        }
    }

    /// The bundled script: in the app's Resources, or next to the source when run with `swift run`.
    static var scriptURL: URL? {
        if let u = Bundle.main.url(forResource: "skp-parser", withExtension: "js") { return u }
        let dev = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Resources/skp-parser.js")
        return FileManager.default.fileExists(atPath: dev.path) ? dev : nil
    }

    /// .skp bytes -> the reader's description of the file. Runs on any thread.
    static func read(_ data: Data, script: String) throws -> SkpFile {
        guard let ctx = JSContext() else { throw Failure.readerBroken("no JavaScript context") }
        // With no exception handler set, JSContext keeps the last exception in `exception`.
        ctx.evaluateScript(script)
        if let e = ctx.exception {
            throw Failure.readerBroken(e.toString() ?? "unknown error")
        }
        guard let parse = ctx.objectForKeyedSubscript("wb3dParseSkp"), !parse.isUndefined else {
            throw Failure.readerBroken("wb3dParseSkp is not defined")
        }
        // Hand the bytes over as a Uint8Array without converting them one by one.
        let bytes = UnsafeMutableRawPointer.allocate(byteCount: max(data.count, 1), alignment: 16)
        data.copyBytes(to: bytes.assumingMemoryBound(to: UInt8.self), count: data.count)
        let deallocate: JSTypedArrayBytesDeallocator = { p, _ in p?.deallocate() }
        var exc: JSValueRef?
        guard let arr = JSObjectMakeTypedArrayWithBytesNoCopy(ctx.jsGlobalContextRef, kJSTypedArrayTypeUint8Array, bytes, data.count,
                                                             deallocate, nil, &exc) else {
            bytes.deallocate()
            throw Failure.readerBroken("couldn't pass the file to the reader")
        }
        let result = parse.call(withArguments: [JSValue(jsValueRef: arr, in: ctx)!])
        if let e = ctx.exception { throw Failure.notSketchUp(e.toString() ?? "") }
        guard let json = result?.toString(), result?.isString == true else { throw Failure.notSketchUp("The reader returned nothing.") }
        return try SkpFile(json: Data(json.utf8))
    }
}

extension Editor {
    /// File > Import…: pick a SketchUp file and import it.
    func chooseImport(window: NSWindow?) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [UTType(filenameExtension: "skp") ?? .data]
        panel.allowsMultipleSelection = false
        panel.message = "Choose a SketchUp model (.skp) to import into this model."
        let go = { if let url = panel.url { self.importFile(at: url) } }
        if let window { panel.beginSheetModal(for: window) { if $0 == .OK { go() } } } else if panel.runModal() == .OK { go() }
    }

    /// Import a SketchUp file into the open model as one group, in the group being edited.
    /// Reading happens off the main thread; the import is one undo step.
    func importFile(at url: URL) {
        guard url.pathExtension.lowercased() == "skp" else {
            showToast("Workbench3D can import SketchUp files (.skp). \(url.lastPathComponent) isn't one.")
            return
        }
        guard let scriptURL = SkpReader.scriptURL, let script = try? String(contentsOf: scriptURL, encoding: .utf8) else {
            NSApp.presentError(SkpReader.Failure.readerMissing)
            return
        }
        let name = url.deletingPathExtension().lastPathComponent
        showToast("Importing \(url.lastPathComponent)…")
        Task {
            let result = await Task.detached(priority: .userInitiated) { () -> Result<SkpFile, Error> in
                let access = url.startAccessingSecurityScopedResource()
                defer { if access { url.stopAccessingSecurityScopedResource() } }
                do { return .success(try SkpReader.read(Data(contentsOf: url), script: script)) } catch { return .failure(error) }
            }.value
            finishImport(result, name: name, file: url.lastPathComponent)
        }
    }

    private func finishImport(_ result: Result<SkpFile, Error>, name: String, file: String) {
        switch result {
        case .failure(let error):
            let alert = NSAlert(error: error)
            alert.messageText = "Couldn't import \(file)"
            alert.informativeText = error.localizedDescription
            alert.runModal()
        case .success(let skp):
            let parent = context
            let r = perform("Import \(name)") { SkpImport.run(skp, into: doc, name: name, parent: parent) }
            select(Selection(groups: [r.groupId]))
            zoomExtents()
            func n(_ c: Int, _ one: String, _ many: String) -> String { "\(c) \(c == 1 ? one : many)" }
            var parts = [n(r.faces, "face", "faces"), n(r.groups, "group or component", "groups and components")]
            if r.tags > 0 { parts.append(n(r.tags, "tag", "tags")) }
            if r.scenes > 0 { parts.append(n(r.scenes, "scene", "scenes")) }
            var msg = "Imported \(file): \(parts.joined(separator: ", "))."
            if !r.skipped.isEmpty { msg += " Not imported yet: \(r.skipped.joined(separator: ", "))." }
            showToast(msg)
        }
    }
}
