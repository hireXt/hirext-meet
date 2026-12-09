import React, { useRef, useState } from 'react';
import { CheckCircle, Network, Save } from 'lucide-react';
import ExcalidrawWorkspace from './ExcalidrawWorkspace';

export default function SystemDesignWorkspace({
  design,
  hidden = false,
  onSceneChange,
  onComplete,
  onError,
}) {
  const editorRef = useRef(null);
  const [completing, setCompleting] = useState(false);

  const complete = async () => {
    if (completing) return;
    setCompleting(true);
    try {
      const scene = editorRef.current?.exportScene() || design.scene;
      let image = null;
      try {
        image = await editorRef.current?.exportImage();
      } catch (error) {
        onError?.(error.message || 'Unable to export the diagram image');
      }
      await onComplete({ scene, image });
    } catch (error) {
      onError?.(error.message || 'Unable to complete the diagram');
    } finally {
      setCompleting(false);
    }
  };

  const saveLabel = design.saveStatus === 'saving'
    ? 'Saving diagram…'
    : design.saveStatus === 'error'
      ? (design.error || 'Diagram save failed')
    : design.saveStatus === 'dirty'
      ? 'Unsaved changes'
      : design.updatedAt
        ? 'Diagram saved'
        : 'Ready to draw';

  return (
    <section
      className={`editor-panel system-design-panel ${hidden ? 'is-workspace-hidden' : ''}`}
      aria-label="System design workspace"
      aria-hidden={hidden}
    >
      <div className="panel-header">
        <div className="panel-title">
          <span className="panel-icon"><Network size={15} /></span>
          <span>
            <strong>System design workspace</strong>
            <small>Excalidraw · live architecture</small>
          </span>
        </div>
        <div className="question-meta">
          <span>system design</span>
          {design.concept && <span>{design.concept}</span>}
          {design.difficulty && <span>{design.difficulty}</span>}
        </div>
      </div>

      <section className="design-brief" aria-labelledby="system-design-title">
        <div>
          <p className="eyebrow">Architecture task</p>
          <h2 id="system-design-title">{design.title}</h2>
          <p>{design.task}</p>
        </div>
        <div className="design-brief-grid">
          <div>
            <strong>Requirements</strong>
            <ul>{design.requirements.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
          <div>
            <strong>Constraints</strong>
            <ul>{design.constraints.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
          {design.expectedScale && (
            <div>
              <strong>Expected scale</strong>
              <p>{design.expectedScale}</p>
            </div>
          )}
        </div>
      </section>

      <div className="system-design-editor">
        <ExcalidrawWorkspace
          ref={editorRef}
          taskId={design.questionId}
          title={design.title}
          scene={design.scene}
          onSceneChange={onSceneChange}
          onError={onError}
        />
      </div>

      <div className="review-bar design-review-bar">
        <p className={`design-save-state state-${design.saveStatus}`}>
          <Save size={13} /> {saveLabel}
        </p>
        <button
          className="review-button"
          type="button"
          onClick={complete}
          disabled={completing || design.saveStatus === 'saving'}
        >
          <CheckCircle size={14} />
          <span>{completing ? 'Preparing review…' : 'Complete design'}</span>
        </button>
      </div>
    </section>
  );
}
