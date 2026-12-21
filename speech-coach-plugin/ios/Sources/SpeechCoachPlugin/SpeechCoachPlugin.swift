import Foundation
import UIKit
import Capacitor
import AVFoundation
import Speech

/// Records the user's speech to a WAV file, streams live partial transcripts
/// (for the teleprompter) and microphone levels, then transcribes the file
/// on-device to get a timestamp for every word.
@objc(SpeechCoachPlugin)
public class SpeechCoachPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SpeechCoachPlugin"
    public let jsName = "SpeechCoach"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "ensurePermissions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getRecordingPath", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteRecording", returnType: CAPPluginReturnPromise)
    ]

    private let audioEngine = AVAudioEngine()
    private let lock = NSLock()

    private var recognizer: SFSpeechRecognizer?
    private var liveRequest: SFSpeechAudioBufferRecognitionRequest?
    private var liveTask: SFSpeechRecognitionTask?
    private var fileTask: SFSpeechRecognitionTask?
    private var audioFile: AVAudioFile?

    private var recordingId: String?
    private var fileURL: URL?
    private var startDate: Date?
    private var isRecording = false

    // Live transcript bookkeeping (a live task is restarted if iOS ends it early)
    private var liveGeneration = 0
    private var committedText = ""
    private var currentPartial = ""
    private var lastLevelEmit: TimeInterval = 0

    // MARK: - Permissions

    @objc func ensurePermissions(_ call: CAPPluginCall) {
        SFSpeechRecognizer.requestAuthorization { status in
            let speechOK = status == .authorized
            let finish: (Bool) -> Void = { micOK in
                call.resolve(["speech": speechOK, "microphone": micOK])
            }
            if #available(iOS 17.0, *) {
                AVAudioApplication.requestRecordPermission(completionHandler: finish)
            } else {
                AVAudioSession.sharedInstance().requestRecordPermission(finish)
            }
        }
    }

    // MARK: - Recording

    @objc func start(_ call: CAPPluginCall) {
        let localeId = call.getString("locale") ?? "en-GB"
        DispatchQueue.main.async {
            if self.isRecording {
                call.reject("Already recording")
                return
            }
            guard let rec = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else {
                call.reject("Speech recognition isn't available for \(localeId)")
                return
            }
            self.recognizer = rec

            do {
                let session = AVAudioSession.sharedInstance()
                // .measurement turns off automatic gain so volume scores are honest
                try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker])
                try session.setActive(true, options: .notifyOthersOnDeactivation)

                let id = UUID().uuidString
                let url = try self.recordingsDirectory().appendingPathComponent("\(id).wav")

                let input = self.audioEngine.inputNode
                let hwFormat = input.outputFormat(forBus: 0)
                guard hwFormat.sampleRate > 0 else {
                    call.reject("No microphone input found")
                    return
                }

                let settings: [String: Any] = [
                    AVFormatIDKey: kAudioFormatLinearPCM,
                    AVSampleRateKey: hwFormat.sampleRate,
                    AVNumberOfChannelsKey: 1,
                    AVLinearPCMBitDepthKey: 16,
                    AVLinearPCMIsFloatKey: false,
                    AVLinearPCMIsBigEndianKey: false
                ]
                let file = try AVAudioFile(forWriting: url,
                                           settings: settings,
                                           commonFormat: .pcmFormatFloat32,
                                           interleaved: false)

                self.lock.lock()
                self.audioFile = file
                self.lock.unlock()

                self.recordingId = id
                self.fileURL = url
                self.committedText = ""
                self.currentPartial = ""
                self.isRecording = true

                self.startLiveTask()

                input.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
                    self?.handle(buffer: buffer)
                }
                self.audioEngine.prepare()
                try self.audioEngine.start()
                self.startDate = Date()
                UIApplication.shared.isIdleTimerDisabled = true // keep the screen on while reading

                call.resolve([
                    "id": id,
                    "onDevice": rec.supportsOnDeviceRecognition
                ])
            } catch {
                self.tearDown()
                call.reject("Couldn't start recording: \(error.localizedDescription)")
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.isRecording, let url = self.fileURL, let id = self.recordingId else {
                call.reject("Not recording")
                return
            }
            let duration = Date().timeIntervalSince(self.startDate ?? Date())
            self.tearDown()

            self.transcribe(url: url) { segments, transcript, warning in
                var result: [String: Any] = [
                    "id": id,
                    "duration": duration,
                    "segments": segments,
                    "transcript": transcript,
                    "onDevice": self.recognizer?.supportsOnDeviceRecognition ?? false
                ]
                if let warning = warning { result["warning"] = warning }
                call.resolve(result)
            }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let url = self.fileURL
            if self.isRecording { self.tearDown() }
            if let url = url { try? FileManager.default.removeItem(at: url) }
            self.fileURL = nil
            self.recordingId = nil
            call.resolve()
        }
    }

    @objc func getRecordingPath(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let dir = try? recordingsDirectory() else {
            call.reject("Missing id")
            return
        }
        let url = dir.appendingPathComponent("\(id).wav")
        call.resolve([
            "path": url.absoluteString,
            "exists": FileManager.default.fileExists(atPath: url.path)
        ])
    }

    @objc func deleteRecording(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let dir = try? recordingsDirectory() else {
            call.reject("Missing id")
            return
        }
        try? FileManager.default.removeItem(at: dir.appendingPathComponent("\(id).wav"))
        call.resolve()
    }

    // MARK: - Audio handling (audio thread)

    private func handle(buffer: AVAudioPCMBuffer) {
        guard let mono = monoBuffer(buffer) else { return }

        lock.lock()
        let request = liveRequest
        let file = audioFile
        lock.unlock()

        request?.append(mono)
        try? file?.write(from: mono)

        guard let samples = mono.floatChannelData?[0] else { return }
        let count = Int(mono.frameLength)
        guard count > 0 else { return }
        var sum: Float = 0
        for i in 0..<count { sum += samples[i] * samples[i] }
        let rms = sqrt(sum / Float(count))

        let now = ProcessInfo.processInfo.systemUptime
        if now - lastLevelEmit > 0.08 {
            lastLevelEmit = now
            let db = 20 * log10(max(rms, 0.000_001))
            notifyListeners("level", data: ["db": Double(db)])
        }
    }

    private func monoBuffer(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if buffer.format.channelCount == 1 { return buffer }
        guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32,
                                         sampleRate: buffer.format.sampleRate,
                                         channels: 1,
                                         interleaved: false),
              let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: buffer.frameLength),
              let src = buffer.floatChannelData,
              let dst = out.floatChannelData else { return nil }
        out.frameLength = buffer.frameLength
        for i in 0..<Int(buffer.frameLength) { dst[0][i] = src[0][i] }
        return out
    }

    // MARK: - Live recognition (teleprompter tracking)

    private func startLiveTask() {
        guard let rec = recognizer, isRecording else { return }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = false
        if rec.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }

        lock.lock()
        liveRequest = request
        lock.unlock()

        liveGeneration += 1
        let generation = liveGeneration

        liveTask = rec.recognitionTask(with: request) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self = self, generation == self.liveGeneration else { return }
                if let result = result {
                    self.currentPartial = result.bestTranscription.formattedString
                    self.notifyListeners("partial", data: [
                        "text": (self.committedText + " " + self.currentPartial)
                            .trimmingCharacters(in: .whitespaces)
                    ])
                }
                let ended = error != nil || (result?.isFinal ?? false)
                if ended {
                    self.committedText += " " + self.currentPartial
                    self.currentPartial = ""
                    if self.isRecording {
                        // iOS can end a live task early (e.g. after a long silence); keep tracking
                        self.lock.lock()
                        self.liveRequest?.endAudio()
                        self.liveRequest = nil
                        self.lock.unlock()
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.startLiveTask() }
                    }
                }
            }
        }
    }

    // MARK: - Final transcription with word timings

    private func transcribe(url: URL, completion: @escaping ([[String: Any]], String, String?) -> Void) {
        guard let rec = recognizer else {
            completion([], "", "Speech recognition unavailable")
            return
        }
        let request = SFSpeechURLRecognitionRequest(url: url)
        request.shouldReportPartialResults = false
        request.addsPunctuation = false
        request.taskHint = .dictation
        if rec.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }

        var finished = false
        fileTask = rec.recognitionTask(with: request) { [weak self] result, error in
            if finished { return }
            if let result = result, result.isFinal {
                finished = true
                let segments: [[String: Any]] = result.bestTranscription.segments.map { seg in
                    [
                        "text": seg.substring,
                        "start": seg.timestamp,
                        "duration": seg.duration,
                        "confidence": Double(seg.confidence)
                    ]
                }
                self?.fileTask = nil
                completion(segments, result.bestTranscription.formattedString, nil)
            } else if let error = error {
                finished = true
                self?.fileTask = nil
                // "No speech detected" and similar come back as errors; report as a warning
                completion([], "", error.localizedDescription)
            }
        }
    }

    // MARK: - Helpers

    private func tearDown() {
        isRecording = false
        UIApplication.shared.isIdleTimerDisabled = false
        liveGeneration += 1 // ignore callbacks from the old live task
        if audioEngine.isRunning { audioEngine.stop() }
        audioEngine.inputNode.removeTap(onBus: 0)

        lock.lock()
        liveRequest?.endAudio()
        liveRequest = nil
        audioFile = nil // releasing the AVAudioFile closes and finalises the WAV
        lock.unlock()

        liveTask?.cancel()
        liveTask = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func recordingsDirectory() throws -> URL {
        let docs = try FileManager.default.url(for: .documentDirectory,
                                               in: .userDomainMask,
                                               appropriateFor: nil,
                                               create: true)
        let dir = docs.appendingPathComponent("recordings", isDirectory: true)
        if !FileManager.default.fileExists(atPath: dir.path) {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        return dir
    }
}
