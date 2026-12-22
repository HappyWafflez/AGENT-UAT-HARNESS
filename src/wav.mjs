// PCM WAV inspection from captured bytes. No playback and no recording.

export const WAV_LIMITS = {
  maxBytesDefault: 262144,
  maxBytesCap: 1048576,
  durationCapMs: 5000,
  minPeak: 256,
  minDeviation: 64,
};

function ascii(bytes, start, length) {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function u16(view, offset) {
  return view.getUint16(offset, true);
}

function u32(view, offset) {
  return view.getUint32(offset, true);
}

export function wavPlan(step, timeoutMs) {
  const path = typeof step.path === "string" ? step.path.trim() : "";
  if (!path) throw new Error("path is required");

  const maxDurationMs = Number(step.maxDurationMs);
  if (!Number.isInteger(maxDurationMs) || maxDurationMs < 1 || maxDurationMs > WAV_LIMITS.durationCapMs) {
    throw new Error(`maxDurationMs must be an integer from 1 to ${WAV_LIMITS.durationCapMs}`);
  }
  const minDurationMs =
    step.minDurationMs === undefined || step.minDurationMs === null || step.minDurationMs === ""
      ? 1
      : Number(step.minDurationMs);
  if (!Number.isInteger(minDurationMs) || minDurationMs < 0 || minDurationMs > maxDurationMs) {
    throw new Error("minDurationMs must be an integer from 0 to maxDurationMs");
  }

  const maxBytes =
    step.maxBytes === undefined || step.maxBytes === null || step.maxBytes === ""
      ? WAV_LIMITS.maxBytesDefault
      : Number(step.maxBytes);
  if (!Number.isInteger(maxBytes) || maxBytes < 44 || maxBytes > WAV_LIMITS.maxBytesCap) {
    throw new Error(`maxBytes must be an integer from 44 to ${WAV_LIMITS.maxBytesCap}`);
  }

  const timeout = Number(timeoutMs);
  if (Number.isFinite(timeout) && timeout < 1) throw new Error("wav timeout must be positive");

  const expect = {};
  for (const key of ["sampleRate", "channels", "bits"]) {
    if (step[key] === undefined || step[key] === null || step[key] === "") continue;
    const value = Number(step[key]);
    if (!Number.isInteger(value) || value < 1) throw new Error(`${key} must be a positive integer`);
    expect[key] = value;
  }

  return { path, minDurationMs, maxDurationMs, maxBytes, expect };
}

export function parseWav(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (bytes.length < 44) throw new Error("wav is too short");
  if (ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WAVE") {
    throw new Error("wav header is not RIFF/WAVE");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let fmt = null;
  let data = null;
  while (offset + 8 <= bytes.length) {
    const id = ascii(bytes, offset, 4);
    const size = u32(view, offset + 4);
    const start = offset + 8;
    const end = start + size;
    if (end > bytes.length) throw new Error("wav chunk exceeds the captured bytes");
    if (id === "fmt ") {
      if (size < 16) throw new Error("wav fmt chunk is too short");
      fmt = {
        format: u16(view, start),
        channels: u16(view, start + 2),
        sampleRate: u32(view, start + 4),
        byteRate: u32(view, start + 8),
        blockAlign: u16(view, start + 12),
        bits: u16(view, start + 14),
      };
    } else if (id === "data") {
      data = bytes.subarray(start, end);
    }
    offset = end + (size % 2);
  }
  if (!fmt) throw new Error("wav fmt chunk is missing");
  if (!data) throw new Error("wav data chunk is missing");
  if (fmt.format !== 1) throw new Error(`wav format is ${fmt.format}, not PCM`);
  if (fmt.channels < 1 || fmt.sampleRate < 1 || (fmt.bits !== 8 && fmt.bits !== 16)) {
    throw new Error("wav PCM format is unsupported");
  }
  const width = fmt.bits / 8;
  if (fmt.blockAlign !== fmt.channels * width) throw new Error("wav block align does not match PCM");
  if (data.length < fmt.blockAlign || data.length % fmt.blockAlign !== 0) {
    throw new Error("wav data length is not a whole PCM frame");
  }
  const frames = data.length / fmt.blockAlign;
  const durationMs = Math.round((frames / fmt.sampleRate) * 1000);
  return { ...fmt, frames, durationMs, data };
}

function sampleAt(parsed, index) {
  if (parsed.bits === 8) return parsed.data[index] - 128;
  const view = new DataView(parsed.data.buffer, parsed.data.byteOffset, parsed.data.byteLength);
  return view.getInt16(index * 2, true);
}

export function wavSound(parsed) {
  const count = parsed.data.length / (parsed.bits / 8);
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (let index = 0; index < count; index += 1) {
    const sample = sampleAt(parsed, index);
    if (sample < min) min = sample;
    if (sample > max) max = sample;
    sum += sample;
  }
  const mean = sum / count;
  let deviation = 0;
  for (let index = 0; index < count; index += 1) {
    deviation = Math.max(deviation, Math.abs(sampleAt(parsed, index) - mean));
  }
  const peak = Math.max(Math.abs(min), Math.abs(max));
  return {
    peak,
    deviation: Math.round(deviation * 100) / 100,
    silent: peak < WAV_LIMITS.minPeak,
    dc: deviation < WAV_LIMITS.minDeviation,
  };
}

export function wavProblem(parsed, plan) {
  if (plan.expect.sampleRate && parsed.sampleRate !== plan.expect.sampleRate) {
    return `sample rate was ${parsed.sampleRate}`;
  }
  if (plan.expect.channels && parsed.channels !== plan.expect.channels) {
    return `channels were ${parsed.channels}`;
  }
  if (plan.expect.bits && parsed.bits !== plan.expect.bits) {
    return `bits were ${parsed.bits}`;
  }
  if (parsed.durationMs < plan.minDurationMs || parsed.durationMs > plan.maxDurationMs) {
    return `duration was ${parsed.durationMs} ms`;
  }
  const sound = wavSound(parsed);
  if (sound.silent) return "wav is silent";
  if (sound.dc) return "wav is constant DC";
  return "";
}

export function pcmWav({ samples, sampleRate = 16000, channels = 1, bits = 16 }) {
  const width = bits / 8;
  const dataSize = samples.length * width;
  const bytes = Buffer.alloc(44 + dataSize);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + dataSize, 4);
  bytes.write("WAVE", 8);
  bytes.write("fmt ", 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * channels * width, 28);
  bytes.writeUInt16LE(channels * width, 32);
  bytes.writeUInt16LE(bits, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(dataSize, 40);
  for (let index = 0; index < samples.length; index += 1) {
    if (bits === 8) bytes[44 + index] = samples[index] + 128;
    else bytes.writeInt16LE(samples[index], 44 + index * 2);
  }
  return bytes;
}

export function toneSamples({ frames = 3200, amplitude = 8000, hz = 440, sampleRate = 16000 } = {}) {
  const samples = new Array(frames);
  for (let index = 0; index < frames; index += 1) {
    samples[index] = Math.round(Math.sin((2 * Math.PI * hz * index) / sampleRate) * amplitude);
  }
  return samples;
}
