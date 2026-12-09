export const MAX_SCENE_BYTES = 2 * 1024 * 1024;
export const MAX_SCENE_ELEMENTS = 5000;

export const BLANK_SCENE = Object.freeze({
  type: 'excalidraw',
  version: 2,
  source: 'hirext',
  elements: [],
  appState: { viewBackgroundColor: '#ffffff' },
  files: {},
});

export const EXCALIDRAW_UI_OPTIONS = {
  canvasActions: {
    loadScene: true,
    export: { saveFileToDisk: true },
    saveAsImage: true,
    saveToActiveFile: false,
  },
};

const APP_STATE_KEYS = ['viewBackgroundColor', 'gridSize', 'gridStep', 'gridModeEnabled'];
const CONNECTION_TYPES = new Set(['arrow', 'line']);
const VOLATILE_ELEMENT_KEYS = new Set(['version', 'versionNonce', 'updated', 'seed']);

function byteLength(value) {
  return new TextEncoder().encode(value).byteLength;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function parseSceneInput(input) {
  if (typeof input === 'string') {
    return JSON.parse(input);
  }
  return input;
}

function isElement(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && typeof value.id === 'string'
    && typeof value.type === 'string'
  );
}

function sanitizeAppState(appState) {
  const result = { viewBackgroundColor: '#ffffff' };
  if (!appState || typeof appState !== 'object') return result;
  for (const key of APP_STATE_KEYS) {
    if (appState[key] !== undefined) result[key] = appState[key];
  }
  if (typeof result.viewBackgroundColor !== 'string') {
    result.viewBackgroundColor = '#ffffff';
  }
  return result;
}

function sanitizeFiles(files) {
  const result = {};
  if (!files || typeof files !== 'object') return result;
  for (const [key, value] of Object.entries(files)) {
    if (!value || typeof value !== 'object') continue;
    const id = typeof value.id === 'string' && value.id ? value.id : key;
    result[id] = {
      id,
      mimeType: typeof value.mimeType === 'string' ? value.mimeType : '',
      created: Number.isFinite(value.created) ? value.created : 0,
      lastRetrieved: Number.isFinite(value.lastRetrieved) ? value.lastRetrieved : 0,
    };
  }
  return result;
}

export function sanitizeScene(input) {
  let parsed;
  try {
    parsed = parseSceneInput(input);
  } catch {
    return { ...BLANK_SCENE, elements: [], files: {} };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...BLANK_SCENE, elements: [], files: {} };
  }
  const elements = Array.isArray(parsed.elements)
    ? parsed.elements.filter(isElement)
    : [];
  return {
    type: 'excalidraw',
    version: 2,
    source: 'hirext',
    elements,
    appState: sanitizeAppState(parsed.appState),
    files: sanitizeFiles(parsed.files),
  };
}

export function validateScene(input) {
  let parsed;
  try {
    parsed = parseSceneInput(input);
  } catch {
    return { valid: false, reason: 'Diagram scene is not valid JSON' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, reason: 'Diagram scene must be an object' };
  }
  if (!Array.isArray(parsed.elements)) {
    return { valid: false, reason: 'Diagram scene must contain an elements array' };
  }
  if (parsed.elements.length > MAX_SCENE_ELEMENTS) {
    return { valid: false, reason: 'Diagram scene contains too many elements' };
  }
  if (!parsed.elements.every(isElement)) {
    return { valid: false, reason: 'Diagram scene contains an invalid element' };
  }
  const scene = sanitizeScene(parsed);
  if (byteLength(JSON.stringify(scene)) > MAX_SCENE_BYTES) {
    return { valid: false, reason: 'Diagram scene exceeds the size limit' };
  }
  return { valid: true, scene };
}

export function sceneSignature(input) {
  const scene = sanitizeScene(input);
  const elements = scene.elements.map((element) => {
    const stripped = {};
    for (const [key, value] of Object.entries(element)) {
      if (!VOLATILE_ELEMENT_KEYS.has(key)) stripped[key] = value;
    }
    return stripped;
  });
  const files = Object.values(scene.files)
    .map((file) => ({ id: file.id, mimeType: file.mimeType, created: file.created }))
    .sort((left, right) => String(left.id).localeCompare(String(right.id)));
  return stableStringify({
    elements,
    appState: scene.appState,
    files,
  });
}

export function sceneStats(input) {
  const scene = sanitizeScene(input);
  const active = scene.elements.filter((element) => !element.isDeleted);
  const deleted = scene.elements.filter((element) => element.isDeleted);
  const byType = {};
  for (const element of active) {
    byType[element.type] = (byType[element.type] || 0) + 1;
  }
  return {
    element_count: active.length,
    deleted_element_count: deleted.length,
    connection_count: active.filter((element) => CONNECTION_TYPES.has(element.type)).length,
    label_count: active.filter((element) => element.type === 'text').length,
    image_count: active.filter((element) => element.type === 'image').length,
    group_count: new Set(active.flatMap((element) => element.groupIds || [])).size,
    by_type: byType,
  };
}

export function sceneHasContent(input) {
  return sanitizeScene(input).elements.some((element) => !element.isDeleted);
}

export function sceneToInitialData(input) {
  const scene = sanitizeScene(input);
  return {
    elements: scene.elements,
    appState: {
      ...scene.appState,
      collaborators: [],
    },
  };
}

const DIFF_ELEMENT_KEYS = ['type', 'x', 'y', 'width', 'height', 'angle', 'groupIds', 'strokeColor', 'backgroundColor', 'strokeWidth', 'points', 'text', 'containerId', 'startBinding', 'endBinding', 'fileId', 'isDeleted'];

function elementDiffFields(previous, current) {
  return DIFF_ELEMENT_KEYS.filter((key) => (
    JSON.stringify(previous?.[key] ?? null) !== JSON.stringify(current?.[key] ?? null)
  ));
}

export function sceneDiff(previousInput, currentInput) {
  const previous = sanitizeScene(previousInput);
  const current = sanitizeScene(currentInput);
  const previousById = new Map(previous.elements.map((element) => [element.id, element]));
  const currentById = new Map(current.elements.map((element) => [element.id, element]));
  const changes = [];
  const added = [];
  const removed = [];
  const modified = [];
  const textChanges = [];
  const freehandChanges = [];
  const connectionChanges = [];
  const groupChanges = [];

  for (const element of current.elements) {
    if (!previousById.has(element.id)) {
      const change = { kind: 'element_added', id: element.id, type: element.type };
      changes.push(change);
      added.push(change);
      if (element.type === 'text') textChanges.push(change);
      if (element.type === 'freedraw') freehandChanges.push(change);
      if (CONNECTION_TYPES.has(element.type)) connectionChanges.push(change);
    }
  }

  for (const element of previous.elements) {
    if (!currentById.has(element.id)) {
      const change = { kind: 'element_removed', id: element.id, type: element.type };
      changes.push(change);
      removed.push(change);
      if (element.type === 'text') textChanges.push(change);
      if (element.type === 'freedraw') freehandChanges.push(change);
      if (CONNECTION_TYPES.has(element.type)) connectionChanges.push(change);
    }
  }

  for (const element of current.elements) {
    const before = previousById.get(element.id);
    if (!before) continue;
    const fields = elementDiffFields(before, element);
    if (!fields.length) continue;
    const change = { kind: 'element_modified', id: element.id, type: element.type, fields };
    changes.push(change);
    modified.push(change);
    if (fields.includes('text') || fields.includes('containerId')) textChanges.push(change);
    if (element.type === 'freedraw') freehandChanges.push(change);
    if (CONNECTION_TYPES.has(element.type)) connectionChanges.push(change);
  }

  const previousGroups = new Set(previous.elements.flatMap((element) => element.groupIds || []));
  const currentGroups = new Set(current.elements.flatMap((element) => element.groupIds || []));
  for (const groupId of currentGroups) if (!previousGroups.has(groupId)) groupChanges.push({ kind: 'group_added', id: groupId });
  for (const groupId of previousGroups) if (!currentGroups.has(groupId)) groupChanges.push({ kind: 'group_removed', id: groupId });
  changes.push(...groupChanges);

  return {
    version: current.version,
    changes,
    counts: {
      added: added.length,
      removed: removed.length,
      modified: modified.length,
      text: textChanges.length,
      freehand: freehandChanges.length,
      connections: connectionChanges.length,
      groups: groupChanges.length,
    },
    added,
    removed,
    modified,
    text_changes: textChanges,
    freehand_changes: freehandChanges,
    connection_changes: connectionChanges,
    group_changes: groupChanges,
  };
}
