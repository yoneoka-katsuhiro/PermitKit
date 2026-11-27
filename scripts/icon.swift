import AppKit

// Draw in a 100-unit square, with the origin at its upper left.
func drawEmblem(in context: CGContext, pixels: Int) {
  context.scaleBy(x: CGFloat(pixels) / 100, y: CGFloat(pixels) / 100)
  context.translateBy(x: 0, y: 100)
  context.scaleBy(x: 1, y: -1)

  let tile = CGPath(roundedRect: CGRect(x: 6, y: 6, width: 88, height: 88),
                    cornerWidth: 20, cornerHeight: 20, transform: nil)
  context.addPath(tile)
  context.setFillColor(CGColor(gray: 0.975, alpha: 1))
  context.fillPath()
  context.addPath(tile)
  context.setLineWidth(pixels <= 32 ? 1.6 : 0.7)
  context.setStrokeColor(CGColor(gray: 0.78, alpha: 1))
  context.strokePath()

  // A double summit above the water. Both halves of the mark follow the same shoreline.
  let ridge = CGMutablePath()
  ridge.move(to: CGPoint(x: 18.5, y: 50))
  ridge.addLine(to: CGPoint(x: 44.5, y: 22))
  ridge.addLine(to: CGPoint(x: 58, y: 36.5))
  ridge.addLine(to: CGPoint(x: 64.5, y: 29.5))
  ridge.addLine(to: CGPoint(x: 81.5, y: 48.5))
  ridge.addQuadCurve(to: CGPoint(x: 52, y: 48), control: CGPoint(x: 68, y: 51))
  ridge.addQuadCurve(to: CGPoint(x: 18.5, y: 50), control: CGPoint(x: 34, y: 44.2))
  ridge.closeSubpath()
  context.addPath(ridge)
  context.setFillColor(CGColor(gray: 0.115, alpha: 1))
  context.fillPath()

  // On a small Finder icon a wider opening keeps the water distinct from the mountains.
  let gap: CGFloat = pixels <= 32 ? 1.3 : 0
  let leftBank = CGMutablePath()
  leftBank.move(to: CGPoint(x: 18.5, y: 54 + gap))
  leftBank.addQuadCurve(to: CGPoint(x: 43.5, y: 51.2 + gap), control: CGPoint(x: 31, y: 50))
  leftBank.addCurve(to: CGPoint(x: 53, y: 58), control1: CGPoint(x: 54, y: 52.3),
                    control2: CGPoint(x: 59, y: 54.7))
  leftBank.addCurve(to: CGPoint(x: 36.5 - gap, y: 76), control1: CGPoint(x: 41, y: 63),
                    control2: CGPoint(x: 32.5, y: 66))
  leftBank.addQuadCurve(to: CGPoint(x: 18.5, y: 54 + gap), control: CGPoint(x: 23, y: 70.2))
  leftBank.closeSubpath()

  let rightBank = CGMutablePath()
  rightBank.move(to: CGPoint(x: 55 + gap, y: 52.5 + gap))
  rightBank.addQuadCurve(to: CGPoint(x: 81.5, y: 52.5 + gap), control: CGPoint(x: 71, y: 55))
  rightBank.addCurve(to: CGPoint(x: 46 + gap, y: 79), control1: CGPoint(x: 78, y: 68),
                     control2: CGPoint(x: 63, y: 82))
  rightBank.addCurve(to: CGPoint(x: 56.5 + gap, y: 61), control1: CGPoint(x: 37, y: 71),
                     control2: CGPoint(x: 47.5, y: 65.6))
  rightBank.addQuadCurve(to: CGPoint(x: 55 + gap, y: 52.5 + gap), control: CGPoint(x: 67, y: 55.5))
  rightBank.closeSubpath()
  context.addPath(leftBank)
  context.addPath(rightBank)
  context.setFillColor(CGColor(gray: 0.23, alpha: 1))
  context.fillPath()
}

let target = URL(fileURLWithPath: CommandLine.arguments[1])
for size in [16, 32, 128, 256, 512] {
  for scale in [1, 2] {
    let pixels = size * scale
    let bitmap = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
      samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
      bytesPerRow: 0, bitsPerPixel: 0)!
    let context = NSGraphicsContext(bitmapImageRep: bitmap)!.cgContext
    context.setAllowsAntialiasing(true)
    drawEmblem(in: context, pixels: pixels)
    let filename = "icon_\(size)x\(size)" + (scale == 2 ? "@2x" : "") + ".png"
    try bitmap.representation(using: .png, properties: [:])!.write(to: target.appendingPathComponent(filename))
  }
}
