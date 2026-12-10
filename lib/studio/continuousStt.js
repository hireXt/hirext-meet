
// Whisper turns silence/noise into short invented phrases. Never send those to
// the interviewer — just keep listening.
const NOISE_TRANSCRIPTS = new Set([
  'thank you', 'thanks', 'thank you for watching', 'thanks for watching',
  'please subscribe', 'subscribe', 'like and subscribe', 'see you next time',
  'you', 'bye', 'okay', 'ok', 'hmm', 'uh', 'um', 'mm', 'mm-hmm', 'music',
  '[music]', '(music)', '[applause]', '(applause)', 'applause', 'silence',
  '[silence]', 'thanks for listening', 'thank you so much', 'transcription by',
  'subtitles by the amara.org community',
]);

export function isNoiseTranscript(text) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return true;
  const core = cleaned.replace(/^[\s.,!?;:\-\"']+|[\s.,!?;:\-\"']+$/g, '').toLowerCase();
  if (!core) return true;
  if (NOISE_TRANSCRIPTS.has(core)) return true;
  const words = core.split(' ');
  if (words.length === 1 && core.length <= 3) return true;
  return false;
}

export const DEFAULT_STT_CONFIG = {
  speechThreshold: 0.028,
  silenceThreshold: 0.018,
  // End-of-utterance: finalize and submit the candidate's transcript after
  // 1200ms of continuous silence. This is the silence-based EOU threshold and
  // must NOT wait for TTS completion or any AG-UI response-finish event.
  endSilenceMs: 700,
  minSpeechMs: 300,
  // Long answers must not be cut off; this is only a safety cap.
  maxSegmentMs: 120000,
  // Dead time after suppression clears (e.g. Monica finishes speaking) before
  // the mic starts analysing audio again. Kept at 0 so the candidate is heard
  // the instant the interviewer stops; a brief TTS tail is filtered out by
  // echo cancellation and the minSpeechMs/speech-cancel logic. Override with
  // VITE_STT_RESUME_DELAY_MS if a device needs a small settle window.
  resumeDelayMs: 0,
  duplicateWindowMs: 8000,
  // Silence shorter than this still counts as RECORDING_RESPONSE.
  completionGraceMs: 400,
  // A "let me think" tail keeps listening for this long before submitting.
  thinkingContinueMs: 45000,
  // Barge-in: while the interviewer speaks, a louder sustained voice stops TTS
  // and starts a candidate turn. Thresholds are deliberately higher than the
  // normal VAD to avoid self-triggering on the TTS output.
  bargeInThreshold: 0.10,
  bargeInMinMs: 420,
  bargeInCooldownMs: 1500,
};

export const TURN_STATES = {
  LISTENING: 'LISTENING',
  SPEECH_DETECTED: 'SPEECH_DETECTED',
  RECORDING: 'RECORDING_RESPONSE',
  WAITING_COMPLETION: 'WAITING_FOR_COMPLETION',
  FINAL_TRANSCRIPTION: 'FINAL_TRANSCRIPTION',
};

export const CONVERSATION_STATES = {
  LLM_PROCESSING: 'LLM_PROCESSING',
  RESPONSE_READY: 'RESPONSE_READY',
  SPEAKING: 'SPEAKING',
  WAITING_FOR_CANDIDATE: 'WAITING_FOR_CANDIDATE',
};

const CANDIDATE_TURN_STATES = new Set([
  TURN_STATES.SPEECH_DETECTED,
  TURN_STATES.RECORDING,
  TURN_STATES.WAITING_COMPLETION,
  TURN_STATES.FINAL_TRANSCRIPTION,
]);

export function isCandidateTurnActive(turnState) {
  return CANDIDATE_TURN_STATES.has(turnState);
}

const THINKING_PHRASE_PATTERN = /\b(?:let me (?:think|see|check|ponder)|give me a (?:moment|second|sec)|give me some time|hold on|one moment|bear with me)\b(?:\s+[a-z']{1,15}){0,3}[\s.,!?]*$/i;
const TRAILING_FILLER_PATTERN = /\b(?:hmm+|umm+|uhh+)\b[\s.,!?]*$/i;

export function endsWithThinkingPhrase(text) {
  const normalized = String(text || '').trim();
  if (!normalized) return false;
  return THINKING_PHRASE_PATTERN.test(normalized) || TRAILING_FILLER_PATTERN.test(normalized);
}

export const INITIAL_MICROPHONE_STATE = {
  enabled: false,
  status: 'disabled',
  error: null,
  turnState: TURN_STATES.LISTENING,
};

export function calculateRms(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    sum += samples[index] * samples[index];
  }
  return Math.sqrt(sum / samples.length);
}

// Lightweight structured logging for the real-time turn pipeline. Each event
// carries the monotonic timestamp so end-of-utterance-to-LLM latency can be
// derived from the emitted records.
export function logTurnEvent(event, payload = {}) {
  const record = {
    event,
    at: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    ...payload,
  };
  if (typeof console !== 'undefined' && typeof console.debug === 'function') {
    console.debug('[TURN]', JSON.stringify(record));
  }
  return record;
}

export class SpeechSegmenter {
  constructor(config = {}) {
    this.config = { ...DEFAULT_STT_CONFIG, ...config };
    this.reset();
  }

  reset() {
    this.speaking = false;
    this.startedAt = 0;
    this.lastVoiceAt = 0;
    this.lastUpdateAt = 0;
    this.voicedMs = 0;
    this.silenceTimerStartedAt = 0;
  }

  update(level, now) {
    if (!this.speaking) {
      if (level >= this.config.speechThreshold) {
        this.speaking = true;
        this.startedAt = now;
        this.lastVoiceAt = now;
        this.lastUpdateAt = now;
        this.silenceTimerStartedAt = 0;
        return { type: 'speech-start', at: now };
      }
      return null;
    }

    const elapsedSinceUpdate = Math.max(0, now - this.lastUpdateAt);
    this.lastUpdateAt = now;
    if (level >= this.config.silenceThreshold) {
      this.voicedMs += elapsedSinceUpdate;
      this.lastVoiceAt = now;
      // New candidate speech resets any pending silence timer immediately.
      this.silenceTimerStartedAt = 0;
    } else if (!this.silenceTimerStartedAt) {
      // First silent frame after speech: start the silence timer.
      this.silenceTimerStartedAt = now;
    }

    const duration = now - this.startedAt;
    const silentFor = now - this.lastVoiceAt;
    if (duration >= this.config.maxSegmentMs) {
      const type = this.voicedMs >= this.config.minSpeechMs ? 'speech-end' : 'speech-cancel';
      const startedAt = this.startedAt;
      this.reset();
      return { type, reason: 'maximum-duration', duration, startedAt, endedAt: now };
    }
    if (silentFor >= this.config.endSilenceMs) {
      const type = this.voicedMs >= this.config.minSpeechMs ? 'speech-end' : 'speech-cancel';
      const startedAt = this.startedAt;
      const silenceTimerStartedAt = this.silenceTimerStartedAt;
      this.reset();
      return {
        type,
        reason: 'silence',
        duration,
        startedAt,
        endedAt: now,
        silenceTimerStartedAt,
      };
    }
    return null;
  }
}

export function selectRecorderMimeType(MediaRecorderClass) {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/ogg;codecs=opus',
    'audio/mp4',
    'audio/webm',
  ];
  if (!MediaRecorderClass?.isTypeSupported) return '';
  return candidates.find((type) => MediaRecorderClass.isTypeSupported(type)) || '';
}

export function audioFilename(mimeType) {
  if (mimeType.includes('ogg')) return 'candidate-speech.ogg';
  if (mimeType.includes('mp4')) return 'candidate-speech.m4a';
  return 'candidate-speech.webm';
}

export function createTranscriptionClient(baseUrl, fetchFn = fetch, timeoutMs = 65000) {
  const endpoint = `${baseUrl.replace(/\/$/, '')}/stt/transcribe`;
  return async (blob, mimeType, signal, turnId) => {
    const requestController = new AbortController();
    const forwardAbort = () => requestController.abort();
    if (signal?.aborted) requestController.abort();
    else signal?.addEventListener('abort', forwardAbort, { once: true });
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      requestController.abort();
    }, timeoutMs);
    const formData = new FormData();
    formData.append('audio', blob, audioFilename(mimeType || blob.type || 'audio/webm'));
    if (turnId) formData.append('turn_id', turnId);
    try {
      let response;
      try {
        response = await fetchFn(endpoint, {
          method: 'POST',
          body: formData,
          signal: requestController.signal,
        });
      } catch (error) {
        if (timedOut) throw new Error('Speech transcription request timed out');
        throw error;
      }
      if (!response.ok) {
        let detail = `Transcription failed (${response.status})`;
        try {
          const body = await response.json();
          if (body.detail) detail = body.detail;
        } catch {
          // Preserve the status fallback for non-JSON failures.
        }
        throw new Error(detail);
      }
      return response.json();
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', forwardAbort);
    }
  };
}

function microphoneErrorStatus(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return ['permission-denied', 'Microphone permission was denied'];
  }
  if (error?.name === 'NotFoundError' || error?.name === 'DevicesNotFoundError') {
    return ['unavailable', 'No microphone was found'];
  }
  if (error?.name === 'NotReadableError' || error?.name === 'TrackStartError') {
    return ['unavailable', 'The microphone is already in use or unavailable'];
  }
  return ['error', error?.message || 'Unable to start the microphone'];
}

export class ContinuousSttController {
  constructor(options = {}) {
    this.config = { ...DEFAULT_STT_CONFIG, ...(options.config || {}) };
    this.mediaDevices = options.mediaDevices;
    this.AudioContextClass = options.AudioContextClass;
    this.MediaRecorderClass = options.MediaRecorderClass;
    this.requestFrame = options.requestFrame || ((callback) => requestAnimationFrame(callback));
    this.cancelFrame = options.cancelFrame || ((id) => cancelAnimationFrame(id));
    this.now = options.now || (() => performance.now());
    this.transcribeAudio = options.transcribeAudio;
    this.onTranscript = options.onTranscript || (async () => {});
    this.onStateChange = options.onStateChange || (() => {});
    this.onBargeIn = options.onBargeIn || (() => {});

    this.state = { ...INITIAL_MICROPHONE_STATE };
    this.segmenter = new SpeechSegmenter(this.config);
    this.enabled = false;
    this.connecting = false;
    this.destroyed = false;
    this.generation = 0;
    this.stream = null;
    this.audioContext = null;
    this.source = null;
    this.analyser = null;
    this.sampleBuffer = null;
    this.frameId = null;
    this.recording = null;
    this.transcribing = false;
    this.transcriptionController = null;
    this.suppressionReason = null;
    this.resumeAt = 0;
    this.lastTranscript = null;
    this.turnState = TURN_STATES.LISTENING;
    this.turnCounter = 0;
    this.emptyTurnCount = 0;
    this.pendingContinuation = null;
    this.finalizingTurn = false;
    this.bargeInCandidate = null;
    this.lastBargeInAt = -1e9;
    this.bargeInTurn = false;
    this.bargeInPending = false;
    this.ttsNoiseFloor = 0;
    this.silenceTimerLogged = false;
    this.lastUtteranceFinalizedAt = 0;
  }

  emit(status, error = null) {
    if (
      this.state.enabled === this.enabled
      && this.state.status === status
      && this.state.error === error
      && this.state.turnState === this.turnState
    ) return;
    this.state = {
      enabled: this.enabled,
      status,
      error,
      turnState: this.turnState,
    };
    this.onStateChange({ ...this.state });
  }

  setTurnState(nextTurnState) {
    if (this.turnState === nextTurnState) return;
    this.turnState = nextTurnState;
    if (this.enabled && !this.destroyed) {
      this.emit(this.state.status, this.state.error);
    }
  }

  newTurnId() {
    this.turnCounter += 1;
    const random = Math.random().toString(36).slice(2, 8);
    return `turn_${this.turnCounter}_${random}`;
  }

  restingStatus() {
    if (this.suppressionReason === 'intro') return 'paused-intro';
    if (this.suppressionReason === 'tts') return 'paused-tts';
    if (this.suppressionReason === 'processing') return 'processing';
    return 'listening';
  }

  async enable() {
    if (this.enabled || this.connecting || this.destroyed) return this.enabled;
    const mediaDevices = this.mediaDevices
      || (typeof navigator !== 'undefined' ? navigator.mediaDevices : null);
    const AudioContextClass = this.AudioContextClass
      || (typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null);
    const MediaRecorderClass = this.MediaRecorderClass
      || (typeof MediaRecorder !== 'undefined' ? MediaRecorder : null);
    if (!mediaDevices?.getUserMedia || !AudioContextClass || !MediaRecorderClass) {
      this.emit('unavailable', 'Continuous microphone capture is not supported by this browser');
      return false;
    }

    this.connecting = true;
    const generation = ++this.generation;
    this.emit('connecting');
    let stream = null;
    let audioContext = null;
    try {
      stream = await mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      if (this.destroyed || generation !== this.generation) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }

      audioContext = new AudioContextClass();
      if (audioContext.state === 'suspended') await audioContext.resume();
      if (this.destroyed || generation !== this.generation) {
        stream.getTracks().forEach((track) => track.stop());
        await audioContext.close();
        return false;
      }

      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.15;
      source.connect(analyser);

      this.stream = stream;
      this.MediaRecorderClass = MediaRecorderClass;
      this.audioContext = audioContext;
      this.source = source;
      this.analyser = analyser;
      this.sampleBuffer = new Float32Array(analyser.fftSize);
      this.enabled = true;
      this.connecting = false;

      for (const track of stream.getAudioTracks()) {
        track.onended = () => {
          if (!this.enabled || this.destroyed) return;
          this.releaseMedia();
          this.enabled = false;
          this.emit('unavailable', 'The microphone was disconnected');
        };
      }

      this.emit(this.restingStatus());
      this.startAnalysisLoop();
      return true;
    } catch (error) {
      if (generation !== this.generation || this.destroyed) {
        stream?.getTracks().forEach((track) => track.stop());
        if (audioContext && audioContext.state !== 'closed') await audioContext.close();
        return false;
      }
      this.connecting = false;
      this.enabled = false;
      const [status, message] = microphoneErrorStatus(error);
      this.emit(status, message);
      stream?.getTracks().forEach((track) => track.stop());
      if (audioContext && audioContext.state !== 'closed') await audioContext.close();
      return false;
    }
  }

  startAnalysisLoop() {
    const analyze = () => {
      if (!this.enabled || this.destroyed || !this.analyser) return;
      this.analyser.getFloatTimeDomainData(this.sampleBuffer);
      this.handleLevel(calculateRms(this.sampleBuffer), this.now());
      this.frameId = this.requestFrame(analyze);
    };
    this.frameId = this.requestFrame(analyze);
  }

  detectBargeIn(level, now) {
    if (now - this.lastBargeInAt < this.config.bargeInCooldownMs) return false;
    // Adapt to the TTS bleed picked up by the mic: the candidate must be
    // clearly louder than the interviewer's own voice.
    const adaptiveFloor = Math.min(0.08, (this.ttsNoiseFloor || 0) * 1.8);
    const threshold = Math.max(this.config.bargeInThreshold, adaptiveFloor);
    if (level < threshold) {
      this.bargeInCandidate = null;
      return false;
    }
    if (!this.bargeInCandidate || now - this.bargeInCandidate.lastVoiceAt > 400) {
      this.bargeInCandidate = { startedAt: now, lastVoiceAt: now };
    }
    this.bargeInCandidate.lastVoiceAt = now;
    if (now - this.bargeInCandidate.startedAt >= this.config.bargeInMinMs) {
      this.bargeInCandidate = null;
      this.lastBargeInAt = now;
      return true;
    }
    return false;
  }

  handleLevel(level, now = this.now()) {
    if (!this.enabled || this.destroyed || now < this.resumeAt) return null;
    if (this.transcribing) return null;

    // While the interviewer speaks (including the intro) the mic is normally
    // muted, but a loud, sustained candidate voice is a barge-in: stop playback
    // and listen. Intro used to be exempt, so the very first message could not
    // be interrupted.
    if (this.suppressionReason === 'tts' || this.suppressionReason === 'intro') {
      if (this.detectBargeIn(level, now)) {
        this.suppressionReason = null;
        // Do NOT stop Monica yet: a door slam, chair or cough is loud enough to
        // cross the level threshold. Record the segment and let submitTranscript
        // decide — only a real (non-noise) utterance interrupts her.
        this.bargeInTurn = true;
        this.bargeInPending = true;
        // Fall through and start a normal candidate turn.
      } else {
        // Track the interviewer's bleed level so the barge-in threshold adapts.
        if (!this.bargeInCandidate) {
          const sample = Math.min(level, 0.2);
          // Rise slowly, fall faster, so a loud speaker burst does not poison
          // the threshold for the rest of the interview.
          this.ttsNoiseFloor = sample > this.ttsNoiseFloor
            ? this.ttsNoiseFloor * 0.95 + sample * 0.05
            : this.ttsNoiseFloor * 0.85;
        }
        return null;
      }
    }

    this.flushExpiredContinuation(now);

    const event = this.segmenter.update(level, now);
    if (event?.type === 'speech-start') {
      console.debug('[VAD] speech-start', level.toFixed(4));
      this.silenceTimerLogged = false;
      logTurnEvent('speech_started', { at: now, level });
      this.setTurnState(TURN_STATES.SPEECH_DETECTED);
      if (this.startRecording(now)) {
        this.setTurnState(TURN_STATES.RECORDING);
        this.emit('recording');
      } else {
        this.emit('detecting-speech');
      }
      return event;
    }
    if (event?.type === 'speech-end') {
      console.debug('[VAD] speech-end', event.reason, event.duration);
      const turnId = this.newTurnId();
      logTurnEvent('speech_stopped', {
        at: event.endedAt,
        startedAt: event.startedAt,
        duration: event.duration,
        reason: event.reason,
      });
      if (event.silenceTimerStartedAt) {
        logTurnEvent('silence_timer_started', {
          at: event.silenceTimerStartedAt,
          silenceThresholdMs: this.config.endSilenceMs,
        });
      }
      logTurnEvent('utterance_finalized', {
        at: event.endedAt,
        turnId,
        duration: event.duration,
        eouSilenceMs: event.silenceTimerStartedAt ? event.endedAt - event.silenceTimerStartedAt : 0,
      });
      this.setTurnState(TURN_STATES.FINAL_TRANSCRIPTION);
      this.lastUtteranceFinalizedAt = this.now();
      this.stopRecording(false, event.duration, turnId);
      return event;
    }
    if (event?.type === 'speech-cancel') {
      this.stopRecording(true, event.duration);
      this.setTurnState(TURN_STATES.LISTENING);
      this.emit(this.restingStatus());
      return event;
    }
    if (this.recording) {
      const silentFor = Math.max(0, now - this.segmenter.lastVoiceAt);
      if (silentFor < this.config.completionGraceMs) {
        // Candidate resumed speaking: the silence timer was reset by the
        // segmenter on this voiced frame.
        this.setTurnState(TURN_STATES.RECORDING);
      } else {
        this.setTurnState(TURN_STATES.WAITING_COMPLETION);
        if (!this.silenceTimerLogged) {
          this.silenceTimerLogged = true;
          logTurnEvent('silence_timer_started', {
            at: now,
            silenceThresholdMs: this.config.endSilenceMs,
          });
        }
      }
    }
    return event;
  }

  startRecording(startedAt) {
    if (this.recording || !this.stream || !this.MediaRecorderClass) return false;
    const mimeType = selectRecorderMimeType(this.MediaRecorderClass);
    try {
      const recorder = mimeType
        ? new this.MediaRecorderClass(this.stream, { mimeType })
        : new this.MediaRecorderClass(this.stream);
      const recording = {
        recorder,
        chunks: [],
        mimeType: recorder.mimeType || mimeType || 'audio/webm',
        startedAt,
        duration: 0,
        discard: false,
      };
      recorder.ondataavailable = (event) => {
        if (event.data?.size) recording.chunks.push(event.data);
      };
      recorder.onerror = (event) => {
        recording.discard = true;
        this.recording = null;
        this.transcribing = false;
        this.segmenter.reset();
        this.emit('error', event.error?.message || 'Microphone recording failed');
      };
      recorder.onstop = () => void this.finishRecording(recording);
      this.recording = recording;
      recorder.start(200);
      return true;
    } catch (error) {
      this.recording = null;
      this.segmenter.reset();
      this.emit('error', error.message || 'Unable to record microphone audio');
      return false;
    }
  }

  stopRecording(discard = false, duration = 0, turnId = null) {
    const recording = this.recording;
    if (!recording) return;
    this.recording = null;
    recording.discard = discard;
    recording.turnId = turnId;
    recording.duration = duration || Math.max(0, this.now() - recording.startedAt);
    if (!discard) {
      this.transcribing = true;
      this.emit('transcribing');
    }
    if (recording.recorder.state !== 'inactive') recording.recorder.stop();
  }

  cancelRecording() {
    this.segmenter.reset();
    if (this.recording) this.stopRecording(true);
  }

  async finishRecording(recording) {
    if (recording.discard || this.destroyed || !this.enabled) {
      this.transcribing = false;
      return;
    }
    const blob = new Blob(recording.chunks, { type: recording.mimeType });
    if (!blob.size || recording.duration < this.config.minSpeechMs) {
      this.transcribing = false;
      this.setTurnState(TURN_STATES.LISTENING);
      this.emit(this.restingStatus());
      return;
    }
    await this.processSegment(blob, recording.mimeType, recording.turnId);
  }

  async processSegment(blob, mimeType, turnId = null) {
    if (this.finalizingTurn) return;
    this.finalizingTurn = true;
    const controller = new AbortController();
    this.transcriptionController = controller;
    this.transcribing = true;
    let failed = false;
    try {
      const result = await this.transcribeAudio(blob, mimeType, controller.signal, turnId);
      const text = String(result?.text || '').trim();
      if (!text) {
        // Never send an empty response to the interviewer; recover and keep
        // listening, prompting the candidate only after repeated failures.
        this.emptyTurnCount += 1;
        if (this.emptyTurnCount >= 2) {
          failed = true;
          this.emit(
            'error',
            "We couldn't hear that clearly. Please try moving closer to the microphone.",
          );
        }
        return;
      }
      this.emptyTurnCount = 0;
      const outcome = await this.acceptTranscript(text, turnId);
      if (outcome === 'rejected') failed = true;
    } catch (error) {
      if (error.name !== 'AbortError') {
        failed = true;
        this.emit('error', error.message || 'Speech transcription failed');
      }
    } finally {
      this.finalizingTurn = false;
      if (this.transcriptionController === controller) this.transcriptionController = null;
      this.transcribing = false;
      this.setTurnState(TURN_STATES.LISTENING);
      if (!failed && this.enabled && !this.destroyed) {
        this.emit(this.restingStatus());
      }
    }
  }

  async acceptTranscript(text, turnId) {
    let submitText = text;
    if (this.pendingContinuation) {
      submitText = `${this.pendingContinuation.text} ${text}`.trim();
      this.pendingContinuation = null;
    }
    if (endsWithThinkingPhrase(submitText)) {
      // "let me think" is not a completed answer: keep listening and merge
      // the follow-up speech into the same response.
      this.pendingContinuation = { text: submitText, turnId, at: this.now() };
      return 'held';
    }
    return this.submitTranscript(submitText, turnId);
  }

  async submitTranscript(text, turnId) {
    if (isNoiseTranscript(text)) {
      // Noise, not speech: stay listening rather than answering it. If this was
      // a barge-in attempt, Monica keeps speaking (we never stopped her).
      this.bargeInTurn = false;
      this.bargeInPending = false;
      this.emit(this.restingStatus());
      return 'noise';
    }
    // Real speech: now it is safe to cut the interviewer off.
    if (this.bargeInPending) {
      this.bargeInPending = false;
      this.onBargeIn();
    }
    const normalized = text.toLocaleLowerCase().replace(/\s+/g, ' ');
    const now = Date.now();
    if (
      this.lastTranscript
      && this.lastTranscript.text === normalized
      && now - this.lastTranscript.at < this.config.duplicateWindowMs
    ) {
      return 'duplicate';
    }
    this.emit('processing');
    const bargeIn = this.bargeInTurn;
    this.bargeInTurn = false;
    const submittedAt = this.now();
    if (this.lastUtteranceFinalizedAt) {
      logTurnEvent('transcript_submitted', {
        at: submittedAt,
        turnId,
        eouToLlmLatencyMs: Math.max(0, submittedAt - this.lastUtteranceFinalizedAt),
        text,
      });
    } else {
      logTurnEvent('transcript_submitted', { at: submittedAt, turnId, text });
    }
    const accepted = await this.onTranscript(text, { turnId, bargeIn });
    if (accepted === false) {
      this.emit('error', 'The interview is busy. Please repeat your answer.');
      return 'rejected';
    }
    this.lastTranscript = { text: normalized, at: now };
    return 'submitted';
  }

  flushExpiredContinuation(now = this.now()) {
    const pending = this.pendingContinuation;
    if (!pending) return false;
    if (now - pending.at < this.config.thinkingContinueMs) return false;
    this.pendingContinuation = null;
    void this.submitTranscript(pending.text, pending.turnId);
    return true;
  }

  setSuppression(reason) {
    const nextReason = reason || null;
    if (nextReason === this.suppressionReason) return;
    this.suppressionReason = nextReason;
    if (nextReason === 'intro') {
      this.cancelRecording();
      this.transcribing = false;
      this.transcriptionController?.abort();
      this.transcriptionController = null;
      this.ttsNoiseFloor = 0;
      this.bargeInCandidate = null;
    } else if (nextReason === 'tts') {
      this.cancelRecording();
      this.ttsNoiseFloor = 0;
      this.bargeInCandidate = null;
    } else if (!nextReason) {
      this.resumeAt = this.now() + this.config.resumeDelayMs;
    }
    if (nextReason === 'tts' && this.pendingContinuation) {
      // The mic is muted during interviewer speech, so a held "let me think"
      // tail must be submitted now instead of waiting for a follow-up.
      const pending = this.pendingContinuation;
      this.pendingContinuation = null;
      void this.submitTranscript(pending.text, pending.turnId);
    }
    if (this.enabled && !this.transcribing) this.emit(this.restingStatus());
  }

  getStream() {
    return this.stream;
  }

  markUnavailable(message) {
    this.emit('unavailable', message);
  }

  releaseMedia() {
    if (this.frameId !== null) this.cancelFrame(this.frameId);
    this.frameId = null;
    this.cancelRecording();
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // The source may already be disconnected by the browser.
      }
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      void this.audioContext.close();
    }
    this.stream = null;
    this.audioContext = null;
    this.source = null;
    this.analyser = null;
    this.sampleBuffer = null;
  }

  disable() {
    this.generation += 1;
    this.connecting = false;
    this.enabled = false;
    this.transcriptionController?.abort();
    this.transcriptionController = null;
    this.transcribing = false;
    this.pendingContinuation = null;
    this.turnState = TURN_STATES.LISTENING;
    this.releaseMedia();
    this.segmenter.reset();
    this.emit('disabled');
  }

  destroy() {
    this.destroyed = true;
    this.disable();
  }
}
