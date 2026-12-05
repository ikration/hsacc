// Microphone recording for the AI assistant, in the browser (portal) and the Android app's web view.
// Records 16 kHz mono WAV (understood by Gemini on every device, small: about 32 KB a second).
// Stops on its own after a pause in speech, or at 60 seconds. Copy of the portal's src/lib/ai/recorder.ts (keep them the same).

export type Recording = { mimeType: "audio/wav"; data: string; seconds: number };
export type RecorderHandle = { stop: () => void; cancel: () => void };

const RATE = 16000;
const MAX_SECONDS = 60;
const SILENCE_STOP_MS = 1800;

export function micSupported() {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof window !== "undefined" && !!(window.AudioContext || (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext);
}

/** Why the microphone could not start, in plain words. */
export function micError(e: unknown) {
  const name = (e as { name?: string })?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") return "Microphone permission is off. Allow the microphone for Husaini Shop and try again.";
  if (name === "NotFoundError") return "No microphone found on this device.";
  if (name === "NotReadableError") return "The microphone is busy in another app.";
  return "Could not start the microphone. You can type instead.";
}

/**
 * Starts recording. onLevel gets the loudness (0..1) for the listening indicator. The promise
 * resolves with the recording when stopped (or null when cancelled / nothing was said).
 */
export async function startRecording(onLevel: (level: number) => void): Promise<{ handle: RecorderHandle; done: Promise<Recording | null> }> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  if (ctx.state === "suspended") await ctx.resume().catch(() => {});
  const source = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  let total = 0;
  let spoke = false;
  let quietSince = 0;
  let finish: (r: Recording | null) => void = () => {};
  const done = new Promise<Recording | null>((r) => (finish = r));
  let ended = false;
  const startedAt = Date.now();

  const end = (keep: boolean) => {
    if (ended) return;
    ended = true;
    node.disconnect();
    source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    const rate = ctx.sampleRate;
    ctx.close().catch(() => {});
    onLevel(0);
    if (!keep || !total || !spoke) return finish(null);
    const all = new Float32Array(total);
    let o = 0;
    for (const c of chunks) {
      all.set(c, o);
      o += c.length;
    }
    const pcm = downsample(all, rate, RATE);
    finish({ mimeType: "audio/wav", data: toBase64(wav(pcm, RATE)), seconds: Math.round(pcm.length / RATE) });
  };

  node.onaudioprocess = (ev) => {
    if (ended) return;
    const input = ev.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(input));
    total += input.length;
    let sum = 0;
    for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
    const rms = Math.sqrt(sum / input.length);
    onLevel(Math.min(1, rms * 8));
    const now = Date.now();
    if (rms > 0.02) {
      spoke = true;
      quietSince = 0;
    } else if (spoke) {
      if (!quietSince) quietSince = now;
      else if (now - quietSince > SILENCE_STOP_MS) end(true);
    }
    if (now - startedAt > MAX_SECONDS * 1000) end(true);
    // nothing said in the first 8 seconds: stop listening
    if (!spoke && now - startedAt > 8000) end(false);
  };
  source.connect(node);
  node.connect(ctx.destination);
  return { handle: { stop: () => end(true), cancel: () => end(false) }, done };
}

function downsample(buf: Float32Array, from: number, to: number) {
  if (from === to) return buf;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(buf.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio), b = Math.min(buf.length, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += buf[j];
    out[i] = s / Math.max(1, b - a);
  }
  return out;
}

function wav(pcm: Float32Array, rate: number) {
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + pcm.length * 2, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

function toBase64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
