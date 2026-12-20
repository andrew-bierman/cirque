// TEMPORARY DIAGNOSTICS for the Swift 6.1.2 "freed pointer was not the last allocation"
// abort. Lives only on branch fix/apple-swift61-abort; never merge. See .github/workflows/diag-swift61.yml.
import CirqueCore
import Foundation
import Testing

private struct ProbeError: Error {}

private actor ProbeWorker {
    func fail(_ n: Int) async throws -> Int { throw ProbeError() }
    func ok(_ n: Int) async -> Int { n }
}

private func settle<T>(_ body: () async throws -> T) async -> Result<T, Error> {
    do { return .success(try await body()) } catch { return .failure(error) }
}

@MainActor
private final class ProbeHost {
    let worker = ProbeWorker()
    var failures = 0

    // P1: current main shape, declaration order
    func p1() async {
        async let a = worker.fail(1), b = worker.fail(2), c = worker.fail(3)
        async let d = worker.fail(4), e = worker.fail(5), f = worker.fail(6)
        async let g = worker.fail(7), h = worker.fail(8), i = worker.fail(9)
        do { _ = try await a } catch { failures += 1 }
        do { _ = try await b } catch { failures += 1 }
        do { _ = try await c } catch { failures += 1 }
        do { _ = try await d } catch { failures += 1 }
        do { _ = try await e } catch { failures += 1 }
        do { _ = try await f } catch { failures += 1 }
        do { _ = try await g } catch { failures += 1 }
        do { _ = try await h } catch { failures += 1 }
        do { _ = try await i } catch { failures += 1 }
    }

    // P2: reverse declaration order
    func p2() async {
        async let a = worker.fail(1), b = worker.fail(2), c = worker.fail(3)
        async let d = worker.fail(4), e = worker.fail(5), f = worker.fail(6)
        async let g = worker.fail(7), h = worker.fail(8), i = worker.fail(9)
        do { _ = try await i } catch { failures += 1 }
        do { _ = try await h } catch { failures += 1 }
        do { _ = try await g } catch { failures += 1 }
        do { _ = try await f } catch { failures += 1 }
        do { _ = try await e } catch { failures += 1 }
        do { _ = try await d } catch { failures += 1 }
        do { _ = try await c } catch { failures += 1 }
        do { _ = try await b } catch { failures += 1 }
        do { _ = try await a } catch { failures += 1 }
    }

    // P3: one throwing tuple (pre-#379 shape); first child throws, rest implicitly cancelled
    func p3() async {
        async let a = worker.fail(1), b = worker.fail(2), c = worker.fail(3)
        async let d = worker.fail(4), e = worker.fail(5), f = worker.fail(6)
        async let g = worker.fail(7), h = worker.fail(8), i = worker.fail(9)
        do { _ = try await (a, b, c, d, e, f, g, h, i) } catch { failures += 1 }
    }

    // P4: 6 throwing + 3 non-throwing, current shape
    func p4() async {
        async let a = worker.fail(1), b = worker.fail(2), c = worker.fail(3)
        async let d = worker.fail(4), e = worker.fail(5), f = worker.fail(6)
        async let g = worker.ok(7), h = worker.ok(8), i = worker.ok(9)
        do { _ = try await a } catch { failures += 1 }
        do { _ = try await b } catch { failures += 1 }
        do { _ = try await c } catch { failures += 1 }
        do { _ = try await d } catch { failures += 1 }
        do { _ = try await e } catch { failures += 1 }
        do { _ = try await f } catch { failures += 1 }
        _ = await g; _ = await h; _ = await i
    }

    // P5: same fan-out with withTaskGroup
    func p5() async {
        let w = worker
        let results = await withTaskGroup(of: Bool.self) { group in
            for n in 1...9 { group.addTask { (try? await w.fail(n)) == nil } }
            var out: [Bool] = []
            for await r in group { out.append(r) }
            return out
        }
        failures = results.filter { $0 }.count
    }

    // P6: sequential
    func p6() async {
        for n in 1...9 { do { _ = try await worker.fail(n) } catch { failures += 1 } }
    }
}

@Suite("ProbeSwift61 (temporary diagnostics)", .serialized)
struct ProbeSwift61Tests {
    @Test("ProbeP1 declaration-order awaits") @MainActor
    func probeP1() async { let h = ProbeHost(); await h.p1(); #expect(h.failures == 9) }

    @Test("ProbeP2 reverse-order awaits") @MainActor
    func probeP2() async { let h = ProbeHost(); await h.p2(); #expect(h.failures == 9) }

    @Test("ProbeP3 single tuple await") @MainActor
    func probeP3() async { let h = ProbeHost(); await h.p3(); #expect(h.failures == 1) }

    @Test("ProbeP4 mixed throwing/non-throwing") @MainActor
    func probeP4() async { let h = ProbeHost(); await h.p4(); #expect(h.failures == 6) }

    @Test("ProbeP5 withTaskGroup") @MainActor
    func probeP5() async { let h = ProbeHost(); await h.p5(); #expect(h.failures == 9) }

    @Test("ProbeP6 sequential") @MainActor
    func probeP6() async { let h = ProbeHost(); await h.p6(); #expect(h.failures == 9) }

    @Test("ProbeP7 unreachable client no async let") @MainActor
    func probeP7() async {
        let client = CirqueAPIClient(baseURL: URL(string: "http://127.0.0.1:1")!)
        var failed = false
        do { _ = try await client.fetchResorts() } catch { failed = true }
        #expect(failed)
    }

    @Test("ProbeP8 disk cache alone")
    func probeP8() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("probe-p8-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let cache = ForecastDiskCache(directoryURL: dir)
        let forecast = try CirqueFixtures.loadAltaForecast()
        try await cache.saveForecast(forecast, for: "alta", cachedAt: Date())
        #expect(await cache.loadForecast(for: "alta")?.forecast == forecast)
    }
}
