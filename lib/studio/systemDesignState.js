import {
  BLANK_SCENE,
  sanitizeScene,
  sceneDiff,
  sceneSignature,
  validateScene,
} from './excalidrawScene.js';

export const INITIAL_SYSTEM_DESIGN_STATE = {
  active: false,
  visible: false,
  sessionId: null,
  candidateId: null,
  questionId: null,
  questionRevision: 0,
  title: '',
  task: '',
  concept: '',
  difficulty: '',
  requirements: [],
  constraints: [],
  expectedScale: '',
  scene: BLANK_SCENE,
  diagramVersion: 0,
  savedVersion: 0,
  saveStatus: 'idle',
  updatedAt: null,
  completedAt: null,
  lastSyncedAt: null,
  summary: {},
  changes: [],
  localChanges: null,
  error: null,
};

function revision(value, fallback = 0) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function safeStrings(value) {
  return Array.isArray(value) ? value.map(String).filter(Boolean).slice(0, 30) : [];
}

function safeChanges(value) {
  return Array.isArray(value) ? value.slice(-20) : [];
}

function isStale(current, args) {
  if (args.session_id && current.sessionId && args.session_id !== current.sessionId) return true;
  const incomingRevision = revision(args.question_revision, current.questionRevision);
  if (incomingRevision < current.questionRevision) return true;
  return Boolean(
    incomingRevision === current.questionRevision
    && args.question_id
    && current.questionId
    && args.question_id !== current.questionId
  );
}

export function applySystemDesignTool(current, name, args = {}) {
  if (name === 'system_design_started') {
    if (isStale(current, args)) return current;
    const isNewTask = Boolean(args.question_id && args.question_id !== current.questionId);
    const validation = validateScene(args.initial_scene || BLANK_SCENE);
    if (isNewTask && !validation.valid) return { ...current, error: validation.reason };
    const serverVersion = revision(args.diagram_version, 0);
    return {
      ...current,
      active: true,
      visible: true,
      sessionId: args.session_id || current.sessionId,
      candidateId: args.candidate_id || current.candidateId,
      questionId: args.question_id || current.questionId,
      questionRevision: Math.max(current.questionRevision, revision(args.question_revision)),
      title: String(args.title || current.title || ''),
      task: String(args.task || current.task || ''),
      concept: String(args.concept || current.concept || ''),
      difficulty: String(args.difficulty || current.difficulty || ''),
      requirements: safeStrings(args.requirements).length ? safeStrings(args.requirements) : current.requirements,
      constraints: safeStrings(args.constraints).length ? safeStrings(args.constraints) : current.constraints,
      expectedScale: String(args.expected_scale || current.expectedScale || ''),
      scene: isNewTask ? validation.scene : current.scene,
      diagramVersion: isNewTask ? serverVersion : current.diagramVersion,
      savedVersion: isNewTask ? serverVersion : current.savedVersion,
      saveStatus: 'saved',
      updatedAt: isNewTask ? (args.updated_at || null) : current.updatedAt,
      completedAt: null,
      lastSyncedAt: isNewTask ? (args.updated_at || null) : current.lastSyncedAt,
      summary: isNewTask ? (args.summary || {}) : current.summary,
      changes: isNewTask ? safeChanges(args.changes) : current.changes,
      error: null,
    };
  }

  if (name === 'system_design_updated') {
    if (isStale(current, args) || args.question_id !== current.questionId) return current;
    const savedVersion = revision(args.diagram_version, current.savedVersion);
    const nextSavedVersion = Math.max(current.savedVersion, savedVersion);
    return {
      ...current,
      savedVersion: nextSavedVersion,
      saveStatus: nextSavedVersion >= current.diagramVersion ? 'saved' : current.saveStatus,
      updatedAt: args.updated_at || current.updatedAt,
      lastSyncedAt: args.updated_at || current.lastSyncedAt,
      summary: args.summary || current.summary,
      changes: Array.isArray(args.changes) ? safeChanges(args.changes) : current.changes,
      error: null,
    };
  }

  if (name === 'system_design_completed') {
    if (isStale(current, args) || args.question_id !== current.questionId) return current;
    return {
      ...current,
      completedAt: args.completed_at || current.completedAt,
      saveStatus: 'saved',
    };
  }

  if (name === 'interview_mode_selected' && args.mode !== 'SYSTEM_DESIGN' && current.active) {
    if (isStale(current, args)) return current;
    return { ...current, active: false, visible: false };
  }
  return current;
}

export function applySystemDesignSnapshot(current, eventState) {
  const server = eventState?.interviewState?.system_design;
  if (!server || !current.active) return current;
  if (eventState.sessionId && current.sessionId && eventState.sessionId !== current.sessionId) {
    return current;
  }
  if (server.question_id && current.questionId && server.question_id !== current.questionId) {
    return current;
  }
  const savedVersion = Math.max(
    current.savedVersion,
    revision(server.version, current.savedVersion),
  );
  return {
    ...current,
    savedVersion,
    saveStatus: savedVersion >= current.diagramVersion ? 'saved' : current.saveStatus,
    updatedAt: server.updated_at || current.updatedAt,
    completedAt: server.completed_at || current.completedAt,
    lastSyncedAt: server.updated_at || current.lastSyncedAt,
    summary: server.summary || current.summary,
    changes: Array.isArray(server.changes) ? safeChanges(server.changes) : current.changes,
  };
}

export function updateLocalScene(current, scene) {
  const validation = validateScene(scene);
  if (!validation.valid) return { ...current, error: validation.reason };
  if (sceneSignature(validation.scene) === sceneSignature(current.scene)) return current;
  const nextVersion = Math.max(current.diagramVersion, current.savedVersion) + 1;
  return {
    ...current,
    scene: validation.scene,
    diagramVersion: nextVersion,
    saveStatus: 'dirty',
    localChanges: sceneDiff(current.scene, validation.scene),
    error: null,
  };
}

export const updateLocalDiagram = updateLocalScene;

export function restoreSystemDesign(current, payload) {
  const question = payload?.interviewState?.current_question;
  const diagram = payload?.diagram;
  if (question?.mode !== 'SYSTEM_DESIGN' || !diagram) return current;
  return applySystemDesignTool(current, 'system_design_started', {
    session_id: payload.sessionId,
    candidate_id: payload.interviewState.candidate_id,
    question_id: question.question_id,
    question_revision: payload.interviewState.question_revision,
    title: question.title,
    task: question.question_text,
    concept: question.concept,
    difficulty: question.difficulty,
    requirements: question.design_requirements,
    constraints: question.design_constraints,
    expected_scale: question.expected_scale,
    initial_scene: diagram.scene || BLANK_SCENE,
    diagram_version: diagram.version,
    updated_at: diagram.updated_at,
    summary: diagram.summary,
    changes: diagram.changes,
  });
}

export function createDiagramAgentState(design, sentAt = null) {
  return {
    candidateId: design.candidateId,
    diagramScene: sanitizeScene(design.scene),
    diagramVersion: design.diagramVersion,
    diagramSentAt: Number.isFinite(sentAt) ? sentAt : null,
    diagramChanges: design.localChanges || null,
  };
}

export function diagramSyncWasAccepted(snapshot, design) {
  const server = snapshot?.interviewState?.system_design;
  const expectedVersion = design.diagramVersion ?? design.version;
  return Boolean(
    snapshot?.sessionId === design.sessionId
    && server?.question_id === design.questionId
    && server?.version === expectedVersion
  );
}
