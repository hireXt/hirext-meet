'use client';

import * as React from 'react';
import { motion, AnimatePresence } from 'framer-motion';

/**
 * Permission screen shown before the interview is crafted: camera, microphone
 * and screen. Gradient + framer-motion, matching the concluded/crafting look.
 */
const ITEMS = [
  {
    key: 'camera',
    title: 'Camera',
    copy: 'So Monica can see you. The interviewer reviews your camera during the session.',
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2.5" y="6" width="13" height="12" rx="2.5" />
        <path d="M15.5 10.5l6-3.5v10l-6-3.5z" />
      </svg>
    ),
  },
  {
    key: 'microphone',
    title: 'Microphone',
    copy: 'Required to answer out loud — Monica listens and replies in real time.',
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="9" y="2.5" width="6" height="11" rx="3" />
        <path d="M5.5 11a6.5 6.5 0 0013 0M12 17.5V21" />
      </svg>
    ),
  },
  {
    key: 'screen',
    title: 'Screen',
    copy: 'Share your ENTIRE screen. Window or tab sharing is not accepted.',
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2.5" y="4" width="19" height="13" rx="2" />
        <path d="M8.5 21h7M12 17v4" />
      </svg>
    ),
  },
];

export default function PermissionGate({ onEnableDevice, onReady }) {
  const [status, setStatus] = React.useState({ camera: 'idle', microphone: 'idle', screen: 'idle' });
  const [errors, setErrors] = React.useState({});
  const [running, setRunning] = React.useState(false);
  const startedRef = React.useRef(false);

  // Camera + microphone are required. Screen sharing needs a manual click and
  // can be started later from the meeting dock, so it must never block entry.
  const REQUIRED = ['camera', 'microphone'];
  const allReady = REQUIRED.every(
    (key) => status[key] === 'ready' || status[key] === 'skipped',
  );

  const enable = React.useCallback(async (key) => {
    setStatus((current) => ({ ...current, [key]: 'working' }));
    setErrors((current) => ({ ...current, [key]: '' }));
    try {
      const result = await onEnableDevice(key);
      const ok = result !== false && result?.ok !== false;
      setStatus((current) => ({ ...current, [key]: ok ? 'ready' : 'error' }));
      if (!ok && key !== 'screen') {
        // Mark unsupported/denied devices as skipped so they do not block the
        // interview; the candidate can still answer by voice.
        setTimeout(() => {
          setStatus((current) => (current[key] === 'error'
            ? { ...current, [key]: 'skipped' }
            : current));
        }, 2500);
      }
      if (!ok) {
        setErrors((current) => ({
          ...current,
          [key]: (typeof result === 'object' && result?.reason)
            || 'Could not enable this. Check your browser permissions and retry.',
        }));
      }
      return ok;
    } catch (error) {
      setStatus((current) => ({ ...current, [key]: 'error' }));
      setErrors((current) => ({ ...current, [key]: error?.message || 'Could not enable this.' }));
      return false;
    }
  }, [onEnableDevice]);

  // Run the checks once, in order.
  React.useEffect(() => {
    if (startedRef.current) return undefined;
    startedRef.current = true;
    let cancelled = false;
    (async () => {
      setRunning(true);
      for (const item of ITEMS) {
        if (cancelled) return;
        // Screen sharing needs a click in every browser.
        if (item.key === 'screen') {
          setStatus((current) => ({ ...current, screen: 'idle' }));
          continue;
        }
        // eslint-disable-next-line no-await-in-loop
        await enable(item.key);
      }
      if (!cancelled) setRunning(false);
    })();
    return () => { cancelled = true; };
  }, [enable]);

  React.useEffect(() => {
    if (allReady) onReady?.();
  }, [allReady, onReady]);

  return (
    <main className="perm">
      <motion.div
        className="perm-blob perm-blob-a"
        animate={{ x: [0, 40, 0], y: [0, -30, 0], scale: [1, 1.15, 1] }}
        transition={{ duration: 14, repeat: Infinity, ease: 'easeInOut' }}
      />
      <motion.div
        className="perm-blob perm-blob-b"
        animate={{ x: [0, -50, 0], y: [0, 30, 0], scale: [1, 1.1, 1] }}
        transition={{ duration: 17, repeat: Infinity, ease: 'easeInOut' }}
      />

      <motion.div
        className="perm-card"
        initial={{ opacity: 0, y: 24, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
      >
        <motion.h1
          className="perm-title"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.08, duration: 0.45 }}
        >
          Before we begin
        </motion.h1>
        <motion.p
          className="perm-sub"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.18, duration: 0.45 }}
        >
          Monica needs your camera, microphone and screen. Nothing starts until these are on.
        </motion.p>

        <div className="perm-items">
          {ITEMS.map((item, i) => {
            const state = status[item.key];
            return (
              <motion.div
                key={item.key}
                className={`perm-item is-${state}`}
                initial={{ opacity: 0, x: -14 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.24 + i * 0.08, duration: 0.4 }}
              >
                <span className="perm-icon">{item.icon}</span>
                <div className="perm-body">
                  <strong>{item.title}</strong>
                  <p>{item.copy}</p>
                  <AnimatePresence>
                    {errors[item.key] && (
                      <motion.p
                        className="perm-error"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                      >
                        {errors[item.key]}
                      </motion.p>
                    )}
                  </AnimatePresence>
                </div>
                <div className="perm-action">
                  {state === 'ready' ? (
                    <motion.span
                      className="perm-ready"
                      initial={{ scale: 0.6, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      transition={{ type: 'spring', stiffness: 420, damping: 22 }}
                    >
                      ✓ On
                    </motion.span>
                  ) : item.key === 'screen' ? (
                    <div className="perm-screen-actions">
                      <button
                        type="button"
                        className="perm-btn"
                        onClick={() => enable(item.key)}
                        disabled={state === 'working'}
                      >
                        {state === 'working' ? 'Enabling…' : 'Share'}
                      </button>
                      <button
                        type="button"
                        className="perm-skip"
                        onClick={() => setStatus((current) => ({ ...current, screen: 'skipped' }))}
                      >
                        Later
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="perm-btn"
                      onClick={() => enable(item.key)}
                      disabled={state === 'working'}
                    >
                      {state === 'working' ? 'Enabling…' : state === 'error' ? 'Retry' : 'Enable'}
                    </button>
                  )}
                </div>
              </motion.div>
            );
          })}
        </div>

        <motion.div
          className="perm-footer"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.6 }}
        >
          <span className={`perm-status ${allReady ? 'is-ready' : ''}`}>
            {allReady
              ? 'All set — starting your interview'
              : running ? 'Turning things on…' : 'Camera and microphone are required'}
          </span>
          <AnimatePresence>
            {allReady && (
              <motion.span
                className="perm-progress"
                initial={{ scaleX: 0 }}
                animate={{ scaleX: 1 }}
                transition={{ duration: 1.2, ease: 'easeInOut' }}
              />
            )}
          </AnimatePresence>
        </motion.div>
      </motion.div>
    </main>
  );
}
