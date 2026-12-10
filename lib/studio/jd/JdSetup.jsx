import studioEnv from '../studioEnv';
import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  FileText,
  Sparkles,
  Upload,
  UserRound,
} from 'lucide-react';
import {
  JD_MAX_LENGTH,
  JD_MIN_LENGTH,
  buildJdFormData,
  validateJdFile,
  validateJdText,
} from './jdUpload';
import './jd.css';

const AGUI_URL = studioEnv.VITE_AGUI_URL || 'http://localhost:8000';
const JD_REQUEST_TIMEOUT_MS = 120_000;

// Hand-off injected by the hireXt main app (see frontend/index.html). When
// present we prefill the role brief + candidate context and, if the caller
// asked for it (?autostart=1 → ctx.autoStart), kick off the interview.
const HANDOFF = (
  typeof window !== 'undefined' && window.__HIREXT_INTERVIEW_CONTEXT__
) || {};

function requestErrorMessage(error, fallback) {
  if (error?.name === 'TimeoutError') {
    return 'The JD request timed out. Please try again.';
  }
  const message = String(error?.message || '');
  if (/failed to fetch|networkerror|load failed|err_connection|err_name_not_resolved/i.test(message)) {
    return 'The interview service is not reachable right now. Please retry in a moment.';
  }
  return message || fallback;
}

export default function JdSetup({ onStart, onBack, starting = false, headless = false, enabled = true, onError }) {
  const [jobDescription, setJobDescription] = useState(HANDOFF.jobDescription || '');
  const [candidateProfile, setCandidateProfile] = useState(HANDOFF.candidateProfile || '');
  const [candidateName, setCandidateName] = useState(HANDOFF.candidateName || '');
  const [fileName, setFileName] = useState(HANDOFF.jdFilename || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const fileInputRef = useRef(null);
  const autoStartedRef = useRef(false);

  const trimmedLength = jobDescription.trim().length;
  const isLoading = busy || starting;
  const canStart = trimmedLength >= JD_MIN_LENGTH && !isLoading;
  const statusTitle = starting ? 'Designing your interview…' : 'Analyzing the role…';

  useEffect(() => {
    if (!isLoading) {
      setElapsedSeconds(0);
      return undefined;
    }
    const id = setInterval(() => setElapsedSeconds((seconds) => seconds + 1), 1000);
    return () => clearInterval(id);
  }, [isLoading]);

  const startFromAnalysis = async (payload, text, filename) => {
    await onStart({
      jobDescription: text,
      candidateProfile,
      candidateName,
      techContext: payload.tech_context || '',
      jdFilename: filename || '',
      analysis: payload.analysis || null,
      techStack: payload.tech_stack || [],
    });
  };

  const analyzeAndStart = async (text = jobDescription, filename = fileName) => {
    const validation = validateJdText(text);
    if (!validation.ok) {
      setError(validation.error);
      onError?.(validation.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // The backend pod can be briefly unavailable (deploy/restart). Retry a
      // few times before showing an error so the candidate is not stuck.
      let response = null;
      let payload = {};
      let lastError = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (attempt) await new Promise((r) => setTimeout(r, 2500 * attempt));
        try {
          // eslint-disable-next-line no-await-in-loop
          const res = await fetch(`${AGUI_URL}/jd/analyze`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              job_description: validation.normalized,
              candidate_profile: candidateProfile,
            }),
            signal: AbortSignal.timeout(JD_REQUEST_TIMEOUT_MS),
          });
          // eslint-disable-next-line no-await-in-loop
          const body = await res.json().catch(() => ({}));
          if (res.ok) { response = res; payload = body; break; }
          lastError = new Error(body.detail || `JD analysis failed (${res.status})`);
          // 4xx is a real problem; only retry 5xx / network.
          if (res.status < 500) break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!response) throw lastError || new Error('JD analysis failed');
      await startFromAnalysis(payload, validation.normalized, filename);
    } catch (caught) {
      const message = requestErrorMessage(caught, 'Unable to analyze the job description.');
      setError(message);
      onError?.(message);
    } finally {
      setBusy(false);
    }
  };

  const handleFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const validation = validateJdFile(file);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`${AGUI_URL}/jd/analyze/upload`, {
        method: 'POST',
        body: buildJdFormData(file),
        signal: AbortSignal.timeout(JD_REQUEST_TIMEOUT_MS),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.detail || `JD upload failed (${response.status})`);
      }
      const text = payload.job_description || '';
      setJobDescription(text);
      setFileName(payload.jd_filename || file.name);
      await startFromAnalysis(payload, text, payload.jd_filename || file.name);
    } catch (caught) {
      setError(requestErrorMessage(caught, 'Unable to read the uploaded job description.'));
    } finally {
      setBusy(false);
    }
  };

  // Auto-start: the main app hands off with autoStart=true so the interview
  // begins without an extra click. Runs once; if the hand-off JD is too short
  // we leave the form prefilled for the candidate instead.
  useEffect(() => {
    if (!enabled || !HANDOFF.autoStart || autoStartedRef.current) return;
    const text = String(HANDOFF.jobDescription || '').trim();
    if (text.length < JD_MIN_LENGTH) return;
    autoStartedRef.current = true;
    void analyzeAndStart(text, HANDOFF.jdFilename || '');
    // MUST depend on `enabled`: the effect first runs on mount while the
    // permission gate is still open (enabled === false) and would otherwise
    // never re-run, leaving the candidate stuck on "preparing".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  if (headless) return null;

  return (
    <main className="jd-setup-page">
      <section className={`jd-setup-card ${isLoading ? 'is-loading' : ''}`} aria-busy={isLoading}>
        <div className="jd-setup-grid">
          <aside className="jd-setup-aside">
            <p className="jd-eyebrow"><Sparkles size={13} /> JD-based interview</p>
            <h1>Build a role brief, then let Monica run the interview.</h1>
            <p className="jd-setup-lead">
              Add the job description and, optionally, who Monica is speaking with. The plan,
              rounds, and questions are created automatically.
            </p>
            <ol className="jd-setup-steps">
              <li className="is-active">
                <span>01</span>
                <div>
                  <strong>Role brief</strong>
                  <small>Paste or upload the job description.</small>
                </div>
              </li>
              <li>
                <span>02</span>
                <div>
                  <strong>Candidate context</strong>
                  <small>Set the name and background Monica should use.</small>
                </div>
              </li>
              <li>
                <span>03</span>
                <div>
                  <strong>Automatic interview</strong>
                  <small>Monica asks one question at a time and adapts.</small>
                </div>
              </li>
            </ol>
            <p className="jd-setup-assurance">
              Nothing starts until you press the start button.
            </p>
          </aside>

          <div className="jd-setup-form">
            {error && (
              <p className="jd-error-banner jd-setup-error" role="alert">
                <AlertCircle size={16} />
                <span>{error}</span>
              </p>
            )}

            <section className="jd-form-section">
              <div className="jd-section-heading">
                <span className="jd-section-index">01</span>
                <div>
                  <h2>Role brief</h2>
                  <p>Paste the JD or upload a file. Responsibilities and required skills work best.</p>
                </div>
              </div>
              <div
                className="jd-upload-row"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  const file = event.dataTransfer?.files?.[0];
                  if (!file) return;
                  handleFile({ target: { files: [file], value: '' } });
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.md,.pdf,.docx"
                  className="jd-file-input"
                  onChange={handleFile}
                />
                <button
                  type="button"
                  className="jd-secondary-button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isLoading}
                >
                  <Upload size={15} /> Upload JD file
                </button>
                <span>TXT, MD, PDF, DOCX · up to 8 MB</span>
              </div>
              <label className="jd-field-label" htmlFor="jd-role-text">
                <FileText size={14} /> Job description
              </label>
              <textarea
                id="jd-role-text"
                className="jd-textarea"
                value={jobDescription}
                maxLength={JD_MAX_LENGTH}
                onChange={(event) => setJobDescription(event.target.value)}
                placeholder="Paste the full job description, including responsibilities, required skills, and seniority."
                disabled={isLoading}
              />
              {fileName && (
                <p className="jd-file-note"><FileText size={13} /> Uploaded: {fileName}</p>
              )}
            </section>

            <section className="jd-form-section">
              <div className="jd-section-heading">
                <span className="jd-section-index">02</span>
                <div>
                  <h2>Candidate context</h2>
                  <p>Optional details that make the opening and calibration feel natural.</p>
                </div>
              </div>
              <div className="jd-form-row">
                <div className="jd-field">
                  <label className="jd-field-label" htmlFor="jd-candidate-name">
                    <UserRound size={14} /> Candidate name <span>(optional)</span>
                  </label>
                  <input
                    id="jd-candidate-name"
                    className="jd-text-input"
                    value={candidateName}
                    maxLength={120}
                    onChange={(event) => setCandidateName(event.target.value)}
                    placeholder="Name Monica should use during the interview"
                    disabled={isLoading}
                  />
                  <small>Monica uses this name throughout the interview.</small>
                </div>
                <div className="jd-field">
                  <label className="jd-field-label" htmlFor="jd-candidate-profile">
                    <UserRound size={14} /> Candidate profile <span>(optional)</span>
                  </label>
                  <textarea
                    id="jd-candidate-profile"
                    className="jd-textarea is-compact"
                    rows={3}
                    value={candidateProfile}
                    maxLength={4_000}
                    onChange={(event) => setCandidateProfile(event.target.value)}
                    placeholder="Relevant experience, current level, or anything the interviewer should calibrate to."
                    disabled={isLoading}
                  />
                  <small>Used only to calibrate depth and examples.</small>
                </div>
              </div>
            </section>

            <footer className="jd-setup-footer">
              <span className={trimmedLength > 0 && trimmedLength < JD_MIN_LENGTH ? 'jd-warning jd-char-count' : 'jd-char-count'}>
                {trimmedLength > 0
                  ? `${trimmedLength} characters${trimmedLength < JD_MIN_LENGTH ? ` · minimum ${JD_MIN_LENGTH}` : ' · ready'}`
                  : `Minimum ${JD_MIN_LENGTH} characters`}
              </span>
              <div className="jd-setup-buttons">
                <button
                  type="button"
                  className="jd-text-button"
                  onClick={onBack}
                  disabled={isLoading}
                >
                  <ArrowLeft size={14} /> Back to hireXt
                </button>
                <button
                  type="button"
                  className="jd-primary-button"
                  onClick={() => analyzeAndStart()}
                  disabled={!canStart}
                >
                  <Sparkles size={15} />
                  {isLoading ? 'Analyzing & starting…' : 'Analyze & start JD interview'}
                </button>
              </div>
            </footer>
          </div>
        </div>

        {isLoading && (
          <div className="jd-processing-overlay" role="status" aria-live="polite" aria-busy="true">
            <div className="jd-processing-card">
              <div className="jd-processing-orbit" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
              <p className="jd-eyebrow"><Sparkles size={13} /> Autonomous orchestration</p>
              <h2>{statusTitle}</h2>
              <p>
                Reading the JD, deciding whether live research is needed, and creating
                the interview plan and first question.
              </p>
              <p className="jd-processing-timer" aria-live="polite">
                {elapsedSeconds}s elapsed · the interview starts automatically when this finishes
              </p>
              <div className="jd-processing-bar" aria-hidden="true"><span /></div>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}