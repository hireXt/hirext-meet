'use client';

import * as React from 'react';
import StudioErrorBoundary from '@/lib/studio/StudioErrorBoundary';

/**
 * Mounts the AG-UI interview studio (ported from interview-2.0) inside the
 * hirext-meet Next app. The studio is loaded with a dynamic import AFTER the
 * hand-off context and the Excalidraw/Monaco runtime config are set, so the
 * heavy client libraries never run during SSR.
 */
function decodeCtx(raw: string): Record<string, unknown> {
  try {
    const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch {
    return {};
  }
}

export default function StudioInterview({ ctx }: { ctx: string }) {
  const [AppComp, setAppComp] = React.useState<
    React.ComponentType<{ initialFlow?: string }> | null
  >(null);

  React.useEffect(() => {
    let cancelled = false;

    // Hand-off context must exist before the studio module evaluates.
    (window as unknown as Record<string, unknown>).__HIREXT_INTERVIEW_CONTEXT__ =
      ctx ? decodeCtx(ctx) : {};

    // Excalidraw + Monaco runtime config (previously in the Vite main.jsx).
    (window as unknown as Record<string, unknown>).EXCALIDRAW_ASSET_PATH =
      '/excalidraw-assets/';
    (window as unknown as Record<string, unknown>).MonacoEnvironment = {
      getWorkerUrl(_moduleId: string, label: string) {
        // The editor worker must use Monaco's default (return ''); only the
        // language workers load the bundle from the CDN blob.
        if (label === 'editor') return '';
        const blob = new Blob(
          [
            "importScripts('https://cdn.jsdelivr.net/npm/monaco-editor@0.52.0/min/vs/editor/editor.main.nls.js');importScripts('https://cdn.jsdelivr.net/npm/monaco-editor@0.52.0/min/vs/editor/editor.main.js');",
          ],
          { type: 'application/javascript' },
        );
        return URL.createObjectURL(blob);
      },
    };

    import('@/lib/studio/App')
      .then((mod) => {
        if (!cancelled) setAppComp(() => mod.default as never);
      })
      .catch((error) => {
        console.error('[studio] failed to load the interview app:', error);
      });

    return () => {
      cancelled = true;
    };
  }, [ctx]);

  if (!AppComp) {
    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          background: '#202124',
          color: '#e8eaed',
          fontFamily: 'Inter, system-ui, sans-serif',
        }}
      >
        Loading interview…
      </div>
    );
  }

  return (
    <StudioErrorBoundary>
      <AppComp initialFlow="jd" />
    </StudioErrorBoundary>
  );
}
