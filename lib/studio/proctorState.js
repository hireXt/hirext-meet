export const PRIMARY_WARNING_COOLDOWN_MS = 30000;
export const CAUTION_TTL_MS = 8000;

const asArray = (value) => (Array.isArray(value) ? value : []);

const text = (value) => String(value ?? '').trim();

// Candidate-facing cautions: display only, never spoken. Guard the frontend
// too so a stale/misbehaving backend can never route these into TTS.
const NON_PRIMARY_TERMS = ['lighting', 'eye closure', 'eyes closed', 'no blink', 'brightness'];

const isNonPrimarySignal = (item) => {
  const haystack = `${text(item?.label)} ${text(item?.type)} ${text(item?.detail)}`.toLowerCase();
  return NON_PRIMARY_TERMS.some((term) => haystack.includes(term));
};

const warningKey = (item) => text(item?.key) || `primary:${text(item?.label) || text(item?.type) || 'integrity'}`;

const cautionKey = (item) => text(item?.key) || `caution:${text(item?.label) || text(item?.type) || 'integrity'}`;

const cautionExpiry = (item, now) => {
  const explicit = Number(item?.expiresAt ?? item?.expires_at ?? 0);
  if (!Number.isFinite(explicit) || explicit <= 0) return now + CAUTION_TTL_MS;
  // Backend timestamps are epoch seconds; the frontend works in milliseconds.
  return explicit < 1e12 ? explicit * 1000 : explicit;
};

export function normalizeProctorPayload(payload, now = Date.now()) {
  const detections = asArray(payload?.detections);
  // Trust the backend split whenever it is present (even when empty) so its
  // one-at-a-time cooldown is not bypassed by re-deriving from raw detections.
  const hasWarnings = Array.isArray(payload?.primaryWarnings);
  const hasCautions = Array.isArray(payload?.cautions);
  const rawWarnings = hasWarnings ? payload.primaryWarnings : detections.filter((entry) => entry?.primary);
  const rawCautions = hasCautions ? payload.cautions : detections.filter((entry) => !entry?.primary);
  const warnings = [];
  const cautions = [];
  const seenWarnings = new Set();
  const seenCautions = new Set();
  const speakableWarnings = rawWarnings.filter((item) => !isNonPrimarySignal(item));
  const cautionSignals = [...rawCautions, ...rawWarnings.filter(isNonPrimarySignal)];

  for (const item of speakableWarnings) {
    const key = warningKey(item);
    if (!key || seenWarnings.has(key)) continue;
    seenWarnings.add(key);
    warnings.push({
      key,
      type: text(item?.type),
      label: text(item?.label) || text(item?.type) || 'Integrity notice',
      detail: text(item?.detail),
      message: text(item?.message),
      severity: text(item?.severity) || 'high',
      category: 'primary',
      at: text(item?.at),
    });
  }

  for (const item of cautionSignals) {
    const key = cautionKey(item);
    if (!key || seenCautions.has(key)) continue;
    const expiresAt = cautionExpiry(item, now);
    if (expiresAt <= now) continue;
    seenCautions.add(key);
    cautions.push({
      key,
      type: text(item?.type),
      label: text(item?.label) || text(item?.type) || 'Integrity notice',
      detail: text(item?.detail),
      severity: text(item?.severity) || 'info',
      category: 'caution',
      at: text(item?.at),
      expiresAt,
    });
  }

  cautions.sort((left, right) => right.expiresAt - left.expiresAt);
  return { warnings: warnings.slice(0, 8), cautions: cautions.slice(0, 4) };
}

export function shouldSpeakPrimaryWarning(state, warning, now = Date.now(), cooldownMs = PRIMARY_WARNING_COOLDOWN_MS) {
  const key = warningKey(warning);
  if (!key || !text(warning?.message)) return false;
  const lastSpoken = Number(state?.lastSpoken?.[key] || 0);
  return now - lastSpoken >= cooldownMs;
}

export function rememberPrimaryWarning(state, warning, now = Date.now()) {
  const key = warningKey(warning);
  if (!key) return state;
  return {
    ...state,
    lastSpoken: {
      ...(state?.lastSpoken || {}),
      [key]: now,
    },
  };
}

export function resetProctorWarningState() {
  return { lastSpoken: {} };
}