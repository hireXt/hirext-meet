import { applyCodingTool } from '../codingState.js';
import { BLANK_SCENE } from '../excalidrawScene.js';
import { applySystemDesignTool } from '../systemDesignState.js';

function workspaceBase(question, workspace, jdState) {
  return {
    question_id: question?.question_id || null,
    question_revision: Math.max(0, Number(jdState?.sequence) || 0),
    title: workspace.label || question.round_id || 'Interview workspace',
    task: question.prompt || workspace.instructions,
    question_text: question.prompt || workspace.instructions,
    concept: question.round_id || '',
    difficulty: question.difficulty || '',
    language: workspace.language || 'python',
    starter_code: workspace.starter_code || '',
    initial_code: workspace.starter_code || '',
    test_cases: question.test_cases || [],
    design_requirements: question.design_requirements || [],
    design_constraints: question.design_constraints || [],
    expected_scale: question.expected_scale || '',
  };
}

export function applyJdWorkspacePlan(codingState, systemDesignState, jdState) {
  const question = jdState?.currentQuestion;
  const workspace = question?.workspace;
  const questionId = question?.question_id || null;
  const shouldOpen = Boolean(
    jdState?.workspaceOpen
    && question
    && workspace
    && workspace.type
    && workspace.type !== 'chat'
  );

  if (!shouldOpen) {
    return {
      coding: applyCodingTool(codingState, 'close_editor', {
        question_id: codingState.question?.question_id || questionId,
        question_revision: codingState.questionRevision,
        deactivate: true,
      }),
      design: applySystemDesignTool(systemDesignState, 'interview_mode_selected', {
        mode: 'VERBAL_CONCEPT',
        question_id: systemDesignState.questionId || questionId,
        question_revision: systemDesignState.questionRevision,
      }),
    };
  }

  const base = workspaceBase(question, workspace, jdState);
  if (workspace.type === 'design') {
    return {
      coding: applyCodingTool(codingState, 'interview_mode_selected', {
        ...base,
        mode: 'SYSTEM_DESIGN',
      }),
      design: applySystemDesignTool(systemDesignState, 'system_design_started', {
        ...base,
        session_id: jdState.sessionId,
        candidate_id: jdState.candidateId,
        initial_scene: workspace.initial_scene?.elements
          ? workspace.initial_scene
          : BLANK_SCENE,
        diagram_version: 0,
      }),
    };
  }

  const mode = workspace.type === 'debug' ? 'DEBUG_CODE' : 'WRITE_CODE';
  return {
    coding: applyCodingTool(codingState, 'open_editor', {
      ...base,
      mode,
    }),
    design: applySystemDesignTool(systemDesignState, 'interview_mode_selected', {
      mode,
      question_id: questionId,
      question_revision: base.question_revision,
    }),
  };
}
