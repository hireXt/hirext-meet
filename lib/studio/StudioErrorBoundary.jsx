import React from 'react';

/**
 * Contains a crash inside one part of the interview (e.g. the Monaco editor or
 * the whiteboard) so it can never blank the whole front-end and kill a live
 * interview. Renders a small fallback and keeps the rest of the room running.
 */
export default class StudioErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // eslint-disable-next-line no-console
    console.error('[studio] contained a render error:', error, info);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (typeof this.props.fallback === 'function') return this.props.fallback(error);
    return (
      <div
        style={{
          display: 'grid',
          placeItems: 'center',
          minHeight: '100dvh',
          padding: 24,
          background: '#202124',
          color: '#e8eaed',
          fontFamily: 'Inter, system-ui, sans-serif',
          textAlign: 'center',
        }}
      >
        <div>
          <h2 style={{ margin: '0 0 8px' }}>Something went wrong</h2>
          <p style={{ margin: 0, color: '#9aa0a6', fontSize: 14 }}>
            {String(error?.message || error)}
          </p>
        </div>
      </div>
    );
  }
}
