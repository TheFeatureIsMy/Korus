import Foundation

private final class SpeechCallResult: @unchecked Sendable {
  var code: Int32 = 1
  var data = Data()
}

private func writeToBuffer(
  _ data: Data,
  _ outBuf: UnsafeMutablePointer<CChar>,
  _ outLen: Int32
) {
  guard outLen > 0 else { return }
  let count = min(data.count, Int(outLen) - 1)
  data.withUnsafeBytes { source in
    if count > 0, let base = source.baseAddress {
      outBuf.update(from: base.assumingMemoryBound(to: CChar.self), count: count)
    }
  }
  outBuf[count] = 0
}

// Synchronous C ABI so callers can run it on a background thread without C-to-JS callbacks.
// Exit codes match the former helper CLI: 0 ok, 1 failure, 2 unsupportedLocale, 3 unavailable, 64 usage.
@_cdecl("korus_apple_speech_run")
public func korusAppleSpeechRun(
  _ commandPtr: UnsafePointer<CChar>,
  _ arg1Ptr: UnsafePointer<CChar>?,
  _ arg2Ptr: UnsafePointer<CChar>?,
  _ outBuf: UnsafeMutablePointer<CChar>,
  _ outLen: Int32
) -> Int32 {
  let command = String(cString: commandPtr)
  let arg1 = arg1Ptr.map { String(cString: $0) } ?? ""
  let arg2 = arg2Ptr.map { String(cString: $0) } ?? ""
  let semaphore = DispatchSemaphore(value: 0)
  let result = SpeechCallResult()

  Task.detached {
    defer { semaphore.signal() }
    do {
      let value: String
      switch command {
      case "available":
        value = try await AppleSpeechEngine.supportedLocales().joined(separator: ",")
      case "prepare":
        value = try await AppleSpeechEngine.prepare(arg1)
      case "transcribe":
        value = try await AppleSpeechEngine.transcribe(arg1, file: URL(fileURLWithPath: arg2))
      default:
        result.code = 64
        result.data = Data("Unknown command.\n".utf8)
        return
      }
      result.code = 0
      result.data = (try? JSONSerialization.data(withJSONObject: ["value": value])) ?? Data()
    } catch let failure as AppleSpeechEngine.Failure {
      result.data = Data((failure.localizedDescription + "\n").utf8)
      switch failure {
      case .unsupportedLocale: result.code = 2
      case .unavailable: result.code = 3
      case .unknownAssetStatus: result.code = 1
      }
    } catch {
      result.code = 1
      result.data = Data((error.localizedDescription + "\n").utf8)
    }
  }
  semaphore.wait()

  if result.code == 0 && result.data.count >= Int(outLen) {
    writeToBuffer(Data("Result exceeds buffer capacity.\n".utf8), outBuf, outLen)
    return 1
  }
  writeToBuffer(result.data, outBuf, outLen)
  return result.code
}
