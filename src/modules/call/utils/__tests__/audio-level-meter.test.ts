import assert from "node:assert/strict";
import test from "node:test";
import { startAudioLevelMeter } from "../audio-level-meter";

function fixture() {
  const track = Object.assign(new EventTarget(), { readyState: "live" });
  const tracks = [track];
  const stream = Object.assign(new EventTarget(), {
    getAudioTracks: () => tracks,
  });
  const levels: number[] = [];
  const cancelled: number[] = [];
  const frames: FrameRequestCallback[] = [];
  const calls = { close: 0, source: 0, analyser: 0, created: 0 };
  const source = {
    connect() {},
    disconnect() {
      calls.source++;
    },
  };
  const analyser = {
    fftSize: 0,
    getByteTimeDomainData(data: Uint8Array) {
      data.fill(144);
    },
    disconnect() {
      calls.analyser++;
    },
  };
  const context = {
    state: "running",
    createAnalyser: () => analyser,
    createMediaStreamSource: () => source,
    resume: async () => {},
    close: async () => {
      calls.close++;
    },
  };
  const browser = {
    AudioContext: class {
      constructor() {
        calls.created++;
        return context;
      }
    } as unknown as typeof AudioContext | undefined,
    requestAnimationFrame(callback: FrameRequestCallback) {
      return frames.push(callback) - 1;
    },
    cancelAnimationFrame(id: number) {
      cancelled.push(id);
    },
  };
  const start = () =>
    startAudioLevelMeter(
      stream as unknown as MediaStream,
      (level) => levels.push(level),
      browser
    );
  return {
    start,
    track,
    tracks,
    stream,
    levels,
    frames,
    cancelled,
    calls,
    context,
    source,
    browser,
  };
}

test("unmount cancels even frame zero and ignores queued callbacks", async () => {
  const f = fixture();
  const stop = f.start();
  await Promise.resolve();
  assert.deepEqual(f.levels, [40]);
  stop?.();
  stop?.();
  f.frames[0](0);
  f.track.dispatchEvent(new Event("ended"));
  assert.deepEqual(f.cancelled, [0]);
  assert.deepEqual(f.levels, [40]);
  assert.equal(f.frames.length, 1);
  assert.deepEqual(f.calls, { close: 1, source: 1, analyser: 1, created: 1 });
});

for (const reason of ["permission revoked", "track removed", "track stopped"]) {
  test(reason + " resets the meter and releases resources", async () => {
    const f = fixture();
    const stop = f.start();
    await Promise.resolve();
    if (reason === "track removed") {
      f.tracks.pop();
      f.stream.dispatchEvent(new Event("removetrack"));
    } else {
      f.track.readyState = "ended";
      if (reason === "permission revoked")
        f.track.dispatchEvent(new Event("ended"));
      else f.frames[0](0);
    }
    assert.deepEqual(f.levels, [40, 0]);
    assert.equal(f.calls.close, 1);
    f.frames[0](1);
    stop?.();
    assert.equal(f.frames.length, 1);
    assert.equal(f.calls.close, 1);
  });
}

test("unsupported audio or an ended microphone skips initialization", () => {
  const f = fixture();
  f.track.readyState = "ended";
  assert.equal(f.start(), undefined);
  f.track.readyState = "live";
  f.browser.AudioContext = undefined;
  assert.equal(f.start(), undefined);
  assert.equal(f.calls.created, 0);
  assert.deepEqual(f.levels, []);
});

test("a late resume success or rejection after unmount does nothing", async () => {
  for (const fail of [true, false]) {
    const f = fixture();
    f.context.resume = async () => {
      if (fail) throw new Error("denied");
    };
    f.start()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(f.levels, []);
    assert.equal(f.frames.length, 0);
    assert.equal(f.calls.close, 1);
  }
});

test("permission loss during setup releases the partial graph", () => {
  const f = fixture();
  f.context.createMediaStreamSource = () => {
    throw new Error("track lost");
  };
  f.start()?.();
  assert.deepEqual(f.calls, { created: 1, analyser: 1, source: 0, close: 1 });
  assert.deepEqual(f.levels, [0]);
});

test("resume failure cleans up even when disconnect and close fail", async () => {
  const f = fixture();
  f.context.resume = async () => {
    throw new Error("blocked");
  };
  f.source.disconnect = () => {
    throw new Error("already disconnected");
  };
  f.context.close = async () => {
    f.calls.close++;
    throw new Error("closed");
  };
  const stop = f.start();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(f.levels, [0]);
  assert.equal(f.calls.analyser, 1);
  stop?.();
  assert.equal(f.calls.close, 1);
});

test("an externally closed context is never closed again", async () => {
  const f = fixture();
  const stop = f.start();
  f.context.state = "closed";
  await Promise.resolve();
  stop?.();
  assert.equal(f.calls.close, 0);
  assert.equal(f.frames.length, 0);
});

test("a browser that refuses audio context creation leaves the meter idle", () => {
  const f = fixture();
  f.browser.AudioContext = class {
    constructor() {
      throw new Error("audio unavailable");
    }
  } as unknown as typeof AudioContext;
  f.start()?.();
  assert.deepEqual(f.levels, [0]);
  assert.equal(f.frames.length, 0);
});

test("removing a video track leaves microphone metering active", async () => {
  const f = fixture();
  const stop = f.start();
  f.stream.dispatchEvent(new Event("removetrack"));
  await Promise.resolve();
  assert.deepEqual(f.levels, [40]);
  assert.equal(f.calls.close, 0);
  stop?.();
});
