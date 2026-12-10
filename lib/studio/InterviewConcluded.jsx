'use client';

import * as React from 'react';
import { motion } from 'framer-motion';

/**
 * "Interview Concluded" — animated finish screen.
 * Word-by-word gradient headline, spring card entrance, staggered summary rows
 * and tactile buttons.
 */
const EASE = [0.16, 1, 0.3, 1];

const container = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06, delayChildren: 0.1 } },
};

const rowIn = {
  hidden: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0, transition: { duration: 0.4, ease: EASE } },
};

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
  const words = 'Interview Concluded'.split(' ');

  return (
    <div className="concluded">
      <motion.div
        className="concluded-glow"
        animate={{ opacity: [0.7, 1, 0.7], scale: [1, 1.06, 1] }}
        transition={{ duration: 9, repeat: Infinity, ease: 'easeInOut' }}
        aria-hidden="true"
      />

      <motion.div
        className="concluded-left"
        variants={container}
        initial="hidden"
        animate="show"
      >
        <motion.div className="concluded-brand" variants={rowIn}>
          <motion.span
            className="concluded-mark"
            initial={{ scale: 0.8, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 380, damping: 24 }}
            aria-hidden="true"
          >
            hireXt
          </motion.span>
          <span className="concluded-by">meeXt by HireXt</span>
        </motion.div>

        <h1 className="concluded-title">
          {words.map((word, i) => (
            <motion.span
              key={word}
              className="concluded-word"
              initial={{ opacity: 0, y: 26, rotateX: -35 }}
              animate={{ opacity: 1, y: 0, rotateX: 0 }}
              transition={{ delay: 0.15 + i * 0.12, duration: 0.6, ease: EASE }}
            >
              {word}
              {i < words.length - 1 ? '\u00A0' : ''}
            </motion.span>
          ))}
        </h1>

        <motion.p
          className="concluded-sub"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.55, duration: 0.5, ease: EASE }}
        >
          Thank you{name ? <>, <strong>{name}</strong></> : null}. Your interview
          responses have been submitted.
        </motion.p>
      </motion.div>

      <motion.aside
        className="concluded-card"
        initial={{ opacity: 0, x: 36, rotate: 1.5 }}
        animate={{ opacity: 1, x: 0, rotate: 0 }}
        transition={{ delay: 0.25, duration: 0.65, ease: EASE }}
      >
        <motion.div
          className="concluded-card-top"
          initial={{ scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ delay: 0.5, duration: 0.7, ease: EASE }}
          aria-hidden="true"
        />
        <motion.dl
          className="concluded-rows"
          variants={container}
          initial="hidden"
          animate="show"
        >
          <motion.div variants={rowIn}>
            <dt>Session</dt>
            <dd>{title || 'Interview assessment'}</dd>
          </motion.div>
          <motion.div variants={rowIn}>
            <dt>Candidate</dt>
            <dd>{name || 'Candidate'}</dd>
          </motion.div>
          <motion.div variants={rowIn}>
            <dt>Total Duration</dt>
            <dd className="concluded-duration">{durationLabel || '—'}</dd>
          </motion.div>
          <motion.div variants={rowIn}>
            <dt>Status</dt>
            <dd className="concluded-status">{statusLabel}</dd>
          </motion.div>
        </motion.dl>

        <motion.div
          className="concluded-actions"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.75, duration: 0.45, ease: EASE }}
        >
          <motion.button
            type="button"
            className="concluded-primary"
            onClick={onViewReport}
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.97 }}
          >
            {countdown > 0 ? `View Report (${countdown})` : 'View Report'}
          </motion.button>
          <motion.button
            type="button"
            className="concluded-secondary"
            onClick={onLeave}
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.97 }}
          >
            Leave
          </motion.button>
        </motion.div>
      </motion.aside>
    </div>
  );
}
