import React, { useState } from 'react';
import { ArrowRight, Bug, Globe, Network, RefreshCw } from 'lucide-react';
import { INTERVIEW_MODES } from './interviewModes';

const MODE_ICONS = {
  WEB_DEVELOPER: Globe,
  SYSTEM_DESIGN: Network,
  CODE_DEBUGGING: Bug,
};

export default function ModeSelector({ onStart, starting = false }) {
  const [selectedId, setSelectedId] = useState(null);
  const [error, setError] = useState(null);

  const begin = async () => {
    if (!selectedId || starting) return;
    setError(null);
    const result = await onStart(selectedId);
    if (result && !result.ok) {
      setError(result.error || 'Unable to start the interview.');
    }
  };

  return (
    <section className="mode-selector" aria-label="Choose your interview mode">
      <header className="mode-selector-header">
        <p className="eyebrow">Interview studio</p>
        <h1>Choose your interview mode</h1>
        <p className="mode-selector-copy">
          Pick the assessment you want to practice. The selected mode defines the
          interviewer behavior, the question flow, and the workspace used during
          the session.
        </p>
      </header>

      <div className="mode-card-grid" role="radiogroup" aria-label="Interview modes">
        {INTERVIEW_MODES.map((mode) => {
          const Icon = MODE_ICONS[mode.id] || Globe;
          const isSelected = selectedId === mode.id;
          return (
            <button
              key={mode.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              className={`mode-card ${isSelected ? 'is-selected' : ''}`}
              onClick={() => {
                setSelectedId(mode.id);
                setError(null);
              }}
              disabled={starting}
            >
              <span className="mode-card-icon" aria-hidden="true">
                <Icon size={22} />
              </span>
              <span className="mode-card-body">
                <strong>{mode.name}</strong>
                <p>{mode.description}</p>
                <span className="mode-card-workspace">{mode.workspaceLabel}</span>
              </span>
              <span className="mode-card-check" aria-hidden="true">
                {isSelected ? <ArrowRight size={16} /> : null}
              </span>
            </button>
          );
        })}
      </div>

      {error && (
        <p className="mode-selector-error" role="alert">{error}</p>
      )}

      <div className="mode-selector-actions">
        <button
          type="button"
          className="mode-start-button"
          onClick={begin}
          disabled={!selectedId || starting}
        >
          {starting ? <RefreshCw size={15} className="spin" /> : <ArrowRight size={15} />}
          <span>{starting ? 'Preparing interview…' : 'Start interview'}</span>
        </button>
      </div>
    </section>
  );
}
