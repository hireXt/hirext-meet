import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CameraOff,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Download,
  Loader2,
  Maximize2,
  MessageSquareText,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  buildReportDownloadHtml,
  evidenceUrl,
  formatEvidenceTime,
  reportEvidenceDetections,
  reportEvidenceItems,
} from './reportEvidence';

function Section({ title, items, tone }) {
  if (!items || items.length === 0) return null;
  return (
    <div className={`final-report-group ${tone || ''}`}>
      <strong>{title}</strong>
      <ul>
        {items.map((item, index) => (
          <li key={`${title}-${index}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function EvidenceThumb({ detection, kind, label, baseUrl, onOpen }) {
  const snapshot = kind === 'proctor'
    ? detection?.proctor_snapshot
    : detection?.snapshot;
  const url = evidenceUrl(baseUrl, snapshot);
  const detectionLabel = detection?.type || detection?.source || 'detection';
  const item = {
    detection,
    kind,
    label,
    snapshot: String(snapshot || '').trim(),
    url,
    at: kind === 'proctor'
      ? detection?.proctor_snapshot_at || detection?.at
      : detection?.at,
  };
  if (!url) {
    return (
      <span className="final-report-evidence is-empty" title={`${label} unavailable`} aria-hidden="true">
        <CameraOff size={16} />
      </span>
    );
  }
  return (
    <button
      type="button"
      className="final-report-evidence"
      onClick={() => onOpen(item)}
      aria-label={`Open ${label.toLowerCase()} for ${detectionLabel}`}
      title={label}
    >
      <img
        src={url}
        alt={`${label} for ${detectionLabel}`}
        loading="lazy"
        decoding="async"
      />
      <span className="final-report-evidence-zoom" aria-hidden="true">
        <Maximize2 size={12} />
      </span>
    </button>
  );
}

function TranscriptView({ transcript }) {
  const messages = (Array.isArray(transcript) ? transcript : [])
    .filter((message) => message && ['user', 'assistant'].includes(message.role))
    .map((message) => ({
      role: message.role,
      content: String(message.content ?? '').trim(),
    }))
    .filter((message) => message.content);

  return (
    <div className="final-report-transcript">
      <div className="final-report-transcript-head">
        <div>
          <strong>Candidate transcript</strong>
          <p>Conversation between Monica and the candidate.</p>
        </div>
        <span>{messages.length} message{messages.length === 1 ? '' : 's'}</span>
      </div>
      {messages.length === 0 ? (
        <p className="final-report-transcript-empty">No transcript is available for this interview.</p>
      ) : (
        <ol className="final-report-transcript-list">
          {messages.map((message, index) => (
            <li
              key={`${message.role}-${index}`}
              className={`final-report-transcript-message is-${message.role}`}
            >
              <span className="final-report-transcript-role">
                {message.role === 'user' ? 'Candidate' : 'Monica'}
              </span>
              <p className="final-report-transcript-text">{message.content}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export default function FinalReportCard({
  card,
  loading,
  error,
  loadingMessage,
  evidenceBaseUrl = '',
  transcript = [],
}) {
  const [activeTab, setActiveTab] = useState('report');
  const [lightboxIndex, setLightboxIndex] = useState(-1);
  const [downloading, setDownloading] = useState(false);
  const closeButtonRef = useRef(null);
  const restoreFocusRef = useRef(null);
  const visibleDetections = useMemo(
    () => reportEvidenceDetections(card),
    [card],
  );
  const evidenceItems = useMemo(
    () => reportEvidenceItems(card, evidenceBaseUrl),
    [card, evidenceBaseUrl],
  );
  const activeEvidence = lightboxIndex >= 0 ? evidenceItems[lightboxIndex] : null;

  useEffect(() => {
    setActiveTab('report');
  }, [card?.session_id]);

  useEffect(() => {
    if (!activeEvidence || !evidenceItems.length) return undefined;
    restoreFocusRef.current = document.activeElement;
    closeButtonRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        setLightboxIndex(-1);
        return;
      }
      if (event.key === 'ArrowLeft') {
        setLightboxIndex((current) => (
          current - 1 + evidenceItems.length
        ) % evidenceItems.length);
      }
      if (event.key === 'ArrowRight') {
        setLightboxIndex((current) => (current + 1) % evidenceItems.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      if (restoreFocusRef.current instanceof HTMLElement) {
        restoreFocusRef.current.focus();
      }
    };
  }, [activeEvidence, evidenceItems.length]);

  if (loading && !card) {
    return (
      <section className="final-report-card is-loading" aria-label="Final report card" role="status">
        <span className="report-spinner" aria-hidden="true" />
        <ClipboardCheck size={18} />
        <span>{loadingMessage || 'Preparing the final report card…'}</span>
      </section>
    );
  }

  if (error && !card) {
    return (
      <section className="final-report-card has-error" role="alert">
        <AlertCircle size={18} />
        <span>Report card unavailable: {error}</span>
      </section>
    );
  }

  if (!card) return null;

  const openEvidence = (item) => {
    const index = evidenceItems.findIndex(
      (candidate) => candidate.kind === item.kind && candidate.snapshot === item.snapshot,
    );
    if (index >= 0) setLightboxIndex(index);
  };

  const stepEvidence = (delta) => {
    if (!evidenceItems.length) return;
    setLightboxIndex((current) => (
      current + delta + evidenceItems.length
    ) % evidenceItems.length);
  };

  const downloadReport = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const evidence = {};
      await Promise.all(evidenceItems.map(async (item) => {
        try {
          const response = await fetch(item.url);
          if (!response.ok) return;
          const blob = await response.blob();
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          });
          if (dataUrl) evidence[item.snapshot] = dataUrl;
        } catch {
          // The download keeps the remote URL as a fallback.
        }
      }));
      const html = buildReportDownloadHtml(card, evidence, evidenceBaseUrl);
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `interview-report-${card.session_id || 'candidate'}.html`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <section className="final-report-card" aria-label="Final report card">
        <header className="final-report-header">
          <div>
            <p className="final-report-eyebrow"><ClipboardCheck size={13} /> Interview complete</p>
            <h2>Final report card</h2>
          </div>
          <div className="final-report-badges">
            {typeof card.score === 'number' && (
              <span className="final-report-score">Score {card.score}</span>
            )}
            {card.recommendation && (
              <span className="final-report-recommendation">{card.recommendation}</span>
            )}
            <button
              type="button"
              className="final-report-download"
              onClick={downloadReport}
              disabled={downloading}
            >
              {downloading
                ? <Loader2 size={14} className="report-spin-icon" />
                : <Download size={14} />}
              <span>{downloading ? 'Preparing…' : 'Download report'}</span>
            </button>
          </div>
        </header>

        <div className="final-report-tabs" role="tablist" aria-label="Final report sections">
          <button
            type="button"
            role="tab"
            id="final-report-tab-report"
            aria-selected={activeTab === 'report'}
            aria-controls="final-report-panel-report"
            className={`final-report-tab${activeTab === 'report' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('report')}
          >
            <ClipboardCheck size={14} />
            Report
          </button>
          <button
            type="button"
            role="tab"
            id="final-report-tab-transcript"
            aria-selected={activeTab === 'transcript'}
            aria-controls="final-report-panel-transcript"
            className={`final-report-tab${activeTab === 'transcript' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('transcript')}
          >
            <MessageSquareText size={14} />
            Candidate Transcript
          </button>
        </div>

        {activeTab === 'report' ? (
          <div
            className="final-report-tab-panel"
            role="tabpanel"
            id="final-report-panel-report"
            aria-labelledby="final-report-tab-report"
          >
            {card.overall_summary && (
              <p className="final-report-summary">{card.overall_summary}</p>
            )}

        <div className="final-report-grid">
          <Section title="Strengths" items={card.strengths} tone="is-positive" />
          <Section title="Areas to improve" items={card.areas_to_improve} tone="is-gap" />
        </div>

        {(card.interview_quality || card.candidate_feedback) && (
          <div className="final-report-feedback">
            {card.interview_quality && (
              <p><strong>Interview quality:</strong> {card.interview_quality}</p>
            )}
            {card.candidate_feedback && (
              <p><strong>Feedback:</strong> {card.candidate_feedback}</p>
            )}
          </div>
        )}

        <div className="final-report-integrity">
          <p className="final-report-integrity-title">
            <ShieldCheck size={14} /> Integrity observations
          </p>
          <p>{card.integrity_summary || 'No integrity observations recorded.'}</p>
          {visibleDetections.length > 0 && (
            <ul>
              {visibleDetections.map((detection, index) => (
                <li
                  key={`${detection.type}-${detection.at || index}`}
                  className="final-report-detection"
                >
                  <div className="final-report-detection-main">
                    <div className="final-report-detection-head">
                      <span className={`final-report-severity is-${detection.severity || 'info'}`}>
                        {detection.severity || 'info'}
                      </span>
                      <strong>{detection.type || detection.source || 'Detection'}</strong>
                      {detection.at && (
                        <span className="final-report-detection-time">
                          {formatEvidenceTime(detection.at)}
                        </span>
                      )}
                    </div>
                    {detection.detail && (
                      <p className="final-report-detection-detail">{detection.detail}</p>
                    )}
                  </div>
                  <div className="final-report-evidence-pair">
                    <div className="final-report-evidence-cell">
                      <span className="final-report-evidence-label">Screen Capture</span>
                      <EvidenceThumb
                        detection={detection}
                        kind="screen"
                        label="Screen Capture"
                        baseUrl={evidenceBaseUrl}
                        onOpen={openEvidence}
                      />
                    </div>
                    <div className="final-report-evidence-cell">
                      <span className="final-report-evidence-label">Proctoring Camera</span>
                      <EvidenceThumb
                        detection={detection}
                        kind="proctor"
                        label="Proctoring Camera Capture"
                        baseUrl={evidenceBaseUrl}
                        onOpen={openEvidence}
                      />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          </div>
          </div>
        ) : (
          <div
            className="final-report-tab-panel"
            role="tabpanel"
            id="final-report-panel-transcript"
            aria-labelledby="final-report-tab-transcript"
          >
            <TranscriptView transcript={transcript} />
          </div>
        )}

        <footer className="final-report-footer">
          <Sparkles size={12} />
          <span>Generated {card.generated_by || 'deterministic'}</span>
        </footer>
      </section>

      {activeEvidence && (
        <div
          className="final-report-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Evidence snapshot"
          onClick={() => setLightboxIndex(-1)}
        >
          <button
            ref={closeButtonRef}
            type="button"
            className="final-report-lightbox-close"
            onClick={() => setLightboxIndex(-1)}
            aria-label="Close evidence snapshot"
          >
            <X size={18} />
          </button>
          {evidenceItems.length > 1 && (
            <button
              type="button"
              className="final-report-lightbox-nav is-prev"
              onClick={(event) => {
                event.stopPropagation();
                stepEvidence(-1);
              }}
              aria-label="Previous evidence snapshot"
            >
              <ChevronLeft size={22} />
            </button>
          )}
          <figure
            className="final-report-lightbox-figure"
            onClick={(event) => event.stopPropagation()}
          >
            <img
              src={activeEvidence.url}
              alt={`${activeEvidence.label} for ${activeEvidence.detection?.type || activeEvidence.detection?.source || 'detection'}`}
            />
            <figcaption>
              <strong>{activeEvidence.label}</strong>
              <span>{activeEvidence.detection?.type || activeEvidence.detection?.source || 'Detection'}</span>
              {activeEvidence.detection?.detail && <span>{activeEvidence.detection.detail}</span>}
              {activeEvidence.at && <time>{formatEvidenceTime(activeEvidence.at)}</time>}
            </figcaption>
          </figure>
          {evidenceItems.length > 1 && (
            <button
              type="button"
              className="final-report-lightbox-nav is-next"
              onClick={(event) => {
                event.stopPropagation();
                stepEvidence(1);
              }}
              aria-label="Next evidence snapshot"
            >
              <ChevronRight size={22} />
            </button>
          )}
        </div>
      )}
    </>
  );
}
