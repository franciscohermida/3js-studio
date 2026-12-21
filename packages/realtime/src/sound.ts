// Sound for a real-time piece from a film's own recordings: decoded once before play, cut into pieces the way a film's mix
// does (a span of a recording, a low and a high cut, a fade in and out, brought to a level by its loudest 10 ms), played
// into one shared space (noise band-passed 150 to 3800 Hz, dying at 3.4 a second, 12 ms before it starts),
// and every sound played is logged, so a capture can render the same sounds offline, sample for sample, beside its frames.
//
// Plain Web Audio, no other dependency.

/** A cut of a recording: seconds a to b, filtered, faded, levelled. */
export interface Cut {
  from: number;
  to: number;
  /** High-pass and low-pass corners in Hz, 0 for none. */
  low?: number;
  high?: number;
  fadeIn?: number;
  fadeOut?: number;
  /** Its loudest 10 ms, in dB of full scale. */
  top?: number;
}

/** One sound played: what, when (seconds on the bank's clock), and how. */
export interface PlayEvent {
  sound: string;
  at: number;
  /** Seconds into the sound to start at. */
  offset?: number;
  gain?: number;
  rate?: number;
  pan?: number;
  low?: number;
  high?: number;
  /** Share of it sent to the room. */
  wet?: number;
  /** Seconds it fades out over from `stop`, when it is stopped. */
  stop?: number;
  fadeOut?: number;
  loop?: boolean;
}

/** Loudest 10 ms RMS of a buffer, linear. */
export function peakEnvelope(buffer: AudioBuffer, from = 0, to = buffer.duration): number {
  const sr = buffer.sampleRate;
  const n = Math.round(sr * 0.01);
  const a = Math.floor(from * sr);
  const b = Math.min(buffer.length, Math.floor(to * sr));
  let best = 0;
  for (let i = a; i + n <= b; i += n) {
    let s = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let k = i; k < i + n; k++) s += d[k]! * d[k]!;
    }
    best = Math.max(best, Math.sqrt(s / (n * buffer.numberOfChannels)));
  }
  return best;
}

/** Onsets: where the level jumps by `rise` dB over the last 80 ms, above `floor`, at least `gap` apart (seconds). */
export function onsets(buffer: AudioBuffer, rise = 10, floor = -45, gap = 0.3): number[] {
  const sr = buffer.sampleRate;
  const n = Math.round(sr * 0.01);
  const env: number[] = [];
  for (let i = 0; i + n <= buffer.length; i += n) {
    let s = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let k = i; k < i + n; k++) s += d[k]! * d[k]!;
    }
    env.push(20 * Math.log10(Math.max(Math.sqrt(s / (n * buffer.numberOfChannels) + 1e-14), 1e-7)));
  }
  const out: number[] = [];
  for (let i = 1; i < env.length; i++) {
    const prev = Math.min(...env.slice(Math.max(0, i - 8), i));
    if (env[i]! > floor && env[i]! - prev > rise && (!out.length || i * 0.01 - out.at(-1)! > gap)) out.push(i * 0.01);
  }
  return out;
}

/** The room's impulse response (white noise, band-passed in the frequency domain, decaying). */
export function roomResponse(ctx: BaseAudioContext, seconds = 2.2, seed = 7): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.round(seconds * sr);
  const buf = ctx.createBuffer(2, n, sr);
  let state = seed >>> 0 || 1;
  const rand = () => {
    // xorshift32, then Box-Muller: a normal draw
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(Math.max(rand(), 1e-12))) * Math.cos(2 * Math.PI * rand());
  for (let c = 0; c < 2; c++) {
    const raw = new Float32Array(n);
    for (let i = 0; i < n; i++) raw[i] = normal();
    const banded = bandFFT(raw, sr, 150, 3800);
    let e = 0;
    for (let i = 0; i < n; i++) {
      const x = i / sr;
      const v = banded[i]! * Math.exp(-x * 3.4) * Math.min(Math.max((x - 0.012) / 0.03, 0), 1);
      banded[i] = v;
      e += v * v;
    }
    const k = 1 / Math.sqrt(e || 1);
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = banded[i]! * k;
  }
  return buf;
}

/** A smooth band in the frequency domain, 1/√(1 + (lo/f)⁶) and 1/√(1 + (f/hi)⁶), zero phase. */
export function bandFFT(a: Float32Array, sr: number, lo: number, hi: number): Float32Array {
  let N = 1;
  while (N < 2 * a.length) N <<= 1;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  re.set(a);
  fft(re, im, false);
  for (let i = 0; i < N; i++) {
    const f = (Math.min(i, N - i) * sr) / N;
    let g = 1;
    if (lo) g *= 1 / Math.sqrt(1 + (lo / Math.max(f, 1e-3)) ** 6);
    if (hi) g *= 1 / Math.sqrt(1 + (f / hi) ** 6);
    re[i]! *= g;
    im[i]! *= g;
  }
  fft(re, im, true);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = re[i]! / N;
  return out;
}

function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a]! += tr;
        im[a]! += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/** A cut made once into its own buffer: the span, fades, and its level (the filter is applied when it plays, so it can vary). */
export function makeCut(ctx: BaseAudioContext, src: AudioBuffer, cut: Cut): AudioBuffer {
  const sr = src.sampleRate;
  const a = Math.max(0, Math.floor(cut.from * sr));
  const b = Math.min(src.length, Math.floor(cut.to * sr));
  const n = Math.max(1, b - a);
  const out = ctx.createBuffer(2, n, sr);
  const fi = cut.fadeIn ?? 0.008;
  const fo = cut.fadeOut ?? 0.12;
  for (let c = 0; c < 2; c++) {
    const s = src.getChannelData(Math.min(c, src.numberOfChannels - 1));
    const d = out.getChannelData(c);
    for (let i = 0; i < n; i++) {
      const x = i / sr;
      d[i] = s[a + i]! * Math.min(x / fi, 1) * Math.min((n / sr - x) / fo, 1);
    }
  }
  if (cut.top !== undefined) {
    const k = 10 ** (cut.top / 20) / Math.max(peakEnvelope(out), 1e-7);
    for (let c = 0; c < 2; c++) {
      const d = out.getChannelData(c);
      // Its level, with the sharpest spikes rounded off (0.62 tanh).
      for (let i = 0; i < n; i++) d[i] = 0.62 * Math.tanh((d[i]! * k) / 0.62);
    }
  }
  return out;
}

/** The low weight of a footfall, a 52 Hz tone falling into place over 30 ms and dying at 11 a second. */
export function thud(ctx: BaseAudioContext, topDb: number, f = 52, seconds = 0.5): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.round(seconds * sr);
  const out = ctx.createBuffer(2, n, sr);
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i / sr;
    d[i] = Math.sin(2 * Math.PI * (f * x + (14 * (1 - Math.exp(-x * 30))) / 30)) * Math.exp(-x * 11) * Math.min(x / 0.004, 1);
  }
  out.copyToChannel(d, 0);
  out.copyToChannel(d, 1);
  const k = 10 ** (topDb / 20) / Math.max(peakEnvelope(out), 1e-7);
  for (let c = 0; c < 2; c++) {
    const ch = out.getChannelData(c);
    for (let i = 0; i < n; i++) ch[i]! *= k;
  }
  return out;
}

/** Sounds by name, played into a dry bus and one room, on a context's clock; every play logged for an offline render. */
export class SoundBank {
  readonly buffers = new Map<string, AudioBuffer>();
  readonly log: PlayEvent[] = [];
  ctx: BaseAudioContext;
  #out!: GainNode;
  #room!: ConvolverNode;
  #playing = new Map<PlayEvent, { source: AudioBufferSourceNode; gain: GainNode }>();
  #muted = false;
  #volume = 1;
  /** Only log what is played, sounding nothing: a capture keeps its own clock and renders the log afterwards. */
  silent = false;

  constructor(ctx: BaseAudioContext) {
    this.ctx = ctx;
    this.#graph();
  }

  #graph(): void {
    const ctx = this.ctx;
    this.#out = ctx.createGain();
    this.#out.gain.value = this.#muted ? 0 : this.#volume;
    this.#out.connect(ctx.destination);
    this.#room = ctx.createConvolver();
    this.#room.normalize = false;
    this.#room.buffer = roomResponse(ctx);
    const wet = ctx.createGain();
    // Dry + wet × 0.9.
    wet.gain.value = 0.9;
    this.#room.connect(wet).connect(this.#out);
  }

  /** Decodes a recording, or keeps a buffer made here, under a name. */
  async load(name: string, bytes: ArrayBuffer): Promise<AudioBuffer> {
    const buf = await this.ctx.decodeAudioData(bytes);
    this.buffers.set(name, buf);
    return buf;
  }
  set(name: string, buffer: AudioBuffer): void {
    this.buffers.set(name, buffer);
  }

  get now(): number {
    return this.ctx.currentTime;
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    this.#out.gain.setTargetAtTime(muted ? 0 : this.#volume, this.ctx.currentTime, 0.02);
  }
  get muted(): boolean {
    return this.#muted;
  }

  /** Plays a sound (logged); returns the event, to stop it later. */
  play(e: PlayEvent, log = true): PlayEvent {
    if (log) this.log.push(e);
    const buffer = this.buffers.get(e.sound);
    if (!buffer || this.silent) return e;
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = e.loop ?? false;
    source.playbackRate.value = e.rate ?? 1;
    let node: AudioNode = source;
    if (e.low) {
      const f = ctx.createBiquadFilter();
      f.type = "highpass";
      f.frequency.value = e.low;
      node = node.connect(f);
    }
    if (e.high) {
      const f = ctx.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.value = e.high;
      node = node.connect(f);
    }
    const gain = ctx.createGain();
    gain.gain.value = e.gain ?? 1;
    node = node.connect(gain);
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-1, Math.min(1, e.pan ?? 0));
    gain.connect(pan);
    pan.connect(this.#out);
    if (e.wet) {
      const send = ctx.createGain();
      send.gain.value = e.wet;
      pan.connect(send).connect(this.#room);
    }
    const at = Math.max(e.at, ctx.currentTime);
    source.start(at, (e.offset ?? 0) + Math.max(0, ctx.currentTime - e.at) * (e.rate ?? 1));
    if (e.stop !== undefined) this.#stopAt(source, gain, e.stop, e.fadeOut ?? 0.05);
    this.#playing.set(e, { source, gain });
    source.onended = () => this.#playing.delete(e);
    return e;
  }

  /** Stops a playing sound at `at` (seconds on the clock), fading over `fade`, and logs it. */
  stop(e: PlayEvent, at = this.ctx.currentTime, fade = 0.05): void {
    if (e.stop !== undefined && e.stop <= at) return;
    e.stop = at;
    e.fadeOut = fade;
    const p = this.#playing.get(e);
    if (p) this.#stopAt(p.source, p.gain, at, fade);
  }

  /** Changes a playing sound's level from `at`, over `over` seconds (logged as part of the event). */
  ramp(e: PlayEvent, gain: number, at = this.ctx.currentTime, over = 0.2, log = true): void {
    if (log) ((e as PlayEvent & { ramps?: [number, number, number][] }).ramps ??= []).push([at, gain, over]);
    const p = this.#playing.get(e);
    if (p) {
      p.gain.gain.cancelScheduledValues(at);
      p.gain.gain.setTargetAtTime(gain, at, Math.max(over, 1e-3) / 3);
    }
  }

  #stopAt(source: AudioBufferSourceNode, gain: GainNode, at: number, fade: number): void {
    gain.gain.setTargetAtTime(0, Math.max(at, this.ctx.currentTime), Math.max(fade, 1e-3) / 3);
    try {
      source.stop(Math.max(at, this.ctx.currentTime) + fade * 2);
    } catch {
      // stopped already
    }
  }

  /** Stops everything at once. */
  silence(): void {
    for (const { source } of this.#playing.values()) {
      try {
        source.stop();
      } catch {
        // stopped already
      }
    }
    this.#playing.clear();
  }

  /**
   * Renders the logged sounds from `from` to `to` seconds on the clock into a buffer, offline: the same buffers, cuts,
   * filters and room, so a capture's sound is what was played.
   */
  async render(from: number, to: number, events = this.log): Promise<AudioBuffer> {
    const sr = this.ctx.sampleRate;
    const offline = new OfflineAudioContext(2, Math.ceil((to - from) * sr), sr);
    const bank = new SoundBank(offline);
    for (const [k, v] of this.buffers) bank.set(k, v);
    bank.#out.gain.value = this.#volume;
    for (const e of events) {
      if (e.at > to || (e.stop !== undefined && e.stop < from)) continue;
      const { ramps, ...rest } = e as PlayEvent & { ramps?: [number, number, number][] };
      const shifted: PlayEvent = { ...rest, at: e.at - from, stop: e.stop === undefined ? undefined : e.stop - from };
      if (shifted.at < 0) {
        shifted.offset = (e.offset ?? 0) - shifted.at * (e.rate ?? 1);
        shifted.at = 0;
      }
      const played = bank.play(shifted, false);
      for (const [at, g, over] of ramps ?? []) bank.ramp(played, g, Math.max(0, at - from), over, false);
    }
    return offline.startRendering();
  }
}

/** A buffer as a 16-bit stereo WAV file. */
export function wavOf(buffer: AudioBuffer): Uint8Array {
  const n = buffer.length;
  const ch = 2;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const str = (o: number, s: string) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  out.setUint32(4, 36 + n * ch * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, ch, true);
  out.setUint32(24, buffer.sampleRate, true);
  out.setUint32(28, buffer.sampleRate * ch * 2, true);
  out.setUint16(32, ch * 2, true);
  out.setUint16(34, 16, true);
  str(36, "data");
  out.setUint32(40, n * ch * 2, true);
  const L = buffer.getChannelData(0);
  const R = buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1));
  for (let i = 0; i < n; i++) {
    out.setInt16(44 + i * 4, Math.max(-1, Math.min(1, L[i]!)) * 32767, true);
    out.setInt16(46 + i * 4, Math.max(-1, Math.min(1, R[i]!)) * 32767, true);
  }
  return new Uint8Array(out.buffer);
}
