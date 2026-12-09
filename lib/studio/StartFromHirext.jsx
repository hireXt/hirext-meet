import studioEnv from './studioEnv';
import React from 'react';

// Where interviews actually live. The studio is only reachable as a hand-off
// from here (see main.jsx), so a direct visit gets this gate instead of an
// interview.
const HIREXT_APP_URL = (
  studioEnv.VITE_HIREXT_APP_URL || 'https://hirext.in'
).replace(/\/$/, '');

/**
 * Shown when the studio is opened without a main-app hand-off — interviews are
 * started from hirext.in, not here. Styled like the meetX completion card.
 */
export default function StartFromHirext() {
  return (
    <div className="hxt-gate">
      <div className="hxt-gate-card">
        <div className="hxt-gate-mark" aria-hidden="true">hireXt</div>
        <h1 className="hxt-gate-title">Start your interview on hireXt</h1>
        <p className="hxt-gate-msg">
          This is the interview studio. Interviews can only be started from your
          hireXt account — open your mock interview there and it will bring you
          straight into this room.
        </p>
        <a className="hxt-gate-cta" href={`${HIREXT_APP_URL}/mock-interviews`}>
          Go to hireXt interviews
        </a>
        <a className="hxt-gate-secondary" href={HIREXT_APP_URL}>
          Back to hirext.in
        </a>
      </div>
    </div>
  );
}