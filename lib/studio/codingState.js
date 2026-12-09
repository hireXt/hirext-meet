export const INITIAL_CODING_STATE = {
  active: false,
  visible: false,
  status: 'NOT_STARTED',
  language: 'python',
  code: '',
  editorVersion: 0,
  question: null,
  questionRevision: 0,
  sessionKey: null,
  reportFacts: {
    session_id: null,
    candidate_id: null,
    candidate_name: null,
    status: '',
    job_description: '',
    interview_started_at: '',
    interview_ended_at: '',
    question_history: [],
    proctor_report: null,
    proctor_detections: [],
    candidate_strengths: [],
    candidate_weaknesses: [],
  },
};

const QUESTION_MODES = new Set([
  'WRITE_CODE',
  'DEBUG_CODE',
  'SYSTEM_DESIGN',
  'VERBAL_CONCEPT',
]);
const WORKSPACE_QUESTION_MODES = new Set(['WRITE_CODE', 'DEBUG_CODE']);

function revisionValue(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function candidateSafeTestCases(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((item) => {
    if (typeof item === 'string' && item.trim()) return [{ case: item.trim() }];
    if (!item || typeof item !== 'object') return [];
    const safe = {};
    for (const key of ['case', 'name', 'input', 'expected', 'description']) {
      if (item[key] !== undefined && item[key] !== null) safe[key] = String(item[key]);
    }
    return Object.keys(safe).length ? [safe] : [];
  });
}

export function candidateSafeQuestion(source, fallback = null) {
  if (!source || typeof source !== 'object') return fallback;
  const mode = String(source.mode || fallback?.mode || 'WRITE_CODE').toUpperCase();
  return {
    question_id: source.question_id || fallback?.question_id || null,
    mode: QUESTION_MODES.has(mode) ? mode : (fallback?.mode || 'WRITE_CODE'),
    title: String(source.title || fallback?.title || ''),
    question_text: String(
      source.question_text
      || source.task
      || fallback?.question_text
      || '',
    ),
    concept: String(source.concept || fallback?.concept || ''),
    difficulty: String(source.difficulty || fallback?.difficulty || ''),
    estimated_minutes: source.estimated_minutes ?? fallback?.estimated_minutes ?? null,
    starter_code: String(
      source.starter_code
      ?? source.initial_code
      ?? fallback?.starter_code
      ?? '',
    ),
    language: String(source.language || fallback?.language || 'python'),
    test_cases: Array.isArray(source.test_cases)
      ? candidateSafeTestCases(source.test_cases)
      : (fallback?.test_cases || []),
    design_requirements: Array.isArray(source.design_requirements)
      ? source.design_requirements.map(String).slice(0, 30)
      : (fallback?.design_requirements || []),
    design_constraints: Array.isArray(source.design_constraints)
      ? source.design_constraints.map(String).slice(0, 30)
      : (fallback?.design_constraints || []),
    expected_scale: String(source.expected_scale || fallback?.expected_scale || ''),
  };
}

function eventIsStale(current, questionId, revision) {
  if (revision < current.questionRevision) return true;
  return Boolean(
    revision === current.questionRevision
    && questionId
    && current.question?.question_id
    && questionId !== current.question.question_id
  );
}

export function applySessionSnapshot(current, eventState) {
  const serverState = eventState?.interviewState;
  if (!serverState || typeof serverState !== 'object') return current;
  if (current.status === 'ENDED' && serverState.status !== 'ENDED') return current;

  const incomingSession = eventState.sessionId || current.sessionKey;
  const sessionChanged = Boolean(
    incomingSession
    && current.sessionKey
    && incomingSession !== current.sessionKey
  );
  const base = sessionChanged
    ? { ...INITIAL_CODING_STATE, sessionKey: incomingSession }
    : { ...current, sessionKey: incomingSession };
  const incomingQuestion = candidateSafeQuestion(serverState.current_question, null);
  const questionId = incomingQuestion?.question_id || serverState.current_question_id || null;
  const incomingRevision = revisionValue(serverState.question_revision, base.questionRevision);

  if (!sessionChanged && eventIsStale(base, questionId, incomingRevision)) return current;

  const active = Boolean(serverState.coding_round_active);
  const isNewQuestion = Boolean(questionId && questionId !== base.question?.question_id);
  const nextQuestion = incomingQuestion || base.question;
  const reportFacts = {
    ...(base.reportFacts || INITIAL_CODING_STATE.reportFacts),
    session_id: serverState.session_id || incomingSession || base.reportFacts?.session_id || null,
    candidate_id: serverState.candidate_id || base.reportFacts?.candidate_id || null,
    candidate_name: serverState.candidate_name || base.reportFacts?.candidate_name || null,
    status: serverState.status || base.reportFacts?.status || '',
    job_description: serverState.job_description || base.reportFacts?.job_description || '',
    interview_started_at: serverState.interview_started_at || base.reportFacts?.interview_started_at || '',
    interview_ended_at: serverState.interview_ended_at || base.reportFacts?.interview_ended_at || '',
    question_history: serverState.question_history || base.reportFacts?.question_history || [],
    proctor_report: serverState.proctor_report || base.reportFacts?.proctor_report || null,
    proctor_detections: serverState.proctor_detections || base.reportFacts?.proctor_detections || [],
    candidate_strengths: serverState.candidate_strengths || base.reportFacts?.candidate_strengths || [],
    candidate_weaknesses: serverState.candidate_weaknesses || base.reportFacts?.candidate_weaknesses || [],
  };
  return {
    ...base,
    active,
    visible: active ? (isNewQuestion || base.visible) : false,
    status: serverState.status || base.status,
    reportFacts,
    language: isNewQuestion
      ? (serverState.selected_language || nextQuestion?.language || base.language)
      : base.language,
    code: isNewQuestion
      ? String(serverState.editor_code ?? nextQuestion?.starter_code ?? '')
      : base.code,
    editorVersion: isNewQuestion
      ? revisionValue(serverState.editor_version, 0)
      : base.editorVersion,
    question: nextQuestion,
    questionRevision: Math.max(base.questionRevision, incomingRevision),
  };
}

export function applyCodingTool(current, name, args = {}) {
  if (name === 'interview_mode_selected') {
    // Tracks the active question id/revision without opening any workspace so
    // stale-event guards stay correct for verbal and design questions alike.
    const questionId = args.question_id || current.question?.question_id || null;
    const incomingRevision = revisionValue(args.question_revision, current.questionRevision);
    if (eventIsStale(current, questionId, incomingRevision)) return current;

    const isNewQuestion = Boolean(questionId && questionId !== current.question?.question_id);
    const mode = String(args.mode || '').toUpperCase();
    const isWorkspaceMode = WORKSPACE_QUESTION_MODES.has(mode);
    const question = candidateSafeQuestion({
      ...args,
      question_id: questionId,
      question_text: args.task || args.question_text,
      starter_code: args.initial_code ?? args.starter_code,
    }, isNewQuestion ? null : current.question);

    return {
      ...current,
      active: isWorkspaceMode ? true : current.active,
      // Never hide an open workspace from a mode event — only an explicit
      // close_editor closes it. A verbal follow-up inside a coding round used
      // to hide the editor mid-task.
      visible: isWorkspaceMode ? current.visible : current.visible,
      status: current.status,
      language: question?.language || current.language,
      code: current.code,
      editorVersion: current.editorVersion,
      question,
      questionRevision: Math.max(current.questionRevision, incomingRevision),
    };
  }

  if (name === 'open_editor') {
    const questionId = args.question_id || current.question?.question_id || null;
    const incomingRevision = revisionValue(args.question_revision, current.questionRevision);
    if (eventIsStale(current, questionId, incomingRevision)) return current;

    const isNewQuestion = Boolean(questionId && questionId !== current.question?.question_id);
    const question = candidateSafeQuestion({
      ...args,
      question_id: questionId,
      question_text: args.task,
      starter_code: args.initial_code,
    }, isNewQuestion ? null : current.question);

    return {
      ...current,
      active: true,
      visible: true,
      status: 'CODING_ACTIVE',
      language: question?.language || current.language,
      code: isNewQuestion ? (question?.starter_code || '') : current.code,
      editorVersion: isNewQuestion ? 0 : current.editorVersion,
      question,
      questionRevision: Math.max(current.questionRevision, incomingRevision),
    };
  }

  if (name === 'close_editor') {
    const questionId = args.question_id || null;
    const incomingRevision = revisionValue(args.question_revision, current.questionRevision);
    if (eventIsStale(current, questionId, incomingRevision)) return current;
    if (questionId && current.question?.question_id && questionId !== current.question.question_id) {
      return current;
    }
    return {
      ...current,
      active: args.end_interview || args.deactivate ? false : current.active,
      visible: false,
      status: args.end_interview ? 'ENDED' : current.status,
    };
  }

  return current;
}

export function createAgentState(current, sessionId, requestType, interviewContext = {}) {
  const requiredSkills = Array.isArray(interviewContext.requiredSkills)
    ? interviewContext.requiredSkills.map((skill) => String(skill)).filter(Boolean).slice(0, 30)
    : [];
  return {
    requestType,
    editorContent: current.code,
    editorOpen: current.active,
    editorLanguage: current.language,
    editorVersion: current.editorVersion,
    sessionId,
    questionId: current.question?.question_id || null,
    questionRevision: current.questionRevision,
    interviewContext: {
      candidateName: String(interviewContext.candidateName || ''),
      jobDescription: String(interviewContext.jobDescription || ''),
      candidateProfile: String(interviewContext.candidateProfile || ''),
      interviewDifficulty: String(interviewContext.interviewDifficulty || 'adaptive'),
      requiredSkills,
    },
  };
}

export function codeSyncWasAccepted(snapshot, expectedState) {
  const serverState = snapshot?.interviewState;
  return Boolean(
    serverState
    && snapshot.sessionId === expectedState.sessionId
    && serverState.current_question_id === expectedState.questionId
    && serverState.editor_version === expectedState.version
    && serverState.editor_code === expectedState.code
    && serverState.selected_language === expectedState.language
  );
}

export function rebaseEditorVersion(current, expectedState, snapshot) {
  const serverState = snapshot?.interviewState;
  const serverVersion = serverState?.editor_version;
  if (
    snapshot?.sessionId !== expectedState.sessionId
    || serverState?.current_question_id !== expectedState.questionId
    || !Number.isInteger(serverVersion)
    || current.question?.question_id !== expectedState.questionId
    || current.editorVersion > serverVersion
  ) return current;
  return { ...current, editorVersion: serverVersion + 1 };
}
