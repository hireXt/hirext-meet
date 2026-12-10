import studioEnv from './studioEnv';
import { HttpAgent } from '@ag-ui/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import useContinuousStt from './useContinuousStt';
import useEdgeTts from './useEdgeTts';
import { isCandidateTurnActive } from './continuousStt';
import {
  applyCodingTool,
  applySessionSnapshot,
  codeSyncWasAccepted,
  createAgentState,
  INITIAL_CODING_STATE,
  rebaseEditorVersion,
} from './codingState';
import {
  applySystemDesignSnapshot,
  applySystemDesignTool,
  createDiagramAgentState,
  diagramSyncWasAccepted,
  INITIAL_SYSTEM_DESIGN_STATE,
  restoreSystemDesign,
  updateLocalScene,
} from './systemDesignState';
import { DiagramSyncScheduler } from './diagramSyncScheduler';
import { isValidInterviewMode } from './interviewModes';
import {
  INITIAL_JD_FLOW_STATE,
  applyJdCustomEvent,
  applyJdSnapshot,
} from './jd/jdFlowState';
import { applyJdWorkspacePlan } from './jd/jdWorkspaceBridge';
import {
  normalizeProctorPayload,
  rememberPrimaryWarning,
  resetProctorWarningState,
  shouldSpeakPrimaryWarning,
} from './proctorState';

const EMPTY_INTERVIEW_CONTEXT = Object.freeze({});
const SESSION_STORAGE_KEY = 'hirext-interview-session';
const CANDIDATE_STORAGE_KEY = 'hirext-interview-candidate';
const MODE_STORAGE_KEY = 'hirext-interview-mode';
const ENGLISH_ONLY_MESSAGE = 'Please continue in English. This interview is conducted in English.';
const THINKING_SPEECH_ID = 'monica-thinking';
const THINKING_SPEECH_TEXT = 'Let me think for a moment.';
const THINKING_SPEECH_DELAY_MS = 1200;
const NON_ENGLISH_SCRIPT_RE = /[\u0370-\u03ff\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
const NON_LATIN_CHAR_RE = /[\u0370-\u03ff\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;
// A single stray glyph from a noisy transcript used to trigger this. Require a
// real amount of non-Latin text (>= 3 chars and the majority of letters).
const hasNonEnglishScript = (text) => {
  const raw = String(text || '');
  const nonLatin = (raw.match(NON_LATIN_CHAR_RE) || []).length;
  if (nonLatin < 3) return false;
  const letters = (raw.match(/[\p{L}]/gu) || []).length || 1;
  return nonLatin / letters >= 0.4;
};
const INTRO_SPEECH_START_TIMEOUT_MS = 4000;
const INITIAL_SIGNAL_STATE = Object.freeze({
  micOn: false,
  cameraOn: false,
  screenShareStarted: false,
  clientCapabilities: {},
  cheatingStatus: '',
  timeUp: false,
  silenceTimeout: false,
});

// Opt-in observability tap: records the real AG-UI events delivered to the
// client. Enabled by setting localStorage.aguiEventLog = '1'.
function recordAguiEvent(type, payload) {
  if (typeof window === 'undefined') return;
  if (window.localStorage.getItem('aguiEventLog') !== '1') return;
  if (!window.__AGUI_EVENT_LOG__) window.__AGUI_EVENT_LOG__ = [];
  window.__AGUI_EVENT_LOG__.push({ at: new Date().toISOString(), type, payload });
  if (window.__AGUI_EVENT_LOG__.length > 5000) window.__AGUI_EVENT_LOG__.shift();
}

function tapObserver(observer) {
  const tapped = {};
  for (const [name, handler] of Object.entries(observer)) {
    tapped[name] = (arg) => {
      recordAguiEvent(name, arg);
      return handler(arg);
    };
  }
  return tapped;
}

export default function useAguiChat(
  baseUrl,
  threadId,
  interviewContext = EMPTY_INTERVIEW_CONTEXT,
) {
  const [messages, setMessages] = useState([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [sessionId, setSessionId] = useState(() => localStorage.getItem(SESSION_STORAGE_KEY));
  const [candidateId, setCandidateId] = useState(() => localStorage.getItem(CANDIDATE_STORAGE_KEY));
  const [selectedInterviewMode, setSelectedInterviewMode] = useState(() => {
    const stored = localStorage.getItem(MODE_STORAGE_KEY);
    return isValidInterviewMode(stored) ? stored.toUpperCase() : null;
  });
  const [codingState, setCodingState] = useState(INITIAL_CODING_STATE);
  const [systemDesignState, setSystemDesignState] = useState(INITIAL_SYSTEM_DESIGN_STATE);
  const [signalState, setSignalState] = useState(INITIAL_SIGNAL_STATE);
  const [screenShareStream, setScreenShareStream] = useState(null);
  const [cameraStream, setCameraStream] = useState(null);
  const [flowKind, setFlowKind] = useState(() => (
    localStorage.getItem('hirext-jd-flow') === '1' ? 'jd' : null
  ));
  const [jdState, setJdState] = useState(INITIAL_JD_FLOW_STATE);
  const [proctorCautions, setProctorCautions] = useState([]);
  const [proctorWarnings, setProctorWarnings] = useState([]);
  const [introLockActive, setIntroLockActive] = useState(false);
  const [interviewActive, setInterviewActiveState] = useState(false);
  const signalStateRef = useRef(INITIAL_SIGNAL_STATE);
  const flowKindRef = useRef(flowKind);
  const jdStateRef = useRef(jdState);
  const introLockRef = useRef(false);
  const introSpokeRef = useRef(false);
  const interviewActiveRef = useRef(false);
  const disableMicRef = useRef(() => {});
  const previousMicOnRef = useRef(null);
  const jdArtifactsRef = useRef({});
  const cameraStreamRef = useRef(null);
  const screenStreamRef = useRef(null);
  const cheatingSentRef = useRef(false);
  const proctorWarningStateRef = useRef(resetProctorWarningState());
  // Rolling time-series of the engine's real per-poll detection result
  // (face_box + flags + face_count). Consumed by the local recorder to burn
  // the actual cheating-engine visualization into the saved video.
  const proctorSamplesRef = useRef([]);
  const candidateTurnActiveRef = useRef(false);
  const thinkingTimerRef = useRef(null);
  const {
    enabled: voiceEnabled,
    isSpeaking,
    speakingMessageId,
    interviewerAudioStream,
    beginTurn: beginSpeechTurn,
    pushChunk: pushSpeechChunk,
    flushMessage: flushSpeechMessage,
    toggle: toggleVoice,
    stop: stopSpeech,
    pause: pauseSpeech,
    resume: resumeSpeech,
    cancelPaused: cancelPausedSpeech,
  } = useEdgeTts(baseUrl, {
    // Never play interviewer speech over an unfinished candidate response.
    shouldDeferPlayback: () => candidateTurnActiveRef.current,
  });
  const isSpeakingRef = useRef(isSpeaking);

  useEffect(() => {
    isSpeakingRef.current = isSpeaking;
  }, [isSpeaking]);

  const waitForTtsPlayback = useCallback(async ({ waitForSpeechStartMs = 0 } = {}) => {
    // Poll quickly so the turn (and intro lock) clears the instant playback
    // ends. The start-wait below already covers synthesis latency, so no fixed
    // up-front sleep is needed.
    const startDeadline = Date.now() + waitForSpeechStartMs;
    while (!isSpeakingRef.current && Date.now() < startDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const deadline = Date.now() + 120000;
    while (isSpeakingRef.current && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }, []);

  const clearThinkingSpeech = useCallback(() => {
    if (!thinkingTimerRef.current) return;
    clearTimeout(thinkingTimerRef.current);
    thinkingTimerRef.current = null;
  }, []);

  const queueThinkingSpeech = useCallback(() => {
    clearThinkingSpeech();
    if (!voiceEnabled || flowKindRef.current !== 'jd') return;
    thinkingTimerRef.current = setTimeout(() => {
      thinkingTimerRef.current = null;
      beginSpeechTurn();
      pushSpeechChunk(THINKING_SPEECH_ID, THINKING_SPEECH_TEXT);
      flushSpeechMessage(THINKING_SPEECH_ID);
    }, THINKING_SPEECH_DELAY_MS);
  }, [beginSpeechTurn, clearThinkingSpeech, flushSpeechMessage, pushSpeechChunk, voiceEnabled]);

  useEffect(() => () => clearThinkingSpeech(), [clearThinkingSpeech]);

  const messagesRef = useRef([]);
  const sessionIdRef = useRef(sessionId);
  const candidateIdRef = useRef(candidateId);
  const interviewModeRef = useRef(selectedInterviewMode);
  const codingStateRef = useRef(INITIAL_CODING_STATE);
  const systemDesignStateRef = useRef(INITIAL_SYSTEM_DESIGN_STATE);
  const abortRef = useRef(null);
  const backgroundAbortRef = useRef(null);
  const requestInFlightRef = useRef(null);
  const runGenerationRef = useRef(0);
  const signalQueueRef = useRef(Promise.resolve());
  const snapshotTimerRef = useRef(null);
  const inactivityTimerRef = useRef(null);
  const stopTimers = useCallback(() => {
    if (snapshotTimerRef.current) clearInterval(snapshotTimerRef.current);
    if (inactivityTimerRef.current) clearInterval(inactivityTimerRef.current);
    snapshotTimerRef.current = null;
    inactivityTimerRef.current = null;
  }, []);
  const codeSyncTimerRef = useRef(null);
  const diagramSchedulerRef = useRef(null);
  const diagramSentAtRef = useRef(null);
  const diagramSendRef = useRef(() => Promise.resolve(false));
  const lastSyncedCodeRef = useRef({
    sessionId: null,
    questionId: null,
    version: -1,
    language: null,
  });
  const requestEpochRef = useRef(0);
  const mountedRef = useRef(true);
  const lastCodeTimeRef = useRef(Date.now());
  const lastInactivityActivityRef = useRef(null);
  const submittedTurnIdsRef = useRef(new Set());
  const queuedVoiceResponseRef = useRef(null);
  const voiceFlushTimerRef = useRef(null);
  const sendMessageRef = useRef(() => Promise.resolve(false));
  const lastJdStartAtRef = useRef(0);

  useEffect(() => {
    flowKindRef.current = flowKind;
  }, [flowKind]);

  useEffect(() => {
    jdStateRef.current = jdState;
  }, [jdState]);

  const updateMessages = useCallback((updater) => {
    setMessages((current) => {
      const next = typeof updater === 'function' ? updater(current) : updater;
      messagesRef.current = next;
      return next;
    });
  }, []);

  const updateCodingState = useCallback((updater) => {
    setCodingState((current) => {
      const next = typeof updater === 'function' ? updater(current) : updater;
      codingStateRef.current = next;
      return next;
    });
  }, []);

  const updateSystemDesignState = useCallback((updater) => {
    setSystemDesignState((current) => {
      const next = typeof updater === 'function' ? updater(current) : updater;
      systemDesignStateRef.current = next;
      return next;
    });
  }, []);

  const updateSignalState = useCallback((patch) => {
    const current = signalStateRef.current;
    const next = { ...current, ...(typeof patch === 'function' ? patch(current) : patch) };
    signalStateRef.current = next;
    setSignalState(next);
  }, []);

  const speakProctorWarning = useCallback((warning) => {
    if (!voiceEnabled || !warning?.message) return;
    const messageId = `proctor_${warning.key}_${Date.now()}`;
    beginSpeechTurn();
    pushSpeechChunk(messageId, warning.message);
    flushSpeechMessage(messageId);
    updateMessages((current) => [
      ...current,
      { id: messageId, role: 'assistant', content: warning.message, streaming: false },
    ]);
  }, [beginSpeechTurn, flushSpeechMessage, pushSpeechChunk, updateMessages, voiceEnabled]);

  useEffect(() => {
    if (!sessionId || !interviewActive) {
      setProctorCautions([]);
      setProctorWarnings([]);
      return undefined;
    }
    let cancelled = false;
    let inFlight = false;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const response = await fetch(
          `${baseUrl.replace(/\/$/, '')}/api/proctor/report/${encodeURIComponent(sessionId)}`,
          { cache: 'no-store' },
        );
        if (!response.ok || cancelled) return;
        const payload = await response.json();
        if (cancelled) return;
        const lastResult = payload?.report?.last_result || null;
        if (lastResult) {
          const samples = proctorSamplesRef.current;
          samples.push({ at: Date.now(), result: lastResult });
          if (samples.length > 4000) samples.splice(0, samples.length - 4000);
        }
        const normalized = normalizeProctorPayload(payload);
        setProctorCautions(normalized.cautions);
        setProctorWarnings(normalized.warnings);
        for (const warning of normalized.warnings) {
          if (!shouldSpeakPrimaryWarning(proctorWarningStateRef.current, warning)) continue;
          proctorWarningStateRef.current = rememberPrimaryWarning(
            proctorWarningStateRef.current,
            warning,
          );
          speakProctorWarning(warning);
          break;
        }
      } catch {
        return;
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [baseUrl, interviewActive, sessionId, speakProctorWarning]);

  const resetSignals = useCallback((options = {}) => {
    const preserveMedia = Boolean(options?.preserveMedia);
    if (!preserveMedia) {
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
      screenStreamRef.current?.getTracks().forEach((track) => track.stop());
      cameraStreamRef.current = null;
      screenStreamRef.current = null;
      setCameraStream(null);
      setScreenShareStream(null);
    }
    cheatingSentRef.current = false;
    proctorWarningStateRef.current = resetProctorWarningState();
    setProctorCautions([]);
    setProctorWarnings([]);
    const next = {
      ...INITIAL_SIGNAL_STATE,
      clientCapabilities: signalStateRef.current.clientCapabilities || {},
      micOn: preserveMedia && signalStateRef.current.micOn,
      cameraOn: preserveMedia && Boolean(cameraStreamRef.current),
      screenShareStarted: preserveMedia && Boolean(screenStreamRef.current),
    };
    signalStateRef.current = next;
    setSignalState(next);
  }, []);

  const setIntroLock = useCallback((active) => {
    const next = Boolean(active);
    if (introLockRef.current === next) return;
    introLockRef.current = next;
    setIntroLockActive(next);
  }, []);

  // Release the intro lock the instant Monica's introduction audio finishes so
  // the mic resumes listening immediately, instead of waiting for the turn
  // promise (waitForTtsPlayback polls on a fixed delay). introSpokeRef ensures
  // we only release after the intro actually played, never before it starts.
  useEffect(() => {
    if (!introLockActive) {
      introSpokeRef.current = false;
      return;
    }
    if (isSpeaking) {
      introSpokeRef.current = true;
    } else if (introSpokeRef.current) {
      introSpokeRef.current = false;
      setIntroLock(false);
    }
  }, [introLockActive, isSpeaking, setIntroLock]);

  const setInterviewActive = useCallback((active) => {
    const next = Boolean(active);
    if (interviewActiveRef.current === next) return;
    interviewActiveRef.current = next;
    setInterviewActiveState(next);
    previousMicOnRef.current = null;
    if (next) return;
    setIntroLock(false);
    stopSpeech();
    stopTimers();
    disableMicRef.current();
  }, [setIntroLock, stopSpeech, stopTimers]);

  const setCurrentSessionId = useCallback((nextSessionId) => {
    if (!nextSessionId) return;
    sessionIdRef.current = nextSessionId;
    setSessionId(nextSessionId);
    localStorage.setItem(SESSION_STORAGE_KEY, nextSessionId);
  }, []);

  const setCurrentCandidateId = useCallback((nextCandidateId) => {
    if (!nextCandidateId) return;
    candidateIdRef.current = nextCandidateId;
    setCandidateId(nextCandidateId);
    localStorage.setItem(CANDIDATE_STORAGE_KEY, nextCandidateId);
  }, []);

  const setSelectedMode = useCallback((nextMode) => {
    const normalized = isValidInterviewMode(nextMode) ? String(nextMode).toUpperCase() : null;
    interviewModeRef.current = normalized;
    setSelectedInterviewMode(normalized);
    if (normalized) {
      localStorage.setItem(MODE_STORAGE_KEY, normalized);
    } else {
      localStorage.removeItem(MODE_STORAGE_KEY);
    }
  }, []);

  const syncJdWorkspaceState = useCallback((jdState) => {
    if (flowKindRef.current !== 'jd') return;
    const next = applyJdWorkspacePlan(
      codingStateRef.current,
      systemDesignStateRef.current,
      jdState,
    );
    updateCodingState(() => next.coding);
    updateSystemDesignState(() => next.design);
  }, [updateCodingState, updateSystemDesignState]);

  const applySessionState = useCallback((eventState) => {
    if (!eventState) return;
    const nextSessionId = eventState.sessionId
      || eventState.jdState?.session_id
      || eventState.jdState?.sessionId;
    const nextCandidateId = eventState.interviewState?.candidate_id
      || eventState.jdState?.candidate_id
      || eventState.jdState?.candidateId;
    if (nextSessionId) setCurrentSessionId(nextSessionId);
    if (nextCandidateId) setCurrentCandidateId(nextCandidateId);
    if (eventState.interviewState?.selected_interview_mode) {
      setSelectedMode(eventState.interviewState.selected_interview_mode);
    }

    if (eventState.jdState) {
      const restoredContext = eventState.jdState.candidate_context
        || eventState.jdState.candidateContext
        || [];
      if (Array.isArray(restoredContext) && restoredContext.length) {
        setMessages((current) => {
          if (current.length) return current;
          return restoredContext.map((item, index) => ({
            id: `restore_${index}_${Date.now()}`,
            role: item?.role === 'candidate' ? 'user' : 'assistant',
            content: String(item?.content || ''),
            streaming: false,
          })).filter((item) => item.content);
        });
      }
      const nextJd = applyJdSnapshot(jdStateRef.current, eventState);
      jdStateRef.current = nextJd;
      setJdState(nextJd);
      flowKindRef.current = 'jd';
      setFlowKind('jd');
      syncJdWorkspaceState(nextJd);
    } else {
      updateCodingState((current) => applySessionSnapshot(current, eventState));
      updateSystemDesignState((current) => applySystemDesignSnapshot(current, eventState));
    }
    if (eventState.interviewState?.status === 'ENDED' || eventState.jdState?.status === 'completed') {
      updateSystemDesignState((current) => ({ ...current, active: false, visible: false }));
    }
  }, [setCurrentCandidateId, setCurrentSessionId, setSelectedMode, syncJdWorkspaceState, updateCodingState, updateSystemDesignState]);

  const applyToolCall = useCallback((name, args) => {
    updateCodingState((current) => {
      const next = applyCodingTool(current, name, args);
      if (next.question?.question_id !== current.question?.question_id) {
        lastCodeTimeRef.current = Date.now();
        lastInactivityActivityRef.current = null;
        lastSyncedCodeRef.current = {
          sessionId: null,
          questionId: null,
          version: -1,
          language: null,
        };
      }
      return next;
    });
    updateSystemDesignState((current) => applySystemDesignTool(current, name, args));
  }, [updateCodingState, updateSystemDesignState]);

  const finishAssistantMessage = useCallback((assistantId) => {
    if (!assistantId) return;
    updateMessages((current) => current
      .map((message) => (
        message.id === assistantId ? { ...message, streaming: false } : message
      ))
      .filter((message) => message.id !== assistantId || message.content.trim())
    );
  }, [updateMessages]);

  const buildAgentState = useCallback((requestType) => {
    return {
      ...createAgentState(
      codingStateRef.current,
      sessionIdRef.current,
      requestType,
      interviewContext,
      ),
      ...createDiagramAgentState(systemDesignStateRef.current, diagramSentAtRef.current),
      candidateId: candidateIdRef.current,
      interviewMode: interviewModeRef.current,
      flowKind: flowKindRef.current,
      jdState: flowKindRef.current === 'jd'
        ? {
          sessionId: sessionIdRef.current,
          candidateId: candidateIdRef.current,
        }
        : undefined,
      jdArtifacts: jdArtifactsRef.current,
      workspaceType: codingStateRef.current.question?.mode === 'SYSTEM_DESIGN'
        ? 'system_design'
        : 'code',
      micOn: signalStateRef.current.micOn,
      cameraOn: signalStateRef.current.cameraOn,
      screenShareStarted: signalStateRef.current.screenShareStarted,
      clientCapabilities: signalStateRef.current.clientCapabilities,
      cheatingStatus: signalStateRef.current.cheatingStatus,
      timeUp: signalStateRef.current.timeUp,
      silenceTimeout: signalStateRef.current.silenceTimeout,
    };
  }, [interviewContext]);

  const resetInterviewState = useCallback(() => {
    updateCodingState(() => ({ ...INITIAL_CODING_STATE }));
    updateSystemDesignState(() => ({ ...INITIAL_SYSTEM_DESIGN_STATE }));
    const initialJd = { ...INITIAL_JD_FLOW_STATE };
    jdStateRef.current = initialJd;
    jdArtifactsRef.current = {};
    setJdState(initialJd);
    messagesRef.current = [];
    updateMessages([]);
    diagramSentAtRef.current = null;
    lastSyncedCodeRef.current = {
      sessionId: null,
      questionId: null,
      version: -1,
      language: null,
    };
  }, [updateCodingState, updateMessages, updateSystemDesignState]);

  const clearQueuedVoiceResponse = useCallback(() => {
    if (voiceFlushTimerRef.current) {
      clearTimeout(voiceFlushTimerRef.current);
      voiceFlushTimerRef.current = null;
    }
    queuedVoiceResponseRef.current = null;
    submittedTurnIdsRef.current.clear();
  }, []);

  const startInterview = useCallback(async (modeId, options = {}) => {
    const mode = String(modeId || '').toUpperCase();
    if (!isValidInterviewMode(mode)) {
      setIntroLock(false);
      return { ok: false, error: 'Select one of the available interview modes.' };
    }
    requestEpochRef.current += 1;
    abortRef.current?.abort();
    backgroundAbortRef.current?.abort();
    clearQueuedVoiceResponse();
    stopSpeech();
    try {
      const response = await fetch(`${baseUrl}/interview/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          thread_id: threadId,
          mode,
          candidate_name: String(options?.candidateName || '').trim(),
        }),
      });
      if (!response.ok) {
        let detail = `Unable to start the interview (${response.status})`;
        try {
          const body = await response.json();
          if (body.detail) detail = body.detail;
        } catch {
          // Keep the HTTP fallback.
        }
        return { ok: false, error: detail };
      }
      const payload = await response.json();
      resetInterviewState();
      resetSignals({ preserveMedia: Boolean(options?.preserveMedia) });
      setFlowKind(null);
      flowKindRef.current = null;
      localStorage.removeItem('hirext-jd-flow');
      setSelectedMode(mode);
      setCurrentSessionId(payload.sessionId);
      setCurrentCandidateId(payload.candidateId);
      applySessionState(payload);
      updateSystemDesignState((current) => restoreSystemDesign(current, payload));
      setIntroLock(true);
      return { ok: true };
    } catch (error) {
      setIntroLock(false);
      return { ok: false, error: error.message || 'Unable to reach the interview service.' };
    }
  }, [
    applySessionState,
    baseUrl,
    clearQueuedVoiceResponse,
    resetInterviewState,
    resetSignals,
    setCurrentCandidateId,
    setCurrentSessionId,
    setIntroLock,
    setSelectedMode,
    stopSpeech,
    threadId,
    updateSystemDesignState,
  ]);

  const startJdInterview = useCallback(async ({
    jobDescription,
    candidateProfile = '',
    candidateName = '',
    techContext = '',
    jdFilename = '',
    analysis = null,
  } = {}, options = {}) => {
    if (!jobDescription || !analysis) {
      setIntroLock(false);
      return { ok: false, error: 'Analyze the JD before starting the interview.' };
    }
    requestEpochRef.current += 1;
    abortRef.current?.abort();
    backgroundAbortRef.current?.abort();
    requestInFlightRef.current = null;
    abortRef.current = null;
    backgroundAbortRef.current = null;
    clearQueuedVoiceResponse();
    stopSpeech();
    try {
      const response = await fetch(`${baseUrl}/jd/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          thread_id: threadId,
          job_description: jobDescription,
          jd_filename: jdFilename,
          candidate_name: candidateName,
          candidate_profile: candidateProfile,
          tech_context: techContext,
          analysis,
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) {
        let detail = `Unable to start the JD interview (${response.status})`;
        try {
          const body = await response.json();
          if (body.detail) detail = body.detail;
        } catch {
          // Keep the HTTP fallback.
        }
        return { ok: false, error: detail };
      }
      const payload = await response.json();
      resetInterviewState();
      resetSignals({ preserveMedia: Boolean(options?.preserveMedia) });
      setIsStreaming(false);
      setSelectedMode(null);
      localStorage.removeItem(MODE_STORAGE_KEY);
      flowKindRef.current = 'jd';
      setFlowKind('jd');
      localStorage.setItem('hirext-jd-flow', '1');
      sessionIdRef.current = payload.sessionId;
      candidateIdRef.current = payload.candidateId;
      setCurrentSessionId(payload.sessionId);
      setCurrentCandidateId(payload.candidateId);
      applySessionState(payload);
      setIntroLock(true);
      return { ok: true, payload };
    } catch (error) {
      const message = error?.name === 'TimeoutError'
        ? 'The JD interview request timed out. Please try again.'
        : (error.message || 'Unable to reach the JD interview service.');
      setIntroLock(false);
      return { ok: false, error: message };
    }
  }, [
    applySessionState,
    baseUrl,
    clearQueuedVoiceResponse,
    resetInterviewState,
    resetSignals,
    setCurrentCandidateId,
    setCurrentSessionId,
    setIntroLock,
    setSelectedMode,
    stopSpeech,
    threadId,
  ]);

  const endInterview = useCallback(async () => {
    requestEpochRef.current += 1;
    abortRef.current?.abort();
    backgroundAbortRef.current?.abort();
    requestInFlightRef.current = null;
    try {
      await diagramSchedulerRef.current?.flush();
    } catch {
      // Ending must not be blocked by a diagram sync failure.
    }
    clearQueuedVoiceResponse();
    stopSpeech();
    stopTimers();
    setIntroLock(false);
    if (sessionIdRef.current) {
      try {
        await fetch(`${baseUrl.replace(/\/$/, '')}/api/interview/end`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: sessionIdRef.current,
            thread_id: threadId,
            candidate_id: candidateIdRef.current || '',
            flow_kind: flowKindRef.current || 'classic',
          }),
        });
      } catch {
        // Local end state must still apply if the backend is unavailable.
      }
    }
    updateCodingState((current) => ({ ...current, status: 'ENDED' }));
    setJdState((current) => (
      current.status === 'completed'
        ? current
        : {
          ...current,
          status: 'completed',
          finalSummary: current.finalSummary || 'Interview ended by candidate.',
        }
    ));
  }, [baseUrl, clearQueuedVoiceResponse, setIntroLock, setJdState, stopSpeech, stopTimers, threadId, updateCodingState]);

  const exitInterview = useCallback(async () => {
    requestEpochRef.current += 1;
    abortRef.current?.abort();
    backgroundAbortRef.current?.abort();
    requestInFlightRef.current = null;
    try {
      await diagramSchedulerRef.current?.flush();
    } catch {
      // Leaving the interview must not be blocked by a diagram sync failure.
    }
    clearQueuedVoiceResponse();
    stopSpeech();
    setIntroLock(false);
    sessionIdRef.current = null;
    candidateIdRef.current = null;
    interviewModeRef.current = null;
    flowKindRef.current = null;
    jdArtifactsRef.current = {};
    setSessionId(null);
    setCandidateId(null);
    setSelectedInterviewMode(null);
    setFlowKind(null);
    localStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem(CANDIDATE_STORAGE_KEY);
    localStorage.removeItem(MODE_STORAGE_KEY);
    localStorage.removeItem('hirext-jd-flow');
    resetInterviewState();
    resetSignals();
  }, [clearQueuedVoiceResponse, resetInterviewState, resetSignals, setIntroLock, setSelectedInterviewMode, stopSpeech]);

  useEffect(() => {
    const storedSessionId = sessionIdRef.current;
    const storedCandidateId = candidateIdRef.current;
    if (!storedSessionId || !storedCandidateId) return undefined;
    const controller = new AbortController();
    const params = new URLSearchParams({
      thread_id: threadId,
      candidate_id: storedCandidateId,
    });
    const restorePath = flowKindRef.current === 'jd'
      ? `/jd/sessions/${storedSessionId}`
      : `/interview/sessions/${storedSessionId}`;
    void fetch(`${baseUrl}${restorePath}?${params}`, {
      signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) throw new Error(`Session restore failed (${response.status})`);
      return response.json();
    }).then((payload) => {
      applySessionState(payload);
      updateSystemDesignState((current) => restoreSystemDesign(current, payload));
    }).catch((error) => {
      if (error.name === 'AbortError') return;
      sessionIdRef.current = null;
      candidateIdRef.current = null;
      setSessionId(null);
      setCandidateId(null);
      localStorage.removeItem(SESSION_STORAGE_KEY);
      localStorage.removeItem(CANDIDATE_STORAGE_KEY);
    });
    return () => controller.abort();
  }, [applySessionState, baseUrl, threadId, updateSystemDesignState]);

  // Safety net for a missed open_editor: if the reply asks for code and no
  // workspace tool arrived, open the coding workspace so the interview can't
  // stall. Refs are reset at the start of every request.
  const replyTextRef = useRef('');
  const workspaceOpenedRef = useRef(false);
  const CODING_REQUEST_RE = /\b(write|implement|code|function|program|solve|debug)\b[\s\S]{0,80}\b(code|python|function|program|problem|solution|editor|lists?|array|string|integer|loop)\b/i;
  const openFallbackEditor = useCallback((text) => {
    const prompt = String(text || '').trim();
    const questionId = `fallback_${Date.now().toString(36)}`;
    applyToolCall('open_editor', {
      task: prompt,
      initial_code: '',
      language: 'python',
      question_id: questionId,
      question_revision: 1,
      mode: 'WRITE_CODE',
      title: 'Coding task',
      concept: 'coding',
      difficulty: 'medium',
      test_cases: [],
      replace_code: true,
    });
    workspaceOpenedRef.current = true;
    console.info('[CODING] reply asked for code with no open_editor tool; opened the editor as a fallback');
  }, [applyToolCall]);

  const sendRequest = useCallback(async ({
    requestType,
    requestMessages,
    assistantId,
    abortController,
    turnId = null,
    agentState = null,
    bargeIn = false,
    waitForIntroSpeech = false,
  }) => {
    const runId = `run_${crypto.randomUUID()}`;
    const requestEpoch = ++requestEpochRef.current;
    const expectedSessionId = sessionIdRef.current;
    // Reset per-request so the "open the editor if the reply asks for code"
    // safety net only considers THIS reply.
    replyTextRef.current = '';
    workspaceOpenedRef.current = false;
    const forwardedProps = {};
    if (turnId) forwardedProps.turnId = turnId;
    if (bargeIn) forwardedProps.bargeIn = true;
    let displayMessageId = assistantId;
    let displayMessageCreated = Boolean(assistantId);
    let runError = null;
    let lastSnapshot = null;
    const isCurrentRequest = () => (
      mountedRef.current && requestEpoch === requestEpochRef.current
    );

    const agent = new HttpAgent({
      url: baseUrl,
      threadId,
      initialMessages: requestMessages,
      initialState: agentState || buildAgentState(requestType),
    });

    recordAguiEvent('__request__', {
      requestType,
      runId,
      threadId,
      turnId,
      at: new Date().toISOString(),
    });
    await agent.runAgent(
      {
        runId,
        tools: [],
        context: [],
        forwardedProps,
        abortController,
      },
      tapObserver({
        onTextMessageStartEvent: () => {},
        onTextMessageContentEvent: ({ event }) => {
          if (!isCurrentRequest()) return;
          clearThinkingSpeech();
          replyTextRef.current += String(event.delta || '');
          if (!displayMessageCreated) {
            const previous = messagesRef.current[messagesRef.current.length - 1];
            if (
              previous?.role === 'assistant'
              && previous.content === event.delta
              && !previous.streaming
            ) {
              console.info('[JD] duplicate assistant message ignored');
              displayMessageId = previous.id;
              displayMessageCreated = true;
              return;
            }
            displayMessageId = event.messageId || `assistant_${crypto.randomUUID()}`;
            displayMessageCreated = true;
            updateMessages((current) => [
              ...current,
              { id: displayMessageId, role: 'assistant', content: '', streaming: false },
            ]);
          }
          updateMessages((current) => current.map((message) => (
            message.id === displayMessageId
              ? { ...message, content: message.content + event.delta }
              : message
          )));
          pushSpeechChunk(displayMessageId, event.delta.replace(/\[INTERVIEW_END\]/gi, ''));
        },
        onTextMessageEndEvent: () => {
          if (!isCurrentRequest()) return;
          flushSpeechMessage(displayMessageId);
        },
        onToolCallStartEvent: () => {},
        onToolCallArgsEvent: () => {},
        onToolCallEndEvent: ({ toolCallName, toolCallArgs }) => {
          if (!isCurrentRequest()) return;
          if (toolCallName === 'open_editor' || toolCallName === 'system_design_started') {
            workspaceOpenedRef.current = true;
          }
          applyToolCall(toolCallName, toolCallArgs);
        },
        onCustomEvent: ({ event }) => {
          if (!isCurrentRequest()) return;
          recordAguiEvent('onCustomEvent', {
            name: event.name,
            sequence: event.value?.sequence,
            value: event.value,
          });
          const nextJd = applyJdCustomEvent(jdStateRef.current, event);
          jdStateRef.current = nextJd;
          setJdState(nextJd);
          syncJdWorkspaceState(nextJd);
        },
        onStateSnapshotEvent: ({ event }) => {
          if (!isCurrentRequest()) return;
          if (
            expectedSessionId
            && event.snapshot?.sessionId
            && event.snapshot.sessionId !== expectedSessionId
          ) return;
          lastSnapshot = event.snapshot;
          applySessionState(event.snapshot);
        },
        onRunErrorEvent: ({ event }) => {
          if (!isCurrentRequest()) return;
          stopSpeech();
          runError = new Error(event.message || 'Agent run failed');
        },
        onRunFinishedEvent: () => {
          if (!isCurrentRequest()) return;
          flushSpeechMessage(displayMessageId);
          finishAssistantMessage(displayMessageId);
          // Safety net: if Monica asked the candidate to write code but the
          // backend never emitted open_editor, open the coding workspace anyway
          // so the interview can't get stuck without an editor.
          if (!workspaceOpenedRef.current && CODING_REQUEST_RE.test(replyTextRef.current)) {
            openFallbackEditor(replyTextRef.current);
          }
        },
      }),
    );

    if (!isCurrentRequest()) return lastSnapshot;
    if (runError) throw runError;
    flushSpeechMessage(displayMessageId);
    finishAssistantMessage(displayMessageId);
    await waitForTtsPlayback({
      waitForSpeechStartMs: waitForIntroSpeech ? INTRO_SPEECH_START_TIMEOUT_MS : 0,
    });
    return lastSnapshot;
  }, [applySessionState, applyToolCall, baseUrl, buildAgentState, clearThinkingSpeech, finishAssistantMessage, flushSpeechMessage, openFallbackEditor, pushSpeechChunk, stopSpeech, syncJdWorkspaceState, threadId, updateMessages, waitForTtsPlayback]);

  const startJdTurn = useCallback(async () => {
    if (!sessionIdRef.current) return null;
    const now = Date.now();
    if (now - lastJdStartAtRef.current < 5000) {
      console.info('[JD] start turn ignored; already starting');
      return null;
    }
    lastJdStartAtRef.current = now;
    const controller = new AbortController();
    requestInFlightRef.current = 'foreground';
    backgroundAbortRef.current = controller;
    try {
      const agentState = buildAgentState('start');
      const signal = signalStateRef.current;
      agentState.micOn = signal.micOn;
      agentState.cameraOn = signal.cameraOn;
      agentState.screenShareStarted = signal.screenShareStarted;
      agentState.clientCapabilities = signal.clientCapabilities || {};
      const snapshot = await sendRequest({
        requestType: 'start',
        requestMessages: [],
        abortController: controller,
        agentState,
        waitForIntroSpeech: voiceEnabled && introLockRef.current,
      });
      if (snapshot) applySessionState(snapshot);
      await waitForTtsPlayback({
        waitForSpeechStartMs: voiceEnabled && introLockRef.current
          ? INTRO_SPEECH_START_TIMEOUT_MS
          : 0,
      });
      return snapshot;
    } finally {
      if (backgroundAbortRef.current === controller) backgroundAbortRef.current = null;
      requestInFlightRef.current = null;
      if (flowKindRef.current === 'jd') setIntroLock(false);
    }
  }, [applySessionState, buildAgentState, sendRequest, setIntroLock, voiceEnabled, waitForTtsPlayback]);

  const beginForegroundRequest = useCallback(() => {
    if (requestInFlightRef.current === 'foreground') return false;
    if (requestInFlightRef.current === 'background') {
      const backgroundController = backgroundAbortRef.current;
      backgroundAbortRef.current = null;
      backgroundController?.abort();
    }
    requestInFlightRef.current = 'foreground';
    return true;
  }, []);

  const sendSignalEvent = useCallback(() => {
    if (!sessionIdRef.current) return Promise.resolve(false);

    const signalState = buildAgentState('signal');

    const run = async () => {
      const startedAt = Date.now();
      while (requestInFlightRef.current && Date.now() - startedAt < 30000) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!mountedRef.current || !sessionIdRef.current) return false;
      if (!beginForegroundRequest()) return false;

      const controller = new AbortController();
      try {
        await sendRequest({
          requestType: 'signal',
          requestMessages: messagesRef.current,
          abortController: controller,
          agentState: signalState,
          waitForIntroSpeech: voiceEnabled
            && flowKindRef.current !== 'jd'
            && introLockRef.current,
        });
        return true;
      } catch {
        return false;
      } finally {
        requestInFlightRef.current = null;
        if (flowKindRef.current !== 'jd') setIntroLock(false);
      }
    };

    signalQueueRef.current = signalQueueRef.current.then(run, run);
    return signalQueueRef.current;
  }, [beginForegroundRequest, buildAgentState, sendRequest, setIntroLock, voiceEnabled]);

  const enableCamera = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      cameraStreamRef.current = stream;
      setCameraStream(stream);
      updateSignalState({ cameraOn: true });
      await sendSignalEvent();
      return true;
    } catch {
      cameraStreamRef.current = null;
      setCameraStream(null);
      updateSignalState({ cameraOn: false });
      return false;
    }
  }, [sendSignalEvent, updateSignalState]);

  const disableCamera = useCallback(async () => {
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    setCameraStream(null);
    updateSignalState({ cameraOn: false });
    await sendSignalEvent();
  }, [sendSignalEvent, updateSignalState]);

  const toggleCamera = useCallback(() => {
    if (signalStateRef.current.cameraOn) return disableCamera();
    return enableCamera();
  }, [disableCamera, enableCamera]);

  const startScreenShare = useCallback(async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      return { ok: false, reason: 'Screen sharing is not supported in this browser.' };
    }
    try {
      screenStreamRef.current?.getTracks().forEach((track) => track.stop());
      // Ask for the whole monitor; browsers treat this as a hint and still offer
      // window/tab, so we also verify the chosen surface below.
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor' },
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      const surface = track?.getSettings?.().displaySurface;
      // Chrome/Edge report 'monitor' | 'window' | 'browser'. The interview
      // requires the ENTIRE screen, so reject a window or tab share.
      if (surface && surface !== 'monitor') {
        stream.getTracks().forEach((sharedTrack) => {
          try {
            sharedTrack.stop();
          } catch {
            /* already stopped */
          }
        });
        updateSignalState({ screenShareStarted: false });
        return {
          ok: false,
          reason: 'Share your ENTIRE screen for the interview — a window or tab is not allowed. '
            + 'Click Retry and choose the whole screen.',
        };
      }
      screenStreamRef.current = stream;
      setScreenShareStream(stream);
      track?.addEventListener('ended', () => {
        if (screenStreamRef.current !== stream) return;
        screenStreamRef.current = null;
        setScreenShareStream(null);
        updateSignalState({ screenShareStarted: false });
        void sendSignalEvent();
      });
      updateSignalState({ screenShareStarted: true });
      await sendSignalEvent();
      return { ok: true };
    } catch (error) {
      updateSignalState({ screenShareStarted: false });
      const name = String(error?.name || '');
      return {
        ok: false,
        reason: name === 'NotAllowedError'
          ? 'Screen share was cancelled. Share your ENTIRE screen to continue.'
          : (error?.message || 'Unable to start screen sharing.'),
      };
    }
  }, [sendSignalEvent, updateSignalState]);

  const stopScreenShare = useCallback(async () => {
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current = null;
    setScreenShareStream(null);
    updateSignalState({ screenShareStarted: false });
    await sendSignalEvent();
  }, [sendSignalEvent, updateSignalState]);

  const toggleScreenShare = useCallback(() => {
    if (signalStateRef.current.screenShareStarted) return stopScreenShare();
    return startScreenShare();
  }, [startScreenShare, stopScreenShare]);

  const sendCheatingSignal = useCallback(async () => {
    if (cheatingSentRef.current) return false;
    cheatingSentRef.current = true;
    updateSignalState({ cheatingStatus: 'detected' });
    return sendSignalEvent();
  }, [sendSignalEvent, updateSignalState]);

  const sendTimeUpSignal = useCallback(async () => {
    updateSignalState({ timeUp: true });
    return sendSignalEvent();
  }, [sendSignalEvent, updateSignalState]);

  // A response captured while the interviewer was still streaming is held
  // and delivered right after the current run finishes, so the LLM decides
  // with the candidate's complete answer instead of it being dropped.
  const scheduleVoiceFlush = useCallback(() => {
    if (voiceFlushTimerRef.current || !queuedVoiceResponseRef.current) return;
    voiceFlushTimerRef.current = setTimeout(() => {
      voiceFlushTimerRef.current = null;
      if (!mountedRef.current) {
        queuedVoiceResponseRef.current = null;
        return;
      }
      const queued = queuedVoiceResponseRef.current;
      if (!queued) return;
      queuedVoiceResponseRef.current = null;
      void sendMessageRef.current(queued);
    }, 250);
  }, []);

  const sendMessage = useCallback(async (userText, options = {}) => {
    const text = userText?.trim();
    if (!text || !interviewActiveRef.current) return false;

    if (hasNonEnglishScript(text)) {
      const assistantId = `assistant_${crypto.randomUUID()}`;
      // NOTE: do not call beginSpeechTurn() here — it stops current playback and
      // used to cut off Monica's introduction. Just queue the notice.
      updateMessages((current) => [
        ...current,
        {
          id: assistantId,
          role: 'assistant',
          content: ENGLISH_ONLY_MESSAGE,
          streaming: false,
        },
      ]);
      pushSpeechChunk(assistantId, ENGLISH_ONLY_MESSAGE);
      flushSpeechMessage(assistantId);
      return false;
    }

    const artifacts = options?.artifacts || options?.jdArtifacts;
    if (artifacts && typeof artifacts === 'object') {
      jdArtifactsRef.current = artifacts;
    }

    const turnId = typeof options?.turnId === 'string' ? options.turnId : null;
    const bargeIn = Boolean(options?.bargeIn);
    if (turnId) {
      // Duplicate VAD events or replayed transcripts must never trigger a
      // second interview turn for the same candidate response.
      if (submittedTurnIdsRef.current.has(turnId)) return true;
      submittedTurnIdsRef.current.add(turnId);
      if (submittedTurnIdsRef.current.size > 500) {
        submittedTurnIdsRef.current = new Set(
          Array.from(submittedTurnIdsRef.current).slice(-200),
        );
      }
    }

    const designState = systemDesignStateRef.current;
    if (designState.active && designState.diagramVersion > designState.savedVersion) {
      // A chat question about the drawing ("what did I draw?") must see the
      // latest diagram, so persist unsaved edits before the foreground request
      // can abort or outrun the debounced diagram sync.
      await diagramSchedulerRef.current?.flush();
    }

    if (!beginForegroundRequest()) {
      if (bargeIn) {
        cancelPausedSpeech();
        // The candidate sent a message while Monica was still thinking or
        // speaking. Barge in: invalidate the in-flight run, abort its request,
        // and stop any queued speech so this message is handled immediately.
        runGenerationRef.current += 1;
        abortRef.current?.abort();
        stopSpeech();
        requestInFlightRef.current = 'foreground';
        updateMessages((current) => current.map((message) => (
          message.role === 'assistant' && message.streaming
            ? { ...message, streaming: false }
            : message
        )));
      } else {
        queuedVoiceResponseRef.current = queuedVoiceResponseRef.current
          ? `${queuedVoiceResponseRef.current} ${text}`.trim()
          : text;
        scheduleVoiceFlush();
        return true;
      }
    }
    const generation = runGenerationRef.current;

    beginSpeechTurn();
    setIsStreaming(true);

    const userMessage = {
      id: `user_${crypto.randomUUID()}`,
      role: 'user',
      content: text,
      streaming: false,
    };
    const assistantId = `assistant_${crypto.randomUUID()}`;
    const requestMessages = [
      ...messagesRef.current
        .filter((message) => message.content?.trim())
        .map(({ id, role, content }) => ({ id, role, content })),
      { id: userMessage.id, role: 'user', content: text },
    ];

    updateMessages((current) => [
      ...current,
      userMessage,
      { id: assistantId, role: 'assistant', content: '', streaming: true },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await sendRequest({
        requestType: 'chat',
        requestMessages,
        assistantId,
        abortController: controller,
        turnId,
        bargeIn,
      });
    } catch (error) {
      if (runGenerationRef.current !== generation) return true;
      stopSpeech();
      if (error.name !== 'AbortError') {
        updateMessages((current) => current.map((message) => (
          message.id === assistantId
            ? { ...message, content: `${message.content}\n\n[Connection error: ${error.message}]`, streaming: false }
            : message
        )));
      }
    } finally {
      if (runGenerationRef.current === generation) {
        clearThinkingSpeech();
        requestInFlightRef.current = null;
        setIsStreaming(false);
        abortRef.current = null;
        scheduleVoiceFlush();
      }
    }
    return true;
  }, [beginForegroundRequest, beginSpeechTurn, clearThinkingSpeech, flushSpeechMessage, pushSpeechChunk, queueThinkingSpeech, scheduleVoiceFlush, sendRequest, stopSpeech, updateMessages]);

  sendMessageRef.current = sendMessage;

  const requestInactivity = useCallback(async () => {
    if (!interviewActiveRef.current || !sessionIdRef.current || requestInFlightRef.current) return false;
    const controller = new AbortController();
    backgroundAbortRef.current = controller;
    try {
      const snapshot = await sendRequest({
        requestType: 'inactivity',
        requestMessages: messagesRef.current
          .filter((message) => message.content?.trim())
          .map(({ id, role, content }) => ({ id, role, content })),
        abortController: controller,
      });
      if (snapshot) applySessionState(snapshot);
      return true;
    } catch {
      return false;
    } finally {
      if (backgroundAbortRef.current === controller) backgroundAbortRef.current = null;
    }
  }, [applySessionState, sendRequest]);

  const sendBackgroundRequest = useCallback(async (requestType, expectedState = null) => {
    const current = codingStateRef.current;
    if (
      !interviewActiveRef.current
      || requestInFlightRef.current
      || !sessionIdRef.current
      || !current.active
      || !current.question
    ) return false;

    const controller = new AbortController();
    requestInFlightRef.current = 'background';
    backgroundAbortRef.current = controller;
    let completed = false;
    try {
      const snapshot = await sendRequest({
        requestType,
        requestMessages: messagesRef.current
          .filter((message) => message.content?.trim())
          .map(({ id, role, content }) => ({ id, role, content })),
        abortController: controller,
      });
      if (requestType === 'code_sync' && expectedState) {
        completed = codeSyncWasAccepted(snapshot, expectedState);
        if (!completed) {
          updateCodingState((currentState) => (
            rebaseEditorVersion(currentState, expectedState, snapshot)
          ));
        }
      } else if (requestType === 'diagram_sync' && expectedState) {
        completed = diagramSyncWasAccepted(snapshot, expectedState);
        if (completed) {
          updateSystemDesignState((current) => ({
            ...current,
            savedVersion: Math.max(current.savedVersion, expectedState.version),
            saveStatus: current.diagramVersion > expectedState.version ? 'dirty' : 'saved',
            error: null,
          }));
        } else if (systemDesignStateRef.current.diagramVersion <= expectedState.version) {
          updateSystemDesignState((current) => ({
            ...current,
            saveStatus: 'error',
            error: 'Diagram save was not acknowledged',
          }));
        }
      } else {
        completed = true;
      }
    } catch (error) {
      stopSpeech();
      if (error.name !== 'AbortError') {
        console.error(`${requestType} request failed:`, error);
        if (requestType === 'diagram_sync') {
          updateSystemDesignState((current) => ({
            ...current,
            saveStatus: 'error',
            error: error.message || 'Diagram save failed',
          }));
        }
      }
    } finally {
      if (backgroundAbortRef.current === controller) {
        backgroundAbortRef.current = null;
        if (requestInFlightRef.current === 'background') {
          requestInFlightRef.current = null;
        }
      }
    }
    return completed;
  }, [sendRequest, stopSpeech, updateCodingState, updateSystemDesignState]);

  const queueCodeSync = useCallback((initialDelay = 500) => {
    const schedule = (delay) => {
      if (codeSyncTimerRef.current) clearTimeout(codeSyncTimerRef.current);
      codeSyncTimerRef.current = setTimeout(async () => {
        codeSyncTimerRef.current = null;
        if (!mountedRef.current) return;
        const before = codingStateRef.current;
        const questionId = before.question?.question_id;
        const currentSessionId = sessionIdRef.current;
        if (!before.active || !questionId || !currentSessionId) return;
        if (
          lastSyncedCodeRef.current.sessionId === currentSessionId
          && lastSyncedCodeRef.current.questionId === questionId
          && lastSyncedCodeRef.current.version === before.editorVersion
          && lastSyncedCodeRef.current.language === before.language
        ) return;

        const expectedState = {
          sessionId: currentSessionId,
          questionId,
          version: before.editorVersion,
          code: before.code,
          language: before.language,
        };
        const started = await sendBackgroundRequest('code_sync', expectedState);
        if (!mountedRef.current) return;
        if (started) {
          lastSyncedCodeRef.current = {
            sessionId: currentSessionId,
            questionId,
            version: before.editorVersion,
            language: before.language,
          };
        }

        const latest = codingStateRef.current;
        if (
          latest.active
          && latest.question?.question_id
          && (
            !started
            || latest.question.question_id !== questionId
            || latest.editorVersion !== before.editorVersion
          )
        ) {
          schedule(1000);
        }
      }, delay);
    };
    schedule(initialDelay);
  }, [sendBackgroundRequest]);

  useEffect(() => {
    if (
      codingState.active
      && codingState.question
      && codingState.question.mode !== 'SYSTEM_DESIGN'
    ) {
      queueCodeSync();
    } else if (codeSyncTimerRef.current) {
      clearTimeout(codeSyncTimerRef.current);
      codeSyncTimerRef.current = null;
    }
    return () => {
      if (codeSyncTimerRef.current) {
        clearTimeout(codeSyncTimerRef.current);
        codeSyncTimerRef.current = null;
      }
    };
  }, [
    codingState.active,
    codingState.editorVersion,
    codingState.language,
    codingState.question?.question_id,
    queueCodeSync,
    sessionId,
  ]);

  const syncDiagramNow = useCallback(async (design = systemDesignStateRef.current) => {
    if (
      !design.active
      || !design.sessionId
      || !design.candidateId
      || !design.questionId
    ) return false;
    if (design.savedVersion >= design.diagramVersion && design.saveStatus !== 'dirty') return true;
    const sentAt = Date.now();
    diagramSentAtRef.current = sentAt;
    updateSystemDesignState((current) => ({ ...current, saveStatus: 'saving', error: null }));
    const completed = await sendBackgroundRequest('diagram_sync', {
      sessionId: design.sessionId,
      questionId: design.questionId,
      version: design.diagramVersion,
      scene: design.scene,
      sentAt,
    });
    if (completed) {
      updateSystemDesignState((current) => ({
        ...current,
        savedVersion: Math.max(current.savedVersion, design.diagramVersion),
        saveStatus: current.diagramVersion > design.diagramVersion ? 'dirty' : 'saved',
        error: null,
      }));
    }
    return completed;
  }, [sendBackgroundRequest, updateSystemDesignState]);

  diagramSendRef.current = async () => {
    const design = systemDesignStateRef.current;
    if (!design.active || !design.questionId) return true;
    if (design.savedVersion >= design.diagramVersion) return true;
    return syncDiagramNow(design);
  };

  useEffect(() => {
    const scheduler = new DiagramSyncScheduler({
      debounceMs: Number(studioEnv.VITE_DIAGRAM_SYNC_DEBOUNCE_MS) || undefined,
      maxIntervalMs: Number(studioEnv.VITE_DIAGRAM_SYNC_MAX_INTERVAL_MS) || undefined,
      retryMs: Number(studioEnv.VITE_DIAGRAM_SYNC_RETRY_MS) || undefined,
      send: () => diagramSendRef.current(),
      onDispatch: (metric) => {
        console.info('[diagram-sync]', JSON.stringify({
          event: 'dispatch',
          dispatch_at: new Date(metric.dispatchAt).toISOString(),
          ack_at: new Date(metric.ackAt).toISOString(),
          latency_ms: metric.latencyMs,
          ok: metric.ok,
          retry: metric.retry,
          version: systemDesignStateRef.current.diagramVersion,
          saved_version: systemDesignStateRef.current.savedVersion,
        }));
      },
    });
    diagramSchedulerRef.current = scheduler;
    return () => {
      scheduler.stop();
      diagramSchedulerRef.current = null;
    };
  }, []);

  const requestCodeReview = useCallback(async () => {
    const current = codingStateRef.current;
    if (!current.active || !current.question || !current.code.trim() || !beginForegroundRequest()) {
      return;
    }

    beginSpeechTurn();
    setIsStreaming(true);

    const userMessage = {
      id: `user_${crypto.randomUUID()}`,
      role: 'user',
      content: "I've completed my solution. Please review the latest editor code.",
      streaming: false,
    };
    const assistantId = `assistant_${crypto.randomUUID()}`;
    const requestMessages = [
      ...messagesRef.current
        .filter((message) => message.content?.trim())
        .map(({ id, role, content }) => ({ id, role, content })),
      { id: userMessage.id, role: 'user', content: userMessage.content },
    ];

    updateMessages((messages) => [
      ...messages,
      userMessage,
      { id: assistantId, role: 'assistant', content: '', streaming: true },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await sendRequest({
        requestType: 'review',
        requestMessages,
        assistantId,
        abortController: controller,
      });
    } catch (error) {
      stopSpeech();
      updateMessages((messages) => messages.map((message) => (
        message.id === assistantId
          ? { ...message, content: `[Review error: ${error.message}]`, streaming: false }
          : message
      )));
    } finally {
      requestInFlightRef.current = null;
      setIsStreaming(false);
      abortRef.current = null;
      scheduleVoiceFlush();
    }
  }, [beginForegroundRequest, beginSpeechTurn, scheduleVoiceFlush, sendRequest, stopSpeech, updateMessages]);

  const setDiagramScene = useCallback((scene) => {
    lastCodeTimeRef.current = Date.now();
    lastInactivityActivityRef.current = null;
    const current = systemDesignStateRef.current;
    const next = updateLocalScene(current, scene);
    if (next === current) return;
    systemDesignStateRef.current = next;
    setSystemDesignState(next);
    if (next.diagramVersion > next.savedVersion) {
      diagramSchedulerRef.current?.markDirty();
    }
  }, []);

  const requestSystemDesignReview = useCallback(async (payload) => {
    const hasScenePayload = Boolean(
      payload
      && typeof payload === 'object'
      && !Array.isArray(payload)
      && Object.prototype.hasOwnProperty.call(payload, 'scene')
    );
    const scene = hasScenePayload ? payload.scene : payload;
    const image = hasScenePayload ? payload.image : null;
    let design = updateLocalScene(systemDesignStateRef.current, scene);
    systemDesignStateRef.current = design;
    setSystemDesignState(design);
    if (!design.active || !design.questionId || !design.sessionId || !design.candidateId) {
      throw new Error('There is no active system-design task');
    }

    if (flowKindRef.current === 'jd') {
      await diagramSchedulerRef.current?.flush();
      design = systemDesignStateRef.current;
      if (!beginForegroundRequest()) throw new Error('The interviewer is currently busy');
      beginSpeechTurn();
      setIsStreaming(true);
      queueThinkingSpeech();

      const userMessage = {
        id: `user_${crypto.randomUUID()}`,
        role: 'user',
        content: "I've completed the system design. Please review the latest diagram.",
        streaming: false,
      };
      const assistantId = `assistant_${crypto.randomUUID()}`;
      const requestMessages = [
        ...messagesRef.current
          .filter((message) => message.content?.trim())
          .map(({ id, role, content }) => ({ id, role, content })),
        { id: userMessage.id, role: 'user', content: userMessage.content },
      ];
      updateMessages((messages) => [
        ...messages,
        userMessage,
        { id: assistantId, role: 'assistant', content: '', streaming: true },
      ]);
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        await sendRequest({
          requestType: 'design_review',
          requestMessages,
          assistantId,
          abortController: controller,
        });
      } finally {
        requestInFlightRef.current = null;
        setIsStreaming(false);
        abortRef.current = null;
        scheduleVoiceFlush();
      }
      return;
    }

    await diagramSchedulerRef.current?.flush();
    design = systemDesignStateRef.current;
    if (design.diagramVersion > design.savedVersion) {
      updateSystemDesignState((current) => ({ ...current, saveStatus: 'saving', error: null }));
      const response = await fetch(
        `${baseUrl}/system-design/${design.sessionId}/${design.questionId}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            thread_id: threadId,
            candidate_id: design.candidateId,
            scene: design.scene,
            version: design.diagramVersion,
          }),
        },
      );
      if (!response.ok) {
        let detail = `Diagram save failed (${response.status})`;
        try {
          const body = await response.json();
          if (body.detail) detail = body.detail;
        } catch {
          // Keep the HTTP fallback.
        }
        updateSystemDesignState((current) => ({ ...current, saveStatus: 'error', error: detail }));
        throw new Error(detail);
      }
      const saved = await response.json();
      design = {
        ...design,
        savedVersion: saved.version,
        saveStatus: 'saved',
        updatedAt: saved.updated_at,
        error: null,
      };
      systemDesignStateRef.current = design;
      setSystemDesignState(design);
    }

    if (image?.dataURL) {
      try {
        const imageResponse = await fetch(
          `${baseUrl}/system-design/${design.sessionId}/${design.questionId}/image`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              thread_id: threadId,
              candidate_id: design.candidateId,
              version: design.diagramVersion,
              image: image.dataURL,
              mime_type: image.mimeType || 'image/png',
            }),
          },
        );
        if (!imageResponse.ok) {
          console.warn(`Diagram image snapshot failed (${imageResponse.status})`);
        }
      } catch {
        // Image export is optional; the structured diagram is authoritative.
      }
    }

    const completionResponse = await fetch(
      `${baseUrl}/system-design/${design.sessionId}/${design.questionId}/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          thread_id: threadId,
          candidate_id: design.candidateId,
        }),
      },
    );
    if (!completionResponse.ok) {
      throw new Error(`Diagram completion failed (${completionResponse.status})`);
    }
    const completion = await completionResponse.json();
    design = { ...design, completedAt: completion.completed_at };
    systemDesignStateRef.current = design;
    setSystemDesignState(design);

    if (!beginForegroundRequest()) throw new Error('The interviewer is currently busy');
    beginSpeechTurn();
    setIsStreaming(true);
    queueThinkingSpeech();

    const userMessage = {
      id: `user_${crypto.randomUUID()}`,
      role: 'user',
      content: "I've completed the system design. Please review the latest saved diagram.",
      streaming: false,
    };
    const assistantId = `assistant_${crypto.randomUUID()}`;
    const requestMessages = [
      ...messagesRef.current
        .filter((message) => message.content?.trim())
        .map(({ id, role, content }) => ({ id, role, content })),
      { id: userMessage.id, role: 'user', content: userMessage.content },
    ];
    updateMessages((messages) => [
      ...messages,
      userMessage,
      { id: assistantId, role: 'assistant', content: '', streaming: true },
    ]);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await sendRequest({
        requestType: 'design_review',
        requestMessages,
        assistantId,
        abortController: controller,
      });
    } finally {
      requestInFlightRef.current = null;
      setIsStreaming(false);
      abortRef.current = null;
      scheduleVoiceFlush();
    }
  }, [
    baseUrl,
    beginForegroundRequest,
    beginSpeechTurn,
    scheduleVoiceFlush,
    sendRequest,
    threadId,
    updateMessages,
    updateSystemDesignState,
  ]);

  const startTimers = useCallback(() => {
    stopTimers();
    lastCodeTimeRef.current = Date.now();
    lastInactivityActivityRef.current = null;

    snapshotTimerRef.current = setInterval(() => {
      void sendBackgroundRequest('snapshot');
    }, flowKindRef.current === 'jd' ? 2000 : 60000);

    inactivityTimerRef.current = setInterval(() => {
      const activityMarker = lastCodeTimeRef.current;
      if (
        Date.now() - activityMarker >= 120000
        && lastInactivityActivityRef.current !== activityMarker
      ) {
        void sendBackgroundRequest('inactivity').then((started) => {
          if (started && lastCodeTimeRef.current === activityMarker) {
            lastInactivityActivityRef.current = activityMarker;
          }
        });
      }
    }, 30000);
  }, [sendBackgroundRequest, stopTimers]);

  const setEditorCode = useCallback((code) => {
    lastCodeTimeRef.current = Date.now();
    lastInactivityActivityRef.current = null;
    updateCodingState((current) => {
      const nextCode = code ?? '';
      if (nextCode === current.code) return current;
      return {
        ...current,
        code: nextCode,
        editorVersion: current.editorVersion + 1,
      };
    });
  }, [updateCodingState]);

  const setEditorLanguage = useCallback((language) => {
    updateCodingState((current) => (
      language === current.language
        ? current
        : { ...current, language, editorVersion: current.editorVersion + 1 }
    ));
  }, [updateCodingState]);

  const setEditorVisible = useCallback((nextValue) => {
    const currentVisible = codingStateRef.current.question?.mode === 'SYSTEM_DESIGN'
      ? systemDesignStateRef.current.visible
      : codingStateRef.current.visible;
    const visible = typeof nextValue === 'function'
      ? Boolean(nextValue(currentVisible))
      : Boolean(nextValue);
    if (!visible) void diagramSchedulerRef.current?.flush();
    updateCodingState((current) => ({ ...current, visible: current.active ? visible : false }));
    updateSystemDesignState((current) => ({ ...current, visible: current.active ? visible : false }));
  }, [updateCodingState, updateSystemDesignState]);

  const {
    enabled: microphoneEnabled,
    microphoneStream,
    status: microphoneStatus,
    error: microphoneError,
    turnState,
    conversationState,
    enableMicrophone,
    disableMicrophone,
    toggleMicrophone,
  } = useContinuousStt({
    baseUrl,
    onTranscript: (text, meta) => {
      if (!interviewActiveRef.current) return undefined;
      return sendMessage(text, {
        turnId: meta?.turnId,
        bargeIn: meta?.bargeIn,
      });
    },
    isTtsSpeaking: isSpeaking,
    isIntroLocked: introLockActive,
    isInterviewBusy: isStreaming,
    autoStart: false,
    onBargeIn: () => {
      console.info('[BARGE_IN] candidate interrupted TTS');
      pauseSpeech();
    },
    // The "interruption" produced no usable speech (a cough, a door): continue
    // Monica's reply from where it stopped.
    onBargeInCancelled: () => {
      console.info('[BARGE_IN] no transcript — resuming Monica');
      resumeSpeech();
    },
  });
  disableMicRef.current = disableMicrophone;

  useEffect(() => {
    candidateTurnActiveRef.current = isCandidateTurnActive(turnState);
  }, [turnState]);

  useEffect(() => {
    updateSignalState({
      clientCapabilities: {
        screenShare: Boolean(navigator.mediaDevices?.getDisplayMedia),
      },
    });
  }, [updateSignalState]);

  useEffect(() => {
    if (!interviewActive || !sessionId) {
      previousMicOnRef.current = null;
      return;
    }
    const micOn = Boolean(microphoneEnabled);
    updateSignalState({ micOn });
    if (previousMicOnRef.current === null || previousMicOnRef.current === micOn) {
      previousMicOnRef.current = micOn;
      return;
    }
    previousMicOnRef.current = micOn;
    void sendSignalEvent();
  }, [interviewActive, microphoneEnabled, sendSignalEvent, sessionId, updateSignalState]);

  useEffect(() => {
    if (!interviewActive || !sessionId) return undefined;
    let wasHidden = document.hidden;
    const onVisibilityChange = () => {
      if (document.hidden && !wasHidden) {
        void sendCheatingSignal();
      }
      wasHidden = document.hidden;
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [interviewActive, sendCheatingSignal, sessionId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestEpochRef.current += 1;
      stopTimers();
      if (codeSyncTimerRef.current) clearTimeout(codeSyncTimerRef.current);
      diagramSchedulerRef.current?.stop();
      clearQueuedVoiceResponse();
      abortRef.current?.abort();
      backgroundAbortRef.current?.abort();
    };
  }, [clearQueuedVoiceResponse, stopTimers]);

  return {
    messages,
    isStreaming,
    sendMessage,
    startJdTurn,
    requestInactivity,
    sessionId,
    candidateId,
    selectedInterviewMode,
    startInterview,
    startJdInterview,
    flowKind,
    jdState,
    proctorCautions,
    proctorWarnings,
    proctorSamplesRef,
    interviewActive,
    setInterviewActive,
    endInterview,
    exitInterview,
    codingMode: codingState.active,
    editorOpen: codingState.active && (
      codingState.question?.mode === 'SYSTEM_DESIGN'
        ? systemDesignState.visible
        : codingState.visible
    ),
    setEditorOpen: setEditorVisible,
    editorTask: codingState.question?.question_text || '',
    editorCode: codingState.code,
    setEditorCode,
    editorLanguage: codingState.language,
    setEditorLanguage,
    currentQuestion: codingState.question,
    questionRevision: codingState.questionRevision,
    interviewStatus: codingState.status,
    classicReportFacts: codingState.reportFacts,
    startTimers,
    stopTimers,
    requestCodeReview,
    systemDesign: systemDesignState,
    setDiagramScene,
    requestSystemDesignReview,
    diagramSyncMetrics: () => diagramSchedulerRef.current?.getMetrics() || null,
    voiceEnabled,
    stopSpeech,
    isSpeaking,
    speakingMessageId,
    interviewerAudioStream,
    toggleVoice,
    microphoneEnabled,
    microphoneStream,
    microphoneStatus,
    microphoneError,
    microphoneTurnState: turnState,
    conversationState,
    signalStatus: signalState,
    cameraEnabled: signalState.cameraOn,
    cameraStream,
    screenShareEnabled: signalState.screenShareStarted,
    screenShareStream,
    sendSignalEvent,
    enableCamera,
    disableCamera,
    toggleCamera,
    startScreenShare,
    stopScreenShare,
    toggleScreenShare,
    sendCheatingSignal,
    sendTimeUpSignal,
    enableMicrophone,
    disableMicrophone,
    toggleMicrophone,
    abort: () => {
      requestEpochRef.current += 1;
      abortRef.current?.abort();
      backgroundAbortRef.current?.abort();
      stopSpeech();
    },
  };
}