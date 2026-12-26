/**
 * Offline Italian Voice Director + Acoustic Whistle/Peak Trigger + Carp-Care Timer
 */

export class VoiceDirector {
  constructor() {
    this.enabled = true;
    this.lastSpokenText = '';
    this.lastSpokenAt = 0;
    this.voice = null;
    this._loadVoice();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = () => this._loadVoice();
    }
  }

  _loadVoice() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const voices = window.speechSynthesis.getVoices() || [];
    this.voice =
      voices.find((v) => v.lang.toLowerCase().startsWith('it') && v.localService) ||
      voices.find((v) => v.lang.toLowerCase().startsWith('it')) ||
      null;
  }

  speak(text, { force = false, cooldownMs = 3600 } = {}) {
    if (!this.enabled || !text) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const now = Date.now();
    if (!force && now - this.lastSpokenAt < cooldownMs) return;
    if (!force && text === this.lastSpokenText && now - this.lastSpokenAt < cooldownMs * 1.8) return;

    this.lastSpokenText = text;
    this.lastSpokenAt = now;

    try {
      if (force) window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'it-IT';
      u.rate = 1.05;
      u.pitch = 1.0;
      if (this.voice) u.voice = this.voice;
      window.speechSynthesis.speak(u);
    } catch {
      // Ignore speech synthesis errors on restricted platforms
    }
  }

  playShutterTone() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(980, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(520, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.1);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.11);
      setTimeout(() => ctx.close().catch(() => {}), 250);
    } catch {
      // Ignore audio errors
    }
  }
}

/**
 * 100% Offline Acoustic Whistle / Sharp Clap Trigger via Web Audio FFT.
 * Works on both iOS Safari and Android Chrome without network SpeechRecognition.
 */
export class AcousticTrigger {
  constructor(onTrigger, onLevel) {
    this.onTrigger = onTrigger;
    this.onLevel = onLevel;
    this.active = false;
    this.stream = null;
    this.audioCtx = null;
    this.analyser = null;
    this.rafId = null;
    this.lastTriggerAt = 0;
    this.whistleStreak = 0;
  }

  async start() {
    if (this.active) return true;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });
      const AC = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AC();
      const source = this.audioCtx.createMediaStreamSource(this.stream);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.25;
      source.connect(this.analyser);
      this.active = true;
      this._loop();
      return true;
    } catch {
      return false;
    }
  }

  stop() {
    this.active = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
  }

  _loop() {
    if (!this.active || !this.analyser || !this.audioCtx) return;
    const buf = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(buf);

    const nyquist = this.audioCtx.sampleRate / 2;
    const binHz = nyquist / buf.length;

    // Human whistle band: 1300Hz - 3800Hz (narrow tonal peak over ambient wind)
    const lowBin = Math.floor(1300 / binHz);
    const highBin = Math.min(buf.length - 1, Math.floor(3800 / binHz));

    let peakVal = 0;
    let sumWhistle = 0;
    let sumAmbient = 0;
    let ambientCount = 0;

    for (let i = 4; i < buf.length; i++) {
      if (i >= lowBin && i <= highBin) {
        sumWhistle += buf[i];
        if (buf[i] > peakVal) peakVal = buf[i];
      } else if (i < lowBin) {
        sumAmbient += buf[i];
        ambientCount++;
      }
    }

    const avgWhistle = sumWhistle / Math.max(1, highBin - lowBin + 1);
    const avgAmbient = sumAmbient / Math.max(1, ambientCount);
    const tonalRatio = peakVal / Math.max(18, avgWhistle);

    if (this.onLevel) {
      this.onLevel(Math.min(100, Math.round((peakVal / 230) * 100)));
    }

    // Whistle signature: strong narrowband tonal peak in 1.3-3.8kHz, sustained for ~4 frames (~65ms)
    const isWhistle = peakVal > 165 && tonalRatio > 2.25 && peakVal > avgAmbient * 1.9;
    if (isWhistle) {
      this.whistleStreak++;
      const now = Date.now();
      if (this.whistleStreak >= 4 && now - this.lastTriggerAt > 3500) {
        this.lastTriggerAt = now;
        this.whistleStreak = 0;
        if (this.onTrigger) this.onTrigger('whistle');
      }
    } else {
      this.whistleStreak = Math.max(0, this.whistleStreak - 1);
    }

    this.rafId = requestAnimationFrame(() => this._loop());
  }
}
