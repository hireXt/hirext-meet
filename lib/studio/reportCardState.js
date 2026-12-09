import studioEnv from './studioEnv';
const configuredUrl = studioEnv && studioEnv.VITE_REPORT_CARD_SERVICE_URL;

export const REPORT_CARD_SERVICE_URL = configuredUrl || 'http://localhost:6550';

function array(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  return value === undefined || value === null ? '' : String(value);
}

function compactStrings(value, limit = 20) {
  return array(value)
    .map(text)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, limit);
}

function publicEvaluation(value) {
  if (!value || typeof value !== 'object') return null;
  const { private_notes, private_feedback, private_reasoning, ...safe } = value;
  return safe;
}

function classicQuestions(value) {
  return array(value).slice(-30).map((item) => ({
    question_id: text(item?.question_id),
    prompt: text(item?.question_text || item?.prompt),
    mode: text(item?.mode),
    status: text(item?.status),
  })).filter((item) => item.prompt || item.question_id);
}

function jdQuestions(value) {
  return array(value).slice(-30).map((item) => ({
    question_id: text(item?.question_id || item?.question?.question_id),
    prompt: text(item?.prompt || item?.question?.prompt || item?.question_text),
    mode: text(item?.kind || item?.question?.kind || item?.mode),
    status: text(item?.status),
  })).filter((item) => item.prompt || item.question_id);
}

function evaluationPoints(evaluations) {
  const strengths = [];
  const gaps = [];
  for (const evaluation of evaluations) {
    strengths.push(...compactStrings(evaluation?.strengths, 5));
    gaps.push(...compactStrings(
      evaluation?.areas_to_improve
        || evaluation?.gaps
        || evaluation?.improvements
        || evaluation?.weaknesses,
      5,
    ));
  }
  return {
    strengths: compactStrings(strengths, 10),
    areasToImprove: compactStrings(gaps, 10),
  };
}

function jdRoleContext(state) {
  const analysis = state?.analysis || {};
  const parts = [
    analysis.role_title,
    analysis.domain,
    analysis.seniority,
    compactStrings(analysis.must_have_skills, 8).join(', '),
    text(state?.techContext),
  ];
  return parts.map(text).filter(Boolean).join(' | ').slice(0, 2000);
}

export function isInterviewComplete({ flowKind, interviewStatus, jdState }) {
  if (flowKind === 'jd') {
    const status = text(jdState?.status).toLowerCase();
    const phase = text(jdState?.jdPhase).toLowerCase();
    return status === 'completed' || phase === 'completed' || Boolean(jdState?.finalSummary);
  }
  return text(interviewStatus).toUpperCase() === 'ENDED';
}

export function isReportPhase({ ending, complete }) {
  return Boolean(ending || complete);
}

export function buildReportCardRequest({ flowKind, sessionId, candidateId, classicFacts, jdState }) {
  if (flowKind === 'jd') {
    const evaluations = array(jdState?.evaluations).map(publicEvaluation).filter(Boolean);
    const points = evaluationPoints(evaluations);
    return {
      flow_kind: 'jd',
      session_id: text(sessionId || jdState?.sessionId),
      candidate_id: text(candidateId || jdState?.candidateId),
      candidate_name: 'Candidate',
      role_context: jdRoleContext(jdState),
      status: text(jdState?.status),
      started_at: text(jdState?.createdAt),
      ended_at: text(jdState?.endedAt),
      summary: text(jdState?.finalSummary),
      strengths: points.strengths,
      areas_to_improve: points.areasToImprove,
      questions: jdQuestions(jdState?.questionHistory),
      evaluations: evaluations.slice(-30),
      proctor_detections: array(jdState?.proctorDetections).slice(-500),
      proctor_event_count: array(jdState?.proctorReport?.events).length,
      proctor_violation_count: array(jdState?.proctorReport?.violations).length,
      proctor_suspicion_score: jdState?.proctorReport?.suspicion_score ?? null,
    };
  }
  const facts = classicFacts || {};
  return {
    flow_kind: 'classic',
    session_id: text(sessionId || facts.session_id),
    candidate_id: text(candidateId || facts.candidate_id),
    candidate_name: text(facts.candidate_name) || 'Candidate',
    role_context: text(facts.job_description),
    status: text(facts.status),
    started_at: text(facts.interview_started_at),
    ended_at: text(facts.interview_ended_at),
    summary: '',
    strengths: compactStrings(facts.candidate_strengths, 10),
    areas_to_improve: compactStrings(facts.candidate_weaknesses, 10),
    questions: classicQuestions(facts.question_history),
    evaluations: [],
    proctor_detections: array(facts.proctor_detections).slice(-500),
    proctor_event_count: array(facts.proctor_report?.events).length,
    proctor_violation_count: array(facts.proctor_report?.violations).length,
    proctor_suspicion_score: facts.proctor_report?.suspicion_score ?? null,
  };
}

export function normalizeReportCardResponse(payload) {
  const card = payload && typeof payload === 'object'
    ? (payload.reportCard || payload.report_card || payload)
    : null;
  return card && typeof card === 'object' ? card : null;
}