export const INTERVIEW_MODES = [
  {
    id: 'WEB_DEVELOPER',
    name: 'Web Developer Interview',
    description:
      'Starts with a short warmup and four technical questions on web fundamentals, APIs and data, then moves into two hands-on coding exercises in Monaco.',
    workspace: 'code',
    workspaceLabel: 'Monaco code editor',
  },
  {
    id: 'SYSTEM_DESIGN',
    name: 'System Design Interview',
    description:
      'Starts with a short warmup and four technical questions on scalability, databases, caching and APIs, then moves into two hands-on architecture exercises in Excalidraw.',
    workspace: 'diagram',
    workspaceLabel: 'Excalidraw architecture canvas',
  },
  {
    id: 'CODE_DEBUGGING',
    name: 'Code Debugging Interview',
    description:
      'Starts with a short warmup and four technical questions on debugging and code quality, then moves into two hands-on debugging exercises in Monaco.',
    workspace: 'code',
    workspaceLabel: 'Monaco debug session',
  },
];

const MODE_IDS = new Set(INTERVIEW_MODES.map((mode) => mode.id));

export function isValidInterviewMode(mode) {
  return MODE_IDS.has(String(mode || '').toUpperCase());
}

export function getInterviewMode(modeId) {
  const normalized = String(modeId || '').toUpperCase();
  return INTERVIEW_MODES.find((mode) => mode.id === normalized) || null;
}

export function modeWorkspaceLabel(modeId) {
  const mode = getInterviewMode(modeId);
  return mode?.workspaceLabel || 'Adaptive workspace';
}
