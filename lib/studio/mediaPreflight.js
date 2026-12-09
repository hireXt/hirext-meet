export const PREFLIGHT_ITEMS = Object.freeze([
  {
    key: 'camera',
    label: 'Camera',
    description: 'Your camera preview stays available to the interviewer.',
  },
  {
    key: 'microphone',
    label: 'Microphone',
    description: 'Microphone access is required to answer spoken questions.',
  },
  {
    key: 'screen',
    label: 'Screen share',
    description: 'Share your ENTIRE screen for the interview — window and tab sharing are not allowed.',
  },
]);

export function getMediaDevices(globalObject = globalThis) {
  return globalObject?.navigator?.mediaDevices || null;
}

export function hasMediaCapability(key, mediaDevices = getMediaDevices()) {
  if (key === 'screen') return Boolean(mediaDevices?.getDisplayMedia);
  return Boolean(mediaDevices?.getUserMedia);
}

export function stopMediaStream(stream) {
  stream?.getTracks?.().forEach((track) => {
    try {
      track.stop?.();
    } catch {}
  });
}

export function friendlyMediaError(error, label) {
  const name = String(error?.name || '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return `${label} permission was denied. Allow it in your browser site settings and try again.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return `No ${label.toLowerCase()} was found. Connect one and try again.`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `${label} is already in use by another application.`;
  }
  return error?.message || `Unable to enable ${label.toLowerCase()}.`;
}

export async function probeMicrophone(mediaDevices = getMediaDevices()) {
  if (!mediaDevices?.getUserMedia) {
    return { ok: false, reason: 'Microphone capture is not supported in this browser.' };
  }

  let stream = null;
  try {
    stream = await mediaDevices.getUserMedia({ audio: true, video: false });
    const hasLiveTrack = stream?.getAudioTracks?.().some(
      (track) => track.readyState === 'live',
    );
    return hasLiveTrack
      ? { ok: true, reason: '' }
      : { ok: false, reason: 'Microphone did not provide an active track.' };
  } catch (error) {
    return { ok: false, reason: friendlyMediaError(error, 'Microphone') };
  } finally {
    stopMediaStream(stream);
  }
}
