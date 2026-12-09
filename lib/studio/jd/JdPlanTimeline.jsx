import React from 'react';
import { CheckCircle2, Circle, Clock3, Layers3, SkipForward } from 'lucide-react';
import { planProgress } from './jdFlowState';

function statusLabel(status) {
  if (status === 'completed') return 'Completed';
  if (status === 'active') return 'In progress';
  if (status === 'skipped') return 'Skipped';
  return 'Planned';
}

function StatusIcon({ status }) {
  if (status === 'completed') return <CheckCircle2 size={15} />;
  if (status === 'skipped') return <SkipForward size={15} />;
  if (status === 'active') return <span className="jd-status-pulse" />;
  return <Circle size={15} />;
}

export default function JdPlanTimeline({
  plan,
  currentRoundId,
  evaluations = [],
  jdPhase = 'intro',
  readinessConfirmed = false,
}) {
  const progress = planProgress(plan);
  const rounds = plan?.rounds || [];
  const technicalRoundsPending = !readinessConfirmed;

  return (
    <section className="jd-panel jd-plan-panel" aria-label="JD interview plan">
      <header className="jd-panel-header">
        <div>
          <p className="jd-eyebrow"><Layers3 size={13} /> Interview plan</p>
          <h2>{plan?.total_duration_minutes ? `${plan.total_duration_minutes} min` : 'LLM-designed'}</h2>
        </div>
        <span className="jd-progress-pill">
          {progress.completed}/{progress.total || rounds.length} rounds
        </span>
      </header>

      {technicalRoundsPending && (
        <p className="jd-plan-pending-note">
          Technical rounds unlock after Monica confirms readiness.
        </p>
      )}

      {!rounds.length ? (
        <div className="jd-empty-note">
          The interviewer is designing the assessment plan from the job description.
        </div>
      ) : (
        <ol className="jd-round-list">
          {rounds.map((round, index) => {
            const isCurrent = round.round_id === currentRoundId;
            const pending = technicalRoundsPending
              && round.status === 'planned'
              && (round.workspace_type || 'chat') !== 'chat';
            const roundEvaluations = evaluations.filter(
              (item) => (item.round_id || item.roundId) === round.round_id,
            );
            return (
              <li
                key={round.round_id}
                className={`jd-round-item is-${round.status || 'planned'} ${isCurrent ? 'is-current' : ''} ${pending ? 'is-pending' : ''}`}
                aria-current={isCurrent ? 'step' : undefined}
              >
                <div className="jd-round-marker">
                  <StatusIcon status={round.status} />
                </div>
                <div className="jd-round-body">
                  <div className="jd-round-topline">
                    <span className="jd-round-index">Round {index + 1}</span>
                    <span className={`jd-status-label is-${round.status || 'planned'}`}>
                      {pending ? 'Pending readiness' : statusLabel(round.status)}
                    </span>
                  </div>
                  <h3>{round.name || `Round ${index + 1}`}</h3>
                  <p>{round.objective}</p>
                  <div className="jd-round-meta">
                    <span><Clock3 size={12} /> {round.duration_minutes || 0} min</span>
                    <span>{round.planned_questions || 1} task{round.planned_questions === 1 ? '' : 's'}</span>
                    <span className="jd-workspace-tag">{round.workspace_type || 'chat'}</span>
                    {roundEvaluations.length > 0 && (
                      <span className="jd-eval-count">{roundEvaluations.length} evaluation{roundEvaluations.length === 1 ? '' : 's'}</span>
                    )}
                  </div>
                  {round.evaluation_criteria?.length > 0 && (
                    <details className="jd-round-details">
                      <summary>Assessment focus</summary>
                      <ul>
                        {round.evaluation_criteria.map((item) => <li key={item}>{item}</li>)}
                      </ul>
                    </details>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {plan?.completion_criteria?.length > 0 && (
        <div className="jd-completion-note">
          <strong>Completion criteria</strong>
          <ul>
            {plan.completion_criteria.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
      )}
    </section>
  );
}