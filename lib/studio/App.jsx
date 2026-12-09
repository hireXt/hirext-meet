import studioEnv from './studioEnv';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  AlertCircle,
  Bot,
  CheckCircle,
  Code,
  ExternalLink,
  LogOut,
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
  const [candidateName, setCandidateName] = useState('');
  const [chatMinimized, setChatMinimized] = useState(false);
  const [jdSetup, setJdSetup] = useState(initialFlow === 'jd');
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
  useEffect(() => {
    if (!hxtMainSessionId) return;
    const due = {
      result: Boolean(reportCard) && !studioWriteBackRef.current.result,
      recording: Boolean(recordingUrl) && !studioWriteBackRef.current.recording,
    };
    if (!due.result && !due.recording) return;
    const body = { sessionId: hxtMainSessionId };
    if (due.result) {
      body.result = reportCard;
      // The report card itself carries only the questions, not the exchange, so
      // send the candidate transcript too — the main app stores it as
      // result.conversationHistory and renders it on the report.
      body.transcript = (Array.isArray(messages) ? messages : [])
        .filter(
          (message) =>
            message &&
            (message.role === 'user' || message.role === 'assistant') &&
            String(message.content ?? '').trim(),
        )
        .map((message) => ({
          role: message.role,
          content: String(message.content).trim(),
        }));
    }
    if (due.recording) body.recordingUrl = recordingUrl;
    fetch(`${AGUI_URL.replace(/\/$/, '')}/api/studio/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then((response) => {
        if (!response.ok) return;
        if (due.result) studioWriteBackRef.current.result = true;
        if (due.recording) studioWriteBackRef.current.recording = true;
      })
      .catch(() => {});
  }, [reportCard, recordingUrl, hxtMainSessionId, messages]);

  // The candidate's report lives in the main hireXt app; a "View report on
  // HireXt" button on the report page links there (see report-page-actions).
  const hxtReportUrl = hxtMainSessionId
    ? `${HIREXT_APP_URL}/mock-interviews/result/${hxtMainSessionId}`
    : null;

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
  const handleExitToInterviewModes = useCallback(async () => {
    await stopAndUpload().catch((error) => {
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
    try {
      await stopAndUpload().catch((error) => {
        console.error('Recording upload before end failed:', error);
      });
      disableMicrophone();
      disableCamera();
      await stopScreenShare().catch((error) => {
        console.error('Screen share cleanup before end failed:', error);
      });
    } finally {
      await endInterview();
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

  const designRoundActive = Boolean(systemDesign.active);
  const workspaceRoundActive = Boolean(codingMode || designRoundActive);
  const showWorkspaceSplit = workspaceRoundActive && !chatMinimized;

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
        <JdSetup
          onStart={(payload) => setPreflightRequest({ kind: 'jd', payload })}
          onBack={() => {
            // No standalone studio landing — go back to hirext.in instead.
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
    return (
      <div className="app">
        <header className="toolbar">
          <div className="toolbar-brand">
            <span className="brand-mark" aria-hidden="true"><Code size={18} /></span>
            <span className="brand-copy">
              <strong>Interview report</strong>
              <small>{reportComplete ? 'Session complete' : 'Wrapping up the session'}</small>
            </span>
          </div>
          <div className="toolbar-actions">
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
        <main className="report-page">
          <div className="report-page-intro">
            <p className="report-page-eyebrow">
              {reportComplete ? 'Interview complete' : 'Ending interview'}
            </p>
            <h1>{reportComplete ? 'Your final report' : 'Wrapping up your interview'}</h1>
            <p>
              {reportComplete
                ? 'The interview has ended. Your report card will appear here as soon as it is ready.'
                : 'Saving the session and preparing the report card. Keep this page open; it will update automatically.'}
            </p>
          </div>
          <div className="final-report-card" style={{ textAlign: 'center', padding: '32px 24px' }}>
            {reportBusy ? (
              <p>Preparing your report…</p>
            ) : reportCardError ? (
              <p>{reportCardError}</p>
            ) : (
              <p>Your interview report is ready in the hireXt app.</p>
            )}
          </div>
          <div className="report-page-actions">
            {hxtReportUrl && reportComplete && (
              <a
                className="toggle-btn"
                href={hxtReportUrl}
                title="Open your report in the hireXt app"
                style={{ textDecoration: 'none' }}
              >
                <ExternalLink size={15} />
                <span>View report on HireXt</span>
              </a>
            )}
            <button
              className="toggle-btn"
              onClick={handleExitToInterviewModes}
              title="Return to your interviews on hireXt"
            >
              <LogOut size={15} />
              <span>Back to hireXt</span>
            </button>
          </div>
        </main>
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
          {sessionId && (
            <span className="session-id"><small>Session</small>{sessionId.slice(-8)}</span>
          )}
          {activeMode && (
            <span className="mode-badge" title={activeMode.description}>
              {activeMode.name}
            </span>
          )}
          <div className={`run-status ${isStreaming || isSpeaking ? 'is-active' : ''}`}>
            <i />
            <span>{statusLabel}</span>
          </div>
          {(isLiveKitConnecting || isLiveKitConnected || liveKitError) && (
            <div
              className={`livekit-status ${isLiveKitConnected ? 'is-connected' : ''} ${liveKitError ? 'has-error' : ''}`}
              title={liveKitError ? `${liveKitError} Click to retry.` : (isLiveKitConnected ? 'Connected to LiveKit room' : 'Connecting to LiveKit room')}
              onClick={liveKitError ? reconnectLiveKit : undefined}
              style={liveKitError ? { cursor: 'pointer' } : undefined}
            >
              <i />
              <span>
                {liveKitError
                  ? 'LiveKit unavailable'
                  : (isLiveKitConnected ? 'LiveKit live' : 'LiveKit connecting')}
              </span>
            </div>
          )}
          {isRecording && !isUploading && (
            <div className="rec-badge" role="status" aria-label="Recording in progress">
              <i />
              <span>REC</span>
            </div>
          )}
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
        className={`split-container ${workspaceRoundActive ? 'workspace-focused' : 'chat-only'} ${chatMinimized ? 'chat-minimized' : ''} ${showWorkspaceSplit ? 'has-editor' : ''}`}
        style={{ '--editor-width': `${editorWidth}%` }}
      >
        {/* Default room: the candidate's video is the stage. The code editor or
            whiteboard only replaces the stage when the agent opens them. */}
        {!workspaceRoundActive && (
          <section className="stage stage-room" aria-label="Interview room">
            <div className="tiles">
              <div className={`tile tile-monica ${isSpeaking ? 'is-speaking' : ''}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="tile-avatar monica-avatar" src="/images/eco-avatar.png" alt="" />
                <span className="tile-name">Monica · AI interviewer</span>
                {isSpeaking && <span className="tile-speaking">Speaking…</span>}
              </div>
              <div className="tile tile-self">
                {cameraEnabled && cameraStream ? (
                  <video ref={attachCameraPreview} autoPlay muted playsInline className="tile-video" />
                ) : (
                  <span className="tile-avatar">
                    {String(candidateName || 'You').trim().charAt(0).toUpperCase() || 'Y'}
                  </span>
                )}
                <span className="tile-name">You</span>
              </div>
            </div>
          </section>
        )}

        {systemDesign.active && (
          <StudioErrorBoundary
            fallback={(error) => (
              <section className="editor-panel" aria-label="System design workspace">
                <div className="panel-header">
                  <div className="panel-title"><strong>System design</strong></div>
                </div>
                <p style={{ padding: 16, color: '#5f6368', fontSize: 14 }}>
                  The whiteboard could not load ({String(error?.message || error)}). Continue by voice.
                </p>
              </section>
            )}
          >
            <SystemDesignWorkspace
              key={systemDesign.questionId || 'system-design-workspace'}
              design={systemDesign}
              hidden={!isSystemDesign}
              onSceneChange={setDiagramScene}
              onComplete={requestSystemDesignReview}
              onError={(message) => console.error('System-design workspace:', message)}
            />
          </StudioErrorBoundary>
        )}

        {codingMode && !isSystemDesign && (
          <StudioErrorBoundary
            fallback={(error) => (
              <section className="editor-panel" aria-label="Coding workspace">
                <div className="panel-header">
                  <div className="panel-title"><strong>Code workspace</strong></div>
                </div>
                <p style={{ padding: 16, color: '#5f6368', fontSize: 14 }}>
                  The code editor could not load ({String(error?.message || error)}). Answer by voice — the interviewer can still continue.
                </p>
              </section>
            )}
          >
          <section className="editor-panel" aria-label="Coding workspace">
            <div className="panel-header">
              <div className="panel-title">
                <span className="panel-icon"><Code size={15} /></span>
                <span>
                  <strong>Code workspace</strong>
                  <small>
                    {currentQuestion?.mode === 'DEBUG_CODE' ? 'debug exercise' : 'write code'}
                    {' · '}
                    {editorLanguage}
                  </small>
                </span>
              </div>
              {currentQuestion && (
                <div className="question-meta">
                  {currentQuestion.mode && (
                    <span>{currentQuestion.mode === 'DEBUG_CODE' ? 'debug' : 'write'}</span>
                  )}
                  {currentQuestion.concept && <span>{currentQuestion.concept}</span>}
                  {currentQuestion.difficulty && <span>{currentQuestion.difficulty}</span>}
                </div>
              )}
            </div>

            {(editorTask || currentQuestion) && (
              <section className="problem-panel" aria-labelledby="current-task-title">
                <div className="problem-marker" aria-hidden="true">
                  <AlertCircle size={15} />
                </div>
                <div>
                  <p className="eyebrow" id="current-task-title">
                    {currentQuestion?.mode === 'DEBUG_CODE' ? 'Debugging task' : 'Coding task'}
                  </p>
                  {currentQuestion?.title && (
                    <p className="problem-title">{currentQuestion.title}</p>
                  )}
                  <p className="problem-description">
                    {editorTask || currentQuestion?.question_text}
                  </p>
                  {currentQuestion?.test_cases?.length > 0 && (
                    <div className="problem-tests" aria-label="Example test cases">
                      {currentQuestion.test_cases.slice(0, 3).map((testCase, index) => (
                        <code key={`${currentQuestion.question_id}-test-${index}`}>
                          {typeof testCase === 'string' ? testCase : JSON.stringify(testCase)}
                        </code>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            )}

            <div className="editor-wrapper">
              <MonacoEditor
                key={currentQuestion?.question_id || 'coding-editor'}
                value={editorCode}
                onChange={handleEditorChange}
                language={editorLanguage}
                onLanguageChange={handleLanguageChange}
                question={currentQuestion?.question_text || editorTask}
                questionId={currentQuestion?.question_id || null}
                lockedLanguage
              />
              <div className="review-bar">
                <p><i /> Latest editor state will be reviewed</p>
                <button
                  className="review-button"
                  onClick={handleReviewClick}
                  disabled={!editorCode.trim() || conversationBusy}
                >
                  <CheckCircle size={14} />
                  <span>Submit for review</span>
                </button>
              </div>
            </div>
          </section>
          </StudioErrorBoundary>
        )}

        {showWorkspaceSplit && (
          <SplitPane
            value={editorWidth}
            onResize={setEditorWidth}
            label={`Resize ${workspaceName} and interview panels`}
          />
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
                    <small>{isStreaming ? 'Response streaming' : 'Live adaptive session'}</small>
                  </span>
                </div>
                {sessionId && (
                  <span className="session-id"><small>Session</small>{sessionId.slice(-8)}</span>
                )}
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
              {flowKind === 'jd' && (
                <div className="jd-phase-strip" role="status" aria-live="polite">
                  <span className={`jd-phase-pill is-${jdState.jdPhase}`}>{jdPhaseLabel}</span>
                  <span className="jd-phase-note">
                    {jdState.readinessConfirmed
                      ? 'Technical rounds unlocked'
                      : 'Technical rounds wait for readiness confirmation'}
                  </span>
                </div>
              )}
              {flowKind === 'jd' && (
                <details className="jd-plan-details">
                  <summary>JD interview plan</summary>
                  <div className="jd-plan-details-grid">
                    <JdPlanTimeline
                      plan={jdState.plan}
                      currentRoundId={jdState.currentRoundId}
                      evaluations={jdState.evaluations}
                      jdPhase={jdState.jdPhase}
                      readinessConfirmed={jdState.readinessConfirmed}
                    />
                    <JdEvaluationPanel evaluations={jdState.evaluations} />
                  </div>
                </details>
              )}
              <ChatWindow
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
        <div className="dock-side dock-left">
          {activeMode && (
            <span className="mode-badge" title={activeMode.description}>{activeMode.name}</span>
          )}
        </div>
        <div className="dock-center">
          <button
            className={`voice-toggle ${voiceEnabled ? 'is-enabled' : ''} ${isSpeaking ? 'is-speaking' : ''}`}
            type="button"
            onClick={toggleVoice}
            aria-pressed={voiceEnabled}
            title={voiceEnabled ? 'Mute Monica speaker output' : 'Enable Monica speaker output'}
          >
            {voiceEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
            <span>{isSpeaking ? 'Speaking' : (voiceEnabled ? 'Speaker' : 'Speaker off')}</span>
          </button>
          <button
            className={`microphone-toggle ${microphoneEnabled ? 'is-enabled' : ''} ${['detecting-speech', 'recording'].includes(microphoneStatus) ? 'is-detecting' : ''}`}
            type="button"
            onClick={toggleMicrophone}
            aria-pressed={microphoneEnabled}
            title={microphoneError || (microphoneConnecting
              ? 'Cancel microphone connection'
              : (microphoneEnabled
                ? 'Disable candidate microphone capture'
                : 'Enable candidate microphone capture'))}
          >
            {microphoneEnabled ? <Mic size={18} /> : <MicOff size={18} />}
            <span>{microphoneConnecting ? 'Cancel mic' : (microphoneEnabled ? 'Mic' : 'Mic off')}</span>
          </button>
          <button
            className={`microphone-toggle ${cameraEnabled ? 'is-enabled' : ''}`}
            type="button"
            onClick={toggleCamera}
            aria-pressed={cameraEnabled}
            title={cameraEnabled ? 'Disable candidate camera' : 'Enable candidate camera'}
          >
            {cameraEnabled ? <Video size={18} /> : <VideoOff size={18} />}
            <span>{cameraEnabled ? 'Camera' : 'Camera off'}</span>
          </button>
          <button
            className={`microphone-toggle ${screenShareEnabled ? 'is-enabled' : ''}`}
            type="button"
            onClick={toggleScreenShare}
            aria-pressed={screenShareEnabled}
            disabled={!screenShareSupported}
            title={screenShareSupported
              ? (screenShareEnabled ? 'Stop screen sharing' : 'Start screen sharing')
              : 'Screen sharing is not supported in this browser'}
          >
            {screenShareEnabled ? <MonitorUp size={18} /> : <MonitorOff size={18} />}
            <span>{screenShareEnabled ? 'Sharing' : 'Share'}</span>
          </button>
          <button
            className="toggle-btn end-interview-btn"
            onClick={handleEndInterview}
            title="End this interview and prepare the report"
          >
            <LogOut size={18} />
            <span>End interview</span>
          </button>
        </div>
        <div className="dock-side dock-right">
          <div
            className={`microphone-status state-${microphoneStatus}`}
            title={microphoneError || MICROPHONE_STATUS_LABELS[microphoneStatus]}
          >
            <i />
            <span>{microphoneStatusLabel}</span>
          </div>
          <button
            className="toggle-btn"
            onClick={handleExitToInterviewModes}
            title="Leave the interview and return to hireXt"
          >
            <span>Leave</span>
          </button>
        </div>
      </footer>
      {preflightDialog}
    </div>
  );
}