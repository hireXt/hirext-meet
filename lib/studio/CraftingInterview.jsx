'use client';

import * as React from 'react';
import { motion, AnimatePresence } from 'framer-motion';

/**
 * "Crafting the interview" — animated status screen.
 * Gradient shimmering headline, a rotating gradient orb, staggered step
 * reveals with spring checkmarks, and a typing narration line.
 */
const STEPS = [
  'Reading the role brief',
  'Crafting the interview',
  'Writing the questions',
  'Calibrating the scenario',
  'Preparing the room',
];

const EASE = [0.16, 1, 0.3, 1];

function TypedLine({ text }) {
  const chars = Array.from(text);
  return (
    <span className="crafting-typed" aria-label={text}>
      {chars.map((ch, i) => (
        <motion.span
          key={`${text}-${i}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: i * 0.018, duration: 0.12 }}
        >
          {ch}
        </motion.span>
      ))}
      <motion.span
        className="crafting-caret"
        animate={{ opacity: [1, 0.15, 1] }}
        transition={{ duration: 1, repeat: Infinity, ease: 'easeInOut' }}
      />
    </span>
  );
}

export default function CraftingInterview() {
  const [index, setIndex] = React.useState(0);

  React.useEffect(() => {
    const id = setInterval(() => {
      setIndex((current) => (current + 1 < STEPS.length ? current + 1 : current));
    }, 2400);
    return () => clearInterval(id);
  }, []);

  return (
    <main className="crafting" role="status" aria-live="polite">
      <motion.div
        className="crafting-blob crafting-blob-a"
        animate={{ x: [0, 50, 0], y: [0, -34, 0], scale: [1, 1.14, 1] }}
        transition={{ duration: 15, repeat: Infinity, ease: 'easeInOut' }}
      />
      <motion.div
        className="crafting-blob crafting-blob-b"
        animate={{ x: [0, -44, 0], y: [0, 28, 0], scale: [1, 1.1, 1] }}
        transition={{ duration: 18, repeat: Infinity, ease: 'easeInOut' }}
      />

      <motion.div
        className="crafting-card"
        initial={{ opacity: 0, y: 22, filter: 'blur(8px)' }}
        animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
        transition={{ duration: 0.6, ease: EASE }}
      >
        {/* Rotating gradient ring around a soft core. */}
        <div className="crafting-orb">
          <motion.span
            className="crafting-orb-ring"
            animate={{ rotate: 360 }}
            transition={{ duration: 6, repeat: Infinity, ease: 'linear' }}
          />
          <motion.span
            className="crafting-orb-core"
            animate={{ scale: [0.92, 1.05, 0.92], opacity: [0.75, 1, 0.75] }}
            transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut' }}
          />
        </div>

        <motion.h1
          className="crafting-title"
          animate={{ backgroundPositionX: ['0%', '200%'] }}
          transition={{ duration: 6, repeat: Infinity, ease: 'linear' }}
        >
          Crafting your interview
        </motion.h1>

        <ul className="crafting-steps">
          {STEPS.map((step, i) => {
            const done = i < index;
            const active = i === index;
            return (
              <motion.li
                key={step}
                className={`crafting-step ${done ? 'is-done' : ''} ${active ? 'is-active' : ''}`}
                initial={{ opacity: 0, x: -16 }}
                animate={{
                  opacity: done ? 0.62 : active ? 1 : 0.28,
                  x: 0,
                }}
                transition={{ delay: i * 0.07, duration: 0.45, ease: EASE }}
              >
                <span className="crafting-mark" aria-hidden="true">
                  {done ? (
                    <svg viewBox="0 0 24 24" width="14" height="14">
                      <motion.path
                        d="M4 12.5l5 5L20 6.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        initial={{ pathLength: 0 }}
                        animate={{ pathLength: 1 }}
                        transition={{ duration: 0.35, ease: 'easeOut' }}
                      />
                    </svg>
                  ) : active ? (
                    <motion.span
                      className="crafting-spinner"
                      animate={{ rotate: 360 }}
                      transition={{ duration: 0.9, repeat: Infinity, ease: 'linear' }}
                    />
                  ) : (
                    <span className="crafting-dot" />
                  )}
                </span>
                <span className="crafting-label">{step}</span>
                {active && (
                  <motion.span
                    className="crafting-bar"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ duration: 2.2, ease: 'linear' }}
                  />
                )}
              </motion.li>
            );
          })}
        </ul>

        <div className="crafting-narration">
          <AnimatePresence mode="wait">
            <motion.div
              key={index}
              initial={{ opacity: 0, y: 8, filter: 'blur(4px)' }}
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              exit={{ opacity: 0, y: -8, filter: 'blur(4px)' }}
              transition={{ duration: 0.3, ease: EASE }}
            >
              <TypedLine text={`${STEPS[index]}…`} />
            </motion.div>
          </AnimatePresence>
        </div>
      </motion.div>
    </main>
  );
}
