import studioEnv from './studioEnv';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CONVERSATION_STATES,
  ContinuousSttController,
  createTranscriptionClient,
  DEFAULT_STT_CONFIG,
  INITIAL_MICROPHONE_STATE,
  TURN_STATES,
} from './continuousStt';

function numericEnv(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const BROWSER_STT_CONFIG = {
  speechThreshold: numericEnv(
    studioEnv.VITE_STT_SPEECH_THRESHOLD,
    DEFAULT_STT_CONFIG.speechThreshold,
  ),
  silenceThreshold: numericEnv(
    studioEnv.VITE_STT_SILENCE_THRESHOLD,
    DEFAULT_STT_CONFIG.silenceThreshold,
  ),
  endSilenceMs: numericEnv(
    studioEnv.VITE_STT_END_SILENCE_MS,
    DEFAULT_STT_CONFIG.endSilenceMs,
  ),
  minSpeechMs: numericEnv(
    studioEnv.VITE_STT_MIN_SPEECH_MS,
    DEFAULT_STT_CONFIG.minSpeechMs,
  ),
  maxSegmentMs: numericEnv(
    studioEnv.VITE_STT_MAX_SEGMENT_MS,
    DEFAULT_STT_CONFIG.maxSegmentMs,
  ),
  resumeDelayMs: numericEnv(
    studioEnv.VITE_STT_RESUME_DELAY_MS,
    DEFAULT_STT_CONFIG.resumeDelayMs,
  ),
};
const STT_REQUEST_TIMEOUT_MS = numericEnv(
  studioEnv.VITE_STT_REQUEST_TIMEOUT_MS,
  65000,
);
const STT_CONFIG_TIMEOUT_MS = numericEnv(
  studioEnv.VITE_STT_CONFIG_TIMEOUT_MS,
  10000,
);

export default function useContinuousStt({
  baseUrl,
  onTranscript,
  isTtsSpeaking,
  isIntroLocked = false,
  isInterviewBusy,
  autoStart = true,
  onBargeIn,
}) {
  const [microphoneState, setMicrophoneState] = useState({
    ...INITIAL_MICROPHONE_STATE,
    status: 'disabled',
  });
  const [responseReady, setResponseReady] = useState(false);
  const [microphoneStream, setMicrophoneStream] = useState(null);
  const controllerRef = useRef(null);
  const backendReadyRef = useRef(false);
  const configControllerRef = useRef(null);
  const onTranscriptRef = useRef(onTranscript);
  const onBargeInRef = useRef(onBargeIn);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    onBargeInRef.current = onBargeIn;
  }, [onBargeIn]);

  const syncMicrophoneStream = useCallback(() => {
    setMicrophoneStream(controllerRef.current?.getStream?.() || null);
  }, []);

  // RESPONSE_READY marks the gap between the LLM run finishing and the
  // interviewer starting to speak (or the candidate speaking again).
  const previousBusyRef = useRef(isInterviewBusy);
  useEffect(() => {
    const wasBusy = previousBusyRef.current;
    previousBusyRef.current = isInterviewBusy;
    if (wasBusy && !isInterviewBusy && !isTtsSpeaking) {
      setResponseReady(true);
      const timer = setTimeout(() => setResponseReady(false), 1500);
      return () => clearTimeout(timer);
    }
    if (isInterviewBusy || isTtsSpeaking) setResponseReady(false);
    return undefined;
  }, [isInterviewBusy, isTtsSpeaking]);

  const checkBackendAndEnable = useCallback(async (requestPermission = false) => {
    const controller = controllerRef.current;
    if (!controller || !requestPermission) return false;
    console.info('[MIC] enable requested');

    // Request microphone permission immediately while the click still has
    // transient user activation.  Awaiting /stt/config first can lose that
    // activation and prevent the browser permission prompt from appearing.
    const enablePromise = controller.enable();

    if (backendReadyRef.current) {
      const enabled = await enablePromise;
      syncMicrophoneStream();
      return enabled;
    }

    configControllerRef.current?.abort();
    const configController = new AbortController();
    configControllerRef.current = configController;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      configController.abort();
    }, STT_CONFIG_TIMEOUT_MS);
    setMicrophoneState((current) => ({ ...current, status: 'connecting', error: null }));
    try {
      const response = await fetch(`${baseUrl.replace(/\/$/, '')}/stt/config`, {
        signal: configController.signal,
      });
      if (!response.ok) throw new Error(`STT configuration failed (${response.status})`);
      const config = await response.json();
      if (!config.enabled) {
        controller.markUnavailable('Speech recognition is disabled');
        await enablePromise;
        syncMicrophoneStream();
        return false;
      }
      if (!config.ready) {
        controller.markUnavailable(config.error || 'Speech recognition model is not ready');
        await enablePromise;
        syncMicrophoneStream();
        return false;
      }
      backendReadyRef.current = true;
      const enabled = await enablePromise;
      syncMicrophoneStream();
      return enabled;
    } catch (error) {
      if (error.name === 'AbortError' && !timedOut) {
        await enablePromise;
        return false;
      }
      controller.markUnavailable(
        timedOut
          ? 'Speech recognition configuration timed out'
          : (error.message || 'Speech recognition backend is unavailable'),
      );
      await enablePromise;
      syncMicrophoneStream();
      return false;
    } finally {
      clearTimeout(timeout);
      if (configControllerRef.current === configController) {
        configControllerRef.current = null;
      }
    }
  }, [baseUrl, syncMicrophoneStream]);

  useEffect(() => {
    let active = true;
    const transcribeAudio = createTranscriptionClient(
      baseUrl,
      fetch,
      STT_REQUEST_TIMEOUT_MS,
    );
    const controller = new ContinuousSttController({
      config: BROWSER_STT_CONFIG,
      transcribeAudio,
      onTranscript: async (text, meta) => {
        console.info('[MIC] transcript', text, meta);
        if (active) await onTranscriptRef.current(text, meta);
      },
      onStateChange: (state) => {
        if (!active) return;
        console.debug('[MIC] state', state.status, state.turnState, state.error || '');
        setMicrophoneState(state);
        syncMicrophoneStream();
      },
      onBargeIn: () => {
        if (active) onBargeInRef.current?.();
      },
    });
    controllerRef.current = controller;
    backendReadyRef.current = false;
    if (autoStart) void checkBackendAndEnable(false);

    return () => {
      active = false;
      configControllerRef.current?.abort();
      configControllerRef.current = null;
      controllerRef.current = null;
      controller.destroy();
      setMicrophoneStream(null);
    };
  }, [autoStart, baseUrl, checkBackendAndEnable, syncMicrophoneStream]);

  useEffect(() => {
    const reason = isIntroLocked
      ? 'intro'
      : (isTtsSpeaking ? 'tts' : (isInterviewBusy ? 'processing' : null));
    controllerRef.current?.setSuppression(reason);
  }, [isInterviewBusy, isIntroLocked, isTtsSpeaking]);

  const disableMicrophone = useCallback(() => {
    configControllerRef.current?.abort();
    configControllerRef.current = null;
    controllerRef.current?.disable();
    syncMicrophoneStream();
  }, [syncMicrophoneStream]);

  const toggleMicrophone = useCallback(() => {
    if (microphoneState.enabled || microphoneState.status === 'connecting') {
      disableMicrophone();
    } else {
      void checkBackendAndEnable(true);
    }
  }, [
    checkBackendAndEnable,
    disableMicrophone,
    microphoneState.enabled,
    microphoneState.status,
  ]);

  const conversationState = isIntroLocked || isTtsSpeaking
    ? CONVERSATION_STATES.SPEAKING
    : isInterviewBusy
      ? CONVERSATION_STATES.LLM_PROCESSING
      : microphoneState.turnState !== TURN_STATES.LISTENING
        ? microphoneState.turnState
        : (responseReady
          ? CONVERSATION_STATES.RESPONSE_READY
          : CONVERSATION_STATES.WAITING_FOR_CANDIDATE);

  return {
    ...microphoneState,
    microphoneStream,
    conversationState,
    enableMicrophone: () => checkBackendAndEnable(true),
    disableMicrophone,
    toggleMicrophone,
  };
}