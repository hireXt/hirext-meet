import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Code2 } from 'lucide-react';
import { formatQuestionComment, getQuestionZoneHeight } from './editorQuestion';

const LANGUAGES = [
  { id: 'python', label: 'Python', monaco: 'python' },
  { id: 'java', label: 'Java', monaco: 'java' },
  { id: 'javascript', label: 'JavaScript', monaco: 'javascript' },
  { id: 'typescript', label: 'TypeScript', monaco: 'typescript' },
  { id: 'cpp', label: 'C++', monaco: 'cpp' },
  { id: 'text', label: 'Text', monaco: 'plaintext' },
];

const MONACO_LANG_MAP = Object.fromEntries(
  LANGUAGES.map(({ id, monaco }) => [id, monaco]),
);

// Load Monaco lazily from OUR bundle. We drive monaco.editor.create directly
// (not react-monaco-editor, whose @monaco-editor/loader waits on a worker that
// never resolves here and left the UI stuck on "Loading editor…").
let monacoPromise = null;
function loadMonaco() {
  if (!monacoPromise) {
    monacoPromise = import('monaco-editor').catch((error) => {
      monacoPromise = null;
      throw error;
    });
  }
  return monacoPromise;
}

export default function MonacoEditorComponent({
  value,
  onChange,
  height = '100%',
  language = 'python',
  onLanguageChange,
  question = '',
  questionId = null,
  // When the interviewer fixed a language (e.g. Python), there is nothing to
  // choose — show a read-only label instead of a full language switcher.
  lockedLanguage = false,
}) {
  const hostRef = useRef(null);
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const questionZoneRef = useRef(null);
  const applyingValueRef = useRef(false);
  const [status, setStatus] = useState('loading'); // loading | ready | error

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Create the editor once Monaco has loaded.
  useEffect(() => {
    let cancelled = false;
    loadMonaco()
      .then((monaco) => {
        if (cancelled || !hostRef.current) return;
        monacoRef.current = monaco;
        const editor = monaco.editor.create(hostRef.current, {
          value: value ?? '',
          language: MONACO_LANG_MAP[language] || 'plaintext',
          theme: 'vs',
          automaticLayout: true,
          minimap: { enabled: true },
          fontFamily: 'IBM Plex Mono, SFMono-Regular, Consolas, monospace',
          fontSize: 13,
          lineHeight: 21,
          padding: { top: 10, bottom: 10 },
          wordWrap: 'on',
          lineNumbers: 'on',
          scrollBeyondLastLine: false,
        });
        editor.onDidChangeModelContent(() => {
          if (applyingValueRef.current) return;
          onChangeRef.current?.(editor.getValue());
        });
        editorRef.current = editor;
        setStatus('ready');
      })
      .catch((error) => {
        console.error('[monaco] failed to load:', error);
        if (!cancelled) setStatus('error');
      });
    return () => {
      cancelled = true;
      try {
        editorRef.current?.dispose();
      } catch {
        /* already disposed */
      }
      editorRef.current = null;
      monacoRef.current = null;
    };
    // Create once; value/language are handled by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the editor text in sync with the incoming value.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || status !== 'ready') return;
    if (editor.getValue() === (value ?? '')) return;
    applyingValueRef.current = true;
    editor.setValue(value ?? '');
    applyingValueRef.current = false;
  }, [value, status]);

  // Switch language.
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco || status !== 'ready') return;
    const model = editor.getModel();
    if (model) monaco.editor.setModelLanguage(model, MONACO_LANG_MAP[language] || 'plaintext');
  }, [language, status]);

  // Render the question as a read-only zone above the code.
  const renderQuestionZone = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.changeViewZones((accessor) => {
      if (questionZoneRef.current) {
        accessor.removeZone(questionZoneRef.current);
        questionZoneRef.current = null;
      }
      const comment = formatQuestionComment(question, language);
      if (!comment) return;
      const domNode = document.createElement('div');
      domNode.setAttribute('role', 'note');
      domNode.setAttribute('aria-label', 'Current coding question');
      domNode.textContent = comment;
      Object.assign(domNode.style, {
        boxSizing: 'border-box',
        height: '100%',
        overflow: 'auto',
        padding: '12px 18px',
        borderBottom: '1px solid var(--border-strong)',
        background: 'var(--surface-code-note)',
        color: 'var(--accent-soft)',
        fontFamily: 'var(--font-mono)',
        fontSize: '12px',
        lineHeight: '19px',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      });
      questionZoneRef.current = accessor.addZone({
        afterLineNumber: 0,
        heightInLines: getQuestionZoneHeight(question),
        domNode,
        suppressMouseDown: false,
      });
    });
  }, [question, language]);

  useEffect(() => {
    renderQuestionZone();
  }, [question, renderQuestionZone, status]);

  const handleLanguageChange = useCallback((next) => {
    onLanguageChange?.(next, editorRef.current?.getValue() ?? value ?? '');
  }, [onLanguageChange, value]);

  return (
    <div className="monaco-shell" style={{ height }} data-question-id={questionId || undefined}>
      <div className="language-selector">
        <Code2 size={14} aria-hidden="true" />
        {lockedLanguage ? (
          <span className="language-locked">
            {LANGUAGES.find((item) => item.id === language)?.label || language}
          </span>
        ) : (
          <>
            <label htmlFor="editor-language">Language</label>
            <select
              id="editor-language"
              value={language}
              onChange={(event) => handleLanguageChange(event.target.value)}
            >
              {LANGUAGES.map(({ id, label }) => (
                <option key={id} value={id}>{label}</option>
              ))}
            </select>
          </>
        )}
      </div>
      <div className="monaco-editor-frame" style={{ position: 'relative' }}>
        <div ref={hostRef} style={{ position: 'absolute', inset: 0 }} />
        {status !== 'ready' && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'grid',
              placeItems: 'center',
              background: '#fff',
              color: status === 'error' ? '#D83B01' : '#5f6368',
              fontSize: 14,
              padding: 16,
              textAlign: 'center',
            }}
          >
            {status === 'error'
              ? 'The code editor could not load. Answer by voice — the interview can continue.'
              : 'Loading editor…'}
          </div>
        )}
      </div>
    </div>
  );
}
