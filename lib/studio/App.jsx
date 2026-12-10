import studioEnv from './studioEnv';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import {
  AlertCircle,
  Bot,
  CheckCircle,
  Code,
  ExternalLink,
  LogOut,
  PhoneOff,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorOff,
  MonitorUp,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from 'lucide-react';
import MonacoEditor from './MonacoEditor';
import ChatWindow from './ChatWindow';
import SplitPane from './SplitPane';
import SystemDesignWorkspace from './SystemDesignWorkspace';
import StudioErrorBoundary from './StudioErrorBoundary';
import InterviewConcluded from './InterviewConcluded';
import CraftingInterview from './CraftingInterview';
import PermissionGate from './PermissionGate';
import ModeSelector from './ModeSelector';
import JdSetup from './jd/JdSetup';
import JdPlanTimeline from './jd/JdPlanTimeline';
import JdEvaluationPanel from './jd/JdEvaluationPanel';
import useAguiChat from './useAguiChat';
import useLiveKitRoom from './useLiveKitRoom';
import useLocalRecording from './useLocalRecording';
import { getInterviewMode } from './interviewModes';
import MediaPreflight from './MediaPreflight.jsx';
import { probeMicrophone } from './mediaPreflight';
import {
  buildReportCardRequest,
  isInterviewComplete,
  isReportPhase,
  normalizeReportCardResponse,
} from './reportCardState';
import './jd/jd.css';

const AGUI_URL = studioEnv.VITE_AGUI_URL || 'http://localhost:8000';
// Where the candidate's report lives in the main hireXt app. The studio sends
// the candidate here when the interview finishes (so the report is on hirext.in,
// not inside the studio).
const HIREXT_APP_URL = (studioEnv.VITE_HIREXT_APP_URL || 'https://hirext.in').replace(/\/$/, '');
const RUNTIME_INTERVIEW_CONTEXT = (
  typeof window !== 'undefined' && window.__HIREXT_INTERVIEW_CONTEXT__
) || {};
const INTERVIEW_CONTEXT = {
  ...RUNTIME_INTERVIEW_CONTEXT,
  jobDescription: studioEnv.VITE_INTERVIEW_JOB_DESCRIPTION
    || RUNTIME_INTERVIEW_CONTEXT.jobDescription
    || '',
  candidateProfile: studioEnv.VITE_INTERVIEW_CANDIDATE_PROFILE
    || RUNTIME_INTERVIEW_CONTEXT.candidateProfile
    || '',
  interviewDifficulty: studioEnv.VITE_INTERVIEW_DIFFICULTY
    || RUNTIME_INTERVIEW_CONTEXT.interviewDifficulty
    || 'adaptive',
  requiredSkills: studioEnv.VITE_INTERVIEW_REQUIRED_SKILLS
    ? studioEnv.VITE_INTERVIEW_REQUIRED_SKILLS.split(',').map((skill) => skill.trim()).filter(Boolean)
    : (RUNTIME_INTERVIEW_CONTEXT.requiredSkills || []),
};

// A new main-app hand-off means a NEW interview. The studio otherwise restores
// its previous (often completed) session from localStorage on mount and jumps
// straight to the report card. Drop the stale session when the hand-off changes;
// a reload of the SAME interview keeps the hand-off id and resumes normally.
if (typeof window !== 'undefined' && INTERVIEW_CONTEXT.sessionId) {
  try {
    const HANDOFF_KEY = 'hirext-interview-handoff';
    const previousHandoff = window.localStorage.getItem(HANDOFF_KEY);
    if (previousHandoff && previousHandoff !== INTERVIEW_CONTEXT.sessionId) {
      [
        'hirext-interview-session',
        'hirext-interview-candidate',
        'hirext-interview-mode',
        'hirext-interview-thread',
        'hirext-jd-flow',
      ].forEach((key) => window.localStorage.removeItem(key));
    }
    window.localStorage.setItem(HANDOFF_KEY, INTERVIEW_CONTEXT.sessionId);
  } catch {
    /* storage unavailable — ignore */
  }
}

const STATUS_LABELS = {
  NOT_STARTED: 'Ready',
  THEORETICAL: 'Interview in progress',
  CODING_ACTIVE: 'Coding round',
  WAITING_FOR_REVIEW: 'Ready for review',
  REVIEWING: 'Reviewing code',
  ENDED: 'Interview complete',
};

const MODE_STATUS_LABELS = {
  WEB_DEVELOPER: 'Web developer round',
  SYSTEM_DESIGN: 'System design round',
  CODE_DEBUGGING: 'Debugging round',
};

const MODE_STARTER_PROMPTS = {
  WEB_DEVELOPER: [
    'Start my technical interview',
    'Can we start the coding round?',
  ],
  SYSTEM_DESIGN: [
    "I'm ready to start the interview",
    "Let's begin with the first question",
  ],
  CODE_DEBUGGING: [
    "I'm ready to start debugging",
    "Let's begin",
  ],
};

const MICROPHONE_STATUS_LABELS = {
  connecting: 'Connecting microphone',
  listening: 'Listening',
  recording: 'Recording your response',
  'detecting-speech': 'Detecting speech',
  transcribing: 'Transcribing',
  processing: 'Processing response',
  'paused-tts': 'Paused during Monica speech',
  'paused-intro': 'Waiting for Monica to finish the introduction',
  'permission-denied': 'Microphone permission denied',
  unavailable: 'Microphone unavailable',
  error: 'STT error',
  disabled: 'Microphone off',
};

const CONVERSATION_STATE_LABELS = {
  LISTENING: 'Listening',
  SPEECH_DETECTED: 'Detecting speech',
  RECORDING_RESPONSE: 'Recording your response',
  WAITING_FOR_COMPLETION: 'Waiting for you to finish',
  FINAL_TRANSCRIPTION: 'Finalizing your transcript',
  LLM_PROCESSING: 'Monica is thinking',
  RESPONSE_READY: 'Preparing response',
  SPEAKING: 'Monica speaking',
  WAITING_FOR_CANDIDATE: 'Listening',
};

const JD_PHASE_LABELS = {
  intro: 'Introduction',
  warmup: 'Warm-up',
  screening: 'Technical screening',
  readiness: 'Ready for technical round',
  rounds: 'Technical round',
  wrapup: 'Wrap-up',
  completed: 'Completed',
};

export default function App({ initialFlow = 'demo' } = {}) {
  const [threadId] = useState(() => {
    const existing = localStorage.getItem('hirext-interview-thread');
    if (existing) return existing;
    const created = `thread_${crypto.randomUUID()}`;
    localStorage.setItem('hirext-interview-thread', created);
    return created;
  });
  const [editorWidth, setEditorWidth] = useState(55);
  const [startingInterview, setStartingInterview] = useState(false);
  const [preflightRequest, setPreflightRequest] = useState(null);
  const [candidateName, setCandidateName] = useState(
    String(INTERVIEW_CONTEXT.candidateName || '').trim(),
  );
  const [chatMinimized, setChatMinimized] = useState(false);
  const [jdSetup, setJdSetup] = useState(initialFlow === 'jd');
  // Hand-off interviews ask for camera/mic/screen FIRST, then craft the
  // interview. Nothing is generated until the candidate has granted access.
  const [permissionsReady, setPermissionsReady] = useState(false);
  const [craftingError, setCraftingError] = useState('');
  const cameraPreviewRef = useRef(null);
  const jdStartInFlightRef = useRef(false);
  const inactivityCountRef = useRef(0);
  const lastUserCountRef = useRef(0);

  const {
    messages,
    isStreaming,
    sendMessage,
    startJdTurn,
    requestInactivity,
    codingMode,
    setEditorOpen,
    editorTask,
    editorCode,
    setEditorCode,
    editorLanguage,
    setEditorLanguage,
    sessionId,
    candidateId,
    currentQuestion,
    interviewStatus,
    classicReportFacts,
    startTimers,
    stopTimers,
    requestCodeReview,
    systemDesign,
    setDiagramScene,
    requestSystemDesignReview,
    voiceEnabled,
    stopSpeech,
    audioBlocked,
    isSpeaking,
    speakingMessageId,
    interviewerAudioStream,
    toggleVoice,
    microphoneEnabled,
    microphoneStream,
    microphoneStatus,
    microphoneError,
    conversationState,
    toggleMicrophone,
    enableMicrophone,
    disableMicrophone,
    cameraEnabled,
    cameraStream,
    screenShareEnabled,
    screenShareStream,
    toggleCamera,
    toggleScreenShare,
    enableCamera,
    disableCamera,
    startScreenShare,
    stopScreenShare,
    sendSignalEvent,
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
  } = useAguiChat(AGUI_URL, threadId, INTERVIEW_CONTEXT);
  const {
    room: liveKitRoom,
    isConnecting: isLiveKitConnecting,
    isConnected: isLiveKitConnected,
    error: liveKitError,
    reconnect: reconnectLiveKit,
  } = useLiveKitRoom({
    baseUrl: AGUI_URL,
    enabled: Boolean(sessionId) && interviewActive,
    sessionId,
    threadId,
    candidateId,
    roomName: sessionId || threadId,
    microphoneStream,
    cameraStream,
    screenShareStream,
    interviewerAudioStream,
  });
  const {
    isRecording,
    isUploading,
    uploadPercent,
    recordingUrl,
    error: recordingError,
    attachRoom,
    stopAndUpload,
    clearRecording,
    captureAnnotatedCameraSnapshot,
  } = useLocalRecording({
    baseUrl: AGUI_URL,
    enabled: Boolean(sessionId) && interviewActive,
    videoStream: cameraStream,
    audioStream: microphoneStream,
    interviewerAudioStream,
    screenStream: screenShareStream,
    proctorSamplesRef,
    roomName: sessionId || threadId,
    interviewId: sessionId,
    sessionId,
    threadId,
    candidateId,
    // Main hireXt session — lets the studio backend write the recording link
    // back to hirext.in server-side (no dependency on the browser staying open).
    mainSessionId: INTERVIEW_CONTEXT.sessionId || '',
  });
  const [endingInterview, setEndingInterview] = useState(false);
  const [reportCard, setReportCard] = useState(null);
  const [reportCardLoading, setReportCardLoading] = useState(false);
  const [reportCardError, setReportCardError] = useState('');
  const reportCardKeyRef = useRef(null);
  const capturedProctorSnapshotKeysRef = useRef(new Set());
  const reportInputsRef = useRef({ candidateId, classicReportFacts, jdState });
  reportInputsRef.current = { candidateId, classicReportFacts, jdState };
  const reportComplete = isInterviewComplete({ flowKind, interviewStatus, jdState });
  const showReport = isReportPhase({ ending: endingInterview, complete: reportComplete });
  const reportBusy = reportCardLoading || (endingInterview && !reportComplete);
  const phase = showReport
    ? 'report'
    : (sessionId && (selectedInterviewMode || flowKind === 'jd')
      ? 'interview'
      : (jdSetup ? 'jd' : 'select'));

  useEffect(() => {
    setInterviewActive(phase === 'interview');
  }, [phase, setInterviewActive]);

  useEffect(() => {
    if (!sessionId || !interviewActive || !captureAnnotatedCameraSnapshot) return;
    const signals = [
      ...(Array.isArray(proctorWarnings) ? proctorWarnings : []),
      ...(Array.isArray(proctorCautions) ? proctorCautions : []),
    ];
    for (const signal of signals) {
      const key = signal?.key || `${signal?.type || ''}:${signal?.at || ''}`;
      if (!key || capturedProctorSnapshotKeysRef.current.has(key)) continue;
      capturedProctorSnapshotKeysRef.current.add(key);
      void captureAnnotatedCameraSnapshot({
        at: signal?.at || '',
        type: signal?.type || '',
        label: signal?.label || '',
        detail: signal?.detail || '',
      }).then((result) => {
        if (!result) capturedProctorSnapshotKeysRef.current.delete(key);
      });
    }
  }, [
    captureAnnotatedCameraSnapshot,
    interviewActive,
    proctorCautions,
    proctorWarnings,
    sessionId,
  ]);

  useEffect(() => {
    const userCount = messages.filter((message) => message.role === 'user').length;
    if (userCount !== lastUserCountRef.current) {
      lastUserCountRef.current = userCount;
      inactivityCountRef.current = 0;
    }
  }, [messages]);

  useEffect(() => {
    if (
      !sessionId
      || phase !== 'interview'
      || isStreaming
      || isSpeaking
      || ['recording', 'transcribing', 'processing'].includes(microphoneStatus)
      || reportComplete
      || inactivityCountRef.current >= 3
    ) return undefined;

    const timer = setTimeout(() => {
      if (isStreaming || isSpeaking) return;
      inactivityCountRef.current += 1;
      console.info('[INACTIVITY] professional check-in', inactivityCountRef.current);
      void requestInactivity();
    }, 10000);
    return () => clearTimeout(timer);
  }, [
    isSpeaking,
    isStreaming,
    microphoneStatus,
    messages,

    phase,
    reportComplete,
    requestInactivity,
    sessionId,
  ]);

  useEffect(() => {
    if (sessionId) return undefined;
    setEndingInterview(false);
    setReportCard(null);
    setReportCardLoading(false);
    setReportCardError('');
    reportCardKeyRef.current = null;
    capturedProctorSnapshotKeysRef.current.clear();
    return undefined;
  }, [sessionId]);

  useEffect(() => {
    if (!reportComplete || !sessionId) return undefined;
    const key = `${flowKind || 'classic'}:${sessionId}`;
    if (reportCardKeyRef.current === key) return undefined;
    reportCardKeyRef.current = key;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120000);
    let cancelled = false;
    const inputs = reportInputsRef.current;
    const payload = buildReportCardRequest({
      flowKind,
      sessionId,
      candidateId: inputs.candidateId,
      classicFacts: inputs.classicReportFacts,
      jdState: inputs.jdState,
    });

    setReportCard(null);
    setReportCardError('');
    setReportCardLoading(true);
    fetch(`${AGUI_URL.replace(/\/$/, '')}/api/report-card`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(body.detail || `Report card service returned ${response.status}`);
        }
        return body;
      })
      .then((body) => {
        if (!cancelled) setReportCard(normalizeReportCardResponse(body));
      })
      .catch((error) => {
        if (!cancelled) {
          setReportCardError(
            error.name === 'AbortError'
              ? 'Report card generation timed out'
              : error.message || 'Report card generation failed',
          );
        }
      })
      .finally(() => {
        clearTimeout(timeoutId);
        if (!cancelled) setReportCardLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timeoutId);
    };
  }, [reportComplete, sessionId, flowKind]);

  // Push the finished interview back to the main hireXt app (report + recording
  // link) so its History/Result pages show it. Idempotent server-side; each part
  // is sent once. No-op when the studio wasn't launched via a hand-off.
  const studioWriteBackRef = useRef({ result: false, recording: false });
  const hxtMainSessionId = INTERVIEW_CONTEXT.sessionId || '';
  // Build the transcript once; it is what the main app needs to generate the
  // real report even when the report-card service failed.
  const buildTranscript = () => (Array.isArray(messages) ? messages : [])
    .filter(
      (message) =>
        message
        && (message.role === 'user' || message.role === 'assistant')
        && String(message.content ?? '').trim(),
    )
    .map((message) => ({ role: message.role, content: String(message.content).trim() }));
  // Never let a missing report card block the write-back: the main app runs its
  // own LLM over the transcript, so a minimal card is enough.
  const fallbackReportCard = () => {
    const transcript = buildTranscript();
    const assistantLines = transcript.filter((m) => m.role === 'assistant').map((m) => m.content);
    return {
      overall_summary: assistantLines.slice(-3).join(' ') || 'Interview completed.',
      strengths: [],
      areas_to_improve: [],
      recommendation: '',
      questions_asked: [],
    };
  };
  useEffect(() => {
    if (!hxtMainSessionId) return;
    // Send the report as soon as the interview ends, whether or not the
    // report-card service answered.
    const readyResult = reportComplete
      ? (reportCard || fallbackReportCard())
      : null;
    const due = {
      result: Boolean(readyResult) && !studioWriteBackRef.current.result,
      recording: Boolean(recordingUrl) && !studioWriteBackRef.current.recording,
    };
    if (!due.result && !due.recording) return;
    const body = { sessionId: hxtMainSessionId };
    if (due.result) {
      body.result = readyResult;
      body.transcript = buildTranscript();
    }
    if (due.recording) body.recordingUrl = recordingUrl;
    // keepalive lets the request finish even if the tab navigates away.
    fetch(`${AGUI_URL.replace(/\/$/, '')}/api/studio/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify(body),
    })
      .then((response) => {
        if (!response.ok) return;
        if (due.result) studioWriteBackRef.current.result = true;
        if (due.recording) studioWriteBackRef.current.recording = true;
      })
      .catch(() => {});
  }, [reportCard, reportComplete, recordingUrl, hxtMainSessionId, messages]);

  // The candidate's report lives in the main hireXt app. Once the interview
  // concludes we send them there automatically (with a short countdown so the
  // write-back can land first); the button stays as a manual fallback.
  // Meeting clock + room code for the bottom bar.
  const [clock, setClock] = useState(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }));
  useEffect(() => {
    const id = setInterval(() => {
      setClock(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }));
    }, 15000);
    return () => clearInterval(id);
  }, []);
  const roomCode = (() => {
    const raw = String(sessionId || '').replace(/[^a-z0-9]/gi, '').slice(-9).toUpperCase();
    return raw ? raw.replace(/(.{3})(?=.)/g, '$1-') : '';
  })();

  const hxtReportUrl = hxtMainSessionId
    ? `${HIREXT_APP_URL}/mock-interviews/result/${hxtMainSessionId}`
    : null;

  // Once the interview concludes, Monica must stop talking immediately — she
  // used to keep speaking over the Interview Concluded screen.
  useEffect(() => {
    if (reportComplete) stopSpeech();
  }, [reportComplete, stopSpeech]);

  const [redirectIn, setRedirectIn] = useState(0);
  useEffect(() => {
    if (!reportComplete || !hxtReportUrl) return undefined;
    // Wait for the video upload to finish so it isn't lost when we navigate;
    // the report is already written, so this only delays the jump.
    if (isUploading) return undefined;
    const delay = recordingUrl || recordingError ? 3 : 10;
    let remaining = delay;
    setRedirectIn(remaining);
    const tick = setInterval(() => {
      remaining -= 1;
      setRedirectIn(remaining > 0 ? remaining : 0);
      if (remaining <= 0) {
        clearInterval(tick);
        window.location.assign(hxtReportUrl);
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [reportComplete, hxtReportUrl, isUploading, recordingUrl, recordingError]);

  const handleStartInterview = useCallback(async (modeId) => {
    setStartingInterview(true);
    try {
      const result = await startInterview(modeId, {
        preserveMedia: true,
        candidateName,
      });
      if (result?.ok) {
        clearRecording();
        setJdSetup(false);
        await enableMicrophone();
        await sendSignalEvent();
      }
      return result;
    } finally {
      setStartingInterview(false);
    }
  }, [candidateName, clearRecording, enableMicrophone, sendSignalEvent, startInterview]);

  const handleStartFromJd = useCallback(async ({
    jobDescription,
    candidateProfile = '',
    candidateName = '',
    techContext = '',
    jdFilename = '',
    analysis = null,
  }) => {
    if (jdStartInFlightRef.current) return undefined;
    jdStartInFlightRef.current = true;
    setStartingInterview(true);
    try {
      const result = await startJdInterview({
        jobDescription,
        candidateProfile,
        candidateName,
        techContext,
        jdFilename,
        analysis,
      }, { preserveMedia: true });
      if (!result?.ok) {
        throw new Error(result?.error || 'Unable to start the JD interview.');
      }
      clearRecording();
      setJdSetup(false);
      await enableMicrophone();
      await sendSignalEvent();
      await startJdTurn();
      return result;
    } finally {
      jdStartInFlightRef.current = false;
      setStartingInterview(false);
    }
  }, [clearRecording, enableMicrophone, sendSignalEvent, startJdInterview, startJdTurn]);

  const enablePreflightDevice = useCallback(async (key) => {
    if (key === 'camera') {
      const ok = await enableCamera();
      return ok
        ? { ok: true }
        : { ok: false, reason: 'Camera could not be turned on. Close other apps using it, then Retry.' };
    }
    if (key === 'microphone') return probeMicrophone();
    if (key === 'screen') return startScreenShare();
    return false;
  }, [enableCamera, startScreenShare]);

  const cancelPreflight = useCallback(() => {
    setPreflightRequest(null);
    void disableCamera();
    void stopScreenShare();
  }, [disableCamera, stopScreenShare]);

  const confirmPreflight = useCallback(async () => {
    const request = preflightRequest;
    if (!request) return undefined;
    setPreflightRequest(null);
    if (request.kind === 'classic') {
      return handleStartInterview(request.payload.modeId);
    }
    return handleStartFromJd(request.payload);
  }, [handleStartFromJd, handleStartInterview, preflightRequest]);

  const preflightDialog = (
    <MediaPreflight
      open={Boolean(preflightRequest)}
      onEnableDevice={enablePreflightDevice}
      onStart={confirmPreflight}
      onCancel={cancelPreflight}
      starting={startingInterview}
      candidateName={candidateName}
      onCandidateNameChange={setCandidateName}
    />
  );

  // Interviews only live on hirext.in now, so "leave" returns the candidate to
  // the main app instead of a standalone studio landing / mode picker.
  // Permissions were already granted on the gate, so skip the preflight dialog
  // and start the interview as soon as the crafted payload arrives.
  useEffect(() => {
    if (!permissionsReady || !preflightRequest) return;
    void confirmPreflight();
  }, [permissionsReady, preflightRequest, confirmPreflight]);

  const handleExitToInterviewModes = useCallback(async () => {
    // Never block navigation on the upload: kick it off (best effort) and leave.
    void stopAndUpload().catch((error) => {
      console.error('Recording upload before exit failed:', error);
    });
    await exitInterview();
    setJdSetup(false);
    if (typeof window !== 'undefined') {
      window.location.assign(`${HIREXT_APP_URL}/mock-interviews`);
    }
  }, [exitInterview, stopAndUpload]);

  const handleEndInterview = useCallback(async () => {
    setEndingInterview(true);
    // Stop + upload in the background; the report must not wait on the video.
    void stopAndUpload().catch((error) => {
      console.error('Recording upload before end failed:', error);
    });
    disableMicrophone();
    disableCamera();
    void stopScreenShare().catch(() => {});
    try {
      await endInterview();
    } finally {
      // endingInterview drives the report phase; keep it true until unmount.
    }
  }, [disableCamera, disableMicrophone, endInterview, stopAndUpload, stopScreenShare]);

  useEffect(() => {
    if (!liveKitRoom) return undefined;
    return attachRoom(liveKitRoom);
  }, [attachRoom, liveKitRoom]);

  useEffect(() => {
    if (interviewActive && codingMode && currentQuestion) {
      startTimers();
    } else {
      stopTimers();
    }
  }, [codingMode, currentQuestion?.question_id, interviewActive, startTimers, stopTimers]);

  // The coding editor and whiteboard are removed — the room (video + transcript)
  // is the only view, so the transcript never collapses.
  const designRoundActive = false;
  const workspaceRoundActive = false;
  const showWorkspaceSplit = false;

  useEffect(() => {
    if (workspaceRoundActive) {
      setChatMinimized(true);
      setEditorOpen(false);
    } else {
      setChatMinimized(false);
    }
  }, [workspaceRoundActive, setEditorOpen]);

  const attachCameraPreview = useCallback((node) => {
    cameraPreviewRef.current = node;
    if (!node) return;
    if (!cameraStream) {
      node.srcObject = null;
      return;
    }
    if (node.srcObject !== cameraStream) {
      node.srcObject = cameraStream;
    }
    const playback = node.play();
    if (playback && typeof playback.catch === 'function') {
      playback.catch(() => {});
    }
  }, [cameraStream]);

  useEffect(() => {
    if (reportComplete) void stopAndUpload();
  }, [reportComplete, stopAndUpload]);

  const handleLanguageChange = useCallback((language, code) => {
    setEditorLanguage(language);
    setEditorCode(code);
  }, [setEditorCode, setEditorLanguage]);

  const handleEditorChange = useCallback((code) => {
    setEditorCode(code);
  }, [setEditorCode]);

  const handleSend = useCallback((text) => {
    const options = { bargeIn: true };
    if (flowKind === 'jd') {
      options.artifacts = {
        code: editorCode,
        language: editorLanguage,
        ...(systemDesign.active ? { scene: systemDesign.scene } : {}),
      };
    }
    return sendMessage(text, options);
  }, [editorCode, editorLanguage, flowKind, sendMessage, systemDesign.active, systemDesign.scene]);

  const handleReviewClick = useCallback(() => {
    if (editorCode.trim()) {
      requestCodeReview();
    }
  }, [editorCode, requestCodeReview]);

  const isSystemDesign = currentQuestion?.mode === 'SYSTEM_DESIGN';
  const workspaceName = isSystemDesign ? 'diagram' : 'code';
  const activeMode = getInterviewMode(selectedInterviewMode);
  const statusLabel = isSpeaking
    ? 'Speaking response'
    : isStreaming
      ? 'Monica is responding'
      : (isSystemDesign && interviewStatus === 'REVIEWING')
        ? 'Reviewing design'
      : (isSystemDesign && interviewStatus === 'CODING_ACTIVE')
        ? 'System design round'
    : (interviewStatus === 'CODING_ACTIVE' && selectedInterviewMode === 'CODE_DEBUGGING')
      ? 'Debugging round'
    : (interviewStatus === 'NOT_STARTED' && messages.length
      ? 'Interview in progress'
      : (STATUS_LABELS[interviewStatus] || 'Connected'));
  const microphoneBusy = ['recording', 'transcribing', 'processing'].includes(microphoneStatus);
  const conversationBusy = isStreaming || microphoneBusy;
  const microphoneConnecting = microphoneStatus === 'connecting';
  const screenShareSupported = typeof navigator !== 'undefined'
    && Boolean(navigator.mediaDevices?.getDisplayMedia);
  const microphoneStatusLabel = CONVERSATION_STATE_LABELS[conversationState]
    || MICROPHONE_STATUS_LABELS[microphoneStatus]
    || 'Microphone';
  const microphoneBanner = microphoneError
    || (microphoneStatus === 'permission-denied'
      ? 'Microphone permission was denied. Allow microphone in your browser site settings, then click Mic again.'
      : '');
  const jdStarterPrompts = flowKind === 'jd'
    ? (jdState.jdPhase === 'intro'
      ? ["I'm comfortable proceeding."]
      : jdState.jdPhase === 'readiness'
        ? ["I'm ready to begin the technical round."]
        : ['I am ready to begin.', 'Can you clarify the task?'])
    : MODE_STARTER_PROMPTS[selectedInterviewMode];
  const jdPhaseLabel = JD_PHASE_LABELS[jdState.jdPhase] || 'Interview';

  if (phase === 'jd') {
    return (
      <div className="app">
        <header className="toolbar">
          <div className="toolbar-brand">
            <span className="brand-mark" aria-hidden="true"><Code size={18} /></span>
            <span className="brand-copy">
              <strong>hireXt <span className="hxt-brand-hi">Interview</span></strong>
              <small>Setting up your session</small>
            </span>
          </div>
          <div className="toolbar-actions">
            <span className="mode-badge">interview</span>
          </div>
        </header>
        {/* A hand-off interview is created from hirext.in — never show the JD
            form. It renders headless (auto-start only) behind a loader. */}
        {!permissionsReady ? (
          <PermissionGate
            onEnableDevice={enablePreflightDevice}
            onReady={() => setPermissionsReady(true)}
          />
        ) : craftingError ? (
          <main className="crafting">
            <div className="crafting-card">
              <h1 className="crafting-title">Could not prepare the interview</h1>
              <p style={{ color: '#9aa0a6', fontSize: 14 }}>{craftingError}</p>
              <button
                type="button"
                className="perm-btn"
                onClick={() => window.location.reload()}
              >
                Retry
              </button>
            </div>
          </main>
        ) : (
          <CraftingInterview />
        )}
        <JdSetup
          headless
          enabled={permissionsReady}
          onError={(message) => setCraftingError(String(message || 'Unknown error'))}
          onStart={(payload) => setPreflightRequest({ kind: 'jd', payload })}
          onBack={() => {
            if (typeof window !== 'undefined') {
              window.location.assign(`${HIREXT_APP_URL}/mock-interviews`);
            }
          }}
          starting={startingInterview}
        />
        {preflightDialog}
      </div>
    );
  }

  if (phase === 'report') {
    const durationLabel = (() => {
      const started = jdState?.createdAt || null;
      const began = started ? new Date(started).getTime() : 0;
      const ms = began ? Date.now() - began : 0;
      if (!ms || ms < 0) return '';
      const total = Math.floor(ms / 1000);
      const m = Math.floor(total / 60);
      const s2 = total % 60;
      return `${String(m).padStart(2, '0')}:${String(s2).padStart(2, '0')}`;
    })();
    return (
      <div className="app">
        <InterviewConcluded
          candidateName={candidateName}
          title={jdState?.plan?.rounds?.[0]?.name ? 'Interview assessment' : 'Interview assessment'}
          durationLabel={durationLabel}
          statusLabel={reportComplete ? 'Submitted' : 'Submitting…'}
          countdown={redirectIn}
          onViewReport={() => {
            if (hxtReportUrl) window.location.assign(hxtReportUrl);
          }}
          onLeave={handleExitToInterviewModes}
        />
        {preflightDialog}
      </div>
    );
  }

  if (phase === 'select') {
    return (
      <div className="app">
        <header className="toolbar">
          <div className="toolbar-brand">
            <span className="brand-mark" aria-hidden="true"><Code size={18} /></span>
            <span className="brand-copy">
              <strong>Interview studio</strong>
              <small>Adaptive technical assessment</small>
            </span>
          </div>
          <div className="toolbar-actions">
            <a
              className="mode-badge"
              href="/jd"
              style={{ textDecoration: 'none', cursor: 'pointer' }}
              title="Start an autonomous interview from a job description"
            >
              JD-based interview
            </a>
            {isUploading && (
              <div className="rec-badge is-uploading" role="status">
                <span>Uploading recording...</span>
              </div>
            )}
            {recordingUrl && !isUploading && (
              <>
                <a className="recording-link" href={recordingUrl} target="_blank" rel="noreferrer">
                  Recording ready
                </a>
                <a
                  className="recording-link recording-download"
                  href={`${recordingUrl}?download=1`}
                  download="hirext-interview-recording"
                >
                  Download recording
                </a>
              </>
            )}
          </div>
        </header>
        {recordingError && (
          <div className="jd-error-banner" role="alert">
            <AlertCircle size={16} />
            <span>Recording error: {recordingError}</span>
          </div>
        )}
        <main className="mode-selector-page">
          <ModeSelector
            onStart={(modeId) => setPreflightRequest({ kind: 'classic', payload: { modeId } })}
            starting={startingInterview}
          />
        </main>
        {recordingUrl && !isUploading && (
          <details className="recording-playback">
            <summary>Interview recording</summary>
            <video controls src={recordingUrl} playsInline />
          </details>
        )}
        {preflightDialog}
      </div>
    );
  }

  return (
    <div className="app">
      <header className="toolbar">
        <div className="toolbar-brand">
          <span className="brand-mark" aria-hidden="true"><Code size={18} /></span>
          <span className="brand-copy">
            <strong>hireXt <span className="hxt-brand-hi">Interview</span></strong>
            <small>{activeMode?.name || 'Live adaptive session'}</small>
          </span>
        </div>
        <div className="toolbar-actions">
          <div className={`run-status ${isStreaming || isSpeaking ? 'is-active' : ''}`}>
            <i />
            <span>{statusLabel}</span>
          </div>
          {isRecording && !isUploading && (
            <div className="rec-badge" role="status" aria-label="Recording in progress">
              <i />
              <span>REC</span>
            </div>
          )}
          {recordingUrl && !isUploading && (
            <>
              <a className="recording-link" href={recordingUrl} target="_blank" rel="noreferrer">
                Recording ready
              </a>
              <a
                className="recording-link recording-download"
                href={`${recordingUrl}?download=1`}
                download="hirext-interview-recording"
              >
                Download recording
              </a>
            </>
          )}
        </div>
      </header>

      {proctorCautions.length > 0 && (
        <div className="proctor-caution-bar" role="status" aria-live="polite">
          <AlertCircle size={14} />
          <span className="proctor-caution-title">Focus check</span>
          <div className="proctor-caution-items">
            {proctorCautions.map((caution) => (
              <span
                className="proctor-caution-chip"
                key={caution.key}
                title={caution.detail || caution.label}
              >
                {caution.label}
              </span>
            ))}
          </div>
        </div>
      )}

      {microphoneBanner && (
        <div className="jd-error-banner" role="alert">
          <AlertCircle size={16} />
          <span>{microphoneBanner}</span>
        </div>
      )}

      {recordingError && (
        <div className="jd-error-banner" role="alert">
          <AlertCircle size={16} />
          <span>Recording error: {recordingError}</span>
          <button
            type="button"
            onClick={clearRecording}
            style={{
              marginLeft: 'auto',
              background: 'transparent',
              border: 0,
              color: 'inherit',
              cursor: 'pointer',
              textDecoration: 'underline',
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {recordingUrl && !isUploading && (
        <details className="recording-playback">
          <summary>Interview recording</summary>
          <video controls src={recordingUrl} playsInline />
        </details>
      )}
      <main
        className={`split-container chat-only ${chatMinimized ? 'chat-minimized' : ''}`}
      >
        {/* Room only: the video preview on the right, transcript on the left.
            The coding editor and whiteboard are removed. */}
        {audioBlocked && (
          <button
            type="button"
            className="audio-unlock"
            onClick={() => {
              // Any interaction resumes the suspended AudioContext.
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new Event('pointerdown'));
              }
            }}
          >
            🔈 Tap to enable sound
          </button>
        )}
        {true && (
          <section className="stage stage-room" aria-label="Video preview">
            <div className="tile tile-monica is-audio">
              {/* Google-Meet-style audio participant: a circular DP that pulses
                  only while Monica is speaking. */}
              <div className="monica-dp-wrap">
                {isSpeaking && (
                  <>
                    <motion.span
                      className="monica-ring"
                      animate={{ scale: [1, 1.5], opacity: [0.5, 0] }}
                      transition={{ duration: 1.6, repeat: Infinity, ease: 'easeOut' }}
                    />
                    <motion.span
                      className="monica-ring monica-ring--2"
                      animate={{ scale: [1, 1.85], opacity: [0.35, 0] }}
                      transition={{ duration: 1.6, repeat: Infinity, ease: 'easeOut', delay: 0.4 }}
                    />
                  </>
                )}
                <motion.span
                  className="monica-dp"
                  animate={isSpeaking
                    ? { scale: [1, 1.06, 1] }
                    : { scale: 1 }}
                  transition={isSpeaking
                    ? { duration: 1.1, repeat: Infinity, ease: 'easeInOut' }
                    : { duration: 0.2 }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/images/eco-avatar.png" alt="Monica" />
                </motion.span>
              </div>
              <span className="tile-name">Monica (Interviewer)</span>
            </div>
            <div className="tile tile-self">
              {cameraEnabled && cameraStream ? (
                <video ref={attachCameraPreview} autoPlay muted playsInline className="tile-video" />
              ) : (
                <span className="tile-avatar">
                  {String(candidateName || 'You').trim().charAt(0).toUpperCase() || 'Y'}
                </span>
              )}
              <span className="tile-name">{candidateName ? `${candidateName} (You)` : 'You'}</span>
              <span className="tile-mic">{microphoneEnabled ? 'Mic: On' : 'Mic: Off'}</span>
            </div>
          </section>
        )}


        <section
          className={`chat-panel ${chatMinimized ? 'is-minimized' : ''}`}
          aria-label="Interview conversation"
        >
          {chatMinimized ? (
            <button
              type="button"
              className="chat-rail"
              onClick={() => setChatMinimized(false)}
              aria-label="Expand interview chat"
              title="Expand interview chat"
            >
              <Maximize2 size={16} />
              <span>Chat</span>
              {messages.length > 0 && <i aria-hidden="true" />}
            </button>
          ) : (
            <>
              <div className="panel-header">
                <div className="panel-title">
                  <span className="panel-icon"><Bot size={15} /></span>
                  <span>
                    <strong>Interview room</strong>
                  </span>
                </div>
                {workspaceRoundActive && (
                  <button
                    type="button"
                    className="chat-rail-toggle"
                    onClick={() => setChatMinimized(true)}
                    aria-label="Minimize interview chat"
                    title="Minimize interview chat"
                  >
                    <Minimize2 size={15} />
                  </button>
                )}
              </div>
              <ChatWindow
                candidateName={candidateName}
                messages={messages}
                isStreaming={isStreaming}
                speakingMessageId={speakingMessageId}
                onSend={handleSend}
                autoFocusComposer={!workspaceRoundActive || !isSystemDesign}
                starterPrompts={jdStarterPrompts}
              />
            </>
          )}
        </section>
      </main>

      <footer className="control-dock" aria-label="Interview controls">
        <div className="dock-left">
          <span className="dock-meta">
            {clock}
            {roomCode ? ` | ${roomCode}` : ''}
          </span>
          {(isRecording || isUploading) && (
            <span className="dock-recording">
              <i />
              <span>{isUploading ? `Saving ${uploadPercent}%` : 'Recording'}</span>
            </span>
          )}
        </div>
        <div className="dock-center">
          <button
            className={`microphone-toggle ${microphoneEnabled ? 'is-enabled' : ''} ${['detecting-speech', 'recording'].includes(microphoneStatus) ? 'is-detecting' : ''}`}
            type="button"
            onClick={toggleMicrophone}
            aria-pressed={microphoneEnabled}
            title={microphoneError || (microphoneEnabled ? 'Mute microphone' : 'Unmute microphone')}
          >
            {microphoneEnabled ? <Mic size={20} /> : <MicOff size={20} />}
          </button>
          <button
            className={`microphone-toggle ${cameraEnabled ? 'is-enabled' : ''}`}
            type="button"
            onClick={toggleCamera}
            aria-pressed={cameraEnabled}
            title={cameraEnabled ? 'Turn camera off' : 'Turn camera on'}
          >
            {cameraEnabled ? <Video size={20} /> : <VideoOff size={20} />}
          </button>
          <button
            className={`microphone-toggle ${screenShareEnabled ? 'is-enabled' : ''}`}
            type="button"
            onClick={toggleScreenShare}
            aria-pressed={screenShareEnabled}
            disabled={!screenShareSupported}
            title={screenShareSupported
              ? (screenShareEnabled ? 'Stop sharing your screen' : 'Share your screen')
              : 'Screen sharing is not supported in this browser'}
          >
            {screenShareEnabled ? <MonitorUp size={20} /> : <MonitorOff size={20} />}
          </button>
        </div>
        <div className="dock-right">
          <button
            type="button"
            className="leave-meeting"
            onClick={handleEndInterview}
            title="Leave the meeting and prepare the report"
          >
            <PhoneOff size={18} />
            <span>Leave Meeting</span>
          </button>
        </div>
      </footer>
      {preflightDialog}
    </div>
  );
}