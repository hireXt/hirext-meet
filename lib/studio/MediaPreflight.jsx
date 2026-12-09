import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle, LoaderCircle, MonitorUp, Mic, Video } from 'lucide-react';
import { PREFLIGHT_ITEMS, hasMediaCapability } from './mediaPreflight';

const ITEM_ICONS = {
  camera: Video,
  microphone: Mic,
  screen: MonitorUp,
};

// All three checks are required (screen share counts only when the *whole
// screen* is shared — see useAguiChat.startScreenShare). A device the browser
// cannot do at all is excluded, so it never blocks the start.
const REQUIRED_KEYS = PREFLIGHT_ITEMS.map((item) => item.key);

function initialStatuses() {
  return PREFLIGHT_ITEMS.reduce((acc, item) => ({ ...acc, [item.key]: 'idle' }), {});
}

// Browsers only open the screen-share picker while a user gesture is "active".
// If we don't have one, don't call getDisplayMedia (it either rejects or hangs);
// mark it as needing a click instead.
function userActivationActive() {
  const activation = typeof navigator !== 'undefined' ? navigator.userActivation : null;
  if (!activation || typeof activation.isActive !== 'boolean') return true;
  return activation.isActive;
}

export default function MediaPreflight({
  open = false,
  onEnableDevice,
  onStart,
  onCancel,
  starting = false,
  candidateName = '',
  onCandidateNameChange = () => {},
  autoStart = true,
}) {
  const [statuses, setStatuses] = useState(initialStatuses);
  const [errors, setErrors] = useState({});
  const [enabling, setEnabling] = useState({});
  const [sequenceDone, setSequenceDone] = useState(false);
  const autoStartedRef = useRef(false);
  const runIdRef = useRef(0);
  // Latest enable fn, read by the run-once effect without re-triggering it.
  const enableRef = useRef(() => Promise.resolve(false));

  const capabilities = useMemo(() => PREFLIGHT_ITEMS.reduce(
    (acc, item) => ({ ...acc, [item.key]: hasMediaCapability(item.key) }),
    {},
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [open]);

  const enableDevice = useCallback(async (key, { timeoutMs = 0 } = {}) => {
    setEnabling((current) => ({ ...current, [key]: true }));
    setErrors((current) => ({ ...current, [key]: '' }));
    try {
      const call = Promise.resolve(onEnableDevice(key));
      // Bound the AUTO attempts: the screen-share picker can stay open forever,
      // which must not freeze the run-though. Manual (Retry) calls have no limit.
      const result = timeoutMs > 0
        ? await Promise.race([
          call,
          new Promise((resolve) => { setTimeout(() => resolve({ __timedOut: true }), timeoutMs); }),
        ])
        : await call;
      if (result && result.__timedOut) {
        setStatuses((current) => ({ ...current, [key]: 'error' }));
        setErrors((current) => ({
          ...current,
          [key]: key === 'screen'
            ? 'Click Retry and share your ENTIRE screen to continue.'
            : 'This is taking too long. Retry.',
        }));
        return false;
      }
      const ok = result !== false && result?.ok !== false;
      setStatuses((current) => ({ ...current, [key]: ok ? 'ready' : 'error' }));
      if (!ok) {
        const reason = typeof result === 'object' ? result?.reason : '';
        setErrors((current) => ({
          ...current,
          [key]: reason
            || (key === 'screen'
              ? 'Screen share needs a click — you can share from the toolbar during the interview.'
              : 'Unable to enable this device.'),
        }));
      }
      return ok;
    } catch (error) {
      setStatuses((current) => ({ ...current, [key]: 'error' }));
      setErrors((current) => ({
        ...current,
        [key]: error?.message || 'Unable to enable this device.',
      }));
      return false;
    } finally {
      setEnabling((current) => ({ ...current, [key]: false }));
    }
  }, [onEnableDevice]);

  enableRef.current = enableDevice;

  // On open: turn on every device automatically, one at a time, then mark the
  // sequence done so the interview can start on its own.
  useEffect(() => {
    if (!open) return undefined;
    setStatuses(initialStatuses());
    setErrors({});
    setEnabling({});
    setSequenceDone(false);
    autoStartedRef.current = false;
    const myRun = ++runIdRef.current;

    (async () => {
      for (const item of PREFLIGHT_ITEMS) {
        if (runIdRef.current !== myRun) return;
        if (!hasMediaCapability(item.key)) {
          setStatuses((current) => ({ ...current, [item.key]: 'error' }));
          setErrors((current) => ({
            ...current,
            [item.key]: 'Not supported on this browser.',
          }));
          continue;
        }
        // Screen share needs a click to open the picker — prompt for it instead
        // of hanging on getDisplayMedia when there is no gesture.
        if (item.key === 'screen' && !userActivationActive()) {
          setStatuses((current) => ({ ...current, [item.key]: 'error' }));
          setErrors((current) => ({
            ...current,
            [item.key]: 'Click Retry and share your ENTIRE screen to continue.',
          }));
          continue;
        }
        // eslint-disable-next-line no-await-in-loop
        await enableRef.current(item.key, { timeoutMs: item.key === 'screen' ? 20000 : 0 });
      }
      if (runIdRef.current === myRun) setSequenceDone(true);
    })();

    return () => {
      runIdRef.current += 1;
    };
  }, [open]);

  const enablingAny = Object.values(enabling).some(Boolean);
  // Devices this browser actually supports must be ready; unsupported ones don't
  // block the start.
  const requiredKeys = REQUIRED_KEYS.filter((key) => capabilities[key]);
  const requiredReady = requiredKeys.length > 0
    && requiredKeys.every((key) => statuses[key] === 'ready');

  // Auto-start once the sequence is done and the required devices are ready —
  // no manual "Start interview" click.
  useEffect(() => {
    if (!open || !autoStart || starting || autoStartedRef.current) return;
    if (!sequenceDone || enablingAny || !requiredReady) return;
    autoStartedRef.current = true;
    Promise.resolve(onStart?.()).catch(() => {});
  }, [open, autoStart, starting, sequenceDone, enablingAny, requiredReady, onStart]);

  if (!open) return null;

  return (
    <div className="preflight-backdrop">
      <section
        className="preflight-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="preflight-title"
      >
        <header className="preflight-header">
          <p className="eyebrow">Before you begin</p>
          <h2 id="preflight-title">Check your interview setup</h2>
          <p className="preflight-copy">
            Turning on your camera, microphone and screen automatically — share your
            <strong> entire screen</strong> when asked. The interview starts on its own as soon
            as the checks pass.
          </p>
        </header>

        <div className="preflight-name-field">
          <label htmlFor="preflight-candidate-name">
            Candidate name <span>(optional)</span>
          </label>
          <input
            id="preflight-candidate-name"
            value={candidateName}
            maxLength={120}
            onChange={(event) => onCandidateNameChange(event.target.value)}
            placeholder="Name Monica should use during the interview"
            disabled={starting}
          />
          <p>Monica will use this name throughout the interview.</p>
        </div>

        <div className="preflight-list">
          {PREFLIGHT_ITEMS.map((item) => {
            const Icon = ITEM_ICONS[item.key];
            const status = statuses[item.key];
            const supported = capabilities[item.key];
            const busy = Boolean(enabling[item.key]);
            return (
              <div key={item.key} className={`preflight-item is-${status}`}>
                <span className="preflight-item-icon" aria-hidden="true"><Icon size={18} /></span>
                <div className="preflight-item-body">
                  <strong>{item.label}</strong>
                  <p>{item.description}</p>
                  {errors[item.key] && (
                    <p className="preflight-item-error" role="alert">
                      <AlertCircle size={13} />
                      {errors[item.key]}
                    </p>
                  )}
                </div>
                <div className="preflight-item-action">
                  {status === 'ready' ? (
                    <span className="preflight-ready"><CheckCircle size={15} /> Ready</span>
                  ) : (
                    <button
                      type="button"
                      className="preflight-enable-button"
                      onClick={() => enableDevice(item.key)}
                      disabled={!supported || busy || starting}
                    >
                      {busy ? <LoaderCircle size={14} className="spin" /> : null}
                      {!supported
                        ? 'Not supported'
                        : (busy ? 'Turning on…' : (status === 'error' ? 'Retry' : 'Turn on'))}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <footer className="preflight-actions">
          <button
            type="button"
            className="preflight-secondary"
            onClick={onCancel}
            disabled={starting}
          >
            Cancel
          </button>
          <button
            type="button"
            className="preflight-primary"
            onClick={onStart}
            disabled={!requiredReady || enablingAny || starting}
          >
            {starting ? <LoaderCircle size={15} className="spin" /> : null}
            {starting ? 'Starting interview…' : 'Start interview'}
          </button>
        </footer>
      </section>
    </div>
  );
}
