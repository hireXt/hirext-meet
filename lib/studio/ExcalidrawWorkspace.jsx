import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { Excalidraw, exportToBlob } from '@excalidraw/excalidraw';
import {
  BLANK_SCENE,
  EXCALIDRAW_UI_OPTIONS,
  sanitizeScene,
  sceneSignature,
  sceneToInitialData,
} from './excalidrawScene';

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Unable to encode diagram image'));
    reader.readAsDataURL(blob);
  });
}

const ExcalidrawWorkspace = forwardRef(function ExcalidrawWorkspace({
  taskId,
  title,
  scene = BLANK_SCENE,
  onSceneChange,
  onError,
}, forwardedRef) {
  const apiRef = useRef(null);
  const latestSceneRef = useRef(sanitizeScene(scene));
  const rawFilesRef = useRef({});
  const lastSignatureRef = useRef(sceneSignature(scene));
  const callbacksRef = useRef({ onSceneChange, onError });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    callbacksRef.current = { onSceneChange, onError };
  }, [onError, onSceneChange]);

  useEffect(() => {
    latestSceneRef.current = sanitizeScene(scene);
    lastSignatureRef.current = sceneSignature(scene);
  }, [scene]);

  const handleChange = useCallback((elements, appState, files) => {
    const captured = sanitizeScene({ elements, appState, files });
    const signature = sceneSignature(captured);
    if (signature === lastSignatureRef.current) return;
    lastSignatureRef.current = signature;
    latestSceneRef.current = captured;
    rawFilesRef.current = files && typeof files === 'object' ? files : {};
    callbacksRef.current.onSceneChange?.(captured);
  }, []);

  useImperativeHandle(forwardedRef, () => ({
    exportScene() {
      return latestSceneRef.current;
    },
    async exportImage() {
      const current = latestSceneRef.current;
      const elements = current.elements.filter((element) => !element.isDeleted);
      if (!elements.length) return null;
      const blob = await exportToBlob({
        elements,
        appState: {
          ...current.appState,
          exportWithDarkMode: false,
          exportBackground: true,
        },
        files: rawFilesRef.current,
        mimeType: 'image/png',
        quality: 0.92,
      });
      return {
        dataURL: await blobToDataUrl(blob),
        mimeType: 'image/png',
      };
    },
    fit() {
      apiRef.current?.scrollToContent(undefined, { fitToContent: true });
    },
  }), []);

  return (
    <div className="excalidraw-shell" aria-label={title ? `${title} diagram editor` : 'System design diagram editor'}>
      {!ready && (
        <div className="excalidraw-overlay" role="status">
          <span className="excalidraw-loader" />
          <strong>Loading Excalidraw workspace</strong>
          <small>Preparing the canvas and fonts…</small>
        </div>
      )}
      <Excalidraw
        key={taskId || 'system-design-canvas'}
        excalidrawAPI={(api) => {
          apiRef.current = api;
          setReady(Boolean(api));
        }}
        initialData={sceneToInitialData(scene)}
        onChange={handleChange}
        name={title || 'System design'}
        langCode="en"
        theme="light"
        UIOptions={EXCALIDRAW_UI_OPTIONS}
      />
    </div>
  );
});

export default ExcalidrawWorkspace;
