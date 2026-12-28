type AudioBrowser = Pick<
  Window,
  "requestAnimationFrame" | "cancelAnimationFrame"
> & {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
};

export function startAudioLevelMeter(
  stream: MediaStream,
  setLevel: (level: number) => void,
  browser: AudioBrowser = window
) {
  const Context = browser.AudioContext ?? browser.webkitAudioContext;
  const track = stream
    .getAudioTracks()
    .find((item) => item.readyState === "live");
  if (!Context || !track) return;

  let context: AudioContext | undefined;
  let analyser: AnalyserNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let frame: number | undefined;
  let stopped = false;

  function stop() {
    if (stopped) return;
    stopped = true;
    if (frame !== undefined) browser.cancelAnimationFrame(frame);
    track?.removeEventListener("ended", unavailable);
    stream.removeEventListener("removetrack", checkTrack);

    // The SDK owns the microphone. Release only the meter's audio graph.
    for (const node of [source, analyser]) {
      try {
        node?.disconnect();
      } catch {
        // A disconnected node must not prevent the remaining cleanup.
      }
    }
    if (context && context.state !== "closed") {
      try {
        void context.close().catch(() => {});
      } catch {
        // The browser may already have released the context.
      }
    }
  }

  function unavailable() {
    if (stopped) return;
    stop();
    setLevel(0);
  }

  function checkTrack() {
    if (
      !track ||
      track.readyState === "ended" ||
      !stream.getAudioTracks().includes(track)
    ) {
      unavailable();
    }
  }

  try {
    context = new Context();
    const meter = context.createAnalyser();
    analyser = meter;
    meter.fftSize = 256;
    source = context.createMediaStreamSource(stream);
    source.connect(meter);
    const samples = new Uint8Array(meter.fftSize);

    const measureLevel = () => {
      if (stopped) return;
      // MediaStreamTrack.stop() does not dispatch an ended event.
      if (track.readyState === "ended" || context?.state === "closed") {
        unavailable();
        return;
      }

      try {
        meter.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) {
          const normalized = (sample - 128) / 128;
          sum += normalized * normalized;
        }

        const rms = Math.sqrt(sum / samples.length);
        setLevel(Math.min(100, Math.round(rms * 320)));
        frame = browser.requestAnimationFrame(measureLevel);
      } catch {
        unavailable();
      }
    };

    track.addEventListener("ended", unavailable);
    stream.addEventListener("removetrack", checkTrack);
    void context.resume().then(measureLevel).catch(unavailable);
  } catch {
    unavailable();
  }

  return stop;
}
