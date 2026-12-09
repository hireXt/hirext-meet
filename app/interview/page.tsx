import '@/lib/studio/index.css';
import '@/lib/studio/meetx.css';
import '@excalidraw/excalidraw/index.css';
import StudioInterview from './StudioInterview';

export const dynamic = 'force-dynamic';

const HIREXT_APP_URL = 'https://hirext.in';

/**
 * hirext-meet interview surface. Interviews start on hirext.in and open here
 * with a base64 `?ctx=…` hand-off (see the Node API's aguiStudio util). A direct
 * visit shows a "start from hirext.in" gate instead.
 */
export default async function InterviewPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await props.searchParams;
  const ctx = typeof sp.ctx === 'string' ? sp.ctx : '';

  if (!ctx) {
    return (
      <main
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '32px 24px',
          background:
            'radial-gradient(52rem 22rem at 12% -6%, rgba(99,102,241,0.09), transparent 60%), radial-gradient(48rem 20rem at 88% -8%, rgba(26,115,232,0.08), transparent 60%), #202124',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 16,
            width: 'min(440px, 100%)',
            padding: '40px 32px 32px',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 20,
            background: '#2d2e30',
            boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
            textAlign: 'center',
            color: '#e8eaed',
            fontFamily: 'Inter, system-ui, sans-serif',
          }}
        >
          <div
            style={{
              width: 56,
              height: 56,
              display: 'grid',
              placeItems: 'center',
              borderRadius: 14,
              background: 'linear-gradient(135deg, #1a73e8, #6366f1)',
              color: '#fff',
              fontWeight: 700,
              fontSize: 14,
            }}
          >
            hireXt
          </div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 750, letterSpacing: '-0.02em' }}>
            Start your interview on hireXt
          </h1>
          <p style={{ margin: 0, maxWidth: 340, fontSize: 14, lineHeight: 1.55, color: '#9aa0a6' }}>
            This is the interview room. Interviews can only be started from your hireXt
            account — open your mock interview there and it will bring you straight in.
          </p>
          <a
            href={`${HIREXT_APP_URL}/mock-interviews`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              minWidth: 220,
              height: 46,
              padding: '0 24px',
              marginTop: 6,
              borderRadius: 9999,
              background: '#1a73e8',
              color: '#fff',
              fontSize: 14,
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            Go to hireXt interviews
          </a>
        </div>
      </main>
    );
  }

  return <StudioInterview ctx={ctx} />;
}
