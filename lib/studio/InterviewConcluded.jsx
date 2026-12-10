'use client';

import * as React from 'react';
import { motion } from 'framer-motion';

/**
 * "Interview Concluded" screen, matching the older meeXt design: a dark room
 * with a soft violet glow, the gradient headline on the left and a summary card
 * on the right. Animated with framer-motion.
 */
export default function InterviewConcluded({
  candidateName = '',
  title = '',
  durationLabel = '',
  statusLabel = 'Submitted',
  countdown = 0,
  onViewReport,
  onLeave,
}) {
  const name = String(candidateName || '').trim();

  return (
    <div className="concluded">
      <div className="concluded-glow" aria-hidden="true" />

      <motion.div
        className="concluded-left"
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
      >
        <div className="concluded-brand">
          <span className="concluded-mark" aria-hidden="true">hireXt</span>
          <span className="concluded-by">meeXt by HireXt</span>
        </div>

        <motion.h1
          className="concluded-title"
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.12, duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
        >
          Interview Concluded
        </motion.h1>

        <motion.p
          className="concluded-sub"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.35, duration: 0.5 }}
        >
          Thank you{name ? <>, <strong>{name}</strong></> : null}. Your interview
          responses have been submitted.
        </motion.p>
      </motion.div>

      <motion.aside
        className="concluded-card"
        initial={{ opacity: 0, x: 24 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ delay: 0.2, duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
      >
        <div className="concluded-card-top" aria-hidden="true" />
        <dl className="concluded-rows">
          <div>
            <dt>Session</dt>
            <dd>{title || 'Interview assessment'}</dd>
          </div>
          <div>
            <dt>Candidate</dt>
            <dd>{name || 'Candidate'}</dd>
          </div>
          <div>
            <dt>Total Duration</dt>
            <dd className="concluded-duration">{durationLabel || '—'}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd className="concluded-status">{statusLabel}</dd>
          </div>
        </dl>
        <div className="concluded-actions">
          <button type="button" className="concluded-primary" onClick={onViewReport}>
            {countdown > 0 ? `View Report (${countdown})` : 'View Report'}
          </button>
          <button type="button" className="concluded-secondary" onClick={onLeave}>
            Leave
          </button>
        </div>
      </motion.aside>
    </div>
  );
}
