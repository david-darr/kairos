// Prints "<window number> <width> <height>" for the largest normal (layer 0, on screen) window of a process, for
// screencapture -l: the main window, not a small overlay the app may also show.
// With --display, prints the main display's size in points instead.
import CoreGraphics
import Foundation

let arguments = CommandLine.arguments
if arguments.count > 1, arguments[1] == "--display" {
    let bounds = CGDisplayBounds(CGMainDisplayID())
    print("Display \(Int(bounds.width))x\(Int(bounds.height)) points")
    exit(0)
}
guard arguments.count > 1, let pid = Int32(arguments[1]) else { exit(2) }
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
var best: (number: Int, width: Int, height: Int)? = nil
for window in windows {
    let owner = (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value
    let layer = (window[kCGWindowLayer as String] as? NSNumber)?.intValue
    guard owner == pid, layer == 0, let number = (window[kCGWindowNumber as String] as? NSNumber)?.intValue else { continue }
    let bounds = window[kCGWindowBounds as String] as? [String: Any] ?? [:]
    let width = (bounds["Width"] as? NSNumber)?.intValue ?? 0
    let height = (bounds["Height"] as? NSNumber)?.intValue ?? 0
    if best == nil || width * height > best!.width * best!.height { best = (number, width, height) }
}
guard let found = best else { exit(1) }
print("\(found.number) \(found.width) \(found.height)")
