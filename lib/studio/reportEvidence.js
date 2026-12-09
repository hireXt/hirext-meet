export const MAX_EVIDENCE_ITEMS = 12;

export function evidenceUrl(baseUrl, snapshot) {
  const raw = String(snapshot || '').trim();
  if (!raw) return '';
  if (/^(?:https?:|data:|blob:)/i.test(raw)) return raw;
  const base = String(baseUrl || '').replace(/\/$/, '');
  const path = raw
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/');
  if (!path) return '';
  return `${base}/api/proctor/evidence/${path}`;
}

export function reportEvidenceDetections(card, limit = MAX_EVIDENCE_ITEMS) {
  const detections = Array.isArray(card?.proctor_detections)
    ? card.proctor_detections
    : [];
  const max = Number.isFinite(limit) && limit > 0
    ? Math.floor(limit)
    : MAX_EVIDENCE_ITEMS;
  const hasSnapshot = (item) => Boolean(
    String(item?.snapshot || '').trim()
    || String(item?.proctor_snapshot || '').trim()
  );
  const withSnapshots = detections.filter(hasSnapshot);
  if (withSnapshots.length >= max) return withSnapshots.slice(-max);
  const selected = new Set(withSnapshots);
  const remaining = max - selected.size;
  detections
    .filter((item) => !hasSnapshot(item))
    .slice(-remaining)
    .forEach((item) => selected.add(item));
  return detections.filter((item) => selected.has(item));
}

export function reportEvidenceItems(card, baseUrl = '', limit = MAX_EVIDENCE_ITEMS) {
  const items = [];
  for (const detection of reportEvidenceDetections(card, limit)) {
    const screen = String(detection?.snapshot || '').trim();
    const proctor = String(detection?.proctor_snapshot || '').trim();
    const screenUrl = evidenceUrl(baseUrl, screen);
    const proctorUrl = evidenceUrl(baseUrl, proctor);
    if (screenUrl) {
      items.push({
        detection,
        kind: 'screen',
        label: 'Screen Capture',
        snapshot: screen,
        url: screenUrl,
        at: detection?.at,
      });
    }
    if (proctorUrl) {
      items.push({
        detection,
        kind: 'proctor',
        label: 'Proctoring Camera Capture',
        snapshot: proctor,
        url: proctorUrl,
        at: detection?.proctor_snapshot_at || detection?.at,
      });
    }
  }
  return items;
}

export function formatEvidenceTime(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) {
    const millis = numeric < 1e12 ? numeric * 1000 : numeric;
    const date = new Date(millis);
    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
    }
  }
  return raw;
}

function formatDateTime(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString();
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

function listItems(items, emptyText) {
  const values = Array.isArray(items)
    ? items.map((item) => String(item || '').trim()).filter(Boolean)
    : [];
  if (!values.length) return `<p class="muted">${escapeHtml(emptyText)}</p>`;
  return `<ul>${values.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
}

function evidenceRows(card, evidence, evidenceBaseUrl) {
  const detections = reportEvidenceDetections(card);
  if (!detections.length) {
    return '<p class="muted">No integrity observations recorded.</p>';
  }
  return detections.map((detection) => {
    const type = detection?.type || detection?.source || 'Detection';
    const detail = detection?.detail || '';
    const at = formatEvidenceTime(detection?.at);
    const snapshots = [
      {
        label: 'Screen Capture',
        value: String(detection?.snapshot || '').trim(),
      },
      {
        label: 'Proctoring Camera Capture',
        value: String(detection?.proctor_snapshot || '').trim(),
      },
    ];
    const images = snapshots.map(({ label, value }) => {
      const source = evidence[value] || evidenceUrl(evidenceBaseUrl, value);
      const image = source
        ? `<img class="evidence" src="${escapeHtml(source)}" alt="${escapeHtml(label)} for ${escapeHtml(type)}" />`
        : `<span class="evidence is-empty">${escapeHtml(label)} unavailable</span>`;
      return `<div class="evidence-pair"><span class="evidence-label">${escapeHtml(label)}</span>${image}</div>`;
    }).join('');
    return `
      <li class="detection">
        <div class="detection-copy">
          <div class="detection-head">
            <span class="severity">${escapeHtml(detection?.severity || 'info')}</span>
            <strong>${escapeHtml(type)}</strong>
            ${at ? `<time>${escapeHtml(at)}</time>` : ''}
          </div>
          ${detail ? `<p>${escapeHtml(detail)}</p>` : ''}
        </div>
        <div class="detection-evidence">${images}</div>
      </li>
    `;
  }).join('');
}

export function buildReportDownloadHtml(card, evidence = {}, evidenceBaseUrl = '') {
  const value = card || {};
  const score = typeof value.score === 'number' ? `Score ${value.score}` : '';
  const recommendation = String(value.recommendation || '').trim();
  const generatedBy = String(value.generated_by || 'deterministic').trim();
  const generatedAt = formatDateTime(value.generated_at);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Final report card</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px; background: #f6f7f4; color: #1f2a24; font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  main { max-width: 860px; margin: 0 auto; padding: 28px; border: 1px solid #dfe5dd; border-radius: 16px; background: #fff; }
  h1 { margin: 0; font-size: 24px; }
  h2 { margin: 24px 0 8px; font-size: 16px; }
  .eyebrow { margin: 0 0 6px; color: #1f8b5b; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
  .meta { margin: 6px 0 0; color: #66736c; font-size: 12px; }
  .badges { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
  .badge { padding: 5px 10px; border-radius: 999px; background: #eef3ee; font-size: 12px; font-weight: 700; }
  .badge.recommendation { background: #1f8b5b; color: #fff; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .panel { padding: 14px; border-radius: 10px; background: #f6f8f5; }
  .panel strong { display: block; margin-bottom: 6px; }
  ul { margin: 0; padding-left: 18px; }
  .muted { color: #66736c; }
  .detections { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
  .detection { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 10px; border-radius: 10px; background: #f6f8f5; }
  .detection-copy { min-width: 0; }
  .detection-head { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
  .detection-head time { color: #66736c; font-size: 11px; }
  .detection-copy p { margin: 4px 0 0; color: #66736c; font-size: 12px; }
  .severity { padding: 2px 7px; border-radius: 999px; background: #eef2f6; color: #475467; font-size: 10px; font-weight: 700; text-transform: uppercase; }
  .evidence { flex: 0 0 72px; width: 72px; height: 72px; object-fit: cover; border: 1px solid #dfe5dd; border-radius: 8px; background: #eef3ee; }
  .evidence.is-empty { display: grid; place-items: center; color: #66736c; font-size: 10px; text-align: center; }
  .detection-evidence { display: flex; gap: 8px; flex: 0 0 auto; }
  .evidence-pair { display: grid; justify-items: center; gap: 3px; }
  .evidence-label { color: #66736c; font-size: 9px; line-height: 1.1; text-align: center; }
  footer { margin-top: 22px; color: #66736c; font-size: 11px; }
  @media (max-width: 640px) {
    body { padding: 12px; }
    main { padding: 18px; }
    .grid { grid-template-columns: 1fr; }
    .evidence { flex-basis: 56px; width: 56px; height: 56px; }
  }
</style>
</head>
<body>
<main>
  <p class="eyebrow">Interview complete</p>
  <h1>Final report card</h1>
  <p class="meta">${escapeHtml(value.candidate_name || 'Candidate')}${value.candidate_id ? ` · ${escapeHtml(value.candidate_id)}` : ''}</p>
  <p class="meta">${escapeHtml(value.status || '')}${value.started_at ? ` · Started ${escapeHtml(formatDateTime(value.started_at))}` : ''}${value.ended_at ? ` · Ended ${escapeHtml(formatDateTime(value.ended_at))}` : ''}</p>
  ${(score || recommendation) ? `<div class="badges">${score ? `<span class="badge">${escapeHtml(score)}</span>` : ''}${recommendation ? `<span class="badge recommendation">${escapeHtml(recommendation)}</span>` : ''}</div>` : ''}
  ${value.overall_summary ? `<p>${escapeHtml(value.overall_summary)}</p>` : ''}
  <div class="grid">
    <section class="panel"><strong>Strengths</strong>${listItems(value.strengths, 'No strengths recorded.')}</section>
    <section class="panel"><strong>Areas to improve</strong>${listItems(value.areas_to_improve, 'No improvement areas recorded.')}</section>
  </div>
  ${(value.interview_quality || value.candidate_feedback) ? `<h2>Feedback</h2>${value.interview_quality ? `<p><strong>Interview quality:</strong> ${escapeHtml(value.interview_quality)}</p>` : ''}${value.candidate_feedback ? `<p><strong>Feedback:</strong> ${escapeHtml(value.candidate_feedback)}</p>` : ''}` : ''}
  <h2>Integrity observations</h2>
  <p class="muted">${escapeHtml(value.integrity_summary || 'No integrity observations recorded.')}</p>
  <ul class="detections">${evidenceRows(value, evidence, evidenceBaseUrl)}</ul>
  <footer>Generated ${escapeHtml(generatedBy)}${generatedAt ? ` · ${escapeHtml(generatedAt)}` : ''}</footer>
</main>
</body>
</html>`;
}
