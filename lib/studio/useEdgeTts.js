import { useCallback, useEffect, useRef, useState } from 'react';

const STORAGE_KEY = 'agui-interview-voice-enabled';
const DEFAULT_VOICE = 'en-IN-NeerjaExpressiveNeural';
const MAX_SEGMENT_LENGTH = 280;

function speechPreference() {
  if (typeof window === 'undefined') return true;
  return window.localStorage.getItem(STORAGE_KEY) !== 'false';
}

export function cleanSpeechText(value) {
  return value
    .replace(/```[\s\S]*?```/g, ' code sample ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/[*_#>|~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitSpeechSegments(value, flush = false) {
  const text = value.replace(/\r/g, '').replace(/\n+/g, ' ');
  const segments = [];
  const boundary = /[.!?](?:["'”’)]*)?(?=\s|$)/g;
  let consumed = 0;
  let match;

  while ((match = boundary.exec(text)) !== null) {
    const end = match.index + match[0].length;
    const segment = cleanSpeechText(text.slice(consumed, end));
    if (segment) segments.push(segment);
    consumed = end;
  }

  let remainder = text.slice(consumed).trimStart();
  while (remainder.length > MAX_SEGMENT_LENGTH) {
    const splitAt = remainder.lastIndexOf(' ', MAX_SEGMENT_LENGTH);
    const end = splitAt > 80 ? splitAt : MAX_SEGMENT_LENGTH;
    const segment = cleanSpeechText(remainder.slice(0, end));
    if (segment) segments.push(segment);
    remainder = remainder.slice(end).trimStart();
  }

  if (flush) {
    const finalSegment = cleanSpeechText(remainder);
    if (finalSegment) segments.push(finalSegment);
    remainder = '';
  }

  return { segments, remainder };
}

export function waitForPlayback(audio, signal, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('error', handleError);
      signal?.removeEventListener('abort', handleAbort);
    };
    const handleEnded = () => {
      cleanup();
      resolve();
    };
    const handleError = () => {
      cleanup();
      reject(new Error('The browser could not play the synthesized speech.'));
    };
    const handleAbort = () => {
      cleanup();
      const error = new Error('Speech playback was cancelled.');
      error.name = 'AbortError';
      reject(error);
    };

    audio.addEventListener('ended', handleEnded, { once: true });
    audio.addEventListener('error', handleError, { once: true });
    signal?.addEventListener('abort', handleAbort, { once: true });
    if (signal?.aborted) handleAbort();
    // Safety net: a suspended/blocked AudioContext can stop the media element
    // from ever firing `ended`. Never wait forever, or the UI sticks on
    // "Speaking…".
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        cleanup();
        resolve();
      }, timeoutMs);
    }
  });
}

export const MAX_SPEECH_DEFER_MS = 120000;

// Waits while the candidate is still speaking so the interviewer never starts
// Edge TTS over an unfinished response. Returns false if the wait timed out.
export async function waitForSpeechWindow(isBusy, { timeoutMs = MAX_SPEECH_DEFER_MS, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (typeof isBusy === 'function' ? Boolean(isBusy()) : Boolean(isBusy)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return true;
}

function speakWithBrowser(text) {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      reject(new Error('No browser speech fallback is available.'));
      return;
    }

    const utterance = new SpeechSynthesisUtterance(text);
    const voices = window.speechSynthesis.getVoices();
    utterance.voice = voices.find((voice) => /Neerja/i.test(voice.name))
      || voices.find((voice) => /Microsoft.*(Andrew|Ava)/i.test(voice.name))
      || voices.find((voice) => voice.lang?.startsWith('en-IN'))
      || voices.find((voice) => voice.lang?.startsWith('en-US'))
      || null;
    utterance.rate = 1.06;
    utterance.pitch = 1;
    utterance.onend = () => resolve();
    utterance.onerror = (event) => reject(new Error(event.error || 'Browser speech failed.'));
    window.speechSynthesis.speak(utterance);
  });
}

export default function useEdgeTts(baseUrl, options = {}) {
  const [enabled, setEnabled] = useState(speechPreference);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState(null);
  const [interviewerAudioStream, setInterviewerAudioStream] = useState(null);
  // Browsers block audio until the user interacts. When the interview is
  // autostarted from hirext.in there is no gesture on this origin, so the
  // intro would be silent — the UI shows a "tap to enable sound" prompt.
  const [audioBlocked, setAudioBlocked] = useState(false);

  const shouldDeferPlaybackRef = useRef(options.shouldDeferPlayback || null);
  shouldDeferPlaybackRef.current = options.shouldDeferPlayback || null;
  const enabledRef = useRef(enabled);
  const audioRef = useRef(null);
  const audioOutputRef = useRef(null);
  const audioSourceRef = useRef(null);
  const audioSourceConnectedRef = useRef(false);
  const buffersRef = useRef(new Map());
  const queueRef = useRef([]);
  const processingRef = useRef(false);
  const generationRef = useRef(0);
  const controllersRef = useRef(new Set());
  const playbackControllerRef = useRef(null);
  const pausedRef = useRef(null);
  const currentItemRef = useRef(null);
  const endpoint = `${baseUrl.replace(/\/$/, '')}/tts`;

  const ensureAudioOutput = useCallback(() => {
    if (typeof window === 'undefined') return null;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass || !AudioContextClass.prototype?.createMediaStreamDestination) return null;
    if (!audioOutputRef.current) {
      try {
        const context = new AudioContextClass();
        const destination = context.createMediaStreamDestination();
        audioOutputRef.current = { context, destination };
        setInterviewerAudioStream(destination.stream);
      } catch {
        return null;
      }
    }
    const output = audioOutputRef.current;
    if (output.context.state === 'suspended') {
      setAudioBlocked(true);
      void output.context.resume().then(() => {
        if (output.context.state === 'running') setAudioBlocked(false);
      });
    } else {
      setAudioBlocked(false);
    }
    return output;
  }, []);

  const stop = useCallback(() => {
    generationRef.current += 1;
    buffersRef.current.clear();
    queueRef.current = [];
    controllersRef.current.forEach((controller) => controller.abort());
    controllersRef.current.clear();
    playbackControllerRef.current?.abort();
    playbackControllerRef.current = null;

    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }

    setIsSpeaking(false);
    setSpeakingMessageId(null);
  }, []);


  /**
   * Barge-in "pause": stop speaking, but remember the rest of the reply. If the
   * candidate turns out to have made only a noise (no transcript), resume() puts
   * the remaining speech back in the queue.
   */
  const pause = useCallback(() => {
    const current = currentItemRef.current;
    pausedRef.current = {
      queue: [...(current ? [current] : []), ...queueRef.current],
      buffers: new Map(buffersRef.current),
    };
    generationRef.current += 1;
    buffersRef.current.clear();
    queueRef.current = [];
    controllersRef.current.forEach((controller) => controller.abort());
    controllersRef.current.clear();
    playbackControllerRef.current?.abort();
    playbackControllerRef.current = null;
    currentItemRef.current = null;
    const audio = audioRef.current;
    if (audio) audio.pause();
    setIsSpeaking(false);
    setSpeakingMessageId(null);
  }, []);

  const resume = useCallback(() => {
    const saved = pausedRef.current;
    pausedRef.current = null;
    if (!saved || !enabledRef.current) return;
    const generation = generationRef.current;
    queueRef.current = saved.queue.map((item) => ({ ...item, generation }));
    saved.buffers.forEach((value, key) => buffersRef.current.set(key, value));
    void playQueue();
  }, [playQueue]);

  const cancelPaused = useCallback(() => {
    pausedRef.current = null;
  }, []);

  const playQueue = useCallback(async () => {
    if (processingRef.current || !enabledRef.current) return;
    processingRef.current = true;
    const workerGeneration = generationRef.current;

    while (enabledRef.current && queueRef.current.length) {
      const item = queueRef.current.shift();
      if (!item || item.generation !== generationRef.current) continue;
      currentItemRef.current = item;

      // Never start playing speech while the candidate is still talking.
      await waitForSpeechWindow(() => Boolean(shouldDeferPlaybackRef.current?.()));
      if (item.generation !== generationRef.current || !enabledRef.current) continue;

      let objectUrl = null;
      try {
        setSpeakingMessageId(item.messageId);
        setIsSpeaking(true);
        const blob = await item.audio;
        if (item.generation !== generationRef.current || !enabledRef.current) continue;

        if (blob?.size >= 256) {
          try {
            const audio = audioRef.current || new Audio();
            audioRef.current = audio;
            const output = ensureAudioOutput();
            if (output) {
              try {
                if (!audioSourceRef.current) {
                  audioSourceRef.current = output.context.createMediaElementSource(audio);
                }
                if (!audioSourceConnectedRef.current) {
                  audioSourceRef.current.connect(output.destination);
                  audioSourceRef.current.connect(output.context.destination);
                  audioSourceConnectedRef.current = true;
                }
              } catch {
                audioSourceConnectedRef.current = false;
              }
            }
            objectUrl = URL.createObjectURL(blob);
            audio.src = objectUrl;
            audio.preload = 'auto';
            await audio.play();
            if (item.generation !== generationRef.current || !enabledRef.current) {
              const error = new Error('Speech playback was cancelled.');
              error.name = 'AbortError';
              throw error;
            }
            const playbackController = new AbortController();
            playbackControllerRef.current = playbackController;
            try {
              const durMs = Number.isFinite(audio.duration) && audio.duration > 0
                ? audio.duration * 1000
                : 0;
              // Hard cap: never let a stalled playback freeze the turn (which
              // also locks the mic). 8s above the clip length, max 20s.
              const hangGuardMs = Math.min(20000, Math.max(6000, (durMs || 8000) + 6000));
              await waitForPlayback(audio, playbackController.signal, hangGuardMs);
            } finally {
              if (playbackControllerRef.current === playbackController) {
                playbackControllerRef.current = null;
              }
            }
          } catch (edgePlaybackError) {
            if (
              edgePlaybackError.name === 'AbortError'
              || item.generation !== generationRef.current
              || !enabledRef.current
            ) {
              throw edgePlaybackError;
            }
            console.warn('Edge TTS audio failed; using browser speech:', edgePlaybackError.message);
            await speakWithBrowser(item.text);
          }
        } else {
          await speakWithBrowser(item.text);
        }
      } catch (error) {
        if (error.name !== 'AbortError') {
          console.warn('Edge TTS playback skipped:', error.message);
        }
      } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      }
    }

    processingRef.current = false;
    if (workerGeneration === generationRef.current) {
      setIsSpeaking(false);
      setSpeakingMessageId(null);
    }

    if (enabledRef.current && queueRef.current.length) {
      void playQueue();
    }
  }, [ensureAudioOutput]);

  const enqueue = useCallback((messageId, text) => {
    if (!enabledRef.current || !messageId || !text) return;

    const controller = new AbortController();
    const generation = generationRef.current;
    controllersRef.current.add(controller);
    const audio = fetch(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'audio/mpeg',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text, voice: DEFAULT_VOICE }),
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`TTS request failed with HTTP ${response.status}.`);
        return response.blob();
      })
      .catch((error) => {
        if (error.name !== 'AbortError') {
          console.warn('Edge TTS synthesis skipped:', error.message);
        }
        return null;
      })
      .finally(() => controllersRef.current.delete(controller));

    queueRef.current.push({ messageId, text, audio, generation });
    void playQueue();
  }, [endpoint, playQueue]);

  const pushChunk = useCallback((messageId, delta) => {
    if (!enabledRef.current || !messageId || !delta) return;
    const buffered = `${buffersRef.current.get(messageId) || ''}${delta}`;
    const { segments, remainder } = splitSpeechSegments(buffered);
    buffersRef.current.set(messageId, remainder);
    segments.forEach((segment) => enqueue(messageId, segment));
  }, [enqueue]);

  const flushMessage = useCallback((messageId) => {
    if (!messageId) return;
    const buffered = buffersRef.current.get(messageId) || '';
    buffersRef.current.delete(messageId);
    if (!enabledRef.current || !buffered) return;
    const { segments } = splitSpeechSegments(buffered, true);
    segments.forEach((segment) => enqueue(messageId, segment));
  }, [enqueue]);

  const beginTurn = useCallback(() => {
    stop();
    ensureAudioOutput();
    if (!audioRef.current && typeof Audio !== 'undefined') {
      audioRef.current = new Audio();
    }
  }, [ensureAudioOutput, stop]);

  const toggle = useCallback(() => {
    setEnabled((current) => {
      const next = !current;
      enabledRef.current = next;
      window.localStorage.setItem(STORAGE_KEY, String(next));
      if (!next) stop();
      return next;
    });
  }, [stop]);

  useEffect(() => {
    enabledRef.current = enabled;
    window.localStorage.setItem(STORAGE_KEY, String(enabled));
  }, [enabled]);

  useEffect(() => () => stop(), [stop]);

  useEffect(() => () => {
    const output = audioOutputRef.current;
    if (output && output.context.state !== 'closed') void output.context.close();
    audioOutputRef.current = null;
    audioSourceRef.current = null;
    audioSourceConnectedRef.current = false;
    setInterviewerAudioStream(null);
  }, []);

  // Media autoplay is blocked until the user interacts, and this interview
  // autostarts from hirext.in (no gesture on this origin), so the interviewer
  // audio would otherwise stay silent and playback could look stuck. On the
  // first interaction, resume the AudioContext and (re)start any queued audio.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const resumeAudio = () => {
      const output = audioOutputRef.current;
      if (output && output.context.state === 'suspended') void output.context.resume();
      const audio = audioRef.current;
      if (audio && audio.paused && audio.src) {
        const started = audio.play?.();
        if (started && typeof started.catch === 'function') started.catch(() => {});
      }
    };
    const options = { capture: true };
    window.addEventListener('pointerdown', resumeAudio, options);
    window.addEventListener('keydown', resumeAudio, options);
    window.addEventListener('touchstart', resumeAudio, options);
    return () => {
      window.removeEventListener('pointerdown', resumeAudio, options);
      window.removeEventListener('keydown', resumeAudio, options);
      window.removeEventListener('touchstart', resumeAudio, options);
    };
  }, []);

  return {
    enabled,
    audioBlocked,
    isSpeaking,
    speakingMessageId,
    interviewerAudioStream,
    beginTurn,
    pushChunk,
    flushMessage,
    toggle,
    stop,
    pause,
    resume,
    cancelPaused,
  };
}
