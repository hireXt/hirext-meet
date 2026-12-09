import React from 'react';
import { ClipboardCheck, MessageSquareQuote, Sparkles } from 'lucide-react';
import { latestEvaluation } from './jdFlowState';

function ScoreRow({ label, value }) {
  if (!value) return null;
  return (
    <div className="jd-score-row">
      <span>{label}</span>
      <strong>{String(value)}</strong>
    </div>
  );
}

export default function JdEvaluationPanel({ evaluations = [] }) {
  const latest = latestEvaluation(evaluations);
  const scores = latest?.scores || latest?.score || {};

  return (
    <section className="jd-panel jd-evaluation-panel" aria-label="Candidate evaluation">
      <header className="jd-panel-header">
        <div>
          <p className="jd-eyebrow"><ClipboardCheck size={13} /> Evaluation</p>
          <h2>{evaluations.length ? `Signal ${evaluations.length}` : 'Awaiting evidence'}</h2>
        </div>
        <Sparkles size={16} className="jd-muted-icon" />
      </header>

      {!latest ? (
        <div className="jd-empty-note">
          <MessageSquareQuote size={18} />
          <p>Evaluation appears after the candidate answers. The interviewer scores evidence, not keywords.</p>
        </div>
      ) : (
        <div className="jd-evaluation-body">
          <div className="jd-score-grid">
            {Object.entries(scores).map(([label, value]) => (
              <ScoreRow key={label} label={label.replaceAll('_', ' ')} value={value} />
            ))}
          </div>

          {latest.strengths?.length > 0 && (
            <div className="jd-eval-group is-positive">
              <strong>Strengths</strong>
              <ul>{latest.strengths.map((item) => <li key={item}>{item}</li>)}</ul>
            </div>
          )}

          {latest.gaps?.length > 0 && (
            <div className="jd-eval-group is-gap">
              <strong>Gaps</strong>
              <ul>{latest.gaps.map((item) => <li key={item}>{item}</li>)}</ul>
            </div>
          )}

          {latest.feedback_for_candidate && (
            <blockquote className="jd-feedback">
              {latest.feedback_for_candidate}
            </blockquote>
          )}

          {latest.recommendation && (
            <div className="jd-recommendation">
              Recommendation: <strong>{latest.recommendation}</strong>
            </div>
          )}
        </div>
      )}
    </section>
  );
}