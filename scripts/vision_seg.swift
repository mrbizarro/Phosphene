// Phosphene Image Studio 2.0 — Native Apple Vision Neural Engine Segmentation Helper
// Uses macOS Vision.framework (VNGenerateForegroundInstanceMaskRequest, macOS 14+).
// Modes:
//   subject <in.png> <out_mask.png> <out_cutout.png>
//   point   <in.png> <out_mask.png> <out_cutout.png> <x_norm> <y_norm>
//   split   <in.png> <out_dir>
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

let args = CommandLine.arguments
if args.count < 4 {
    fputs("Usage: vision_seg <subject|point|split> <in_path> ...\n", stderr)
    exit(2)
}

let mode = args[1]
let inPath = args[2]

guard let inputCI = CIImage(contentsOf: URL(fileURLWithPath: inPath)) else {
    fputs("Failed to load image\n", stderr)
    exit(3)
}

let handler = VNImageRequestHandler(ciImage: inputCI, options: [:])
let req = VNGenerateForegroundInstanceMaskRequest()
let ctx = CIContext(options: [.useSoftwareRenderer: false])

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

    if mode == "split" {
        let outDir = args[3]
        try FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
        // 1. Combined mask for background separation
        let allBuf = try result.generateScaledMaskForImage(forInstances: all, from: handler)
        let allCI = CIImage(cvPixelBuffer: allBuf)
        _ = savePNG(allCI, extent: inputCI.extent, to: "\(outDir)/all_mask.png", ctx: ctx)

        // 2. Each individual foreground instance as its own transparent RGBA layer + mask
        var ids: [Int] = []
        for instId in all {
            let single = IndexSet(integer: instId)
            let mBuf = try result.generateScaledMaskForImage(forInstances: single, from: handler)
            let mCI = CIImage(cvPixelBuffer: mBuf)
            let ok = renderCutout(
                input: inputCI,
                mask: mCI,
                extent: inputCI.extent,
                outMask: "\(outDir)/inst_\(instId)_mask.png",
                outCutout: "\(outDir)/inst_\(instId)_rgba.png",
                ctx: ctx
            )
            if ok { ids.append(instId) }
        }
        let idList = ids.map { String($0) }.joined(separator: ",")
        print("{\"ok\":true,\"instance_ids\":[\(idList)]}")
        exit(0)
    }

    fputs("Unknown mode: \(mode)\n", stderr)
    exit(2)
} catch {
    fputs("Vision error: \(error)\n", stderr)
    exit(5)
}
