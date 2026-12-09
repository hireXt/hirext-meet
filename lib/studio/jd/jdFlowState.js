export const INITIAL_JD_FLOW_STATE = {
  sessionId: null,
  candidateId: null,
  status: 'idle',
  jdPhase: 'intro',
  introDone: false,
  warmupDone: false,
  screeningDone: false,
  readinessConfirmed: false,
  analysis: null,
  plan: null,
  currentRoundId: null,
  currentQuestion: null,
  questionHistory: [],
  evaluations: [],
  finalSummary: '',
  proctorReport: null,
  proctorDetections: [],
  jdFilename: '',
  candidateProfile: '',
  techContext: '',
  createdAt: null,
  endedAt: null,
  sequence: 0,
  eventLog: [],
  workspaceOpen: false,
  notice: '',
  updatedAt: null,
};

function normalizePlan(plan) {
  if (!plan || !Array.isArray(plan.rounds)) return plan || null;
  return { ...plan, rounds: plan.rounds.map((round) => ({ ...round })) };
}

function sanitizeQuestion(question) {
  if (!question || typeof question !== 'object') return question || null;
  const { private_rubric: _privateRubric, private_metadata: _privateMetadata, ...safe } = question;
  return safe;
}

function sanitizeEvaluation(evaluation) {
  if (!evaluation || typeof evaluation !== 'object') return evaluation || null;
  const { private_notes: _privateNotes, private_feedback: _privateFeedback, ...safe } = evaluation;
  return safe;
}

function updateRound(plan, roundId, patch) {
  if (!plan || !Array.isArray(plan.rounds)) return plan;
  return {
    ...plan,
    rounds: plan.rounds.map((round) => (
      round.round_id === roundId ? { ...round, ...patch } : round
    )),
  };
}

function addEvaluation(evaluations, evaluation) {
  if (!evaluation) return evaluations;
  const evaluationId = evaluation.evaluation_id || evaluation.evaluationId;
  if (!evaluationId) return evaluations;
  if (evaluations.some((item) => (item.evaluation_id || item.evaluationId) === evaluationId)) {
    return evaluations;
  }
  return [...evaluations, evaluation].slice(-30);
}

export function applyJdSnapshot(current, snapshot) {
  if (!snapshot) return current;
  const state = snapshot.jdState || snapshot;
  const snapshotSessionId = snapshot.sessionId || state.session_id || state.sessionId;
  if (snapshotSessionId && current.sessionId && snapshotSessionId !== current.sessionId) {
    return current;
  }

  const question = sanitizeQuestion(state.current_question || state.currentQuestion || null);
  const status = state.status || (state.final_summary ? 'completed' : current.status);
  const completed = status === 'completed' || Boolean(state.final_summary);
  const workspace = question?.workspace || null;

  return {
    ...current,
    sessionId: snapshotSessionId || state.session_id || state.sessionId || current.sessionId,
    candidateId: state.candidate_id || state.candidateId || current.candidateId,
    status,
    jdPhase: state.jd_phase || state.jdPhase || current.jdPhase,
    introDone: Boolean(state.intro_done ?? state.introDone ?? current.introDone),
    warmupDone: Boolean(state.warmup_done ?? state.warmupDone ?? current.warmupDone),
    screeningDone: Boolean(state.screening_done ?? state.screeningDone ?? current.screeningDone),
    readinessConfirmed: Boolean(
      state.readiness_confirmed
      ?? state.readinessConfirmed
      ?? current.readinessConfirmed
    ),
    analysis: state.analysis || current.analysis,
    plan: normalizePlan(state.plan || current.plan),
    currentRoundId: state.current_round_id || state.currentRoundId || current.currentRoundId,
    currentQuestion: question,
    questionHistory: state.question_history || state.questionHistory || current.questionHistory,
    evaluations: (state.evaluations || current.evaluations || []).map(sanitizeEvaluation),
    finalSummary: state.final_summary || state.finalSummary || current.finalSummary,
    proctorReport: state.proctor_report || state.proctorReport || current.proctorReport,
    proctorDetections: state.proctor_detections || state.proctorDetections || current.proctorDetections,
    jdFilename: state.jd_filename || state.jdFilename || current.jdFilename,
    candidateProfile: state.candidate_profile || state.candidateProfile || current.candidateProfile,
    techContext: state.tech_context || state.techContext || current.techContext,
    createdAt: state.created_at || state.createdAt || current.createdAt,
    endedAt: state.ended_at || state.endedAt || current.endedAt,
    sequence: Math.max(current.sequence || 0, Number(state.sequence) || 0),
    eventLog: state.event_log || state.eventLog || current.eventLog,
    workspaceOpen: completed
      ? false
      : Boolean(workspace && workspace.type && workspace.type !== 'chat') || current.workspaceOpen,
    updatedAt: state.updated_at || state.updatedAt || new Date().toISOString(),
  };
}

export function applyJdCustomEvent(current, customEvent) {
  if (!customEvent || !customEvent.name) return current;
  const value = customEvent.value || {};
  if (value.session_id && current.sessionId && value.session_id !== current.sessionId) {
    return current;
  }

  const sequence = Number(value.sequence) || 0;
  if (sequence && sequence <= (current.sequence || 0)) {
    return current;
  }

  let next = {
    ...current,
    sequence: Math.max(current.sequence || 0, sequence),
    eventLog: [
      ...(current.eventLog || []),
      {
        sequence: sequence || (current.eventLog?.length || 0) + 1,
        name: customEvent.name,
        value,
      },
    ].slice(-200),
    updatedAt: new Date().toISOString(),
  };

  switch (customEvent.name) {
    case 'jd.analysis.ready':
      next.analysis = value.analysis || next.analysis;
      break;

    case 'jd.phase.changed':
      next.jdPhase = value.phase || next.jdPhase;
      next.readinessConfirmed = Boolean(
        value.readiness_confirmed
        ?? next.readinessConfirmed
        ?? ['rounds', 'wrapup', 'completed'].includes(next.jdPhase)
      );
      if (next.jdPhase === 'completed') {
        next.introDone = true;
        next.warmupDone = true;
        next.screeningDone = true;
      }
      break;

    case 'jd.plan.ready':
    case 'jd.plan.updated':
      next.plan = normalizePlan(value.plan || next.plan);
      if (customEvent.name === 'jd.plan.updated' && value.reason) {
        next.notice = value.reason;
      }
      break;

    case 'jd.round.started': {
      const round = value.round || null;
      next.plan = updateRound(next.plan, value.round_id, {
        ...(round || {}),
        status: 'active',
      });
      next.currentRoundId = value.round_id || next.currentRoundId;
      next.jdPhase = 'rounds';
      next.readinessConfirmed = true;
      next.workspaceOpen = false;
      break;
    }

    case 'jd.question.presented': {
      const question = sanitizeQuestion(value.question || null);
      next.currentQuestion = question;
      next.currentRoundId = value.round_id || question?.round_id || next.currentRoundId;
      const technicalAllowed = next.readinessConfirmed || next.jdPhase === 'rounds';
      next.workspaceOpen = Boolean(
        technicalAllowed
        && question?.workspace
        && question.workspace.type
        && question.workspace.type !== 'chat'
      );
      break;
    }

    case 'jd.followup.requested':
      next.notice = value.follow_up || value.followUp || next.notice;
      break;

    case 'jd.workspace.requested':
      if (next.readinessConfirmed || next.jdPhase === 'rounds') {
        next.workspaceOpen = true;
        if (value.workspace && next.currentQuestion) {
          next.currentQuestion = {
            ...next.currentQuestion,
            workspace: value.workspace,
          };
        }
      }
      break;

    case 'jd.evaluation.ready':
      next.evaluations = addEvaluation(next.evaluations, sanitizeEvaluation(value.evaluation || value));
      break;

    case 'jd.round.completed':
    case 'jd.round.skipped':
      next.plan = updateRound(next.plan, value.round_id, {
        status: customEvent.name === 'jd.round.skipped' ? 'skipped' : 'completed',
        summary: value.summary || value.reason || '',
      });
      if (
        next.currentRoundId === value.round_id
        || next.currentQuestion?.round_id === value.round_id
      ) {
        next.currentRoundId = null;
        next.workspaceOpen = false;
      }
      break;

    case 'jd.interview.completed':
      next.status = 'completed';
      next.jdPhase = 'completed';
      next.readinessConfirmed = true;
      next.introDone = true;
      next.warmupDone = true;
      next.screeningDone = true;
      next.finalSummary = value.summary || next.finalSummary;
      next.workspaceOpen = false;
      break;

    case 'jd.notice':
      next.notice = value.message || next.notice;
      break;

    default:
      break;
  }

  return next;
}

export function latestEvaluation(evaluations) {
  if (!Array.isArray(evaluations) || !evaluations.length) return null;
  return evaluations[evaluations.length - 1];
}

export function planProgress(plan) {
  if (!plan || !Array.isArray(plan.rounds) || !plan.rounds.length) {
    return { completed: 0, total: 0, active: null };
  }
  const completed = plan.rounds.filter((round) => round.status === 'completed').length;
  const active = plan.rounds.find((round) => round.status === 'active') || null;
  return { completed, total: plan.rounds.length, active };
}