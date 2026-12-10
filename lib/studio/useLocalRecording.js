import { useCallback, useEffect, useRef, useState } from 'react';

const RECORDER_MIME_TYPES = [
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm',
  'video/mp4;codecs=h264,aac',
  'video/mp4',
];

function extensionForMimeType(mimeType) {
  const type = String(mimeType || '').toLowerCase();
  if (type.includes('mp4')) return 'mp4';
  if (type.includes('ogg')) return 'ogv';
  if (type.includes('wav')) return 'wav';
  if (type.includes('mpeg') || type.includes('mp3')) return 'mp3';
  return 'webm';
}

function getFirstTrack(stream, kind) {
  const getter = kind === 'video' ? 'getVideoTracks' : 'getAudioTracks';
  return stream?.[getter]?.()[0] || null;
}

function pickRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  return RECORDER_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type)) || '';
}

export default function useLocalRecording({
  baseUrl = '',
  enabled = false,
  videoStream = null,
  audioStream = null,
  interviewerAudioStream = null,
  screenStream = null,
  roomName = '',
  interviewId = '',
  sessionId = '',
  threadId = '',
  candidateId = '',
  // The MAIN hireXt session id (from the hand-off ctx). Sent with the upload so
  // the studio backend can write the recording link back to hirext.in itself.
  mainSessionId = '',
} = {}) {
  const [isRecording, setIsRecording] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [recordingUrl, setRecordingUrl] = useState(null);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [error, setError] = useState(null);

  const recorderRef = useRef(null);
  const audioContextRef = useRef(null);
  const destinationRef = useRef(null);
  const mixedStreamRef = useRef(null);
  const chunksRef = useRef([]);
  const startedRef = useRef(false);
  const stoppingRef = useRef(false);
  const uploadPromiseRef = useRef(null);
  const resolveUploadRef = useRef(null);
  const connectedSourcesRef = useRef([]);
  const remoteTracksRef = useRef(new Set());
  const recordedVideoTrackRef = useRef(null);
  const roomCleanupRef = useRef(null);
  const metadataRef = useRef({});

  const screenVideoElRef = useRef(null);
  const cameraVideoElRef = useRef(null);
  const canvasRef = useRef(null);
  const compositeRafRef = useRef(null);
  const compositeStreamRef = useRef(null);
  const annotatedFrameRef = useRef(null);
  const annotatedFrameLoadingRef = useRef(false);

  metadataRef.current = {
    baseUrl,
    roomName: roomName || interviewId || sessionId || 'interview',
    interviewId,
    sessionId,
    candidateId,
    mainSessionId,
  };

  const disconnectAudioStream = useCallback((stream) => {
    if (!stream) return;
    const remaining = [];
    connectedSourcesRef.current.forEach((entry) => {
      if (entry.stream !== stream && !stream.getTracks().includes(entry.track)) {
        remaining.push(entry);
        return;
      }
      try {
        entry.source.disconnect();
      } catch {}
      entry.track?.removeEventListener?.('ended', entry.handleEnded);
    });
    connectedSourcesRef.current = remaining;
  }, []);

  const connectAudioStream = useCallback((stream) => {
    const audioTracks = stream?.getAudioTracks?.() || [];
    if (!audioTracks.length) return;

    if (!audioContextRef.current || !destinationRef.current) {
      const AudioContextClass = typeof window !== 'undefined'
        ? (window.AudioContext || window.webkitAudioContext)
        : null;
      if (!AudioContextClass || !AudioContextClass.prototype?.createMediaStreamDestination) return;
      try {
        const context = new AudioContextClass();
        const destination = context.createMediaStreamDestination();
        audioContextRef.current = context;
        destinationRef.current = destination;
      } catch {
        return;
      }
    }

    const context = audioContextRef.current;
    const destination = destinationRef.current;
    if (context.state === 'suspended') void context.resume();

    audioTracks.forEach((track) => {
      if (connectedSourcesRef.current.some((entry) => entry.track === track)) return;
      try {
        const wrapper = new MediaStream([track]);
        const source = context.createMediaStreamSource(wrapper);
        source.connect(destination);
        const handleEnded = () => disconnectAudioStream(wrapper);
        track.addEventListener?.('ended', handleEnded);
        connectedSourcesRef.current.push({ stream: wrapper, track, source, handleEnded });
      } catch {}
    });
  }, [disconnectAudioStream]);

  const addRemoteTrack = useCallback((track) => {
    const mediaTrack = track?.mediaStreamTrack || track;
    if (!mediaTrack || mediaTrack.kind !== 'audio') return;
    remoteTracksRef.current.add(track);
    connectAudioStream(new MediaStream([mediaTrack]));
  }, [connectAudioStream]);

  const removeRemoteTrack = useCallback((track) => {
    if (!track) return;
    const mediaTrack = track.mediaStreamTrack || track;
    remoteTracksRef.current.delete(track);
    disconnectAudioStream(new MediaStream([mediaTrack]));
  }, [disconnectAudioStream]);

  const attachRoom = useCallback((room) => {
    roomCleanupRef.current?.();
    if (!room) return () => {};

    const isMediaTrack = (value) => Boolean(
      value
      && typeof value === 'object'
      && value.kind === 'audio'
      && (value.mediaStreamTrack || typeof value.getSettings === 'function'),
    );

    const collectAudioTracks = (participant) => {
      const tracks = [];
      participant.audioTracks?.forEach?.((entry) => {
        const track = entry?.audioTrack || entry?.track;
        if (isMediaTrack(track) && track.kind === 'audio') tracks.push(track);
      });
      participant.trackPublications?.forEach?.((publication) => {
        const track = publication?.audioTrack || publication?.track;
        if (isMediaTrack(track) && track.kind === 'audio') tracks.push(track);
      });
      return tracks;
    };

    room.remoteParticipants?.forEach?.((participant) => {
      collectAudioTracks(participant).forEach((track) => addRemoteTrack(track));
    });

    const onTrackSubscribed = (track) => addRemoteTrack(track);
    const onTrackUnsubscribed = (track) => removeRemoteTrack(track);
    room.on?.('trackSubscribed', onTrackSubscribed);
    room.on?.('trackUnsubscribed', onTrackUnsubscribed);

    const cleanup = () => {
      room.off?.('trackSubscribed', onTrackSubscribed);
      room.off?.('trackUnsubscribed', onTrackUnsubscribed);
      if (roomCleanupRef.current === cleanup) roomCleanupRef.current = null;
    };
    roomCleanupRef.current = cleanup;
    return cleanup;
  }, [addRemoteTrack, removeRemoteTrack]);

  const releaseAudioGraph = useCallback(() => {
    connectedSourcesRef.current.forEach((entry) => {
      try {
        entry.source.disconnect();
      } catch {}
      entry.track?.removeEventListener?.('ended', entry.handleEnded);
    });
    connectedSourcesRef.current = [];
    destinationRef.current?.stream?.getTracks().forEach((track) => track.stop());
    recordedVideoTrackRef.current?.stop?.();
    recordedVideoTrackRef.current = null;
    if (compositeRafRef.current) {
      cancelAnimationFrame(compositeRafRef.current);
      compositeRafRef.current = null;
    }
    compositeStreamRef.current?.getTracks?.().forEach((track) => track.stop?.());
    compositeStreamRef.current = null;
    if (screenVideoElRef.current) {
      try { screenVideoElRef.current.pause(); } catch {}
      screenVideoElRef.current.srcObject = null;
      screenVideoElRef.current = null;
    }
    if (cameraVideoElRef.current) {
      try { cameraVideoElRef.current.pause(); } catch {}
      cameraVideoElRef.current.srcObject = null;
      cameraVideoElRef.current = null;
    }
    canvasRef.current = null;
    const context = audioContextRef.current;
    if (context && context.state !== 'closed') void context.close();
    audioContextRef.current = null;
    destinationRef.current = null;
    mixedStreamRef.current = null;
  }, []);

  const releaseComposite = useCallback(() => {
    if (compositeRafRef.current) {
      cancelAnimationFrame(compositeRafRef.current);
      compositeRafRef.current = null;
    }
    compositeStreamRef.current?.getTracks?.().forEach((track) => track.stop?.());
    compositeStreamRef.current = null;
    if (screenVideoElRef.current) {
      try { screenVideoElRef.current.pause(); } catch {}
      screenVideoElRef.current.srcObject = null;
      screenVideoElRef.current = null;
    }
    if (cameraVideoElRef.current) {
      try { cameraVideoElRef.current.pause(); } catch {}
      cameraVideoElRef.current.srcObject = null;
      cameraVideoElRef.current = null;
    }
    canvasRef.current = null;
  }, []);

  const clearAnnotatedFrame = useCallback(() => {
    const current = annotatedFrameRef.current;
    if (current?.url) URL.revokeObjectURL(current.url);
    annotatedFrameRef.current = null;
  }, []);

  const loadAnnotatedFrame = useCallback(async () => {
    if (!baseUrl || !sessionId || annotatedFrameLoadingRef.current) return;
    annotatedFrameLoadingRef.current = true;
    try {
      const response = await fetch(
        `${baseUrl.replace(/\/$/, '')}/api/proctor/live-frame/${encodeURIComponent(sessionId)}`,
        { cache: 'no-store' },
      );
      if (!response.ok) return;
      const blob = await response.blob();
      if (!blob.size) return;
      const url = URL.createObjectURL(blob);
      const image = new window.Image();
      image.onload = () => {
        const previous = annotatedFrameRef.current;
        annotatedFrameRef.current = { image, url };
        if (previous?.url) URL.revokeObjectURL(previous.url);
      };
      image.onerror = () => URL.revokeObjectURL(url);
      image.src = url;
    } catch {
      // Keep the last good annotated frame.
    } finally {
      annotatedFrameLoadingRef.current = false;
    }
  }, [baseUrl, sessionId]);

  useEffect(() => {
    if (!enabled || !sessionId || !baseUrl) {
      clearAnnotatedFrame();
      return undefined;
    }
    let cancelled = false;
    const tick = () => {
      if (!cancelled) void loadAnnotatedFrame();
    };
    tick();
    const timer = window.setInterval(tick, 100);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      clearAnnotatedFrame();
    };
  }, [baseUrl, clearAnnotatedFrame, enabled, loadAnnotatedFrame, sessionId]);

  const ensureVideoElement = useCallback((stream) => {
    if (!stream) return null;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.srcObject = stream;
    const playPromise = video.play?.();
    if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
    return video;
  }, []);

  const buildCompositeStream = useCallback((screen, camera) => {
    const screenTrack = getFirstTrack(screen, 'video');
    if (!screenTrack) return null;
    const cameraTrack = getFirstTrack(camera, 'video');

    const screenVideo = ensureVideoElement(screen);
    const cameraVideo = cameraTrack ? ensureVideoElement(camera) : null;
    screenVideoElRef.current = screenVideo;
    cameraVideoElRef.current = cameraVideo;

    // Adaptive canvas: match the screen's aspect ratio, capped at 1080p, so the
    // screen is not hard-downscaled to 720p and text stays crisp.
    const MAX_W = 1920;
    const MAX_H = 1080;
    let srcW = 0;
    let srcH = 0;
    try {
      const settings = screenTrack.getSettings ? screenTrack.getSettings() : {};
      srcW = settings.width || screenVideo.videoWidth || 0;
      srcH = settings.height || screenVideo.videoHeight || 0;
    } catch {
      srcW = 0;
      srcH = 0;
    }
    if (!srcW || !srcH) {
      srcW = 1920;
      srcH = 1080;
    }
    const fit = Math.min(1, MAX_W / srcW, MAX_H / srcH);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(2, Math.round((srcW * fit) / 2) * 2);
    canvas.height = Math.max(2, Math.round((srcH * fit) / 2) * 2);
    canvasRef.current = canvas;
    const ctx = canvas.getContext('2d');

    // Returns the letterboxed draw rect for a source inside a panel so the
    // normalized face_box (relative to the camera frame) maps exactly onto it.
    const fitRect = (source, dx, dy, dw, dh) => {
      const vw = source.videoWidth || source.naturalWidth || source.width;
      const vh = source.videoHeight || source.naturalHeight || source.height;
      if (!vw || !vh) return { x: dx, y: dy, w: dw, h: dh };
      const scale = Math.min(dw / vw, dh / vh);
      const drawW = vw * scale;
      const drawH = vh * scale;
      return { x: dx + (dw - drawW) / 2, y: dy + (dh - drawH) / 2, w: drawW, h: drawH };
    };

    const drawPanel = (source, dx, dy, dw, dh) => {
      ctx.fillStyle = '#000';
      ctx.fillRect(dx, dy, dw, dh);
      if (!source || source.readyState < 2 || !source.videoWidth) return null;
      const r = fitRect(source, dx, dy, dw, dh);
      ctx.drawImage(source, r.x, r.y, r.w, r.h);
      return r;
    };

    const drawImagePanel = (source, dx, dy, dw, dh) => {
      ctx.fillStyle = '#000';
      ctx.fillRect(dx, dy, dw, dh);
      if (!source) return null;
      const r = fitRect(source, dx, dy, dw, dh);
      ctx.drawImage(source, r.x, r.y, r.w, r.h);
      return r;
    };

    const draw = () => {
      const W = canvas.width;
      const H = canvas.height;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);

      // Left 72%: candidate screen recording.
      const leftW = Math.round(W * 0.72);
      drawPanel(screenVideo, 0, 0, leftW, H);

      // Right column (28%): top = clean webcam, bottom = engine-annotated webcam.
      const rightX = leftW;
      const rightW = W - leftW;
      const halfH = Math.floor(H / 2);

      drawPanel(cameraVideo, rightX, 0, rightW, halfH);

      // Bottom-right: the engine's real annotated camera frame. The engine
      // already burns in the green face box, face labels, eye/iris landmarks,
      // score, flags and status text, so no detection logic is duplicated here.
      const annotated = annotatedFrameRef.current;
      if (annotated?.image?.complete && annotated.image.naturalWidth > 0) {
        drawImagePanel(annotated.image, rightX, halfH, rightW, halfH);
      } else {
        // Fallback while the first annotated frame is loading.
        drawPanel(cameraVideo, rightX, halfH, rightW, halfH);
      }

      // Panel dividers.
      ctx.strokeStyle = '#111';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(leftW, 0);
      ctx.lineTo(leftW, H);
      ctx.moveTo(rightX, halfH);
      ctx.lineTo(W, halfH);
      ctx.stroke();

      compositeRafRef.current = requestAnimationFrame(draw);
    };
    compositeRafRef.current = requestAnimationFrame(draw);

    const compositeStream = canvas.captureStream(30);
    compositeStreamRef.current = compositeStream;
    return compositeStream;
  }, [ensureVideoElement]);

  const startRecording = useCallback(() => {
    if (!enabled || startedRef.current || stoppingRef.current) return;
    if (typeof MediaRecorder === 'undefined') {
      setError('Recording is not supported in this browser.');
      return;
    }
    const videoTrack = getFirstTrack(videoStream, 'video');
    const micTrack = getFirstTrack(audioStream, 'audio');
    if (!micTrack) {
      console.warn('[REC] waiting for the microphone', { hasVideo: !!videoTrack, enabled });
      setError('Recording needs the microphone to be enabled.');
      return;
    }
    if (micTrack.readyState !== 'live' || (videoTrack && videoTrack.readyState !== 'live')) {
      console.info('[REC] tracks not live yet', {
        video: videoTrack ? videoTrack.readyState : 'none',
        mic: micTrack.readyState,
      });
      return;
    }
    // Audio-only is better than losing the recording entirely when the camera
    // is off or its track is unavailable.
    if (!videoTrack) console.info('[REC] no video track — recording audio only');

    connectAudioStream(audioStream);
    connectAudioStream(interviewerAudioStream);
    remoteTracksRef.current.forEach((track) => {
      const mediaTrack = track.mediaStreamTrack || track;
      connectAudioStream(new MediaStream([mediaTrack]));
    });

    const recordedVideoTrack = videoTrack.clone?.() || videoTrack;

    // Prefer the interview screen (with candidate camera as picture-in-picture)
    // when screen sharing is active; otherwise record the camera only.
    const screenTrack = getFirstTrack(screenStream, 'video');
    let recordedVideoTrackOut = recordedVideoTrack;
    if (screenTrack && screenTrack.readyState === 'live') {
      const compositeStream = buildCompositeStream(screenStream, videoStream);
      const compositeTrack = compositeStream?.getVideoTracks?.()[0];
      if (compositeTrack) {
        recordedVideoTrackOut = compositeTrack;
      } else {
        releaseComposite();
      }
    }
    console.info(
      '[REC] start',
      JSON.stringify({
        hasScreen: Boolean(screenTrack && screenTrack.readyState === 'live'),
        hasCamera: Boolean(videoTrack),
        hasMic: Boolean(micTrack),
        composite: recordedVideoTrackOut !== recordedVideoTrack,
      }),
    );

    const mixedStream = new MediaStream();
    mixedStream.addTrack(recordedVideoTrackOut);
    if (recordedVideoTrackOut !== recordedVideoTrack) {
      recordedVideoTrackRef.current = recordedVideoTrackOut;
    } else {
      recordedVideoTrackRef.current = recordedVideoTrack;
    }
    destinationRef.current?.stream?.getAudioTracks().forEach((track) => mixedStream.addTrack(track));
    if (!mixedStream.getAudioTracks().length) {
      releaseComposite();
      return;
    }

    const mimeType = pickRecorderMimeType();
    let recorder;
    try {
      recorder = mimeType
        ? new MediaRecorder(mixedStream, {
          mimeType,
          videoBitsPerSecond: (() => {
            const c = canvasRef.current;
            const vw = c?.width || 1280;
            const vh = c?.height || 720;
            return Math.min(
              12_000_000,
              Math.max(4_000_000, Math.round((vw * vh * 30 * 0.1) / 1_000_000) * 1_000_000),
            );
          })(),
          audioBitsPerSecond: 128_000,
        })
        : new MediaRecorder(mixedStream);
    } catch (error) {
      releaseComposite();
      setError(error?.message || 'Recording could not be started.');
      return;
    }

    chunksRef.current = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onerror = (event) => {
      releaseComposite();
      setError(event?.error?.message || 'Recording failed in this browser.');
    };

    try {
      recorder.start(5000);
    } catch (error) {
      releaseComposite();
      setError(error?.message || 'Recording could not be started.');
      return;
    }

    recorderRef.current = recorder;
    mixedStreamRef.current = mixedStream;
    startedRef.current = true;
    setIsRecording(true);
    setError(null);
  }, [
    audioStream,
    buildCompositeStream,
    connectAudioStream,
    enabled,
    interviewerAudioStream,
    releaseComposite,
    screenStream,
    videoStream,
  ]);

  const clearRecording = useCallback(() => {
    setRecordingUrl(null);
    setError(null);
  }, []);

  const stopAndUpload = useCallback(async () => {
    if (uploadPromiseRef.current) return uploadPromiseRef.current;
    const recorder = recorderRef.current;
    if (!recorder || !startedRef.current) return null;

    stoppingRef.current = true;
    setIsUploading(true);

    uploadPromiseRef.current = new Promise((resolve) => {
      resolveUploadRef.current = resolve;
      let finalized = false;
      let stopTimer = null;

      const finalize = async () => {
        if (finalized) return;
        finalized = true;
        if (stopTimer) clearTimeout(stopTimer);
        try {
          const mimeType = recorder.mimeType || 'video/webm';
          const blob = new Blob(chunksRef.current, { type: mimeType });
          chunksRef.current = [];
          if (!blob.size) {
            setError('Recording was empty.');
            resolve(null);
            return;
          }
          const metadata = metadataRef.current;
          const form = new FormData();
          const label = metadata.roomName || metadata.interviewId || metadata.sessionId || 'interview';
          form.append('file', blob, `${label}-${Date.now()}.${extensionForMimeType(mimeType)}`);
          form.append('roomName', label);
          if (metadata.interviewId) form.append('interviewId', metadata.interviewId);
          if (metadata.sessionId) form.append('sessionId', metadata.sessionId);
          if (metadata.candidateId) form.append('candidateId', metadata.candidateId);
          if (metadata.mainSessionId) form.append('mainSessionId', metadata.mainSessionId);

          setUploadPercent(0);
          const result = await new Promise((resolveUpload, rejectUpload) => {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', `${String(metadata.baseUrl).replace(/\/$/, '')}/api/recordings/upload`);
            // Real progress, straight from the browser's upload bytes.
            xhr.upload.onprogress = (event) => {
              if (!event.lengthComputable) return;
              const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
              setUploadPercent(pct);
            };
            xhr.onload = () => {
              if (xhr.status >= 200 && xhr.status < 300) {
                try {
                  resolveUpload(JSON.parse(xhr.responseText || '{}'));
                } catch {
                  resolveUpload({});
                }
                return;
              }
              let detail = `Upload failed (${xhr.status})`;
              try {
                const body = JSON.parse(xhr.responseText || '{}');
                if (body.detail) detail = body.detail;
              } catch {}
              rejectUpload(new Error(detail));
            };
            xhr.onerror = () => rejectUpload(new Error('Upload failed (network)'));
            xhr.ontimeout = () => rejectUpload(new Error('Upload timed out'));
            xhr.timeout = 300000;
            xhr.send(form);
          });
          setUploadPercent(100);
          const recordingPath = result.recordingUrl || result.url || '';
          const base = String(metadata.baseUrl || '').replace(/\/$/, '');
          let absoluteRecordingUrl = recordingPath;
          if (recordingPath) {
            try {
              absoluteRecordingUrl = new URL(
                recordingPath,
                base ? `${base}/` : window.location.origin,
              ).toString();
            } catch {}
          }
          setRecordingUrl(absoluteRecordingUrl || null);
          console.info('[REC] uploaded', recordingPath || '(no url)');
          resolve(result);
        } catch (uploadError) {
          console.error('[REC] upload failed', uploadError);
          setError(uploadError.message || 'Recording upload failed.');
          resolve(null);
        } finally {
          releaseAudioGraph();
          recorderRef.current = null;
          startedRef.current = false;
          stoppingRef.current = false;
          setIsRecording(false);
          setIsUploading(false);
          resolveUploadRef.current = null;
          uploadPromiseRef.current = null;
        }
      };

      recorder.onstop = () => void finalize();
      // Some browsers never fire `stop` for MediaRecorder; never block exit.
      stopTimer = setTimeout(() => void finalize(), 8000);
      if (recorder.state !== 'inactive') recorder.stop();
      else void finalize();
    });

    return uploadPromiseRef.current;
  }, [releaseAudioGraph]);

  const captureAnnotatedCameraSnapshot = useCallback(async ({
    at = '',
    type = '',
    label = '',
    detail = '',
  } = {}) => {
    const canvas = canvasRef.current;
    if (!canvas || !baseUrl || !roomName) return null;
    const width = canvas.width;
    const height = canvas.height;
    const leftWidth = Math.round(width * 0.72);
    const rightWidth = width - leftWidth;
    const halfHeight = Math.floor(height / 2);
    if (rightWidth <= 0 || halfHeight <= 0) return null;
    const shot = document.createElement('canvas');
    shot.width = rightWidth;
    shot.height = halfHeight;
    const context = shot.getContext('2d');
    if (!context) return null;
    context.drawImage(
      canvas,
      leftWidth,
      halfHeight,
      rightWidth,
      halfHeight,
      0,
      0,
      rightWidth,
      halfHeight,
    );
    const blob = await new Promise((resolve) => {
      shot.toBlob(resolve, 'image/jpeg', 0.86);
    });
    if (!blob) return null;
    const form = new FormData();
    form.append('session_id', sessionId || '');
    form.append('thread_id', threadId || '');
    form.append('candidate_id', candidateId || '');
    form.append('room_name', roomName || '');
    form.append('at', String(at || ''));
    form.append('type', String(type || ''));
    form.append('label', String(label || ''));
    form.append('detail', String(detail || ''));
    form.append('image', blob, `proctor-camera-${Date.now()}.jpg`);
    try {
      const response = await fetch(
        `${baseUrl.replace(/\/$/, '')}/api/proctor/camera-snapshot`,
        { method: 'POST', body: form },
      );
      if (!response.ok) return null;
      return await response.json().catch(() => null);
    } catch {
      return null;
    }
  }, [baseUrl, candidateId, roomName, sessionId, threadId]);

  useEffect(() => {
    startRecording();
  }, [startRecording]);

  useEffect(() => {
    if (!enabled) return undefined;
    // Keep trying until the recorder is running (or we are stopping). Covers the
    // case where the camera/mic track is not live on the first attempt.
    const timer = setInterval(() => {
      if (!startedRef.current && !stoppingRef.current) startRecording();
    }, 1500);
    return () => clearInterval(timer);
  }, [enabled, startRecording]);

  useEffect(() => {
    if (startedRef.current) connectAudioStream(audioStream);
  }, [audioStream, connectAudioStream]);

  useEffect(() => {
    if (startedRef.current) connectAudioStream(interviewerAudioStream);
  }, [connectAudioStream, interviewerAudioStream]);

  useEffect(() => {
    if (!enabled && startedRef.current) void stopAndUpload();
  }, [enabled, stopAndUpload]);

  useEffect(() => () => {
    roomCleanupRef.current?.();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.stop();
    }
    releaseAudioGraph();
  }, [releaseAudioGraph]);

  return {
    isRecording,
    isUploading,
    uploadPercent,
    recordingUrl,
    error,
    attachRoom,
    stopAndUpload,
    clearRecording,
    captureAnnotatedCameraSnapshot,
  };
}
