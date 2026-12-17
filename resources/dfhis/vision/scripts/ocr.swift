import Foundation
import Vision
import AppKit

// 用法: swiftc -O ocr.swift -o ocr && ./ocr <图片> [scale]
// 输出 JSON: {"image":..., "pxW":..., "pxH":..., "lines":[{text,x,y,w,h,conf}]}
// 坐标单位为 scale 归一化后的像素；HIS 2560px 截图用 scale=2 与 PNG 原始像素对齐。

struct Line: Codable {
    let text: String
    let x: Double   // pixel left
    let y: Double   // pixel top
    let w: Double
    let h: Double
    let conf: Double
}

let args = CommandLine.arguments
guard args.count > 2 else { exit(2) }
let path = args[1]
let scale = Double(args[2]) ?? 2.0

guard let img = NSImage(contentsOfFile: path),
      let tiff = img.tiffRepresentation,
      let bmp = NSBitmapImageRep(data: tiff),
      let cg = bmp.cgImage else {
    FileHandle.standardError.write("cannot load \(path)\n".data(using: .utf8)!)
    exit(1)
}
let W = Double(cg.width)
let H = Double(cg.height)

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "en-US"]
request.usesLanguageCorrection = false
request.minimumTextHeight = 0.004

let handler = VNImageRequestHandler(cgImage: cg, options: [:])
do { try handler.perform([request]) } catch {
    FileHandle.standardError.write("ocr failed \(error)\n".data(using: .utf8)!)
    exit(1)
}

var out: [Line] = []
for o in request.results ?? [] {
    guard let c = o.topCandidates(1).first else { continue }
    let bb = o.boundingBox
    let px = bb.minX * W
    let py = (1.0 - bb.maxY) * H
    let pw = bb.width * W
    let ph = bb.height * H
    out.append(Line(text: c.string, x: (px/scale).rounded(), y: (py/scale).rounded(), w: (pw/scale).rounded(), h: (ph/scale).rounded(), conf: Double(c.confidence)))
}
let enc = JSONEncoder()
enc.outputFormatting = [.withoutEscapingSlashes]
if let d = try? enc.encode(out), let s = String(data: d, encoding: .utf8) {
    print("{\"image\":\"\(path)\",\"pxW\":\(Int(W/scale)),\"pxH\":\(Int(H/scale)),\"lines\":\(s)}")
}
