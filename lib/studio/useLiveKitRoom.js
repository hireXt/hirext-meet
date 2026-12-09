import { useCallback, useEffect, useRef, useState } from 'react';
import { Room, RoomEvent, Track } from 'livekit-client';

function getTrack(stream, kind) {
  if (!stream) return null;
  const getter = kind === 'video' ? 'getVideoTracks' : 'getAudioTracks';
  return stream[getter]?.()[0] || null;
}

function captureStreamFrame(stream, timeoutMs = 2500) {
  const track = getTrack(stream, 'video');
  if (!track || track.readyState !== 'live') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    const finish = (blob) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        video.pause();
        video.srcObject = null;
      } catch {}
      resolve(blob);
    };
    const draw = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!width || !height) {
        finish(null);
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) {
        finish(null);
        return;
      }
      context.drawImage(video, 0, 0, width, height);
      canvas.toBlob((blob) => finish(blob), 'image/jpeg', 0.9);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    video.addEventListener('loadeddata', draw, { once: true });
    video.addEventListener('error', () => finish(null), { once: true });
    const play = video.play?.();
    if (play?.catch) play.catch(() => finish(null));
  });
}

export default function useLiveKitRoom({
  baseUrl = '',
  enabled = false,
  sessionId = '',
  threadId = '',
  candidateId = '',
  roomName = '',
  microphoneStream = null,
  cameraStream = null,
  screenShareStream = null,
  interviewerAudioStream = null,
} = {}) {
  const [room, setRoom] = useState(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const roomRef = useRef(null);
  const publishedRef = useRef(new Map());
  const audioElementsRef = useRef(new Map());
  const connectionKeyRef = useRef('');
  const proctorStartedRef = useRef('');
  const cameraStreamRef = useRef(cameraStream);
  cameraStreamRef.current = cameraStream;

  const reconnect = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  const registerProctorReference = useCallback(async (base, ids) => {
    // The camera is often still warming up right after connect, so the first
    // frame is blank and the engine rejects it ("No face detected"). Wait for a
    // real frame and retry a few times before giving up.
    let frame = null;
    for (let attempt = 0; attempt < 4 && !frame; attempt += 1) {
      if (attempt) await new Promise((r) => setTimeout(r, 1200));
      frame = await captureStreamFrame(cameraStreamRef.current);
    }
    if (!frame) {
      console.warn('[LIVEKIT] proctor reference skipped; no usable camera frame');
      return false;
    }
    const form = new FormData();
    form.append('session_id', ids.sessionId);
    form.append('thread_id', ids.threadId);
    form.append('candidate_id', ids.candidateId);
    form.append('room_name', ids.roomName);
    form.append('image', frame, 'reference.jpg');
    const response = await fetch(`${base}/api/livekit/proctor/reference`, {
      method: 'POST',
      body: form,
    });
    if (!response.ok) {
      let detail = `Proctor reference failed (${response.status})`;
      try {
        const body = await response.json();
        if (body.detail) detail = body.detail;
      } catch {}
      throw new Error(detail);
    }
    console.info('[LIVEKIT] proctor reference registered');
    return true;
  }, []);

  const detachAudioTrack = useCallback((track) => {
    const key = track?.sid || track;
    if (!key) return;
    const elements = audioElementsRef.current.get(key) || [];
    elements.forEach((element) => {
      try {
        track?.detach?.(element);
      } catch {}
      element.remove();
    });
    audioElementsRef.current.delete(key);
  }, []);

  const attachAudioTrack = useCallback((track) => {
    if (!track || track.kind !== 'audio') return;
    const key = track.sid || track;
    if (!key || audioElementsRef.current.has(key)) return;
    const attached = track.attach();
    const elements = Array.isArray(attached) ? attached : (attached ? [attached] : []);
    elements.forEach((element) => {
      element.autoplay = true;
      element.muted = false;
      element.setAttribute('aria-hidden', 'true');
      element.style.display = 'none';
      document.body.appendChild(element);
    });
    audioElementsRef.current.set(key, elements);
  }, []);

  const detachAllAudioTracks = useCallback(() => {
    Array.from(audioElementsRef.current.values()).forEach((elements) => {
      elements.forEach((element) => element.remove());
    });
    audioElementsRef.current.clear();
  }, []);

  const publishTrack = useCallback(async (stream, kind, source, name) => {
    const activeRoom = roomRef.current;
    if (!activeRoom || activeRoom.state !== 'connected') return;
    const track = getTrack(stream, kind);
    if (!track || track.readyState !== 'live') return;

    const existing = publishedRef.current.get(name);
    if (existing?.track === track) return;
    if (existing) {
      publishedRef.current.delete(name);
      try {
        await activeRoom.localParticipant.unpublishTrack(existing.track, false);
      } catch {}
      existing.track.removeEventListener?.('ended', existing.handleEnded);
    }

    const handleEnded = () => {
      publishedRef.current.delete(name);
      const currentRoom = roomRef.current;
      if (!currentRoom) return;
      void currentRoom.localParticipant.unpublishTrack(track, false).catch(() => {});
    };
    track.addEventListener?.('ended', handleEnded, { once: true });

    try {
      const publication = await activeRoom.localParticipant.publishTrack(track, {
        source,
        name,
        stream: 'hirext-interview',
      });
      publishedRef.current.set(name, { track, publication, handleEnded });
    } catch {
      track.removeEventListener?.('ended', handleEnded);
    }
  }, []);

  useEffect(() => {
    if (!enabled || !sessionId || !threadId || !candidateId || !roomName) return undefined;
    const key = `${sessionId}:${roomName}:${candidateId}:${attempt}`;
    const proctorKey = `${sessionId}:${roomName}:${candidateId}`;
    if (connectionKeyRef.current === key) return undefined;
    connectionKeyRef.current = key;

    const base = String(baseUrl).replace(/\/$/, '');
    let cancelled = false;
    let pendingRoom = null;
    setIsConnecting(true);
    setError(null);

    const handleTrackSubscribed = (track) => attachAudioTrack(track);
    const handleTrackUnsubscribed = (track) => detachAudioTrack(track);
    const handleDisconnected = () => {
      if (cancelled) return;
      setIsConnected(false);
      setRoom(null);
      setError('LiveKit disconnected');
      proctorStartedRef.current = '';
      if (connectionKeyRef.current === key) connectionKeyRef.current = '';
    };

    const connectWithRetry = async () => {
      let lastError = null;
      for (let retry = 0; retry < 3; retry += 1) {
        if (cancelled) return;
        try {
          const configResponse = await fetch(`${base}/api/livekit/config`);
          if (!configResponse.ok) throw new Error(`LiveKit config failed (${configResponse.status})`);
          const config = await configResponse.json();
          if (!config.configured) {
            setIsConnecting(false);
            if (connectionKeyRef.current === key) connectionKeyRef.current = '';
            return;
          }

          const tokenResponse = await fetch(`${base}/api/livekit/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              session_id: sessionId,
              thread_id: threadId,
              candidate_id: candidateId,
              room_name: roomName,
            }),
          });
          if (!tokenResponse.ok) {
            let detail = `LiveKit token failed (${tokenResponse.status})`;
            try {
              const body = await tokenResponse.json();
              if (body.detail) detail = body.detail;
            } catch {}
            throw new Error(detail);
          }
          const payload = await tokenResponse.json();

          if (proctorStartedRef.current !== proctorKey) {
            proctorStartedRef.current = proctorKey;
            const ids = { sessionId, threadId, candidateId, roomName };
            void (async () => {
              try {
                await registerProctorReference(base, ids);
              } catch (referenceError) {
                console.warn('[LIVEKIT] proctor reference failed', referenceError);
              }
              const response = await fetch(`${base}/api/livekit/proctor/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  session_id: sessionId,
                  thread_id: threadId,
                  candidate_id: candidateId,
                  room_name: roomName,
                }),
              });
              if (!response.ok) throw new Error(`Proctor start failed (${response.status})`);
              console.info('[LIVEKIT] proctor started');
            })().catch((proctorError) => {
              console.warn('[LIVEKIT] proctor start failed', proctorError);
              if (proctorStartedRef.current === proctorKey) proctorStartedRef.current = '';
            });
          }

          const nextRoom = new Room({
            adaptiveStream: true,
            autoSubscribe: true,
            dynacast: true,
          });
          pendingRoom = nextRoom;
          nextRoom.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
          nextRoom.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
          nextRoom.on(RoomEvent.Disconnected, handleDisconnected);
          await nextRoom.connect(payload.url, payload.token);
          if (cancelled) {
            await nextRoom.disconnect(false);
            return;
          }
          try {
            await nextRoom.startAudio?.();
          } catch (audioError) {
            console.warn('[LIVEKIT] startAudio failed; continuing connected', audioError);
          }
          roomRef.current = nextRoom;
          setRoom(nextRoom);
          setIsConnected(true);
          setIsConnecting(false);
          return;
        } catch (connectError) {
          lastError = connectError;
          if (pendingRoom) {
            try {
              await pendingRoom.disconnect(false);
            } catch {}
            pendingRoom = null;
          }
          if (cancelled) return;
          if (retry < 2) {
            console.warn(`[LIVEKIT] connect attempt ${retry + 1} failed`, connectError);
            await new Promise((resolve) => setTimeout(resolve, 500 * (retry + 1)));
          }
        }
      }
      throw lastError || new Error('LiveKit connection failed');
    };

    void connectWithRetry().catch((connectError) => {
      if (cancelled) return;
      setError(connectError.message || 'LiveKit connection failed.');
      setIsConnecting(false);
      if (connectionKeyRef.current === key) connectionKeyRef.current = '';
    });

    return () => {
      cancelled = true;
      if (connectionKeyRef.current === key) connectionKeyRef.current = '';
      if (proctorStartedRef.current === proctorKey) proctorStartedRef.current = '';
      const activeRoom = roomRef.current || pendingRoom;
      if (activeRoom) {
        activeRoom.off(RoomEvent.TrackSubscribed, handleTrackSubscribed);
        activeRoom.off(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
        activeRoom.off(RoomEvent.Disconnected, handleDisconnected);
      }
      publishedRef.current.clear();
      detachAllAudioTracks();
      roomRef.current = null;
      setRoom(null);
      setIsConnected(false);
      if (activeRoom) void activeRoom.disconnect(false).catch(() => {});
    };
  }, [
    attachAudioTrack,
    attempt,
    baseUrl,
    candidateId,
    detachAllAudioTracks,
    detachAudioTrack,
    enabled,
    registerProctorReference,
    roomName,
    sessionId,
    threadId,
  ]);

  useEffect(() => {
    if (!room || room.state !== 'connected') return;
    void publishTrack(microphoneStream, 'audio', Track.Source.Microphone, 'candidate-microphone');
    void publishTrack(cameraStream, 'video', Track.Source.Camera, 'candidate-camera');
    void publishTrack(screenShareStream, 'video', Track.Source.ScreenShare, 'candidate-screen');
    void publishTrack(interviewerAudioStream, 'audio', Track.Source.Unknown, 'interviewer-audio');
  }, [cameraStream, interviewerAudioStream, microphoneStream, publishTrack, room, screenShareStream]);

  return {
    room,
    isConnecting,
    isConnected,
    error,
    reconnect,
  };
}
