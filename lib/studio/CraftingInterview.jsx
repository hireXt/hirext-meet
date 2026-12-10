'use client';

import * as React from 'react';
import { motion, AnimatePresence } from 'framer-motion';

/**
 * "Crafting the interview" state shown while the studio builds the session.
 * Rotating status lines (like an assistant narrating its work), animated with
 * framer-motion. These are status messages, not fake percentages.
 */
const STEPS = [
  'Reading the role brief',
  'Crafting the interview',
  'Writing the questions',
  'Calibrating the scenario',
  'Preparing the room',
];

export default function CraftingInterview() {
  const [index, setIndex] = React.useState(0);

  React.useEffect(() => {
    const id = setInterval(() => {
      setIndex((current) => (current + 1 < STEPS.length ? current + 1 : current));
    }, 2600);
    return () => clearInterval(id);
  }, []);

  return (
    <main className="crafting" role="status" aria-live="polite">
      <div className="crafting-glow" aria-hidden="true" />

      <motion.div
        className="crafting-card"
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
      >
        <motion.div
          className="crafting-orb"
          animate={{ scale: [1, 1.06, 1], opacity: [0.85, 1, 0.85] }}
          transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut' }}
        />

        <h1 className="crafting-title">Crafting your interview</h1>

        <ul className="crafting-steps">
          {STEPS.map((step, i) => {
            const done = i < index;
            const active = i === index;
            return (
              <motion.li
                key={step}
                className={`crafting-step ${done ? 'is-done' : ''} ${active ? 'is-active' : ''}`}
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: done || active ? 1 : 0.35, x: 0 }}
                transition={{ duration: 0.3, delay: i * 0.06 }}
              >
                <span className="crafting-mark" aria-hidden="true">
                  {done ? (
                    <motion.svg
                      viewBox="0 0 24 24"
                      width="14"
                      height="14"
                      initial={{ scale: 0.4, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      transition={{ type: 'spring', stiffness: 500, damping: 24 }}
                    >
                      <path
                        d="M4 12.5l5 5L20 6.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </motion.svg>
                  ) : active ? (
                    <span className="crafting-spinner" />
                  ) : (
                    <span className="crafting-dot" />
                  )}
                </span>
                <span className="crafting-label">{step}</span>
              </motion.li>
            );
          })}
        </ul>

        <div className="crafting-narration">
          <AnimatePresence mode="wait">
            <motion.span
              key={index}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.25 }}
            >
              {STEPS[index]}…
            </motion.span>
          </AnimatePresence>
        </div>
      </motion.div>
    </main>
  );
}
