// Phosphene Image Studio 2.0 — Native Apple Vision Neural Engine Segmentation Helper
// Uses macOS Vision.framework (VNGenerateForegroundInstanceMaskRequest, macOS 14+).
// Modes:
//   subject <in.png> <out_mask.png> <out_cutout.png>
//   point   <in.png> <out_mask.png> <out_cutout.png> <x_norm> <y_norm>
//   split   <in.png> <out_dir>
//   film    <in.mp4> <out_masks.raw> <out.json>   (every frame: one 8-bit matte, face and head points)
//   names   <in.png>                              (what is in the picture, in the words of Vision's own list)
import AVFoundation
import Foundation
import Vision
import CoreImage
import AppKit

func savePNG(_ ci: CIImage, extent: CGRect, to path: String, ctx: CIContext) -> Bool {
    guard let cg = ctx.createCGImage(ci, from: extent) else { return false }
    let rep = NSBitmapImageRep(cgImage: cg)
    guard let data = rep.representation(using: .png, properties: [:]) else { return false }
    do {
        try data.write(to: URL(fileURLWithPath: path))
        return true
    } catch {
        return false
    }
}

func renderCutout(input: CIImage, mask: CIImage, extent: CGRect, outMask: String, outCutout: String, ctx: CIContext) -> Bool {
    let ok1 = savePNG(mask, extent: extent, to: outMask, ctx: ctx)
    let clearBg = CIImage(color: CIColor(red: 0, green: 0, blue: 0, alpha: 0)).cropped(to: extent)
    guard let blend = CIFilter(name: "CIBlendWithMask") else { return false }
    blend.setValue(input, forKey: kCIInputImageKey)
    blend.setValue(clearBg, forKey: kCIInputBackgroundImageKey)
    blend.setValue(mask, forKey: kCIInputMaskImageKey)
    guard let outCI = blend.outputImage else { return false }
    let ok2 = savePNG(outCI, extent: extent, to: outCutout, ctx: ctx)
    return ok1 && ok2
}

func instanceAt(pixelBuffer: CVPixelBuffer, xNorm: Double, yNorm: Double) -> Int {
    CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
    let w = CVPixelBufferGetWidth(pixelBuffer)
    let h = CVPixelBufferGetHeight(pixelBuffer)
    let bpr = CVPixelBufferGetBytesPerRow(pixelBuffer)
    guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return 0 }
    let px = max(0, min(w - 1, Int((xNorm * Double(w)).rounded())))
    let py = max(0, min(h - 1, Int((yNorm * Double(h)).rounded())))
    let ptr = base.assumingMemoryBound(to: UInt8.self)
    let direct = Int(ptr[py * bpr + px])
    if direct > 0 { return direct }
    // Search tiny 7x7 neighborhood for forgiving clicks near thin edges (hair, bow, straps)
    for r in 1...4 {
        for dy in -r...r {
            for dx in -r...r {
                let nx = px + dx, ny = py + dy
                if nx >= 0 && nx < w && ny >= 0 && ny < h {
                    let v = Int(ptr[ny * bpr + nx])
                    if v > 0 { return v }
                }
            }
        }
    }
    return 0
}

// ---- film: mattes and head measurements for every frame of a short clip ----

func num(_ v: Double) -> String { return String(format: "%.5f", v) }

func matteBytes(_ buf: CVPixelBuffer) -> Data {
    CVPixelBufferLockBaseAddress(buf, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buf, .readOnly) }
    let w = CVPixelBufferGetWidth(buf), h = CVPixelBufferGetHeight(buf)
    let bpr = CVPixelBufferGetBytesPerRow(buf)
    var out = Data(count: w * h)
    guard let base = CVPixelBufferGetBaseAddress(buf) else { return out }
    let isFloat = CVPixelBufferGetPixelFormatType(buf) == kCVPixelFormatType_OneComponent32Float
    out.withUnsafeMutableBytes { (dst: UnsafeMutableRawBufferPointer) in
        guard let d = dst.bindMemory(to: UInt8.self).baseAddress else { return }
        for y in 0..<h {
            let row = base.advanced(by: y * bpr)
            if isFloat {
                let f = row.assumingMemoryBound(to: Float32.self)
                for x in 0..<w { d[y * w + x] = UInt8(max(0, min(255, (f[x] * 255).rounded()))) }
            } else {
                let b = row.assumingMemoryBound(to: UInt8.self)
                for x in 0..<w { d[y * w + x] = b[x] }
            }
        }
    }
    return out
}

// How open the eyes are: height over width, both eyes together. A blink is near zero.
func eyesOpen(_ marks: VNFaceLandmarks2D?, _ size: CGSize) -> Double? {
    var tall = 0.0, wide = 0.0
    for eye in [marks?.leftEye, marks?.rightEye] {
        guard let p = eye?.pointsInImage(imageSize: size), p.count > 3 else { continue }
        let xs = p.map { Double($0.x) }, ys = p.map { Double($0.y) }
        tall += ys.max()! - ys.min()!
        wide += xs.max()! - xs.min()!
    }
    return wide > 4 ? tall / wide : nil
}

func frameRow(_ i: Int, _ pixels: CVPixelBuffer) -> (Data, String) {
    let w = CVPixelBufferGetWidth(pixels), h = CVPixelBufferGetHeight(pixels)
    let handler = VNImageRequestHandler(cvPixelBuffer: pixels, options: [:])
    let subject = VNGenerateForegroundInstanceMaskRequest()
    let faces = VNDetectFaceRectanglesRequest()
    faces.revision = VNDetectFaceRectanglesRequestRevision3   // the revision that measures yaw and pitch in real degrees
    let body = VNDetectHumanBodyPoseRequest()
    try? handler.perform([subject, faces, body])
    var matte = Data(count: w * h)
    if let r = subject.results?.first, !r.allInstances.isEmpty,
       let buf = try? r.generateScaledMaskForImage(forInstances: r.allInstances, from: handler) {
        matte = matteBytes(buf)
    }
    let marks = VNDetectFaceLandmarksRequest()
    marks.inputFaceObservations = faces.results
    if !(faces.results ?? []).isEmpty { try? handler.perform([marks]) }
    var faceRows: [String] = []
    for (n, f) in (faces.results ?? []).enumerated() {
        let b = f.boundingBox
        let seen = marks.results ?? []
        let eyes = n < seen.count ? eyesOpen(seen[n].landmarks, CGSize(width: w, height: h)) : nil
        faceRows.append("{\"x\":\(num(b.minX)),\"y\":\(num(1 - b.maxY)),\"w\":\(num(b.width)),\"h\":\(num(b.height)),"
            + "\"yaw\":\(num(f.yaw?.doubleValue ?? 0)),\"pitch\":\(num(f.pitch?.doubleValue ?? 0)),"
            + (eyes.map { "\"eyes\":\(num($0))," } ?? "")
            + "\"roll\":\(num(f.roll?.doubleValue ?? 0)),\"conf\":\(num(Double(f.confidence)))}")
    }
    var points: [String] = []
    if let b = body.results?.first {
        let want: [(String, VNHumanBodyPoseObservation.JointName)] = [
            ("nose", .nose), ("leye", .leftEye), ("reye", .rightEye), ("lear", .leftEar), ("rear", .rightEar),
            ("neck", .neck), ("lsho", .leftShoulder), ("rsho", .rightShoulder),
        ]
        for (name, joint) in want {
            if let p = try? b.recognizedPoint(joint), p.confidence > 0.05 {
                points.append("\"\(name)\":[\(num(p.location.x)),\(num(1 - p.location.y)),\(num(Double(p.confidence)))]")
            }
        }
    }
    return (matte, "{\"i\":\(i),\"faces\":[\(faceRows.joined(separator: ","))],\"points\":{\(points.joined(separator: ","))}}")
}

func runFilm(_ inPath: String, _ outMasks: String, _ outJSON: String) -> Int32 {
    let asset = AVURLAsset(url: URL(fileURLWithPath: inPath))
    guard let track = asset.tracks(withMediaType: .video).first,
          let reader = try? AVAssetReader(asset: asset) else { return 3 }
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
    output.alwaysCopiesSampleData = true
    reader.add(output)
    guard reader.startReading() else { return 3 }
    var frames: [CVPixelBuffer] = []
    while let sample = output.copyNextSampleBuffer() {
        if let px = CMSampleBufferGetImageBuffer(sample) { frames.append(px) }
    }
    if frames.isEmpty { return 3 }
    var rows = [String](repeating: "", count: frames.count)
    var mattes = [Data](repeating: Data(), count: frames.count)
    let lock = NSLock()
    let gate = DispatchSemaphore(value: 4)
    let group = DispatchGroup()
    for (i, px) in frames.enumerated() {
        gate.wait()
        DispatchQueue.global(qos: .userInitiated).async(group: group) {
            autoreleasepool {
                let (matte, row) = frameRow(i, px)
                lock.lock(); mattes[i] = matte; rows[i] = row; lock.unlock()
            }
            gate.signal()
        }
    }
    group.wait()
    var all = Data()
    for m in mattes { all.append(m) }
    let w = CVPixelBufferGetWidth(frames[0]), h = CVPixelBufferGetHeight(frames[0])
    let json = "{\"ok\":true,\"width\":\(w),\"height\":\(h),\"count\":\(frames.count),\"frames\":[\(rows.joined(separator: ","))]}"
    do {
        try all.write(to: URL(fileURLWithPath: outMasks))
        try json.write(toFile: outJSON, atomically: true, encoding: .utf8)
    } catch { return 6 }
    print("{\"ok\":true,\"count\":\(frames.count)}")
    return 0
}

let args = CommandLine.arguments
if args.count < 3 {
    fputs("Usage: vision_seg <subject|point|split|faces|names|film> <in_path> ...\n", stderr)
    exit(2)
}

let mode = args[1]
let inPath = args[2]

if mode == "film" {
    if args.count < 5 { exit(2) }
    exit(runFilm(inPath, args[3], args[4]))
}

guard let inputCI = CIImage(contentsOf: URL(fileURLWithPath: inPath)) else {
    fputs("Failed to load image\n", stderr)
    exit(3)
}

let handler = VNImageRequestHandler(ciImage: inputCI, options: [:])

if mode == "names" {
    let nReq = VNClassifyImageRequest()
    do {
        try handler.perform([nReq])
        let rows = (nReq.results ?? []).filter { $0.confidence >= 0.12 }.map { "\"\($0.identifier)\":\(num(Double($0.confidence)))" }
        print("{\"ok\":true,\"names\":{\(rows.joined(separator: ","))}}")
        exit(0)
    } catch {
        fputs("Vision names error: \(error)\n", stderr)
        exit(5)
    }
}

if mode == "faces" {
    let fReq = VNDetectFaceRectanglesRequest()
    fReq.revision = VNDetectFaceRectanglesRequestRevision3
    do {
        try handler.perform([fReq])
        var rows: [String] = []
        var turns: [String] = []
        for obs in (fReq.results ?? []) {
            let b = obs.boundingBox
            let x = Double(b.origin.x)
            let y = Double(1.0 - b.origin.y - b.size.height)
            let w = Double(b.size.width)
            let h = Double(b.size.height)
            rows.append("[\(x),\(y),\(w),\(h)]")
            turns.append("[\(num(obs.yaw?.doubleValue ?? 0)),\(num(obs.pitch?.doubleValue ?? 0))]")
        }
        print("{\"ok\":true,\"faces\":[\(rows.joined(separator: ","))],\"turns\":[\(turns.joined(separator: ","))]}")
        exit(0)
    } catch {
        fputs("Vision face error: \(error)\n", stderr)
        exit(5)
    }
}

if args.count < 4 {
    fputs("Usage: vision_seg <subject|point|split> <in_path> ...\n", stderr)
    exit(2)
}

let req = VNGenerateForegroundInstanceMaskRequest()
let ctx = CIContext(options: [.useSoftwareRenderer: false])

if mode == "split" {
    // Who stands out, one by one (inst_1..), and everybody the Mac knows for a person (inst_101..):
    // somebody seen from behind at the edge, or sitting in the back, stands out to nobody.
    let outDir = args[3]
    let people = VNGeneratePersonInstanceMaskRequest()
    do {
        try FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
        try handler.perform([req, people])
        func write(_ found: VNInstanceMaskObservation?, _ first: Int) throws -> String {
            var ids: [String] = []
            for id in found?.allInstances ?? IndexSet() {
                let buf = try found!.generateScaledMaskForImage(forInstances: IndexSet(integer: id), from: handler)
                if savePNG(CIImage(cvPixelBuffer: buf), extent: inputCI.extent, to: "\(outDir)/inst_\(first + id)_mask.png", ctx: ctx) { ids.append("\(first + id)") }
            }
            return ids.joined(separator: ",")
        }
        let front = try write(req.results?.first, 0), persons = try write(people.results?.first, 100)
        if front.isEmpty && persons.isEmpty { fputs("NO_INSTANCES\n", stderr); exit(10) }
        // Where shoulders, hands or a face can be made out: a red armchair may have the outline of a person, but none of these.
        // Somebody seen from behind has no face and hardly a joint. The Mac still knows a body there, and never took a chair for one.
        let body = VNDetectHumanBodyPoseRequest(), face = VNDetectFaceRectanglesRequest()
        let whole = VNDetectHumanRectanglesRequest(), upper = VNDetectHumanRectanglesRequest()
        whole.upperBodyOnly = false
        upper.upperBodyOnly = true
        try? handler.perform([body, face, whole, upper])
        var joints: [String] = [], faces: [String] = [], bodies: [String] = [], arms: [String] = []
        for b in body.results ?? [] {
            let points = (try? b.recognizedPoints(.all)) ?? [:]
            for (_, p) in points where p.confidence > 0.1 {
                joints.append("[\(num(p.location.x)),\(num(1 - p.location.y)),\(num(Double(p.confidence)))]")
            }
            // Wrist and elbow: what hangs from a hand is below it.
            for (w, e) in [(points[.leftWrist], points[.leftElbow]), (points[.rightWrist], points[.rightElbow])] {
                guard let w = w, let e = e, min(w.confidence, e.confidence) > 0.1 else { continue }
                arms.append("[\(num(w.location.x)),\(num(1 - w.location.y)),\(num(e.location.x)),\(num(1 - e.location.y)),\(num(Double(min(w.confidence, e.confidence))))]")
            }
        }
        for f in face.results ?? [] { faces.append("[\(num(f.boundingBox.midX)),\(num(1 - f.boundingBox.midY)),\(num(Double(f.confidence)))]") }
        for r in (whole.results ?? []) + (upper.results ?? []) {
            let b = r.boundingBox
            bodies.append("[\(num(b.minX)),\(num(1 - b.maxY)),\(num(b.width)),\(num(b.height)),\(num(Double(r.confidence)))]")
        }
        print("{\"ok\":true,\"instance_ids\":[\(front)],\"person_ids\":[\(persons)],\"joints\":[\(joints.joined(separator: ","))],\"faces\":[\(faces.joined(separator: ","))],\"bodies\":[\(bodies.joined(separator: ","))],\"arms\":[\(arms.joined(separator: ","))]}")
        exit(0)
    } catch {
        fputs("Vision error: \(error)\n", stderr)
        exit(5)
    }
}

do {
    try handler.perform([req])
    guard let result = req.results?.first else {
        fputs("NO_INSTANCES\n", stderr)
        exit(10)
    }
    let all = result.allInstances
    if all.isEmpty {
        fputs("NO_INSTANCES\n", stderr)
        exit(10)
    }

    if mode == "subject" {
        let outMask = args[3]
        let outCutout = args[4]
        let maskBuf = try result.generateScaledMaskForImage(forInstances: all, from: handler)
        let maskCI = CIImage(cvPixelBuffer: maskBuf)
        if !renderCutout(input: inputCI, mask: maskCI, extent: inputCI.extent, outMask: outMask, outCutout: outCutout, ctx: ctx) {
            exit(6)
        }
        print("{\"ok\":true,\"instances\":\(all.count)}")
        exit(0)
    }

    if mode == "point" {
        if args.count < 7 { exit(2) }
        let outMask = args[3]
        let outCutout = args[4]
        let xNorm = Double(args[5]) ?? 0.5
        let yNorm = Double(args[6]) ?? 0.5
        let hitId = instanceAt(pixelBuffer: result.instanceMask, xNorm: xNorm, yNorm: yNorm)
        if hitId <= 0 || !all.contains(hitId) {
            fputs("MISS_INSTANCE\n", stderr)
            exit(11)
        }
        let picked = IndexSet(integer: hitId)
        let maskBuf = try result.generateScaledMaskForImage(forInstances: picked, from: handler)
        let maskCI = CIImage(cvPixelBuffer: maskBuf)
        if !renderCutout(input: inputCI, mask: maskCI, extent: inputCI.extent, outMask: outMask, outCutout: outCutout, ctx: ctx) {
            exit(6)
        }
        print("{\"ok\":true,\"instance_id\":\(hitId),\"total_instances\":\(all.count)}")
        exit(0)
    }

    fputs("Unknown mode: \(mode)\n", stderr)
    exit(2)
} catch {
    fputs("Vision error: \(error)\n", stderr)
    exit(5)
}
