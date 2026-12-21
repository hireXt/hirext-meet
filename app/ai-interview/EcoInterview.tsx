'use client';

import * as React from 'react';
import {
  LiveKitRoom,
  RoomAudioRenderer,
  useConnectionState,
  useIsSpeaking,
  useLocalParticipant,
  useMultibandTrackVolume,
  useParticipants,
  useRoomContext,
  useTracks,
  useTranscriptions,
  useVoiceAssistant,
  VideoTrack,
  type TrackReferenceOrPlaceholder,
} from '@livekit/components-react';
import {
  ConnectionState,
  createLocalTracks,
  LocalAudioTrack,
  LocalVideoTrack,
  RoomEvent,
  Track,
} from 'livekit-client';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import toast from 'react-hot-toast';
import { BackgroundBeams } from '@/components/ui/background-beams';
import { WavyBackground } from '@/components/ui/wavy-background';
import { TextGenerateEffect } from '@/components/ui/text-generate-effect';
import { playSpeakerTestSound } from '@/lib/audioTest';
import { LiveKitVoiceNoiseProcessor } from '@/lib/audioNoiseFilter';
import { BrandLogo } from '@/lib/ailink/BrandLogo';
import { isMobileBrowser } from '@/lib/device';
import { useInterviewRecorder } from '@/lib/useInterviewRecorder';
import {
  CameraIcon,
  CameraOffIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  CopyIcon,
  ExpandIcon,
  MicIcon,
  MicOffIcon,
  MoreIcon,
  PhoneOffIcon,
  ScreenShareIcon,
  SettingsIcon,
  ShieldCheckIcon,
  ShrinkIcon,
  UsersIcon,
  VolumeIcon,
  WarningIcon,
} from '@/lib/ailink/icons';
import './tailwind.css';

export interface EcoInterviewProps {
  liveKitUrl: string;
  token: string;
  candidateName?: string;
  isNameFixed?: boolean;
  resultBase?: string;
  /** Main-app interview session id (when the room name is an iv3-prefixed room). */
  sessionId?: string;
  interviewTitle?: string;
  companyName?: string;
  /**
   * Short-lived token minted by the API with the join URL. Its presence is what
   * switches the candidate-side recorder on — no token means the server has it
   * disabled, and the room shows no recording affordance at all.
   */
  recordToken?: string;
}

/**
 * Rough spoken length of a line, used to pace the transcript typing against the
 * voice instead of a fixed rate. 150wpm is a normal interview pace, so the text
 * and the audio finish at roughly the same moment instead of drifting apart on
 * long lines.
 */
const estimateSpeechMs = (text: string): number =>
  Math.max(900, (text.length / ((150 / 60) * 5)) * 1000);

const ECO_IDENTITY = 'eco-avatar';
// How long a candidate's client waits for LiveKit to recover after a transient
// drop (having already seen a reconnect attempt) before showing the concluded
// screen. Long enough to ride out a Wi-Fi handover, short enough not to strand
// someone whose network is genuinely gone.
const RECONNECT_GRACE_MS = 20000;

/**
 * Quick-pick reasons for the required suggestion box, shown only when the
 * candidate rates below 5 stars. Picking one writes it into the box so a
 * suggestion is
 * always achievable in two taps, while the box stays free-text and mandatory —
 * the API rejects an empty suggestion (min 1 char), so this is a shortcut, not
 * a way around the requirement.
 */
const NEGATIVE_REASONS = [
  'Audio kept cutting out or breaking',
  "Interviewer didn't know the role or subject well",
  'Questions were unclear or badly structured',
  'Too easy / did not reflect the role',
];

const EASE = [0.22, 1, 0.36, 1] as const;

/**
 * Hand the candidate back to the window that opened MeeXt and close this tab.
 *
 * MeeXt runs on a different origin from the web client, so the opener cannot be
 * navigated directly — the browser blocks cross-origin writes to it. The web
 * client already implements the receiving half of this handshake
 * (lib/interviewRedirect.ts, useInterviewReportRedirect): it listens for a
 * "hxt-interview-concluded" message, closes the popup it spawned, and moves
 * itself to the report URL, accepting it only when it is on its own origin.
 *
 * So the sequence is: post the message, focus the opener so it comes forward,
 * then close. The opener both raises itself and performs the navigation.
 *
 * The self-redirect is the fallback for when this tab was opened by hand rather
 * than by window.open (browsers refuse window.close() on a window the script
 * did not open). It only runs if the tab survived, so it never fights the
 * handshake.
 */
function returnToOpener(reportHref: string) {
  if (typeof window === 'undefined') return;
  const opener = window.opener as Window | null;

  if (opener && !opener.closed && reportHref) {
    try {
      // targetOrigin MUST be the RECEIVER's origin (the web client's), not ours
      // — postMessage silently discards the message on a mismatch. The report
      // URL is built from FRONTEND_URL, which is that same origin, so derive it
      // from the href rather than guessing.
      const targetOrigin = new URL(reportHref).origin;
      opener.postMessage({ type: 'hxt-interview-concluded', url: reportHref }, targetOrigin);
      opener.focus();
      window.close();
      // Still rendering? close() was a no-op — take the candidate to the report
      // ourselves rather than stranding them on the concluded screen.
      window.setTimeout(() => {
        if (!window.closed) window.location.href = reportHref;
      }, 120);
      return;
    } catch {
      /* fall through to the self-redirect below */
    }
  }

  window.location.href = reportHref;
}

/**
 * Where to send the candidate: the web client's own result page, which renders
 * the feedback form for any interview not answered here. Skipping in MeeXt
 * therefore hands them back to the form they started from rather than losing it.
 */
const DEFAULT_RESULT_BASE = 'https://hirext.in';

function resultPageUrl(resultBase: string | undefined, sessionId: string) {
  // Always resolve to the main app's report page: fall back to hirext.in when
  // the join link did not carry a resultBase, so "Skip" can never dead-end on
  // the concluded screen.
  const base = ((resultBase || '').trim() || DEFAULT_RESULT_BASE).replace(/\/+$/, '');
  if (!sessionId) return '';
  return `${base}/mock-interviews/result/${encodeURIComponent(sessionId)}`;
}

function fmt(secs: number) {
  const m = Math.floor(secs / 60)
    .toString()
    .padStart(2, '0');
  const s = Math.floor(secs % 60)
    .toString()
    .padStart(2, '0');
  return `${m}:${s}`;
}

function getInitials(name?: string) {
  if (!name || !name.trim()) return 'U';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function useClickOutside(
  ref: React.RefObject<HTMLElement | null>,
  active: boolean,
  onClose: () => void,
) {
  React.useEffect(() => {
    if (!active) return;
    const handler = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [ref, active, onClose]);
}

// ────────────────────────────────────────────────────────────────────────────
// Custom SVG Icons for Closed Captions & Download
// ────────────────────────────────────────────────────────────────────────────
function ClosedCaptionsIcon({
  size = 18,
  ...props
}: React.SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M10 9.5a2 2 0 0 0-2 2v1a2 2 0 0 0 2 2" />
      <path d="M16 9.5a2 2 0 0 0-2 2v1a2 2 0 0 0 2 2" />
    </svg>
  );
}

function DownloadIcon({ size = 18, ...props }: React.SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Pre-Join Screen (Dark Eco Green Room)
// ────────────────────────────────────────────────────────────────────────────
interface EcoPreJoinProps {
  defaultUsername?: string;
  isNameFixed?: boolean;
  interviewTitle: string;
  companyName: string;
  /** This device can record the interview (desktop browser + server enabled). */
  recordingAvailable?: boolean;
  onJoin: (
    tracks: Awaited<ReturnType<typeof createLocalTracks>>,
    username: string,
    choices: {
      videoEnabled: boolean;
      audioEnabled: boolean;
      videoDeviceId?: string;
      audioDeviceId?: string;
    },
    frozenFrame: string | null,
    screenStream: MediaStream | null,
  ) => void;
}

function EcoPreJoin({
  defaultUsername = '',
  isNameFixed = false,
  interviewTitle,
  companyName,
  recordingAvailable = false,
  onJoin,
}: EcoPreJoinProps) {
  const [username, setUsername] = React.useState(defaultUsername);
  const [videoEnabled, setVideoEnabled] = React.useState(true);
  const [audioEnabled, setAudioEnabled] = React.useState(true);
  const [joining, setJoining] = React.useState(false);
  const screenShareSupported = React.useMemo(
    () =>
      !isMobileBrowser() &&
      typeof navigator !== 'undefined' &&
      !!navigator.mediaDevices?.getDisplayMedia,
    [],
  );
  const [screenStream, setScreenStream] = React.useState<MediaStream | null>(null);
  const [screenReady, setScreenReady] = React.useState(false);
  const [screenStarting, setScreenStarting] = React.useState(false);
  const screenStreamRef = React.useRef<MediaStream | null>(null);
  const screenHandedOffRef = React.useRef(false);
  React.useEffect(() => {
    return () => {
      if (!screenHandedOffRef.current) {
        screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);
  // Snapshot of the last preview frame. Joining stops the preview stream so the
  // camera driver can be re-acquired for the real LiveKit tracks, which leaves
  // the <video> black for a moment. Showing the frozen frame over it keeps the
  // candidate looking at themselves through the handoff instead of at a flash of
  // black.
  const [poster, setPoster] = React.useState<string | null>(null);

  const [videoDevices, setVideoDevices] = React.useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = React.useState<MediaDeviceInfo[]>([]);
  const [speakerDevices, setSpeakerDevices] = React.useState<MediaDeviceInfo[]>([]);
  const [selectedVideoId, setSelectedVideoId] = React.useState<string>('');
  const [selectedAudioId, setSelectedAudioId] = React.useState<string>('');
  const [selectedSpeakerId, setSelectedSpeakerId] = React.useState<string>('');

  const [micLevel, setMicLevel] = React.useState(0);
  const [testPlaying, setTestPlaying] = React.useState(false);
  const [permissionError, setPermissionError] = React.useState<string | null>(null);

  const videoRef = React.useRef<HTMLVideoElement>(null);
  const mediaStreamRef = React.useRef<MediaStream | null>(null);
  const audioContextRef = React.useRef<AudioContext | null>(null);
  const analyserRef = React.useRef<AnalyserNode | null>(null);
  const animFrameRef = React.useRef<number>(0);

  // Enumerate devices & start initial preview
  const startPreview = React.useCallback(
    async (vId?: string, aId?: string) => {
      try {
        if (mediaStreamRef.current) {
          mediaStreamRef.current.getTracks().forEach((t) => t.stop());
        }

        const constraints: MediaStreamConstraints = {
          video: videoEnabled
            ? vId
              ? { deviceId: { exact: vId } }
              : { facingMode: 'user' }
            : false,
          audio: audioEnabled ? (aId ? { deviceId: { exact: aId } } : true) : false,
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        mediaStreamRef.current = stream;
        setPermissionError(null);

        if (videoRef.current && videoEnabled) {
          videoRef.current.srcObject = stream;
        }

        // Setup microphone meter
        if (audioEnabled) {
          const audioTrack = stream.getAudioTracks()[0];
          if (audioTrack) {
            const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
            audioContextRef.current = ctx;
            const src = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 64;
            src.connect(analyser);
            analyserRef.current = analyser;

            const data = new Uint8Array(analyser.frequencyBinCount);
            const check = () => {
              if (!analyserRef.current) return;
              analyserRef.current.getByteFrequencyData(data);
              let sum = 0;
              for (let i = 0; i < data.length; i++) sum += data[i];
              const avg = sum / data.length;
              setMicLevel(Math.min(100, Math.round(avg * 1.6)));
              animFrameRef.current = requestAnimationFrame(check);
            };
            animFrameRef.current = requestAnimationFrame(check);
          }
        } else {
          setMicLevel(0);
        }

        // Enumerate devices
        const devs = await navigator.mediaDevices.enumerateDevices();
        const vDevs = devs.filter((d) => d.kind === 'videoinput');
        const aDevs = devs.filter((d) => d.kind === 'audioinput');
        const sDevs = devs.filter((d) => d.kind === 'audiooutput');

        setVideoDevices(vDevs);
        setAudioDevices(aDevs);
        setSpeakerDevices(sDevs);

        if (!selectedVideoId && vDevs[0]) setSelectedVideoId(vDevs[0].deviceId);
        if (!selectedAudioId && aDevs[0]) setSelectedAudioId(aDevs[0].deviceId);
        if (!selectedSpeakerId && sDevs[0]) setSelectedSpeakerId(sDevs[0].deviceId);
      } catch (err: any) {
        console.warn('PreJoin media error:', err);
        setPermissionError(
          err.name === 'NotAllowedError'
            ? 'Camera and microphone permissions were denied. Please grant permission in your browser.'
            : 'Could not access camera or microphone. Please verify they are connected.',
        );
      }
    },
    [videoEnabled, audioEnabled, selectedVideoId, selectedAudioId, selectedSpeakerId],
  );

  React.useEffect(() => {
    startPreview();
    return () => {
      cancelAnimationFrame(animFrameRef.current);
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close().catch(() => {});
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, [startPreview]);

  const handleToggleCam = () => {
    if (videoEnabled) {
      toast.error('Camera is required for the interview. Use the camera dropdown to switch cameras.');
      return;
    }
    setVideoEnabled(true);
  };

  const handleToggleMic = () => {
    if (audioEnabled) {
      toast.error('Microphone is required for the interview and cannot be turned off.');
      return;
    }
    setAudioEnabled(true);
  };

  const startScreenShare = async () => {
    if (!screenShareSupported || screenStarting) return;
    setScreenStarting(true);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('No screen track selected');
      track.addEventListener('ended', () => {
        if (screenHandedOffRef.current) return; // in-room warning handles this
        setScreenReady(false);
        setScreenStream(null);
        screenStreamRef.current = null;
        toast.error('Screen sharing stopped — screen sharing is required before joining.');
      });
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = stream;
      setScreenStream(stream);
      setScreenReady(true);
      toast.success('Screen sharing ready');
    } catch {
      toast.error('Screen sharing is required. Please choose a screen or window to share.');
    } finally {
      setScreenStarting(false);
    }
  };

  const handlePlaySpeakerTone = async () => {
    if (testPlaying) return;
    setTestPlaying(true);
    try {
      await playSpeakerTestSound(selectedSpeakerId);
      toast.success('Speaker test tone played');
    } catch {
      toast.error('Could not play test tone');
    } finally {
      setTestPlaying(false);
    }
  };

  const handleEnterInterview = async (e: React.FormEvent) => {
    e.preventDefault();
    // Enter fullscreen here, while the click is still a user gesture — the join
    // button is the last point the browser allows a fullscreen request. If it is
    // dismissed, the live view detects it and offers a re-enter prompt.
    document.documentElement.requestFullscreen?.().catch(() => undefined);
    if (!username.trim()) {
      toast.error('Please enter your name to proceed');
      return;
    }
    if (!audioEnabled) {
      toast.error('Microphone is required for the interview.');
      return;
    }
    if (!videoEnabled) {
      toast.error('Camera is required for the interview.');
      return;
    }
    if (screenShareSupported && !screenReady) {
      toast.error('Screen sharing is required before you can start the interview.');
      return;
    }
    setJoining(true);

    // Capture BEFORE the stream is stopped — after that the frame is gone.
    try {
      const v = videoRef.current;
      if (v && v.videoWidth) {
        const canvas = document.createElement('canvas');
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          setPoster(canvas.toDataURL('image/jpeg', 0.7));
        }
      }
    } catch {
      /* a missing poster is cosmetic only */
    }

    try {
      // Clean up pre-join preview and wait for camera hardware driver release
      cancelAnimationFrame(animFrameRef.current);
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close().catch(() => {});
      }
      if (mediaStreamRef.current) {
        const msts = mediaStreamRef.current.getTracks();
        msts.forEach((t) => t.stop());
        mediaStreamRef.current = null;
        await Promise.all(
          msts.map(
            (mst) =>
              new Promise<void>((resolve) => {
                if (mst.readyState === 'ended') return resolve();
                const timer = setTimeout(resolve, 1500);
                mst.addEventListener(
                  'ended',
                  () => {
                    clearTimeout(timer);
                    resolve();
                  },
                  { once: true },
                );
              }),
          ),
        ).catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 200));
      }

      // Acquire official LiveKit local tracks
      const tracks = await createLocalTracks({
        audio: audioEnabled ? { deviceId: selectedAudioId || undefined } : false,
        video: videoEnabled
          ? {
              deviceId: selectedVideoId || undefined,
              facingMode: 'user',
              resolution: { width: 1280, height: 720, frameRate: 30 },
            }
          : false,
      });

      const handoffScreen = screenShareSupported ? screenStreamRef.current : null;
      if (handoffScreen) screenHandedOffRef.current = true;
      onJoin(
        tracks,
        username.trim(),
        {
          videoEnabled,
          audioEnabled,
          videoDeviceId: selectedVideoId,
          audioDeviceId: selectedAudioId,
        },
        poster,
        handoffScreen,
      );
    } catch (err: any) {
      setJoining(false);
      toast.error(`Could not initialize camera/mic: ${err.message}`);
    }
  };

  return (
    <div className="relative isolate flex min-h-[100dvh] w-full flex-col justify-between overflow-x-hidden bg-[#0A0C10] font-sans text-white antialiased">
      {/* Ambient background lighting */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_70%_50%_at_50%_-15%,rgba(36,91,255,0.08),rgba(0,0,0,0))]" />

      {/* ── Top Header (Full Width matching Meeting Room) ── */}
      <header className="relative z-20 flex w-full shrink-0 items-center justify-between px-4 sm:px-8 py-3 backdrop-blur-xl">
        {/* Brand & Interview Session Info */}
        <div className="flex items-center gap-3">
          <img
            src="/logo.png"
            alt="HireXt Logo"
            className="h-7 w-auto object-contain select-none"
          />
          <span className="h-4 w-px bg-white/15" />

          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-white/80 max-w-[160px] sm:max-w-none truncate">
              {interviewTitle}
            </span>
          </div>
        </div>
      </header>

      {/* Main Content Area (Container matching Meeting Room) */}
      <main className="relative z-10 flex min-h-0 flex-1 flex-col justify-center px-4 sm:px-8 py-4 sm:py-6 container mx-auto w-full">
        <div className="grid w-full grid-cols-1 items-center gap-6 lg:gap-10 lg:grid-cols-12 my-auto">
          {/* Left Column: Video Viewport & Direct Controls */}
          <div className="flex flex-col gap-3 lg:col-span-7">
            <motion.div
              layoutId="eco-candidate-video"
              transition={{ duration: 0.65, ease: EASE }}
              className="relative aspect-video w-full overflow-hidden rounded-2xl bg-neutral-950 border border-white/[0.08] ring-1 ring-white/[0.05]"
            >
              {videoEnabled ? (
                <>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="h-full w-full scale-x-[-1] object-cover"
                  />
                  {poster && (
                    // Mirrored to match the video's scale-x-[-1] so the frame
                    // does not visibly flip when the poster covers it.
                    <img
                      src={poster}
                      alt=""
                      aria-hidden
                      className="absolute inset-0 h-full w-full scale-x-[-1] object-cover"
                    />
                  )}
                </>
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-b from-neutral-900/60 to-neutral-950">
                  <div className="flex h-20 w-20 items-center justify-center rounded-full bg-neutral-900 text-xl font-semibold text-white/90 border border-white/10 shadow-lg">
                    {getInitials(username || 'Candidate')}
                  </div>
                  <span className="text-xs text-white/40">Camera is off</span>
                </div>
              )}

              {/* Candidate Badge (Top-Left) */}
              <div className="absolute top-3.5 left-3.5 z-20 flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1 text-xs text-white/80 backdrop-blur-md border border-white/10">
                <span className="font-medium">{username.trim() || 'Candidate'}</span>
                <span className="text-white/40">(You)</span>
              </div>

              {/* Audio Status Pill (Top-Right) */}
              <div className="absolute top-3.5 right-3.5 z-20">
                {audioEnabled ? (
                  <div className="flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-[11px] font-medium text-emerald-400 backdrop-blur-md border border-white/10">
                    <span className="relative flex h-2 w-2 items-center justify-center">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                      <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    </span>
                    <span className="text-[10px] font-medium text-emerald-300">Mic active</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 rounded-full bg-rose-500/20 px-2.5 py-1 text-[10px] font-medium text-rose-300 backdrop-blur-md border border-rose-500/30">
                    <MicOffIcon size={11} />
                    <span>Muted</span>
                  </div>
                )}
              </div>

              {/* Floating Bottom Action Dock */}
              <div className="absolute inset-x-0 bottom-4 z-20 flex items-center justify-center pointer-events-none">
                <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-white/10 bg-neutral-950/80 px-3 py-1.5 shadow-2xl backdrop-blur-2xl">
                  <button
                    type="button"
                    onClick={handleToggleMic}
                    className={`flex h-10 w-10 items-center justify-center rounded-full transition-all active:scale-95 cursor-pointer ${
                      audioEnabled
                        ? 'bg-white/10 text-white hover:bg-white/20'
                        : 'bg-rose-500/20 text-rose-400 border border-rose-500/30 hover:bg-rose-500/30'
                    }`}
                    title={audioEnabled ? 'Mute microphone' : 'Unmute microphone'}
                  >
                    {audioEnabled ? <MicIcon size={16} /> : <MicOffIcon size={16} />}
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleCam}
                    className={`flex h-10 w-10 items-center justify-center rounded-full transition-all active:scale-95 cursor-pointer ${
                      videoEnabled
                        ? 'bg-white/10 text-white hover:bg-white/20'
                        : 'bg-rose-500/20 text-rose-400 border border-rose-500/30 hover:bg-rose-500/30'
                    }`}
                    title={videoEnabled ? 'Turn off camera' : 'Turn on camera'}
                  >
                    {videoEnabled ? <CameraIcon size={16} /> : <CameraOffIcon size={16} />}
                  </button>

                  <div className="h-4 w-px bg-white/15 mx-1" />

                  <button
                    type="button"
                    onClick={handlePlaySpeakerTone}
                    disabled={testPlaying}
                    className="flex h-10 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium text-white/80 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                    title="Test speaker output"
                  >
                    <VolumeIcon
                      size={14}
                      className={testPlaying ? 'text-sky-400 animate-pulse' : 'text-white/60'}
                    />
                    <span>{testPlaying ? 'Testing audio…' : 'Test speakers'}</span>
                  </button>
                </div>
              </div>
            </motion.div>

            {/* Hardware error banner if permissions failed */}
            {permissionError && (
              <div className="flex w-full items-center gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                <WarningIcon size={15} className="shrink-0" />
                <span>{permissionError}</span>
              </div>
            )}
          </div>

          {/* Right Column: Pre-Join Settings & Join Action */}
          <div className="flex flex-col lg:col-span-5">
            <div className="flex flex-col gap-6 rounded-2xl p-6 sm:p-7 backdrop-blur-2xl shadow-xl">
              <div>
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-white">
                  Ready to join?
                </h1>
                <p className="mt-1 text-xs text-white/50 leading-relaxed">
                  Review your audio and video before starting your interview with Monica.
                </p>
              </div>

              <form onSubmit={handleEnterInterview} className="flex flex-col gap-4">
                {/* Full Name Input */}
                <div>
                  <label className="block text-[11px] font-medium text-white/60 mb-1.5">
                    Your name
                  </label>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    readOnly={isNameFixed}
                    placeholder="Enter your name"
                    required
                    className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-sm text-white placeholder-white/20 transition-all focus:border-sky-500/60 focus:bg-white/[0.06] focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                </div>

                {/* Device Configuration */}
                <div className="space-y-3 pt-1">
                  {/* Camera Row */}
                  <div>
                    <label className="flex items-center justify-between text-[11px] text-white/60 mb-1.5">
                      <span className="flex items-center gap-1.5">
                        <CameraIcon size={13} className="text-white/40" />
                        <span>Camera</span>
                      </span>
                      <span className="text-[10px] text-white/40">
                        {videoEnabled ? 'Active' : 'Off'}
                      </span>
                    </label>
                    <div className="relative">
                      <select
                        value={selectedVideoId}
                        onChange={(e) => {
                          setSelectedVideoId(e.target.value);
                          startPreview(e.target.value, selectedAudioId);
                        }}
                        className="w-full appearance-none rounded-xl border border-white/10 bg-neutral-900/80 px-3.5 py-2 text-xs text-white/90 focus:outline-none focus:border-sky-500/60 pr-8 cursor-pointer hover:bg-neutral-900 transition-colors"
                      >
                        {videoDevices.map((d, i) => (
                          <option key={d.deviceId || i} value={d.deviceId}>
                            {d.label || `Camera ${i + 1}`}
                          </option>
                        ))}
                      </select>
                      <ChevronDownIcon
                        size={13}
                        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-white/40"
                      />
                    </div>
                  </div>

                  {/* Microphone Row with Live VU Bar */}
                  <div>
                    <label className="flex items-center justify-between text-[11px] text-white/60 mb-1.5">
                      <span className="flex items-center gap-1.5">
                        <MicIcon size={13} className="text-white/40" />
                        <span>Microphone</span>
                      </span>
                      <span className="text-[10px] text-white/40">
                        {audioEnabled ? (micLevel > 10 ? 'Input detected' : 'Connected') : 'Muted'}
                      </span>
                    </label>
                    <div className="relative">
                      <select
                        value={selectedAudioId}
                        onChange={(e) => {
                          setSelectedAudioId(e.target.value);
                          startPreview(selectedVideoId, e.target.value);
                        }}
                        className="w-full appearance-none rounded-xl border border-white/10 bg-neutral-900/80 px-3.5 py-2 text-xs text-white/90 focus:outline-none focus:border-sky-500/60 pr-8 cursor-pointer hover:bg-neutral-900 transition-colors"
                      >
                        {audioDevices.map((d, i) => (
                          <option key={d.deviceId || i} value={d.deviceId}>
                            {d.label || `Microphone ${i + 1}`}
                          </option>
                        ))}
                      </select>
                      <ChevronDownIcon
                        size={13}
                        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-white/40"
                      />
                    </div>

                    {/* Clean Live Audio Level Meter */}
                    {audioEnabled && (
                      <div className="mt-2 flex items-center gap-2">
                        <span className="text-[10px] text-white/40 shrink-0">Mic level</span>
                        <div className="flex-1 h-1 rounded-full bg-white/[0.08] overflow-hidden">
                          <div
                            className="h-full bg-emerald-400 rounded-full transition-all duration-75"
                            style={{ width: `${Math.min(100, Math.max(4, micLevel))}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Speaker Output Row */}
                  <div>
                    <label className="flex items-center justify-between text-[11px] text-white/60 mb-1.5">
                      <span className="flex items-center gap-1.5">
                        <VolumeIcon size={13} className="text-white/40" />
                        <span>Speakers</span>
                      </span>
                    </label>
                    <div className="relative">
                      <select
                        value={selectedSpeakerId}
                        onChange={(e) => setSelectedSpeakerId(e.target.value)}
                        className="w-full appearance-none rounded-xl border border-white/10 bg-neutral-900/80 px-3.5 py-2 text-xs text-white/90 focus:outline-none focus:border-sky-500/60 pr-8 cursor-pointer hover:bg-neutral-900 transition-colors"
                      >
                        {speakerDevices.length === 0 ? (
                          <option value="">Default system speaker</option>
                        ) : (
                          speakerDevices.map((d, i) => (
                            <option key={d.deviceId || i} value={d.deviceId}>
                              {d.label || `Speaker ${i + 1}`}
                            </option>
                          ))
                        )}
                      </select>
                      <ChevronDownIcon
                        size={13}
                        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-white/40"
                      />
                    </div>
                  </div>
                </div>

                {/* Screen sharing — mandatory on supported devices */}
                <div>
                  <label className="flex items-center justify-between text-[11px] text-white/60 mb-1.5">
                    <span className="flex items-center gap-1.5">
                      <ScreenShareIcon size={13} className="text-white/40" />
                      <span>Screen sharing</span>
                    </span>
                    <span className={`text-[10px] ${screenShareSupported ? (screenReady ? 'text-emerald-300' : 'text-amber-300') : 'text-white/40'}`}>
                      {screenShareSupported ? (screenReady ? 'Ready' : 'Required') : 'Not supported — skipped'}
                    </span>
                  </label>
                  {screenShareSupported ? (
                    <button
                      type="button"
                      onClick={() => void startScreenShare()}
                      disabled={screenStarting || joining}
                      className={`flex h-10 w-full items-center justify-center gap-2 rounded-xl border text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
                        screenReady
                          ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200 hover:bg-emerald-400/15'
                          : 'border-amber-400/30 bg-amber-400/10 text-amber-100 hover:bg-amber-400/15'
                      }`}
                    >
                      <ScreenShareIcon size={14} />
                      {screenStarting
                        ? 'Opening screen picker…'
                        : screenReady
                          ? 'Screen sharing ready — change screen'
                          : 'Share screen to continue'}
                    </button>
                  ) : (
                    <p className="text-[10.5px] leading-relaxed text-white/40">
                      This device does not support screen sharing, so it is skipped.
                    </p>
                  )}
                </div>

                {/* Recording notice — set the expectation before they join.
                    Phones genuinely cannot record (no desktop-class canvas and
                    no upload headroom for the length of an interview), so say it
                    here rather than letting a candidate assume they were taped. */}
                <div
                  className={`mt-1 flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-[11px] leading-relaxed ${
                    recordingAvailable
                      ? 'border-emerald-400/25 bg-emerald-400/[0.07] text-emerald-100/90'
                      : 'border-amber-400/25 bg-amber-400/[0.07] text-amber-100/90'
                  }`}
                >
                  <span className="mt-0.5 shrink-0">
                    {recordingAvailable ? (
                      <ShieldCheckIcon size={13} className="text-emerald-300" />
                    ) : (
                      <WarningIcon size={13} className="text-amber-300" />
                    )}
                  </span>
                  <span>
                    {recordingAvailable ? (
                      <>
                        This interview is{' '}
                        <strong className="font-semibold text-white">recorded</strong> for review. A
                        copy is saved to your device the moment you finish.
                      </>
                    ) : (
                      <>
                        Recording needs a laptop or desktop with Chrome or Edge. You can still{' '}
                        <strong className="font-semibold text-white">take the interview</strong> on
                        this device — it just will not be recorded.
                      </>
                    )}
                  </span>
                </div>

                {/* Join Interview Button */}
                <button
                  type="submit"
                  disabled={joining || !audioEnabled || !videoEnabled || (screenShareSupported && !screenReady)}
                  className="mt-2 h-11 w-full rounded-xl bg-white hover:bg-neutral-100 text-neutral-950 font-semibold text-sm transition-all active:scale-[0.99] shadow-lg flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  {joining ? (
                    <span className="flex items-center gap-2">
                      <span className="h-4 w-4 animate-spin rounded-full border-2 border-neutral-950 border-t-transparent" />
                      <span>Connecting…</span>
                    </span>
                  ) : (
                    <span>Join Interview</span>
                  )}
                </button>
              </form>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

/**
 * Direct video preview: attaches the LIVE MediaStreamTrack directly to
 * a <video> element with playsInline, autoPlay, and muted.
 * Prevents WebRTC placeholder timing or subscription lags from blanking out candidate preview.
 */
function LocalSelfView({
  mst,
  className = 'h-full w-full scale-x-[-1] object-cover',
}: {
  mst: MediaStreamTrack;
  className?: string;
}) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);

  React.useEffect(() => {
    const el = videoRef.current;
    if (!el || !mst) return;
    const stream = new MediaStream([mst]);
    el.srcObject = stream;
    el.play().catch(() => undefined);

    return () => {
      try {
        el.pause();
      } catch {}
      el.srcObject = null;
    };
  }, [mst]);

  return <video ref={videoRef} autoPlay playsInline muted className={className} />;
}

// ────────────────────────────────────────────────────────────────────────────
// In-Room Eco AI Interview Experience
// ────────────────────────────────────────────────────────────────────────────
function EcoInterviewRoom({
  candidateName,
  interviewTitle = 'AI Technical Assessment',
  companyName = 'HireXt',
  resultBase,
  sessionId,
  previewTracks,
  userChoices,
  onReady,
  posterUrl,
  recordToken,
  initialScreenStream,
}: {
  candidateName: string;
  interviewTitle?: string;
  companyName?: string;
  resultBase?: string;
  sessionId?: string;
  /** Server-minted token that switches the candidate-side recorder on. */
  recordToken?: string;
  /** Screen share captured in the green room (mandatory on supported devices). */
  initialScreenStream?: MediaStream | null;
  previewTracks: Awaited<ReturnType<typeof createLocalTracks>>;
  userChoices: {
    videoEnabled: boolean;
    audioEnabled: boolean;
    videoDeviceId?: string;
    audioDeviceId?: string;
  };
  /** Fired once the room is connected, so the green room can cross-fade out. */
  onReady?: () => void;
  /** Frozen green-room frame, shown in the candidate tile until the live track
   *  arrives so the shared-element morph has something to land on. */
  posterUrl?: string | null;
}) {
  const {
    cameraTrack: liveCameraPublication,
    microphoneTrack: liveMicrophonePublication,
    localParticipant,
    isMicrophoneEnabled,
    isCameraEnabled,
  } = useLocalParticipant();
  const room = useRoomContext();
  const connection = useConnectionState();
  const transcriptions = useTranscriptions();
  const publishedRef = React.useRef(false);

  // Subscribe to Mic, Camera, and ScreenShare tracks
  const tracks = useTracks(
    [Track.Source.Microphone, Track.Source.Camera, Track.Source.ScreenShare],
    { onlySubscribed: false },
  );

  const participants = useParticipants();
  const participantCount = participants.length;

  const env = (t: TrackReferenceOrPlaceholder) => t.participant?.identity === ECO_IDENTITY;
  const ecoAudio = tracks.find((t) => env(t) && t.source === Track.Source.Microphone);
  const screenShareTrack = tracks.find((t) => t.source === Track.Source.ScreenShare);
  const isScreenSharingActive = !!screenShareTrack;
  // Derived early: the auto-share listener below needs them, and they used to be
  // declared much further down the component.
  const localScreenShare = screenShareTrack?.participant?.isLocal === true;
  // The candidate must NOT be shown their own screen — they can already see it,
  // and replacing the interview layout with a mirror of their desktop is
  // disorienting. Only a remote (interviewer) share takes over the stage.
  const remoteScreenShare = isScreenSharingActive && !localScreenShare;

  // Resolve the active local video track from all available sources:
  // 1. liveCameraPublication from useLocalParticipant()
  // 2. room.localParticipant publication
  // 3. previewTracks passed from pre-join
  const activeLocalVideoTrack = React.useMemo(() => {
    const fromPub = (liveCameraPublication as unknown as { track?: unknown } | undefined)?.track as
      | LocalVideoTrack
      | undefined;
    if (fromPub?.mediaStreamTrack && fromPub.mediaStreamTrack.readyState === 'live') {
      return fromPub;
    }
    const fromLp = room.localParticipant?.getTrackPublication(Track.Source.Camera)?.track as
      | LocalVideoTrack
      | undefined;
    if (fromLp?.mediaStreamTrack && fromLp.mediaStreamTrack.readyState === 'live') {
      return fromLp;
    }
    const fromPreview = previewTracks.find((t) => t.kind === 'video') as
      | LocalVideoTrack
      | undefined;
    if (fromPreview?.mediaStreamTrack && fromPreview.mediaStreamTrack.readyState === 'live') {
      return fromPreview;
    }
    return fromPub || fromLp || fromPreview;
  }, [liveCameraPublication, room.localParticipant, previewTracks, isCameraEnabled]);

  const localVideoMst = activeLocalVideoTrack?.mediaStreamTrack;

  // Local video is live when the underlying MediaStreamTrack is live and neither track nor publication is muted
  const isLocalVideoLive =
    !!localVideoMst &&
    localVideoMst.readyState === 'live' &&
    activeLocalVideoTrack?.isMuted !== true &&
    localVideoMst.enabled !== false;

  // The poster is only a bridge across the join, so it must never outlive it.
  // When the camera re-acquires after the preview stop there is a window where
  // isLocalVideoLive is still false; without an expiry the frozen frame just
  // sits there and reads as a stuck webcam, which is worse than the camera-off
  // placeholder it replaced. Give up after a moment and let the live track (or
  // the muted fallback) take over.
  const [posterExpired, setPosterExpired] = React.useState(false);
  React.useEffect(() => {
    setPosterExpired(false);
  }, [posterUrl]);
  React.useEffect(() => {
    if (!posterUrl) return;
    if (isLocalVideoLive) {
      setPosterExpired(true);
      return;
    }
    const t = setTimeout(() => setPosterExpired(true), 5000);
    return () => clearTimeout(t);
  }, [posterUrl, isLocalVideoLive]);
  const showPoster = !!posterUrl && !posterExpired;

  // Resolve active local audio track from room publication or pre-acquired tracks
  const activeLocalAudioTrack = React.useMemo(() => {
    const fromPub = (liveMicrophonePublication as unknown as { track?: unknown } | undefined)
      ?.track as LocalAudioTrack | undefined;
    if (fromPub?.mediaStreamTrack && fromPub.mediaStreamTrack.readyState === 'live') {
      return fromPub;
    }
    const fromLp = room.localParticipant?.getTrackPublication(Track.Source.Microphone)?.track as
      | LocalAudioTrack
      | undefined;
    if (fromLp?.mediaStreamTrack && fromLp.mediaStreamTrack.readyState === 'live') {
      return fromLp;
    }
    const fromPreview = previewTracks.find((t) => t.kind === 'audio') as
      | LocalAudioTrack
      | undefined;
    if (fromPreview?.mediaStreamTrack && fromPreview.mediaStreamTrack.readyState === 'live') {
      return fromPreview;
    }
    return fromPub || fromLp || fromPreview;
  }, [liveMicrophonePublication, room.localParticipant, previewTracks, isMicrophoneEnabled]);

  const localAudioMst = activeLocalAudioTrack?.mediaStreamTrack;

  // Local mic is live when underlying MediaStreamTrack is live and not muted
  const isLocalMicLive =
    !!localAudioMst &&
    localAudioMst.readyState === 'live' &&
    activeLocalAudioTrack?.isMuted !== true &&
    localAudioMst.enabled !== false;

  // Audio energy calculation for avatar ripples
  const bands = useMultibandTrackVolume(ecoAudio, { bands: 4, updateInterval: 60 });
  const energy = bands.reduce((a, b) => a + b, 0) / 4;

  // Publish pre-acquired tracks upon room connection and heal publication states
  React.useEffect(() => {
    if (connection !== ConnectionState.Connected || publishedRef.current) return;
    publishedRef.current = true;

    (async () => {
      try {
        if (previewTracks && previewTracks.length > 0) {
          for (const track of previewTracks) {
            if (track.mediaStreamTrack && track.mediaStreamTrack.readyState === 'live') {
              try {
                await room.localParticipant.publishTrack(track);
              } catch (err) {
                console.warn('Could not publish pre-acquired track:', err);
              }
            }
          }
        }

        // Publish the screen share captured before joining (mandatory on
        // desktop). If publish fails the in-room warning banner surfaces it.
        const preScreenTrack = initialScreenStream?.getVideoTracks?.()[0];
        if (preScreenTrack && preScreenTrack.readyState === 'live') {
          try {
            const alreadyShared = room.localParticipant.getTrackPublication(
              Track.Source.ScreenShare,
            );
            if (!alreadyShared) {
              const lkScreen = new LocalVideoTrack(preScreenTrack, undefined, true);
              await room.localParticipant.publishTrack(lkScreen, {
                source: Track.Source.ScreenShare,
              });
            }
          } catch (err) {
            console.warn('Could not publish pre-acquired screen share:', err);
          }
        }

        // Heal publication states to match pre-join choices
        const camPub = room.localParticipant.getTrackPublication(Track.Source.Camera);
        if (camPub?.track) {
          const vTrack = camPub.track as LocalVideoTrack;
          if (userChoices.videoEnabled) {
            if (vTrack.mediaStreamTrack && vTrack.mediaStreamTrack.readyState !== 'live') {
              await vTrack.restartTrack().catch(() => undefined);
            }
            if (vTrack.isMuted) {
              await vTrack.unmute().catch(() => undefined);
            }
            if (camPub.isMuted) {
              await camPub.unmute().catch(() => undefined);
            }
            await room.localParticipant.setCameraEnabled(true).catch(() => undefined);
          } else {
            await camPub.mute().catch(() => undefined);
            await vTrack.mute().catch(() => undefined);
            await room.localParticipant.setCameraEnabled(false).catch(() => undefined);
          }
        } else if (userChoices.videoEnabled) {
          await room.localParticipant
            .setCameraEnabled(
              true,
              userChoices.videoDeviceId ? { deviceId: userChoices.videoDeviceId } : undefined,
            )
            .catch((err) => {
              console.warn('Could not enable camera on join:', err);
            });
        }

        const micPub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
        if (micPub?.track) {
          const aTrack = micPub.track as LocalAudioTrack;
          if (userChoices.audioEnabled) {
            if (aTrack.mediaStreamTrack && aTrack.mediaStreamTrack.readyState !== 'live') {
              await aTrack.restartTrack().catch(() => undefined);
            }
            if (aTrack.isMuted) {
              await aTrack.unmute().catch(() => undefined);
            }
            if (micPub.isMuted) {
              await micPub.unmute().catch(() => undefined);
            }
            await room.localParticipant.setMicrophoneEnabled(true).catch(() => undefined);
          } else {
            await micPub.mute().catch(() => undefined);
            await aTrack.mute().catch(() => undefined);
            await room.localParticipant.setMicrophoneEnabled(false).catch(() => undefined);
          }
        } else if (userChoices.audioEnabled) {
          await room.localParticipant
            .setMicrophoneEnabled(
              true,
              userChoices.audioDeviceId ? { deviceId: userChoices.audioDeviceId } : undefined,
            )
            .catch((err) => {
              console.warn('Could not enable mic on join:', err);
            });
        }
      } catch (e) {
        console.warn('Track publication / healing error', e);
      }
    })();
  }, [connection, previewTracks, room, userChoices, initialScreenStream]);

  const [seconds, setSeconds] = React.useState(0);
  // Mirror of `seconds` for effects that must not re-run on every tick (the
  // reconnect grace timer would otherwise be reset before it could fire).
  const secondsRef = React.useRef(seconds);
  secondsRef.current = seconds;
  const [sharing, setSharing] = React.useState(false);
  // Transcript turns streamed by the interview-3.0 agent as data messages on the
  // 'iv3-transcript' topic. Pipecat's Sarvam STT does not publish LiveKit caption
  // segments, and anything the agent publishes is attributed to Monica — so the
  // agent sends an explicit role and we render each line with the right speaker.
  const [bridgeLines, setBridgeLines] = React.useState<
    { id: string; text: string; identity: string }[]
  >([]);
  // Set when the automatic picker is refused (browser needs a user gesture), so
  // the share banner is surfaced instead of leaving the candidate stuck.
  const [sharePromptVisible, setSharePromptVisible] = React.useState(false);
  const [ended, setEnded] = React.useState(false);
  const [finalDuration, setFinalDuration] = React.useState<number | null>(null);
  const [concludedStage, setConcludedStage] = React.useState<'center' | 'settled'>('center');

  // LiveKit publishes the AI agent's own state (listening / thinking / speaking)
  // as the `lk.agent.state` participant attribute. We drive the status pill and
  // the "Monica is joining…" / "thinking…" affordances from this instead of the
  // audio-energy heuristic, which cannot tell "she is generating a reply" from
  // "she is idle but her last note is still ringing".
  const { state: agentState } = useVoiceAssistant();
  // A transient network drop moves the connection through `reconnecting`; we
  // surface a recovery overlay instead of ending the interview outright.
  const [reconnecting, setReconnecting] = React.useState(false);
  const sawReconnectingRef = React.useRef(false);

  // Feedback form state
  const [feedbackView, setFeedbackView] = React.useState<'form' | 'done'>('form');
  const [fbOverall, setFbOverall] = React.useState(0);
  const [fbAspects, setFbAspects] = React.useState({
    knowledge: 0,
    communication: 0,
    professionalism: 0,
    clarity: 0,
    experience: 0,
  });
  const [fbSuggestion, setFbSuggestion] = React.useState('');
  const [fbHover, setFbHover] = React.useState(0);
  const [fbSubmitting, setFbSubmitting] = React.useState(false);
  const [fbError, setFbError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (ended) {
      setConcludedStage('center');
      const timer = setTimeout(() => {
        setConcludedStage('settled');
      }, 1400);
      return () => clearTimeout(timer);
    }
  }, [ended]);
  const hasConnected = React.useRef(false);

  // Auto-scroll transcript state
  const [autoScroll, setAutoScroll] = React.useState(true);
  const transcriptEndRef = React.useRef<HTMLDivElement>(null);
  const transcriptContainerRef = React.useRef<HTMLDivElement>(null);

  // Leave Confirmation Dialog
  const [confirmLeaveOpen, setConfirmLeaveOpen] = React.useState(false);

  // Media devices state
  const [videoDevices, setVideoDevices] = React.useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = React.useState<MediaDeviceInfo[]>([]);
  const [speakerDevices, setSpeakerDevices] = React.useState<MediaDeviceInfo[]>([]);
  const [activeVideoId, setActiveVideoId] = React.useState<string | undefined>(
    userChoices.videoDeviceId,
  );
  const [activeAudioId, setActiveAudioId] = React.useState<string | undefined>(
    userChoices.audioDeviceId,
  );
  const [activeSpeakerId, setActiveSpeakerId] = React.useState<string | undefined>(undefined);

  // Pending action guards to prevent duplicate/concurrent track acquisition
  const [micActionPending, setMicActionPending] = React.useState(false);
  const [cameraActionPending, setCameraActionPending] = React.useState(false);

  // Popovers & Dialogs
  const [micMenuOpen, setMicMenuOpen] = React.useState(false);
  const [cameraMenuOpen, setCameraMenuOpen] = React.useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = React.useState(false);
  const [participantsOpen, setParticipantsOpen] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [testSoundPlaying, setTestSoundPlaying] = React.useState(false);
  const [fullscreen, setFullscreen] = React.useState(
    () => typeof document !== 'undefined' && !!document.fullscreenElement,
  );
  // Some browsers (e.g. iPhone Safari) have no Fullscreen API; never nudge there.
  const canRequestFullscreen =
    typeof document !== 'undefined' &&
    typeof document.documentElement.requestFullscreen === 'function';
  // Phones (and touch-only iPads, which report themselves as "Macintosh") cannot
  // capture their screen, so the whole share flow is hidden there and the agent
  // is told up front not to ask for it.
  const isMobileDevice = React.useMemo(() => isMobileBrowser(), []);

  // ── Candidate-side recording ──────────────────────────────────────────────
  // The interview is recorded in this browser (lib/useInterviewRecorder), so the
  // LiveKit SFU carries no extra load and 30 concurrent sessions stay smooth.
  // Desktop only — the green room tells phone candidates up front that they can
  // still interview, just without a recording.
  const recordingEnabled = !!recordToken && !isMobileDevice;
  // Prefer the main-app session id passed by the API; fall back to the room
  // name (legacy flow where room == sessionId).
  const reportSessionId = sessionId || room.name;
  const recorder = useInterviewRecorder({
    enabled: recordingEnabled,
    armed: connection === ConnectionState.Connected,
    ending: ended,
    room,
    // The recording sink + recordToken are scoped to the main-app session id;
    // for interview-3.0 the LiveKit room name is `iv3-iv3_...`, not that id.
    sessionId: reportSessionId,
    recordToken,
    apiBase: (process.env.NEXT_PUBLIC_API_URL || '').replace(/\/$/, ''),
    interviewerName: 'Monica',
    candidateName: candidateName || 'You',
  });
  // ── Mandatory device warnings during the interview ─────────────────────────
  const screenShareRequired = !isMobileDevice;
  const [screenShareEverOn, setScreenShareEverOn] = React.useState(false);
  React.useEffect(() => {
    if (localScreenShare) setScreenShareEverOn(true);
  }, [localScreenShare]);
  const inJoinGrace = seconds < 3;
  const ruleWarnings: string[] = [];
  if (connection === ConnectionState.Connected && !ended && !inJoinGrace) {
    if (!isLocalMicLive) {
      ruleWarnings.push(
        'Microphone is OFF — turn it back on. Microphone must stay ON during the interview.',
      );
    }
    if (!isLocalVideoLive) {
      ruleWarnings.push(
        'Camera is OFF — turn it back on. Camera must stay ON during the interview.',
      );
    }
    if (
      screenShareRequired &&
      !localScreenShare &&
      (screenShareEverOn || seconds > 8)
    ) {
      ruleWarnings.push(
        'Screen sharing is OFF — share your screen again. Screen sharing must stay ON during the interview.',
      );
    }
  }
  const ruleWarningKey = ruleWarnings.join('|');
  const lastRuleWarningRef = React.useRef('');
  React.useEffect(() => {
    if (ruleWarnings.length > 0 && ruleWarningKey !== lastRuleWarningRef.current) {
      toast.error(ruleWarnings[ruleWarnings.length - 1], { id: 'interview-device-warning' });
    }
    lastRuleWarningRef.current = ruleWarningKey;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ruleWarningKey]);
  // Set while we are (or just were) opening the screen-share picker: the picker
  // closes fullscreen as a side effect, and this tells the fullscreenchange
  // handler that the drop was not the candidate choosing to leave, so it is
  // worth one automatic attempt to restore it.
  const restoreFullscreenRef = React.useRef(false);

  // AI Noise Cancellation (Krisp)
  const [noiseFilterEnabled, setNoiseFilterEnabled] = React.useState(true);
  const noiseProcessorRef = React.useRef<LiveKitVoiceNoiseProcessor | null>(null);

  const micMenuRef = React.useRef<HTMLDivElement>(null);
  const cameraMenuRef = React.useRef<HTMLDivElement>(null);
  const moreMenuRef = React.useRef<HTMLDivElement>(null);
  const participantsRef = React.useRef<HTMLDivElement>(null);

  useClickOutside(micMenuRef, micMenuOpen, () => setMicMenuOpen(false));
  useClickOutside(cameraMenuRef, cameraMenuOpen, () => setCameraMenuOpen(false));
  useClickOutside(moreMenuRef, moreMenuOpen, () => setMoreMenuOpen(false));
  useClickOutside(participantsRef, participantsOpen, () => setParticipantsOpen(false));

  const refreshDevices = React.useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setVideoDevices(devices.filter((d) => d.kind === 'videoinput'));
      setAudioDevices(devices.filter((d) => d.kind === 'audioinput'));
      setSpeakerDevices(devices.filter((d) => d.kind === 'audiooutput'));

      const currentAudio = room.getActiveDevice('audioinput');
      const currentVideo = room.getActiveDevice('videoinput');
      const currentSpeaker = room.getActiveDevice('audiooutput');
      const savedSpeaker =
        typeof window !== 'undefined' ? localStorage.getItem('hx_meet_speaker_id') : undefined;

      if (currentAudio) setActiveAudioId(currentAudio);
      if (currentVideo) setActiveVideoId(currentVideo);
      if (
        savedSpeaker &&
        devices.some((d) => d.kind === 'audiooutput' && d.deviceId === savedSpeaker)
      ) {
        setActiveSpeakerId(savedSpeaker);
        room.switchActiveDevice('audiooutput', savedSpeaker).catch(() => undefined);
      } else if (currentSpeaker) {
        setActiveSpeakerId(currentSpeaker);
      }
    } catch (e) {
      console.warn('Device enumeration error', e);
    }
  }, [room]);

  React.useEffect(() => {
    refreshDevices();
    if (navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', refreshDevices);
      return () => {
        navigator.mediaDevices.removeEventListener('devicechange', refreshDevices);
      };
    }
  }, [refreshDevices]);

  const handleToggleMic = async () => {
    if (micActionPending) return;
    setMicActionPending(true);
    try {
      const lp = room.localParticipant;
      if (!lp) return;
      const pub = lp.getTrackPublication(Track.Source.Microphone);
      const track = (pub?.track || activeLocalAudioTrack) as LocalAudioTrack | undefined;
      const mst = track?.mediaStreamTrack;

      if (!isLocalMicLive) {
        // Turning ON microphone
        if (track) {
          if (mst && mst.readyState !== 'live') {
            await track.restartTrack().catch(() => undefined);
          }
          await track.unmute().catch(() => undefined);
          if (pub) await pub.unmute().catch(() => undefined);
          await lp
            .setMicrophoneEnabled(true, activeAudioId ? { deviceId: activeAudioId } : undefined)
            .catch(() => undefined);
        } else {
          await lp
            .setMicrophoneEnabled(true, activeAudioId ? { deviceId: activeAudioId } : undefined)
            .catch(() => undefined);
        }
      } else {
        // Turning OFF microphone
        if (track) {
          await track.mute().catch(() => undefined);
          if (pub) await pub.mute().catch(() => undefined);
          await lp.setMicrophoneEnabled(false).catch(() => undefined);
        } else {
          await lp.setMicrophoneEnabled(false).catch(() => undefined);
        }
      }
    } catch (e) {
      console.warn('Mic toggle error', e);
    } finally {
      setTimeout(() => setMicActionPending(false), 250);
    }
  };

  const handleToggleCamera = async () => {
    if (cameraActionPending) return;
    setCameraActionPending(true);
    try {
      const lp = room.localParticipant;
      if (!lp) return;
      const pub = lp.getTrackPublication(Track.Source.Camera);
      const track = (pub?.track || activeLocalVideoTrack) as LocalVideoTrack | undefined;
      const mst = track?.mediaStreamTrack;

      if (!isLocalVideoLive) {
        // Turning ON camera: if track exists, restart if underlying MST died and unmute both track and publication
        if (track) {
          if (mst && mst.readyState !== 'live') {
            await track.restartTrack().catch(() => undefined);
          }
          await track.unmute().catch(() => undefined);
          if (pub) {
            await pub.unmute().catch(() => undefined);
          }
        } else {
          await lp
            .setCameraEnabled(true, activeVideoId ? { deviceId: activeVideoId } : undefined)
            .catch(() => undefined);
        }
      } else {
        // Turning OFF camera: mute track cleanly
        if (track) {
          await track.mute().catch(() => undefined);
          if (pub) {
            await pub.mute().catch(() => undefined);
          }
        } else {
          await lp.setCameraEnabled(false).catch(() => undefined);
        }
      }
    } catch (e) {
      console.warn('Camera toggle error', e);
    } finally {
      setTimeout(() => setCameraActionPending(false), 250);
    }
  };

  const handleSwitchAudio = async (deviceId: string, label: string) => {
    try {
      setActiveAudioId(deviceId);
      await room.switchActiveDevice('audioinput', deviceId);
      const lp = room.localParticipant;
      if (lp) {
        const pub = lp.getTrackPublication(Track.Source.Microphone);
        const track = pub?.track as LocalAudioTrack | undefined;
        if (!pub || !lp.isMicrophoneEnabled) {
          await lp.setMicrophoneEnabled(true, { deviceId }).catch(() => undefined);
        } else if (track && track.isMuted) {
          await track.unmute().catch(() => undefined);
        }
      }
      toast.success(`Microphone: ${label}`);
    } catch {
      toast.error('Could not switch microphone');
    }
    setMicMenuOpen(false);
  };

  const handleSwitchSpeaker = async (deviceId: string, label: string) => {
    try {
      await room.switchActiveDevice('audiooutput', deviceId);
      setActiveSpeakerId(deviceId);
      if (typeof window !== 'undefined') {
        localStorage.setItem('hx_meet_speaker_id', deviceId);
      }
      toast.success(`Speaker: ${label}`);
    } catch {
      toast.error('Could not switch speaker');
    }
    setMicMenuOpen(false);
  };

  const handleSwitchVideo = async (deviceId: string, label: string) => {
    try {
      setActiveVideoId(deviceId);
      await room.switchActiveDevice('videoinput', deviceId);
      const lp = room.localParticipant;
      if (lp) {
        const pub = lp.getTrackPublication(Track.Source.Camera);
        const track = pub?.track as LocalVideoTrack | undefined;
        if (!pub || !lp.isCameraEnabled) {
          await lp.setCameraEnabled(true, { deviceId }).catch(() => undefined);
        } else if (track && track.isMuted) {
          await track.unmute().catch(() => undefined);
        }
      }
      toast.success(`Camera: ${label}`);
    } catch {
      toast.error('Could not switch camera');
    }
    setCameraMenuOpen(false);
  };

  const toggleNoiseFilter = async () => {
    const next = !noiseFilterEnabled;
    setNoiseFilterEnabled(next);
    try {
      const micPub = room.localParticipant?.getTrackPublication(Track.Source.Microphone);
      const localTrack = micPub?.track as LocalAudioTrack | undefined;
      const mediaTrack = localTrack?.mediaStreamTrack;

      if (localTrack && mediaTrack) {
        if (next) {
          if (!noiseProcessorRef.current) {
            noiseProcessorRef.current = new LiveKitVoiceNoiseProcessor(true);
          } else {
            noiseProcessorRef.current.setEnabled(true);
          }
          try {
            await localTrack.setProcessor(noiseProcessorRef.current);
          } catch (e) {
            console.warn('Noise processor error', e);
          }
        } else {
          if (noiseProcessorRef.current) {
            noiseProcessorRef.current.setEnabled(false);
          }
          try {
            await localTrack.stopProcessor();
          } catch (e) {
            console.warn('Stop processor error', e);
          }
        }
        await mediaTrack
          .applyConstraints({
            noiseSuppression: next,
            echoCancellation: true,
            autoGainControl: next,
          })
          .catch(() => undefined);
      }
      toast.success(next ? 'AI noise isolation enabled' : 'AI noise isolation disabled');
    } catch (e) {
      console.warn('Toggle noise filter error', e);
    }
  };

  const playTestSound = async () => {
    if (testSoundPlaying) return;
    setTestSoundPlaying(true);
    try {
      await playSpeakerTestSound(activeSpeakerId);
    } catch (e) {
      console.warn('Speaker test error', e);
    } finally {
      setTestSoundPlaying(false);
    }
  };

  const enterFullscreen = React.useCallback(() => {
    if (typeof document === 'undefined') return;
    const el = document.documentElement;
    if (typeof el.requestFullscreen !== 'function') return;
    el.requestFullscreen().catch(() => undefined);
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      enterFullscreen();
      setFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => undefined);
      setFullscreen(false);
    }
  };

  React.useEffect(() => {
    const handleFsChange = () => {
      const active = !!document.fullscreenElement;
      setFullscreen(active);
      if (active) {
        restoreFullscreenRef.current = false;
        return;
      }
      if (ended) return;
      // The screen-share picker closes fullscreen as a side effect. When the
      // drop follows a share attempt (flag set), make one automatic attempt to
      // restore it. A deliberate exit (Esc / the dock button) leaves the flag
      // clear, so the candidate is never trapped — the warning banner below
      // simply offers a one-tap return.
      if (restoreFullscreenRef.current) {
        restoreFullscreenRef.current = false;
        document.documentElement.requestFullscreen?.().catch(() => undefined);
      }
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, [ended]);

  // Drop fullscreen the moment the interview concludes so the "Interview
  // Concluded" end screen is shown in normal (non-fullscreen) window chrome.
  React.useEffect(() => {
    if (ended && typeof document !== 'undefined' && document.fullscreenElement) {
      restoreFullscreenRef.current = false;
      document.exitFullscreen().catch(() => undefined);
    }
  }, [ended]);

  const copyMeetingLink = () => {
    if (typeof window !== 'undefined') {
      navigator.clipboard.writeText(window.location.href);
      toast.success('Interview link copied to clipboard');
    }
    setMoreMenuOpen(false);
  };

  React.useEffect(() => {
    if (ended) return;
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [ended]);

  React.useEffect(() => {
    if (connection === ConnectionState.Connected) {
      hasConnected.current = true;
      sawReconnectingRef.current = false;
      setReconnecting(false);
      // The room is live — tell the root so it can fade the green room away.
      // Fired here rather than on mount so the handoff covers the connect, not
      // a blank interval before it.
      onReady?.();
      return;
    }
    if (!hasConnected.current || ended) return;

    // A drop (Wi-Fi blip, laptop sleep, mobile network switch) surfaces as
    // `reconnecting` while LiveKit retries. Show the recovery overlay and do
    // NOT end the interview — a few seconds of silence beats a dead session.
    if (
      connection === ConnectionState.Reconnecting ||
      connection === ConnectionState.SignalReconnecting
    ) {
      sawReconnectingRef.current = true;
      setReconnecting(true);
      return;
    }

    // Terminal disconnect. If we got here through a reconnect attempt, give the
    // client one more grace window to come back before showing the concluded
    // screen; a clean server-side close ends immediately.
    setReconnecting(false);
    const graceMs = sawReconnectingRef.current ? RECONNECT_GRACE_MS : 0;
    const t = setTimeout(() => {
      setFinalDuration((prev) => prev ?? secondsRef.current);
      setEnded(true);
    }, graceMs);
    return () => clearTimeout(t);
  }, [connection, ended]);

  // Clean up all local media hardware tracks when session ends
  React.useEffect(() => {
    if (ended) {
      try {
        previewTracks?.forEach((t) => {
          try {
            t.stop();
          } catch {}
        });
        room.localParticipant?.trackPublications.forEach((pub) => {
          try {
            pub.track?.stop();
          } catch {}
        });
      } catch (e) {
        console.warn('Track teardown error on session completion:', e);
      }
    }
  }, [ended, previewTracks, room]);

  const handleEndAndSubmit = () => {
    setConfirmLeaveOpen(false);
    setFinalDuration(seconds);
    // Finalize the recording BEFORE the tracks die, otherwise the last
    // timeslice is captured from already-stopped audio/video tracks.
    try {
      recorder.stop();
    } catch {
      /* already finalised */
    }
    setEnded(true);
    try {
      previewTracks?.forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      room.localParticipant?.trackPublications.forEach((pub) => {
        try {
          pub.track?.stop();
        } catch {}
      });
      room.disconnect();
    } catch (err) {
      console.warn('Disconnect error:', err);
    }
  };

  const speaking = energy > 0.04;
  // The agent is only "in the room" once LiveKit has reported one of its SDK
  // states. Until then a connected candidate is still waiting on Monica.
  const agentReady =
    agentState === 'listening' ||
    agentState === 'thinking' ||
    agentState === 'speaking' ||
    agentState === 'idle';
  const statusWord =
    connection !== ConnectionState.Connected
      ? 'Connecting'
      : !agentReady
        ? 'Joining'
        : agentState === 'speaking'
          ? 'Speaking'
          : agentState === 'thinking'
            ? 'Thinking'
            : 'Listening';

  const lines = bridgeLines.length
    ? bridgeLines
    : (transcriptions as any[])
        .map((t, idx) => ({
          id: String(t?.id || `real-${idx}`),
          text: String(t?.text ?? '').trim(),
          identity: String(t?.participantInfo?.identity ?? t?.participantIdentity ?? ''),
        }))
        .filter((l) => l.text);

  const isEco = (id: string) => id === ECO_IDENTITY || id.startsWith('agent') || id === 'eco';

  // VAD barge-in. `energy` above is measured from the AGENT's audio, so it tells us
  // when Monica talks, not when the candidate does — it cannot detect an
  // interruption. useIsSpeaking on the local participant is the server-side VAD,
  // and a rising edge means the listener has started talking over the line in
  // progress. That line's audio stops, so its typing has to stop with it.
  const localSpeaking = useIsSpeaking(localParticipant);
  const [bargeInLineIds, setBargeInLineIds] = React.useState<ReadonlySet<string>>(new Set());
  const wasLocalSpeakingRef = React.useRef(false);
  const latestEcoLineIdRef = React.useRef<string | null>(null);
  latestEcoLineIdRef.current = [...lines].reverse().find((l) => isEco(l.identity))?.id ?? null;

  React.useEffect(() => {
    const rising = localSpeaking && !wasLocalSpeakingRef.current;
    wasLocalSpeakingRef.current = localSpeaking;
    if (!rising) return;
    const target = latestEcoLineIdRef.current;
    if (!target) return;
    setBargeInLineIds((prev) => {
      if (prev.has(target)) return prev;
      const next = new Set(prev);
      next.add(target);
      return next;
    });
  }, [localSpeaking]);

  // Auto-scroll transcript container
  React.useEffect(() => {
    if (autoScroll && transcriptEndRef.current) {
      transcriptEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [lines.length, autoScroll]);

  const handleTranscriptScroll = () => {
    const el = transcriptContainerRef.current;
    if (!el) return;
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 50;
    setAutoScroll(isNearBottom);
  };

  const toggleShare = async () => {
    if (isMobileDevice) {
      toast.error('Screen sharing is not available on mobile devices.');
      return;
    }
    try {
      const next = !sharing;
      // Opening the picker drops fullscreen; ask to restore it once it closes.
      if (next) restoreFullscreenRef.current = true;
      await localParticipant.setScreenShareEnabled(next);
      setSharing(next);
    } catch {
      /* user dismissed browser picker */
      restoreFullscreenRef.current = false;
    }
  };

  // Tell the agent a screen share has actually started. The agent holds the
  // interview at the screen-share gate until it receives this, so it cannot ask
  // a question while the candidate is still presenting. Sent from the room
  // event (not the button) so it also fires when the share begins via browser
  // shortcuts or Meet's own UI.
  const shareSignalledRef = React.useRef(false);
  React.useEffect(() => {
    const local = screenShareTrack?.participant?.isLocal;
    if (!local) {
      // Ended (or never started): allow the signal again next time.
      if (screenShareTrack === undefined) shareSignalledRef.current = false;
      return;
    }
    if (shareSignalledRef.current) return;
    shareSignalledRef.current = true;
    const payload = JSON.stringify({ type: 'screen_share_started' });
    localParticipant
      .publishData(new TextEncoder().encode(payload), {
        reliable: true,
        topic: 'eco-screen-share',
      })
      .then(() => {
        toast('Screen sharing detected — starting the interview');
      })
      .catch((e: unknown) => {
        console.warn('screen_share_started signal failed', e);
        shareSignalledRef.current = false;
      });
  }, [screenShareTrack, localParticipant]);

  // Warn the candidate if their screen share stops mid-interview. The agent
  // works from what it can see, so a silent stop looks like the candidate going
  // quiet. `stoppedSharingRef` de-dupes the warning across re-renders.
  const stoppedSharingRef = React.useRef(false);
  React.useEffect(() => {
    if (isScreenSharingActive && localScreenShare) {
      stoppedSharingRef.current = false;
      return;
    }
    if (ended || isMobileDevice) return;
    if (!shareSignalledRef.current || stoppedSharingRef.current) return;
    stoppedSharingRef.current = true;
    toast.error('Screen sharing stopped — share again so the interview can continue.');
  }, [isScreenSharingActive, localScreenShare, ended, isMobileDevice]);

  // Tell the agent what this device can do, as soon as the room is live. A
  // phone cannot screen-share, so this is what stops the agent from asking.
  React.useEffect(() => {
    if (connection !== ConnectionState.Connected || !room?.localParticipant) return;
    const payload = new TextEncoder().encode(
      JSON.stringify({ type: 'client_capabilities', screen_share: !isMobileDevice }),
    );
    const publish = () =>
      room.localParticipant
        .publishData(payload, { reliable: true, topic: 'eco-screen-share' })
        .catch((e: unknown) => console.warn('client_capabilities publish failed', e));
    void publish();
    // Re-send once shortly after, in case the agent's data handler was not
    // wired at the instant we connected.
    const t = window.setTimeout(publish, 1500);
    return () => window.clearTimeout(t);
  }, [room, connection, isMobileDevice]);

  // The agent asks us to open the share picker as soon as it prompts for the
  // screen. Doing it for the candidate means the interview does not stall on
  // them finding the button.
  const sharePromptedRef = React.useRef(false);
  // Set once the agent signals the interview is over, so the end-screen
  // transition fires exactly once even though the message is sent reliably.
  const concludedSignalRef = React.useRef(false);
  React.useEffect(() => {
    if (!room) return;
    let concludeTimer: number | undefined;
    const onData = (
      payload: Uint8Array,
      _participant?: unknown,
      _kind?: unknown,
      topic?: string,
    ) => {
      if (topic === 'iv3-transcript') {
        try {
          const m = JSON.parse(new TextDecoder().decode(payload)) as {
            type?: string;
            role?: string;
            text?: string;
            seq?: number;
          };
          if (m?.type === 'transcript' && typeof m.text === 'string' && m.text.trim()) {
            setBridgeLines((prev) =>
              [
                ...prev,
                {
                  id: String(m.seq ?? `${Date.now()}-${prev.length}`),
                  text: m.text!.trim(),
                  identity: m.role === 'assistant' ? ECO_IDENTITY : 'candidate',
                },
              ].slice(-40),
            );
          }
        } catch {
          /* ignore malformed payloads */
        }
        return;
      }
      if (topic && topic !== 'eco-screen-share') return;
      let msg: { type?: string; device?: string } | null = null;
      try {
        msg = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }

      // The agent has finished its closing line and told us the interview is
      // over. It deliberately keeps the candidate in the room (no disconnect to
      // key off), so we drive the wrap-up screen from this signal ourselves.
      if (msg?.type === 'interview_concluded') {
        if (concludedSignalRef.current) return;
        concludedSignalRef.current = true;
        // Let the final syllable drain before swapping to the concluded screen.
        concludeTimer = window.setTimeout(() => {
          setFinalDuration((prev) => prev ?? secondsRef.current);
          setEnded(true);
          try {
            room.disconnect();
          } catch (err) {
            console.warn('Disconnect error on conclude:', err);
          }
        }, 1000);
        return;
      }

      // The interviewer can switch the microphone or camera back on for the
      // candidate. The agent fires this and moves on without waiting, so the
      // outcome is reported back on the same channel: the agent treats a browser
      // refusal differently from a request the candidate ignored, and stops
      // escalating a device the platform will not give us.
      if (msg?.type === 'request_media') {
        const device = msg.device;
        if (device !== 'camera' && device !== 'mic') return;
        const label = device === 'camera' ? 'Camera' : 'Microphone';
        void (async () => {
          try {
            if (device === 'camera') {
              await localParticipant.setCameraEnabled(true);
            } else {
              await localParticipant.setMicrophoneEnabled(true);
            }
            // Never silent: the candidate is told who turned it on.
            toast(`${label} turned on by the interviewer`);
            await localParticipant.publishData(
              new TextEncoder().encode(JSON.stringify({ type: 'media_enabled', device })),
              { reliable: true, topic: 'eco-screen-share' },
            );
          } catch (e) {
            console.warn(`${device} enable request failed`, e);
            toast.error(
              device === 'camera'
                ? 'Could not turn on your camera — please switch it on yourself.'
                : 'Could not turn on your microphone — please switch it on yourself.',
            );
            await localParticipant
              .publishData(
                new TextEncoder().encode(JSON.stringify({ type: 'media_denied', device })),
                { reliable: true, topic: 'eco-screen-share' },
              )
              .catch(() => undefined);
          }
        })();
        return;
      }

      if (msg?.type !== 'request_screen_share') return;
      // We told the agent up front that a phone cannot share; ignore a prompt
      // that raced that message rather than trying a picker that would fail.
      if (isMobileDevice) return;
      if (sharePromptedRef.current || sharing || isScreenSharingActive) return;
      sharePromptedRef.current = true;
      // Opening the picker drops fullscreen; ask to restore it once it closes.
      restoreFullscreenRef.current = true;
      // Chrome requires transient user activation for getDisplayMedia, so this
      // can be refused when the candidate has not clicked recently. Surface the
      // button and tell them rather than failing silently.
      void (async () => {
        try {
          await localParticipant.setScreenShareEnabled(true);
          setSharing(true);
        } catch {
          sharePromptedRef.current = false;
          restoreFullscreenRef.current = false;
          setSharePromptVisible(true);
          toast('Please choose what to share — click “Share screen”.');
        }
      })();
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      if (concludeTimer) window.clearTimeout(concludeTimer);
    };
  }, [room, localParticipant, sharing, isScreenSharingActive, isMobileDevice]);

  const downloadTranscript = () => {
    if (lines.length === 0) {
      toast('No transcript available to export yet');
      return;
    }
    const content = lines
      .map((l) => `[${isEco(l.identity) ? 'Monica' : candidateName}]: ${l.text}`)
      .join('\n\n');
    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `interview-transcript-${candidateName.toLowerCase().replace(/\s+/g, '-')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Transcript downloaded');
    setMoreMenuOpen(false);
  };

  // ────────────────────────────────────────────────────────────────────────
  // Post-Interview Completed Screen (Cinematic Framer Motion)
  // ────────────────────────────────────────────────────────────────────────
  if (ended) {
    return (
      <div className="relative isolate flex min-h-[100dvh] w-full flex-col justify-between overflow-hidden bg-[#06080C] px-6 sm:px-12 lg:px-16 py-8 sm:py-12 font-sans text-white antialiased select-none">
        {/* Cinematic ambient background glow */}
        <motion.div
          className="pointer-events-none absolute -top-40 left-1/4 h-[650px] w-[900px] -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,rgba(36,91,255,0.12),rgba(32,200,245,0.08),rgba(0,0,0,0)_70%)] blur-[140px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 1.5 }}
        />
        <motion.div
          className="pointer-events-none absolute -bottom-40 right-1/4 h-[600px] w-[800px] rounded-full bg-[radial-gradient(circle_at_center,rgba(16,185,129,0.14),rgba(0,0,0,0)_70%)] blur-[140px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 1.5, delay: 0.3 }}
        />

        {/* Cinematic Vignette */}
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_40%,rgba(0,0,0,0.85)_100%)]" />

        {/* ── STAGE 1: CENTER PRESENTATION ── */}
        {concludedStage === 'center' && (
          <div className="fixed inset-0 z-30 flex flex-col items-center justify-center pointer-events-none px-6">
            {/* Soft central radiant aura */}
            <motion.div
              className="absolute h-[420px] w-[420px] rounded-full bg-[radial-gradient(circle_at_center,rgba(52,211,153,0.14),rgba(32,200,245,0.08),rgba(0,0,0,0)_70%)] blur-[90px]"
              animate={{ opacity: [0.5, 0.8, 0.5], scale: [0.96, 1.06, 0.96] }}
              transition={{ duration: 3, repeat: Infinity, ease: 'easeInOut' }}
            />

            <motion.div
              layoutId="interview-concluded-title-container"
              transition={{ duration: 1.1, ease: EASE }}
              className="flex flex-col items-center text-center"
            >
              <motion.h1
                layoutId="interview-concluded-heading"
                initial={{ opacity: 0, scale: 0.9, filter: 'blur(10px)' }}
                animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
                transition={{ duration: 0.7, ease: EASE }}
                className="text-5xl sm:text-7xl lg:text-8xl font-black tracking-tight bg-gradient-to-b from-white via-neutral-100 to-neutral-400 bg-clip-text text-transparent"
              >
                Interview Concluded
              </motion.h1>
            </motion.div>
          </div>
        )}

        {/* ── STAGE 2: SETTLED EXECUTIVE SPLIT VIEW ── */}
        {concludedStage === 'settled' && (
          <>
            {/* Main Split Section: Left Bottom Hero + Right Telemetry Card */}
            <div className="relative z-10 mx-auto my-auto grid w-full max-w-7xl grid-cols-1 items-end gap-12 lg:grid-cols-12 lg:gap-16 py-8">
              {/* Left Side: Shifted to bottom-left */}
              <div className="flex flex-col items-start text-left lg:col-span-7 space-y-4">
                {/* Logo professionally placed on the top of the title */}
                <motion.div
                  initial={{ opacity: 0, y: -16 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.8, delay: 0.1, ease: EASE }}
                  className="flex items-center gap-3 mb-1"
                >
                  <img
                    src="/logo.png"
                    alt="MeeXt Logo"
                    className="h-8 w-auto object-contain select-none"
                  />
                  <span className="h-4 w-px bg-white/20" />
                  <span className="text-xs font-semibold tracking-wide text-white/80">
                    MeeXt by HireXt
                  </span>
                </motion.div>

                {/* Shifted Heading */}
                <motion.div
                  layoutId="interview-concluded-title-container"
                  transition={{ duration: 1.1, ease: EASE }}
                  className="flex flex-col items-start text-left"
                >
                  <motion.h1
                    layoutId="interview-concluded-heading"
                    className="text-4xl sm:text-6xl lg:text-7xl font-black tracking-tight leading-[1.08] bg-gradient-to-b from-white via-neutral-100 to-neutral-400 bg-clip-text text-transparent"
                  >
                    Interview Concluded
                  </motion.h1>
                </motion.div>

                {/* Candidate personalized confirmation */}
                <motion.p
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.7, delay: 0.25 }}
                  className="text-sm sm:text-base text-neutral-300/90 leading-relaxed max-w-xl pt-1"
                >
                  Thank you, <span className="text-white font-medium">{candidateName}</span>. Your
                  interview responses have been submitted.
                </motion.p>

                {/* Session meta — sits under the thank-you on the left so the
                    right column is dedicated to the feedback form. */}
                <motion.dl
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.7, delay: 0.35, ease: EASE }}
                  className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <dt className="text-white/40">Session</dt>
                    <dd className="font-semibold text-white/90 truncate max-w-[16rem]">
                      {interviewTitle && interviewTitle !== 'Assessment'
                        ? interviewTitle
                        : 'Technical Assessment'}
                    </dd>
                  </div>
                  <div className="flex items-center gap-2">
                    <dt className="text-white/40">Duration</dt>
                    <dd className="font-mono font-bold text-sky-400">
                      {fmt(finalDuration ?? seconds)}
                    </dd>
                  </div>
                  <div className="flex items-center gap-2">
                    <dt className="text-white/40">Status</dt>
                    <dd className="text-emerald-400 font-medium">Submitted</dd>
                  </div>
                  {/* Recording outcome. The candidate's copy is downloaded the
                      moment the interview ends; "Saved" means the server has
                      its copy too, "On your device" means only the local one
                      survives, so it is called out rather than hidden. */}
                  {recorder.label && (
                    <div className="flex items-center gap-2">
                      <dt className="text-white/40">Recording</dt>
                      <dd
                        className={
                          recorder.status === 'saved'
                            ? 'text-emerald-400 font-medium'
                            : recorder.status === 'device-only'
                              ? 'text-amber-300 font-medium'
                              : 'text-sky-400 font-medium'
                        }
                      >
                        {recorder.label}
                      </dd>
                    </div>
                  )}
                </motion.dl>
              </div>

              {/* Right Side: Telemetry Card */}
              <motion.div
                initial={{ opacity: 0, x: 40 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.7, delay: 0.15, ease: EASE }}
                className="flex w-full flex-col items-center lg:col-span-5 lg:items-end"
              >
                <div className="w-full max-w-md rounded-3xl border border-white/[0.08] bg-white/[0.02] p-6 sm:p-7 shadow-[0_25px_70px_-15px_rgba(0,0,0,0.85)] backdrop-blur-2xl space-y-4 text-left">
                  {/* Feedback form or done state */}
                  <AnimatePresence mode="wait">
                    {feedbackView === 'form' ? (
                      <motion.div
                        key="fb-form"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        transition={{ duration: 0.35 }}
                        className="space-y-4"
                      >
                        <div>
                          <p className="text-xs font-semibold text-white/80 mb-0.5">
                            Rate your experience
                          </p>
                          <p className="text-[10px] text-white/40 leading-relaxed">
                            Your honest feedback helps us improve the interview quality.
                          </p>
                        </div>

                        {/* Overall star rating */}
                        <div className="space-y-1.5">
                          <span className="text-[10px] text-white/50 uppercase tracking-wider">
                            Overall
                          </span>
                          <div className="flex items-center gap-1">
                            {[1, 2, 3, 4, 5].map((n) => (
                              <button
                                key={n}
                                type="button"
                                onMouseEnter={() => setFbHover(n)}
                                onMouseLeave={() => setFbHover(0)}
                                onClick={() => setFbOverall(n)}
                                className="transition-transform hover:scale-110 focus:outline-none"
                              >
                                <svg
                                  viewBox="0 0 20 20"
                                  className={`w-6 h-6 transition-colors ${n <= (fbHover || fbOverall) ? 'text-amber-400' : 'text-white/20'}`}
                                  fill="currentColor"
                                >
                                  <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                                </svg>
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Aspect ratings — compact labels */}
                        {(
                          [
                            ['knowledge', 'Knowledge'],
                            ['communication', 'Communication'],
                            ['professionalism', 'Professionalism'],
                            ['clarity', 'Question Clarity'],
                            ['experience', 'Overall Experience'],
                          ] as const
                        ).map(([key, label]) => (
                          <div key={key} className="flex items-center justify-between gap-2">
                            <span className="text-[10px] text-white/50 shrink-0">{label}</span>
                            <div className="flex items-center gap-0.5">
                              {[1, 2, 3, 4, 5].map((n) => (
                                <button
                                  key={n}
                                  type="button"
                                  onClick={() => setFbAspects((prev) => ({ ...prev, [key]: n }))}
                                  className="focus:outline-none"
                                >
                                  <svg
                                    viewBox="0 0 20 20"
                                    className={`w-4 h-4 transition-colors ${n <= fbAspects[key] ? 'text-amber-400' : 'text-white/15'}`}
                                    fill="currentColor"
                                  >
                                    <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                                  </svg>
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}

                        {/* Quick reasons — only when the rating is below 5.
                            Chips are suggestions, not a substitute: the box
                            below is still required before Submit enables. */}
                        {fbOverall > 0 && fbOverall < 5 && (
                          <div className="space-y-1.5">
                            <span className="text-[10px] text-white/50 uppercase tracking-wider">
                              What went wrong?
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {NEGATIVE_REASONS.map((r) => (
                                <button
                                  key={r}
                                  type="button"
                                  onClick={() => setFbSuggestion(r)}
                                  className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[10px] text-white/60 transition-colors hover:border-white/20 hover:text-white/90 cursor-pointer"
                                >
                                  {r}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Suggestion */}
                        <textarea
                          rows={2}
                          value={fbSuggestion}
                          onChange={(e) => setFbSuggestion(e.target.value)}
                          placeholder="What went well, or what could be better?"
                          maxLength={2000}
                          className="w-full resize-none rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5 text-xs text-white/80 placeholder-white/25 focus:outline-none focus:border-white/20 transition-colors"
                        />

                        {fbError && <p className="text-[10px] text-red-400">{fbError}</p>}

                        {/* Submit / Skip */}
                        <div className="flex flex-col gap-2 pt-1">
                          <button
                            type="button"
                            disabled={fbSubmitting}
                            onClick={async () => {
                              setFbError(null);
                              // The rating is optional, but not partial: either
                              // every star is given or none.
                              const aspectKeys = [
                                'knowledge',
                                'communication',
                                'professionalism',
                                'clarity',
                                'experience',
                              ] as const;
                              const ratingComplete =
                                fbOverall > 0 && aspectKeys.every((k) => fbAspects[k] > 0);
                              const ratingEmpty =
                                fbOverall === 0 && aspectKeys.every((k) => fbAspects[k] === 0);
                              if (!ratingComplete && !ratingEmpty) {
                                setFbError(
                                  'Please rate every question, or leave the rating blank.',
                                );
                                return;
                              }
                              if (!fbSuggestion.trim()) {
                                setFbError('Please add a short suggestion.');
                                return;
                              }
                              const feedbackSessionId = reportSessionId;
                              const apiBase = (process.env.NEXT_PUBLIC_API_URL || '').replace(
                                /\/$/,
                                '',
                              );
                              const reportHref = resultPageUrl(resultBase, feedbackSessionId);
                              if (!feedbackSessionId || !apiBase || !reportHref) {
                                setFbError('Feedback is unavailable right now.');
                                return;
                              }
                              setFbSubmitting(true);
                              try {
                                const res = await fetch(
                                  `${apiBase}/api/interview/session/${encodeURIComponent(feedbackSessionId)}/feedback`,
                                  {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    credentials: 'include',
                                    // Suggestion is required; the rating is
                                    // optional, so the stars are only sent when
                                    // every one of them was given.
                                    body: JSON.stringify({
                                      suggestion: fbSuggestion.trim(),
                                      ...(ratingComplete
                                        ? { overall: fbOverall, aspects: fbAspects }
                                        : {}),
                                    }),
                                  },
                                );
                                if (res.ok) {
                                  // Submitted: back to the app window, this tab closes.
                                  returnToOpener(reportHref);
                                } else {
                                  const body = await res.json().catch(() => ({}));
                                  setFbError(body?.message || 'Could not submit feedback.');
                                }
                              } catch {
                                setFbError('Network error. Please try again.');
                              } finally {
                                setFbSubmitting(false);
                              }
                            }}
                            className="inline-flex h-10 w-full items-center justify-center rounded-xl bg-white/10 hover:bg-white/[0.15] border border-white/[0.08] text-xs font-semibold text-white transition-all active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                          >
                            {fbSubmitting ? 'Submitting…' : 'Submit Feedback'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              // Skip must NOT post anything — an empty submission
                              // would be saved as if the candidate had answered.
                              // Hand them back to the web client's result page,
                              // where the same form is waiting for them.
                              const href = resultPageUrl(resultBase, reportSessionId);
                              if (href) returnToOpener(href);
                              else setFeedbackView('done');
                            }}
                            className="text-[10px] text-white/30 hover:text-white/60 transition-colors cursor-pointer"
                          >
                            Skip — rate it later
                          </button>
                        </div>
                      </motion.div>
                    ) : (
                      <motion.div
                        key="fb-done"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.4 }}
                        className="space-y-3 pt-1"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            const href = resultPageUrl(resultBase, reportSessionId);
                            if (href) returnToOpener(href);
                            else if (typeof window !== 'undefined') window.location.href = DEFAULT_RESULT_BASE;
                          }}
                          className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#20C8F5] via-[#245BFF] to-[#F34BB5] px-6 text-sm font-bold text-white shadow-[0_0_28px_rgba(32,200,245,0.35)] transition-all hover:shadow-[0_0_40px_rgba(32,200,245,0.55)] active:scale-[0.98] cursor-pointer"
                        >
                          View Scorecard &amp; Report
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </motion.div>
            </div>

            {/* Bottom Footer */}
            <motion.footer
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.6, delay: 0.5 }}
              className="relative z-10 flex w-full items-center justify-between text-[11px] text-white/35 pt-4"
            >
              <span>MeeXt by HireXt</span>
              <span>Session Concluded</span>
            </motion.footer>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="relative isolate flex h-[100dvh] w-full flex-col overflow-hidden bg-black font-sans text-eco-fg antialiased select-none">
      <BackgroundBeams />

      {/* ── Mandatory device warning (mic / camera / screen share off) ── */}
      <AnimatePresence>
        {ruleWarnings.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            role="alert"
            className="fixed left-1/2 top-16 z-[80] w-[min(92vw,560px)] -translate-x-1/2 rounded-2xl border border-rose-400/40 bg-rose-950/90 px-4 py-3 text-left shadow-2xl backdrop-blur-md"
          >
            <p className="flex items-center gap-2 text-[12px] font-bold uppercase tracking-wider text-rose-200">
              <WarningIcon size={14} />
              Interview rule warning
            </p>
            <ul className="mt-1.5 space-y-1 text-[12px] font-medium leading-snug text-rose-50">
              {ruleWarnings.map((w) => (
                <li key={w}>• {w}</li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Fullscreen detection ──
          The interview opens fullscreen on join. If fullscreen is dropped (the
          screen-share picker does this on its own), we try to restore it; when
          the browser refuses, this warning offers a one-tap return. */}
      <AnimatePresence>
        {!fullscreen && canRequestFullscreen && (
          <motion.button
            key="fullscreen-warning"
            type="button"
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.3, ease: EASE }}
            onClick={enterFullscreen}
            className="fixed left-1/2 top-3 z-[60] flex -translate-x-1/2 items-center gap-2 rounded-full border border-amber-300/40 bg-amber-500/20 px-4 py-2 text-[11px] font-semibold text-amber-50 shadow-lg shadow-amber-950/30 backdrop-blur-md transition-colors hover:bg-amber-500/30 cursor-pointer"
          >
            <WarningIcon size={14} />
            Fullscreen was exited — tap to return for the best interview experience
          </motion.button>
        )}
      </AnimatePresence>

      {/* ── Reconnect Recovery Overlay ── */}
      <AnimatePresence>
        {reconnecting && !ended && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
            className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-black/75 backdrop-blur-md"
            role="status"
            aria-live="assertive"
          >
            <span className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-[#20C8F5]" />
            <div className="flex flex-col items-center gap-1 text-center">
              <span className="text-sm font-semibold text-white">Reconnecting…</span>
              <span className="text-xs text-white/50">
                Your connection dropped. The interview will resume automatically — please stay on
                this page.
              </span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Top Header ── */}
      <header className="relative z-20 flex w-full shrink-0 items-center justify-between border-b border-white/[0.06] bg-neutral-950/40 px-4 sm:px-8 py-3 backdrop-blur-xl">
        {/* Brand & Interview Session Info */}
        <div className="flex min-w-0 items-center gap-3">
          <img
            src="/logo.png"
            alt="HireXt Logo"
            className="h-7 w-auto object-contain select-none"
          />
          <span className="h-4 w-px bg-white/15" />
          <span className="text-xs font-semibold uppercase tracking-wider text-white">
            Interview
          </span>

          <span className="h-3.5 w-px bg-white/15" />

          <div className="flex min-w-0 items-center gap-2">
            <span className="hidden sm:inline text-xs font-medium text-white/80 max-w-[160px] sm:max-w-none truncate">
              {interviewTitle}
            </span>
          </div>
        </div>

        {/* Live Status Indicators */}
        <div className="flex items-center gap-2 sm:gap-3">
          {/* AI State Pill */}
          <div
            className="hidden sm:inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-[11px] font-medium text-white/80"
            aria-live="polite"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full transition-all duration-300 ${
                agentState === 'speaking'
                  ? 'bg-[#F34BB5] shadow-[0_0_8px_#F34BB5]'
                  : agentState === 'thinking'
                    ? 'bg-[#FFC45E] animate-pulse shadow-[0_0_8px_#FFC45E]'
                    : 'bg-[#20C8F5] shadow-[0_0_6px_#20C8F5]'
              }`}
            />
            <span>Monica is {statusWord.toLowerCase()}</span>
          </div>

          {/* Recording & Timer — the red light only burns while this browser is
              actually recording. Phones cannot record, so they get a neutral
              timer instead of a recording indicator that would be a lie. */}
          <div
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] font-semibold ${
              recorder.status === 'recording'
                ? 'border-[#F52D45]/30 bg-[#F52D45]/15 text-[#F52D45]'
                : 'border-white/[0.08] bg-white/[0.03] text-white/70'
            }`}
            title={
              recorder.status === 'recording'
                ? 'This interview is being recorded'
                : 'Elapsed time'
            }
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                recorder.status === 'recording' ? 'bg-[#F52D45] animate-pulse' : 'bg-white/30'
              }`}
            />
            {recorder.status === 'recording' && <span className="hidden sm:inline">REC</span>}
            <span className="font-mono tabular-nums">{fmt(seconds)}</span>
          </div>

          {/* Participants Counter Badge & Popover */}
          <div className="relative" ref={participantsRef}>
            <button
              type="button"
              onClick={() => setParticipantsOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 sm:gap-2 rounded-full border px-2.5 sm:px-3 py-1.5 text-[11px] font-medium transition-all ${
                participantsOpen
                  ? 'border-[#20C8F5]/60 bg-[#20C8F5]/20 text-[#53E0EC] shadow-[0_0_12px_rgba(32,200,245,0.25)]'
                  : 'border-white/[0.08] bg-white/[0.03] text-white/80 hover:bg-white/[0.08] hover:text-white hover:border-white/20'
              }`}
              title="Participants"
              aria-expanded={participantsOpen}
            >
              <UsersIcon
                size={14}
                className={participantsOpen ? 'text-[#20C8F5]' : 'text-white/70'}
              />
              <span className="font-semibold text-white">{participantCount}</span>
              <span className="hidden sm:inline text-white/60">Participants</span>
              <ChevronDownIcon
                size={12}
                className={`transition-transform duration-200 text-white/50 ${participantsOpen ? 'rotate-180 text-white' : ''}`}
              />
            </button>

            {/* Participants Popover */}
            {participantsOpen && (
              <div className="absolute right-0 top-full mt-2 w-72 rounded-2xl border border-white/10 bg-neutral-900/95 p-3.5 shadow-2xl backdrop-blur-xl z-50 animate-in fade-in zoom-in-95 duration-150">
                <div className="flex items-center justify-between pb-2.5 mb-2.5 border-b border-white/[0.08]">
                  <div className="flex items-center gap-2">
                    <UsersIcon size={14} className="text-[#20C8F5]" />
                    <span className="text-xs font-semibold text-white">Participants</span>
                  </div>
                  <span className="text-[10px] font-medium text-[#20C8F5] bg-[#20C8F5]/10 px-2 py-0.5 rounded-full border border-[#20C8F5]/20">
                    {participantCount} Active
                  </span>
                </div>

                <div className="flex flex-col gap-2">
                  {/* Monica AI Interviewer */}
                  <div className="flex items-center justify-between p-2 rounded-xl bg-white/[0.03] border border-white/[0.05]">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-tr from-[#245BFF] to-[#20C8F5] text-white font-semibold text-xs shadow-[0_0_10px_rgba(32,200,245,0.3)]">
                        M
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-neutral-900 ${speaking ? 'bg-[#F34BB5]' : 'bg-[#20C8F5]'}`}
                        />
                      </div>
                      <div className="min-w-0 flex flex-col">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium text-white truncate">Monica</span>
                          <span className="text-[9px] font-semibold uppercase tracking-wider text-[#20C8F5] bg-[#20C8F5]/15 px-1.5 py-0.2 rounded border border-[#20C8F5]/30">
                            AI
                          </span>
                        </div>
                        <span className="text-[10px] text-white/50 truncate">
                          {speaking ? 'Speaking...' : 'Listening...'}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 text-white/60">
                      <span
                        className={`h-2 w-2 rounded-full ${speaking ? 'bg-[#F34BB5] animate-pulse' : 'bg-[#20C8F5]'}`}
                      />
                    </div>
                  </div>

                  {/* Candidate (You) */}
                  <div className="flex items-center justify-between p-2 rounded-xl bg-white/[0.03] border border-white/[0.05]">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white font-semibold text-xs border border-white/10">
                        {getInitials(candidateName)}
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-neutral-900 ${isLocalMicLive ? 'bg-emerald-400' : 'bg-[#F52D45]'}`}
                        />
                      </div>
                      <div className="min-w-0 flex flex-col">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium text-white truncate">
                            {candidateName || 'Candidate'}
                          </span>
                          <span className="text-[9px] font-medium text-white/40 bg-white/5 px-1.5 py-0.2 rounded">
                            You
                          </span>
                        </div>
                        <span className="text-[10px] text-white/50">
                          {isLocalMicLive ? 'Mic Active' : 'Muted'} •{' '}
                          {isLocalVideoLive ? 'Cam On' : 'Cam Off'}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 text-white/60">
                      {isLocalMicLive ? (
                        <MicIcon size={13} className="text-emerald-400" />
                      ) : (
                        <MicOffIcon size={13} className="text-[#F52D45]" />
                      )}
                      {isLocalVideoLive ? (
                        <CameraIcon size={13} className="text-emerald-400" />
                      ) : (
                        <CameraOffIcon size={13} className="text-[#F52D45]" />
                      )}
                    </div>
                  </div>

                  {/* Additional LiveKit Remote Participants if any */}
                  {participants
                    .filter((p) => !p.isLocal && p.identity !== ECO_IDENTITY)
                    .map((p) => (
                      <div
                        key={p.identity}
                        className="flex items-center justify-between p-2 rounded-xl bg-white/[0.03] border border-white/[0.05]"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white font-semibold text-xs border border-white/10">
                            {getInitials(p.name || p.identity)}
                          </div>
                          <div className="min-w-0 flex flex-col">
                            <span className="text-xs font-medium text-white truncate">
                              {p.name || p.identity}
                            </span>
                            <span className="text-[10px] text-white/50">Observer</span>
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </div>

          {/* Fullscreen Button */}
          <button
            type="button"
            onClick={toggleFullscreen}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/70 hover:bg-white/10 hover:text-white transition-all active:scale-95"
            title={fullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
          >
            {fullscreen ? <ShrinkIcon size={14} /> : <ExpandIcon size={14} />}
          </button>
        </div>
      </header>

      {/* ── Main Viewport Stage ── */}
      <main className="relative z-10 flex min-h-0 flex-1 flex-col gap-2.5 px-3 sm:px-6 py-2 container mx-auto w-full">
        {/* SCREEN SHARE STAGE — only for a REMOTE share.
            The candidate is never shown a mirror of their own screen: they can
            already see it, and swapping the interview layout for it is
            disorienting. When they share, the normal layout stays and a compact
            "you are sharing" chip appears instead. */}
        {remoteScreenShare ? (
          <div className="relative flex flex-1 overflow-hidden rounded-[1.75rem] border border-eco-accent/30 bg-black shadow-2xl">
            <div className="relative flex h-full w-full items-center justify-center">
              <VideoTrack trackRef={screenShareTrack!} className="h-full w-full object-contain" />

              {/* Screen Share Overlay Header */}
              <div className="absolute top-3 left-3 z-20 flex items-center gap-2 rounded-full border border-white/10 bg-black/60 px-3 py-1.5 text-[11px] font-medium text-white/90 backdrop-blur-md">
                <ScreenShareIcon size={14} className="text-eco-accent" />
                <span>
                  {screenShareTrack?.participant?.isLocal
                    ? 'You are presenting your screen'
                    : `${screenShareTrack?.participant?.identity || 'Interviewer'} is presenting`}
                </span>
              </div>

              {/* Floating Picture-in-Picture Dock for AI & Candidate */}
              <div className="absolute bottom-4 right-4 z-20 flex gap-3">
                <div className="relative h-28 w-44 overflow-hidden rounded-2xl border border-white/15 bg-neutral-900 shadow-2xl backdrop-blur-xl">
                  <div className="flex h-full w-full items-center justify-center bg-black/70">
                    <span
                      className={`h-3 w-3 rounded-full ${speaking ? 'bg-eco-accent animate-ping' : 'bg-white/30'}`}
                    />
                  </div>
                  <span className="absolute bottom-1.5 left-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-medium text-white/90">
                    Monica
                  </span>
                </div>

                <div className="relative h-28 w-44 overflow-hidden rounded-2xl border border-white/15 bg-neutral-900 shadow-2xl backdrop-blur-xl">
                  {isLocalVideoLive && localVideoMst ? (
                    <LocalSelfView mst={localVideoMst} />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-black/70 text-white/40">
                      <CameraOffIcon size={16} />
                      <span className="text-[10px] mt-1">Cam Off</span>
                    </div>
                  )}
                  <span className="absolute bottom-1.5 left-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-medium text-white/90">
                    You
                  </span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid flex-1 grid-cols-1 grid-rows-[auto_1fr] lg:grid-rows-none lg:grid-cols-12 gap-5 min-h-0 w-full h-full items-stretch">
            {/* ── Left Side: Flowing Live Transcript Area (No Box, Auto-flowing, 4 Recent) ── */}
            <div className="lg:col-span-7 xl:col-span-8 flex flex-col justify-between min-h-0 h-full relative py-2 px-1 sm:px-3 order-2 lg:order-1">
              {/* Transcript Stream Header */}
              {/* <div className="flex items-center justify-end pb-3 border-b border-white/[0.06] mb-auto">
                <div className="flex items-center gap-3">
                  <span className="text-[11px] text-white/40 hidden sm:inline">
                    Streaming last 4 exchanges
                  </span>
                  <button
                    type="button"
                    onClick={downloadTranscript}
                    className="flex items-center gap-1 text-[11px] font-medium text-white/60 hover:text-white transition-colors"
                    title="Export transcript as text"
                  >
                    <DownloadIcon size={13} />
                    <span>Export</span>
                  </button>
                </div>
              </div> */}

              {/* Flowing Transcript Dialogue Stream */}
              <div
                ref={transcriptContainerRef}
                className="relative flex flex-col justify-center gap-5 overflow-y-auto flex-1 py-4"
              >
                {/* Ambient top dissolution gradient */}
                <div className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-black to-transparent z-10" />

                {lines.length === 0 ? (
                  <div className="flex flex-col gap-2 py-8 my-auto opacity-80">
                    <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#20C8F5]">
                      {agentReady ? (
                        <span>Monica is ready to begin</span>
                      ) : (
                        <>
                          <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/20 border-t-[#20C8F5]" />
                          <span>Monica is joining…</span>
                        </>
                      )}
                    </div>
                    <p className="text-sm text-white/50 max-w-md leading-relaxed">
                      {agentReady
                        ? 'As you and Monica speak, the live dialogue will flow here dynamically with real-time recognition.'
                        : 'Hang tight while Monica connects — your camera and microphone are already live.'}
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-4 justify-end">
                    {lines.slice(-30).map((l, i) => {
                      const ecoLine = isEco(l.identity);
                      return (
                        <motion.div
                          key={l.id || `${l.identity}-${i}-${l.text.slice(0, 18)}`}
                          initial={{ opacity: 0, y: 14 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.35, ease: EASE }}
                          className={`flex flex-col w-full ${ecoLine ? 'items-start' : 'items-end'}`}
                        >
                          <div
                            className={`flex flex-col w-[80%] max-w-[80%] ${
                              ecoLine ? 'items-start text-left' : 'items-end text-right'
                            }`}
                          >
                            {/* Speaker Label (clean text, no pill, no dot) */}
                            <span
                              className={`text-[11px] font-semibold uppercase tracking-wider mb-1 ${
                                ecoLine ? 'text-white/40 text-left' : 'text-[#53E0EC]/70 text-right'
                              }`}
                            >
                              {ecoLine ? 'Monica' : `${candidateName} (You)`}
                            </span>

                            {/* Spoken dialogue text using Aceternity TextGenerateEffect */}
                            <div
                              className={`text-base sm:text-lg lg:text-xl font-semibold leading-relaxed tracking-tight ${
                                ecoLine ? 'text-white text-left' : 'text-[#53E0EC] text-right'
                              }`}
                            >
                              <TextGenerateEffect
                                words={l.text}
                                typingSpeed={10}
                                // Only the agent is paced to a spoken length; the
                                // candidate's own words have no audio to match.
                                durationMs={ecoLine ? estimateSpeechMs(l.text) : undefined}
                                interrupted={ecoLine && bargeInLineIds.has(l.id)}
                                className={`font-semibold ${ecoLine ? 'text-white text-left' : 'text-[#53E0EC] text-right'}`}
                              />
                            </div>
                          </div>
                        </motion.div>
                      );
                    })}
                    <div ref={transcriptEndRef} />
                  </div>
                )}

                {/* "Thinking" affordance — the pill covers the header, but the
                    candidate is looking at the transcript, so the cue belongs
                    here too. Only while Monica is actually generating. */}
                {agentState === 'thinking' && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="pointer-events-none flex items-center gap-2 px-1 pt-1 text-[11px] font-medium text-white/40"
                  >
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#FFC45E]" />
                    <span>Monica is thinking…</span>
                  </motion.div>
                )}
              </div>
            </div>

            {/* ── Right Side: AI & Candidate Stacked Vertically (Up and Down) ── */}
            <div className="lg:col-span-5 xl:col-span-4 flex flex-row lg:flex-col gap-3 min-h-0 h-full justify-center order-1 lg:order-2">
              {/* Eco AI Interviewer Tile (Top) */}
              <div className="rounded-[1.75rem] border border-white/[0.08] bg-white/[0.03] p-1.5 shadow-xl flex flex-col flex-1 min-h-0 aspect-square lg:aspect-auto">
                <div className="relative flex flex-1 min-h-0 w-full items-center justify-center overflow-hidden rounded-[calc(1.75rem-0.375rem)] bg-neutral-950/70 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]">
                  <div className="relative flex h-full w-full items-center justify-center">
                    {/* Bottom Wavy Audio Flow (Thin Sharp Lines) */}
                    <div className="absolute inset-x-0 bottom-0 h-28 sm:h-32 overflow-hidden pointer-events-none [mask-image:linear-gradient(to_top,black_70%,transparent_100%)]">
                      <WavyBackground
                        blur={0}
                        waveWidth={1.8}
                        waveOpacity={0.9}
                        speed="fast"
                        backgroundFill="transparent"
                        colors={['#FFC45E', '#FF7049', '#F34BB5', '#245BFF', '#20C8F5']}
                        audioEnergy={energy}
                        isSpeaking={speaking}
                        containerClassName="h-full w-full"
                      />
                    </div>

                    {/* Central Normal User DP with simple circle around */}
                    <div className="relative z-10 flex flex-col items-center gap-3">
                      <div
                        className={`relative rounded-full p-1 transition-all duration-300 ${
                          speaking
                            ? 'ring-2 ring-[#20C8F5] ring-offset-2 ring-offset-neutral-950 shadow-[0_0_20px_rgba(32,200,245,0.35)]'
                            : 'ring-1 ring-white/20 ring-offset-2 ring-offset-neutral-950'
                        }`}
                      >
                        <div className="relative h-20 w-20 sm:h-24 sm:w-24 overflow-hidden rounded-full border border-white/10 bg-neutral-900 shadow-xl">
                          <img
                            src="/images/eco-avatar.png"
                            alt="Monica"
                            className="h-full w-full object-cover"
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-2 rounded-full border border-white/10 bg-black/60 px-3.5 py-1 text-[11px] font-medium text-white/90 backdrop-blur-md shadow-md">
                        <span>Monica</span>
                      </div>
                    </div>
                  </div>

                  {/* Eco Bottom Pill — mic state. Monica's avatar video is
                      retired: she is audio-only, so the camera icon is
                      permanently off and her name always shows. */}
                  <div className="absolute bottom-3 left-3 z-20 flex items-center gap-2 rounded-full bg-black/60 px-2.5 py-1 text-[11px] font-medium text-white/90 backdrop-blur-md border border-white/10">
                    <span className="flex items-center gap-1" title="Camera off">
                      <CameraOffIcon size={12} className="text-[#F52D45]" />
                    </span>
                    <span className="flex items-center gap-1" title="Microphone live">
                      <MicIcon size={12} className="text-eco-accent" />
                    </span>
                    <span>Monica</span>
                  </div>
                </div>
              </div>

              {/* Candidate Tile (Bottom) */}
              <div className="rounded-[1.75rem] border border-white/[0.08] bg-white/[0.03] p-1.5 shadow-xl flex flex-col flex-1 min-h-0 aspect-square lg:aspect-auto">
                <motion.div
                  layoutId="eco-candidate-video"
                  transition={{ duration: 0.65, ease: EASE }}
                  className="relative flex flex-1 w-full items-center justify-center overflow-hidden rounded-[calc(1.75rem-0.375rem)] bg-neutral-950/70 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)]"
                >
                  <AnimatePresence mode="wait" initial={false}>
                    {isLocalVideoLive && localVideoMst ? (
                      <motion.div
                        key="cam-active"
                        className="absolute inset-0 flex items-center justify-center overflow-hidden"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.3, ease: EASE }}
                      >
                        <LocalSelfView mst={localVideoMst} />
                      </motion.div>
                    ) : showPoster ? (
                      // The frozen green-room frame, shown while the real track is
                      // still publishing. Without it the shared-element morph
                      // lands on an empty tile and the video pops in afterwards.
                      <motion.img
                        key="poster"
                        src={posterUrl}
                        alt=""
                        aria-hidden
                        className="absolute inset-0 h-full w-full scale-x-[-1] object-cover"
                        initial={{ opacity: 1 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.3 }}
                      />
                    ) : (
                      <motion.div
                        key="cam-muted"
                        className="flex flex-col items-center gap-2.5"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.3 }}
                      >
                        <div className="flex h-16 w-16 items-center justify-center rounded-full border border-white/15 bg-gradient-to-br from-neutral-800 to-neutral-900 text-lg font-bold text-white shadow-xl">
                          {getInitials(candidateName)}
                        </div>
                        <span className="text-xs font-medium text-white/50">Camera turned off</span>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Candidate Bottom Pill */}
                  <div className="absolute bottom-3 left-3 z-20 flex items-center gap-2 rounded-full bg-black/60 px-3 py-1 text-[11px] font-medium text-white/90 backdrop-blur-md border border-white/10">
                    <span>{candidateName} (You)</span>
                  </div>

                  {/* Microphone Status Pill */}
                  <div className="absolute bottom-3 right-3 z-20">
                    {!isLocalMicLive ? (
                      <div className="flex items-center gap-1.5 rounded-full border border-[#F52D45]/40 bg-[#F52D45]/20 px-2.5 py-1 text-[10px] font-semibold text-[#F52D45] backdrop-blur-md">
                        <MicOffIcon size={12} />
                        <span>Muted</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 rounded-full border border-[#20C8F5]/30 bg-[#20C8F5]/15 px-2.5 py-1 text-[10px] font-medium text-[#53E0EC] backdrop-blur-md">
                        <span className="relative flex h-1.5 w-1.5 items-center justify-center">
                          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#20C8F5] opacity-75" />
                          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#20C8F5]" />
                        </span>
                        <MicIcon size={12} />
                        <span>Mic On</span>
                      </div>
                    )}
                  </div>
                </motion.div>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* ── Screen Share Guidance Pill (When Not Sharing) ── */}
      <AnimatePresence>
        {/* Compact indicator while the candidate shares. The stage stays on the
            normal interview layout (see remoteScreenShare), so this is the only
            acknowledgement that sharing is live, plus the way to stop. */}
        {localScreenShare && !remoteScreenShare && (
          <motion.div
            className="relative z-10 mx-auto max-w-md w-full flex items-center justify-between gap-3 rounded-full border border-[#2ee6a6]/30 bg-[#2ee6a6]/[0.07] px-4 py-2 text-[11px] text-white/85 backdrop-blur-md mb-2 shadow-lg"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.3, ease: EASE }}
          >
            <div className="flex items-center gap-2">
              <ScreenShareIcon size={16} className="text-[#2ee6a6]" />
              <span>You are sharing your screen.</span>
            </div>
            <button
              type="button"
              onClick={toggleShare}
              className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-[10px] font-semibold text-white/80 transition-colors hover:bg-white/10"
            >
              Stop
            </button>
          </motion.div>
        )}

        {!isMobileDevice && !sharing && !isScreenSharingActive && (
          <motion.div
            className="relative z-10 mx-auto max-w-md w-full flex items-center justify-between gap-3 rounded-full border border-[#20C8F5]/20 bg-[#20C8F5]/[0.05] px-4 py-2 text-[11px] text-white/80 backdrop-blur-md mb-2 shadow-lg"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.3, ease: EASE }}
          >
            <div className="flex items-center gap-2">
              <ScreenShareIcon size={16} className="text-[#20C8F5]" />
              <span>Share screen anytime if code or diagrams are required.</span>
            </div>
            <button
              type="button"
              onClick={toggleShare}
              className="text-[#20C8F5] font-semibold hover:underline shrink-0"
            >
              Share now
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Floating Island Control Dock ── */}
      <div className="relative z-20 flex shrink-0 justify-center px-2 sm:px-4 pb-3 sm:pb-4 pt-1">
        <motion.footer
          className="inline-flex items-center justify-center gap-1 sm:gap-2 rounded-full border border-white/[0.12] bg-neutral-950/85 p-1.5 sm:p-2 backdrop-blur-2xl shadow-[0_16px_48px_rgba(0,0,0,0.7)]"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: EASE }}
        >
          {/* Split Mic Button */}
          <div className="relative" ref={micMenuRef}>
            <div
              className={`inline-flex h-11 items-stretch rounded-full border transition-all duration-200 overflow-hidden ${
                isLocalMicLive
                  ? 'border-white/10 bg-white/[0.06] text-white hover:bg-white/[0.10]'
                  : 'border-[#F52D45]/40 bg-[#F52D45]/20 text-[#F52D45] hover:bg-[#F52D45]/25'
              }`}
            >
              <button
                type="button"
                onClick={handleToggleMic}
                disabled={micActionPending}
                className="inline-flex items-center gap-2 px-3 sm:pl-3.5 sm:pr-2.5 text-xs font-semibold hover:bg-white/10 transition-colors active:scale-95 disabled:opacity-60"
                title={isLocalMicLive ? 'Mute microphone' : 'Unmute microphone'}
              >
                {isLocalMicLive ? <MicIcon size={16} /> : <MicOffIcon size={16} />}
                <span className="hidden sm:inline">{isLocalMicLive ? 'Mic' : 'Muted'}</span>
              </button>
              <div className="hidden sm:block w-px self-stretch bg-white/15 my-2" />
              <button
                type="button"
                onClick={() => {
                  setMicMenuOpen((v) => !v);
                  setCameraMenuOpen(false);
                  setMoreMenuOpen(false);
                }}
                className="hidden sm:inline-flex items-center px-2.5 text-white/60 hover:text-white hover:bg-white/10 transition-colors"
                title="Microphone & speaker settings"
              >
                <ChevronUpIcon
                  size={13}
                  className={`transition-transform duration-200 ${micMenuOpen ? 'rotate-180' : ''}`}
                />
              </button>
            </div>

            {/* Audio Device Menu Popover */}
            <AnimatePresence>
              {micMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 8, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 8, scale: 0.96 }}
                  transition={{ duration: 0.18 }}
                  className="absolute bottom-full left-0 mb-3 w-72 rounded-2xl border border-white/10 bg-neutral-950/95 p-3 shadow-2xl backdrop-blur-2xl z-30"
                >
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-white/40 px-2 pb-1">
                    Microphone
                  </div>
                  <div className="max-h-36 overflow-y-auto space-y-0.5">
                    {audioDevices.map((d, i) => {
                      const isSelected = activeAudioId ? activeAudioId === d.deviceId : i === 0;
                      return (
                        <button
                          key={d.deviceId || i}
                          type="button"
                          onClick={() =>
                            handleSwitchAudio(d.deviceId, d.label || `Microphone ${i + 1}`)
                          }
                          className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-xs text-left transition-colors ${
                            isSelected
                              ? 'bg-[#20C8F5]/15 text-[#20C8F5] font-medium'
                              : 'text-white/80 hover:bg-white/5 hover:text-white'
                          }`}
                        >
                          <span className="truncate pr-2">{d.label || `Microphone ${i + 1}`}</span>
                          {isSelected && (
                            <CheckIcon size={14} className="shrink-0 text-[#20C8F5]" />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <div className="my-2 h-px bg-white/10" />

                  <div className="text-[10px] font-semibold uppercase tracking-wider text-white/40 px-2 pb-1">
                    Speaker
                  </div>
                  <div className="max-h-36 overflow-y-auto space-y-0.5">
                    {speakerDevices.length === 0 ? (
                      <div className="px-2 py-1 text-xs text-white/40">Default system speaker</div>
                    ) : (
                      speakerDevices.map((d, i) => {
                        const isSelected = activeSpeakerId
                          ? activeSpeakerId === d.deviceId
                          : i === 0;
                        return (
                          <button
                            key={d.deviceId || i}
                            type="button"
                            onClick={() =>
                              handleSwitchSpeaker(d.deviceId, d.label || `Speaker ${i + 1}`)
                            }
                            className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-xs text-left transition-colors ${
                              isSelected
                                ? 'bg-[#20C8F5]/15 text-[#20C8F5] font-medium'
                                : 'text-white/80 hover:bg-white/5 hover:text-white'
                            }`}
                          >
                            <span className="truncate pr-2">{d.label || `Speaker ${i + 1}`}</span>
                            {isSelected && (
                              <CheckIcon size={14} className="shrink-0 text-[#20C8F5]" />
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>

                  <div className="my-2 h-px bg-white/10" />

                  <button
                    type="button"
                    onClick={playTestSound}
                    disabled={testSoundPlaying}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs font-medium text-[#20C8F5] hover:bg-[#20C8F5]/10 transition-colors"
                  >
                    <VolumeIcon size={14} />
                    <span>{testSoundPlaying ? 'Playing tone…' : 'Test speakers'}</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Split Camera Button */}
          <div className="relative" ref={cameraMenuRef}>
            <div
              className={`inline-flex h-11 items-stretch rounded-full border transition-all duration-200 overflow-hidden ${
                isLocalVideoLive
                  ? 'border-white/10 bg-white/[0.06] text-white hover:bg-white/[0.10]'
                  : 'border-[#F52D45]/40 bg-[#F52D45]/20 text-[#F52D45] hover:bg-[#F52D45]/25'
              }`}
            >
              <button
                type="button"
                onClick={handleToggleCamera}
                disabled={cameraActionPending}
                className="inline-flex items-center gap-2 px-3 sm:pl-3.5 sm:pr-2.5 text-xs font-semibold hover:bg-white/10 transition-colors active:scale-95 disabled:opacity-60"
                title={isLocalVideoLive ? 'Turn off camera' : 'Turn on camera'}
              >
                {isLocalVideoLive ? <CameraIcon size={16} /> : <CameraOffIcon size={16} />}
                <span className="hidden sm:inline">{isLocalVideoLive ? 'Camera' : 'Cam off'}</span>
              </button>
              <div className="hidden sm:block w-px self-stretch bg-white/15 my-2" />
              <button
                type="button"
                onClick={() => {
                  setCameraMenuOpen((v) => !v);
                  setMicMenuOpen(false);
                  setMoreMenuOpen(false);
                }}
                className="hidden sm:inline-flex items-center px-2.5 text-white/60 hover:text-white hover:bg-white/10 transition-colors"
                title="Camera device settings"
              >
                <ChevronUpIcon
                  size={13}
                  className={`transition-transform duration-200 ${cameraMenuOpen ? 'rotate-180' : ''}`}
                />
              </button>
            </div>

            {/* Camera Device Menu Popover */}
            <AnimatePresence>
              {cameraMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 8, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 8, scale: 0.96 }}
                  transition={{ duration: 0.18 }}
                  className="absolute bottom-full left-0 mb-3 w-64 rounded-2xl border border-white/10 bg-neutral-950/95 p-3 shadow-2xl backdrop-blur-2xl z-30"
                >
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-white/40 px-2 pb-1">
                    Select Camera
                  </div>
                  <div className="max-h-48 overflow-y-auto space-y-0.5">
                    {videoDevices.map((d, i) => {
                      const isSelected = activeVideoId ? activeVideoId === d.deviceId : i === 0;
                      return (
                        <button
                          key={d.deviceId || i}
                          type="button"
                          onClick={() =>
                            handleSwitchVideo(d.deviceId, d.label || `Camera ${i + 1}`)
                          }
                          className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-xs text-left transition-colors ${
                            isSelected
                              ? 'bg-[#20C8F5]/15 text-[#20C8F5] font-medium'
                              : 'text-white/80 hover:bg-white/5 hover:text-white'
                          }`}
                        >
                          <span className="truncate pr-2">{d.label || `Camera ${i + 1}`}</span>
                          {isSelected && (
                            <CheckIcon size={14} className="shrink-0 text-[#20C8F5]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Screen Share Button (hidden on phones, which cannot share) */}
          {!isMobileDevice && (
            <motion.button
              whileTap={{ scale: 0.95 }}
              onClick={toggleShare}
              className={`hidden sm:inline-flex h-11 items-center gap-1.5 rounded-full border px-3 sm:px-4 transition-all duration-200 ${
                sharing
                  ? 'border-[#20C8F5]/60 bg-[#20C8F5]/15 text-[#20C8F5]'
                  : 'border-white/10 bg-white/[0.06] text-white/80 hover:bg-white/[0.12] hover:text-white'
              }`}
              title={sharing ? 'Stop sharing screen' : 'Share your screen'}
            >
              <ScreenShareIcon size={17} />
              <span className="hidden sm:inline">{sharing ? 'Sharing' : 'Share'}</span>
            </motion.button>
          )}

          {/* Settings Button */}
          <motion.button
            whileTap={{ scale: 0.95 }}
            onClick={() => setSettingsOpen(true)}
            className="hidden sm:inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-white/80 hover:bg-white/[0.12] hover:text-white transition-all duration-200"
            title="Audio & Video Settings"
          >
            <SettingsIcon size={17} />
          </motion.button>

          {/* More Options (...) */}
          <div className="relative" ref={moreMenuRef}>
            <motion.button
              whileTap={{ scale: 0.95 }}
              onClick={() => {
                setMoreMenuOpen((v) => !v);
                setMicMenuOpen(false);
                setCameraMenuOpen(false);
              }}
              className={`inline-flex h-11 w-11 items-center justify-center rounded-full border transition-all duration-200 ${
                moreMenuOpen
                  ? 'border-white/20 bg-white/20 text-white'
                  : 'border-white/10 bg-white/[0.06] text-white/80 hover:bg-white/[0.12] hover:text-white'
              }`}
              title="More options"
            >
              <MoreIcon size={17} />
            </motion.button>

            <AnimatePresence>
              {moreMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 8, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 8, scale: 0.96 }}
                  transition={{ duration: 0.18 }}
                  className="absolute bottom-full right-0 mb-3 w-52 rounded-2xl border border-white/10 bg-neutral-950/95 p-2 shadow-2xl backdrop-blur-2xl z-30 space-y-0.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      toggleFullscreen();
                      setMoreMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs text-white/80 hover:bg-white/10 hover:text-white transition-colors"
                  >
                    {fullscreen ? <ShrinkIcon size={15} /> : <ExpandIcon size={15} />}
                    <span>{fullscreen ? 'Exit Full Screen' : 'Full Screen'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={downloadTranscript}
                    className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs text-white/80 hover:bg-white/10 hover:text-white transition-colors"
                  >
                    <DownloadIcon size={15} />
                    <span>Export Transcript</span>
                  </button>

                  <button
                    type="button"
                    onClick={copyMeetingLink}
                    className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs text-white/80 hover:bg-white/10 hover:text-white transition-colors"
                  >
                    <CopyIcon size={15} />
                    <span>Copy Room URL</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setSettingsOpen(true);
                      setMoreMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs text-white/80 hover:bg-white/10 hover:text-white transition-colors"
                  >
                    <SettingsIcon size={15} />
                    <span>Diagnostics &amp; Devices</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="h-6 w-px bg-white/10 mx-1" />

          {/* End Interview Button (Triggers Confirmation Modal) */}
          <motion.button
            whileTap={{ scale: 0.95 }}
            onClick={() => setConfirmLeaveOpen(true)}
            className="inline-flex h-11 items-center gap-2 rounded-full bg-[#F52D45] px-4 sm:px-5 text-xs font-bold text-white transition-all duration-200 hover:bg-[#d92238] active:bg-[#b8182c] shadow-[0_2px_16px_rgba(245,45,69,0.45)] hover:shadow-[0_4px_22px_rgba(245,45,69,0.6)] cursor-pointer"
            title="Conclude interview session"
          >
            <PhoneOffIcon size={16} />
            <span className="hidden sm:inline">End Interview</span>
          </motion.button>
        </motion.footer>
      </div>

      {/* ── Leave Interview Confirmation Dialog ── */}
      <AnimatePresence>
        {confirmLeaveOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-md p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ duration: 0.2 }}
              className="relative w-full max-w-md rounded-[2rem] border border-white/10 bg-neutral-950 p-6 shadow-2xl backdrop-blur-2xl text-white"
            >
              <div className="flex flex-col items-center text-center gap-4">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#F52D45]/30 bg-[#F52D45]/15 text-[#F52D45] shadow-[0_0_24px_rgba(245,45,69,0.25)]">
                  <PhoneOffIcon size={24} />
                </div>

                <div className="space-y-1.5">
                  <h3 className="text-lg font-bold tracking-tight text-white">
                    Conclude Interview Session?
                  </h3>
                  <p className="text-xs text-white/60 leading-relaxed">
                    Are you sure you want to end your interview? Once disconnected, your session
                    will be locked and your answers submitted for scoring.
                  </p>
                </div>

                <div className="flex w-full gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setConfirmLeaveOpen(false)}
                    className="flex-1 rounded-xl border border-white/10 bg-white/5 py-2.5 text-xs font-semibold text-white/80 hover:bg-white/10 transition-colors"
                  >
                    Stay in Interview
                  </button>
                  <button
                    type="button"
                    onClick={handleEndAndSubmit}
                    className="flex-1 rounded-xl bg-[#F52D45] py-2.5 text-xs font-semibold text-white shadow-lg hover:bg-[#d92238] transition-colors"
                  >
                    End &amp; Submit
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ── Settings & Diagnostics Modal ── */}
      <AnimatePresence>
        {settingsOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-md p-4">
            <motion.div
              className="relative w-full max-w-lg rounded-3xl border border-white/10 bg-neutral-950/95 p-6 shadow-2xl backdrop-blur-2xl text-white"
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ duration: 0.2 }}
            >
              <div className="flex items-center justify-between pb-4 border-b border-white/10 mb-4">
                <h3 className="text-base font-semibold tracking-tight text-white flex items-center gap-2">
                  <SettingsIcon size={18} />
                  Devices &amp; Diagnostics
                </h3>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-white/5 hover:bg-white/10 text-white/60 hover:text-white transition-colors"
                >
                  <CloseIcon size={16} />
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="text-[11px] font-semibold text-white/50 uppercase tracking-wider block mb-1.5">
                    Camera
                  </label>
                  <select
                    value={activeVideoId || ''}
                    onChange={(e) => {
                      const dev = videoDevices.find((d) => d.deviceId === e.target.value);
                      if (dev) handleSwitchVideo(dev.deviceId, dev.label || 'Camera');
                    }}
                    className="w-full rounded-xl border border-white/10 bg-neutral-900 px-3 py-2 text-xs text-white focus:outline-none focus:border-eco-accent"
                  >
                    {videoDevices.map((d, i) => (
                      <option
                        key={d.deviceId || i}
                        value={d.deviceId}
                        className="bg-neutral-900 text-white"
                      >
                        {d.label || `Camera ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-white/50 uppercase tracking-wider block mb-1.5">
                    Microphone
                  </label>
                  <select
                    value={activeAudioId || ''}
                    onChange={(e) => {
                      const dev = audioDevices.find((d) => d.deviceId === e.target.value);
                      if (dev) handleSwitchAudio(dev.deviceId, dev.label || 'Microphone');
                    }}
                    className="w-full rounded-xl border border-white/10 bg-neutral-900 px-3 py-2 text-xs text-white focus:outline-none focus:border-eco-accent"
                  >
                    {audioDevices.map((d, i) => (
                      <option
                        key={d.deviceId || i}
                        value={d.deviceId}
                        className="bg-neutral-900 text-white"
                      >
                        {d.label || `Microphone ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-white/50 uppercase tracking-wider block mb-1.5">
                    Speaker &amp; Audio Output
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={activeSpeakerId || ''}
                      onChange={(e) => {
                        const dev = speakerDevices.find((d) => d.deviceId === e.target.value);
                        if (dev) handleSwitchSpeaker(dev.deviceId, dev.label || 'Speaker');
                      }}
                      className="flex-1 rounded-xl border border-white/10 bg-neutral-900 px-3 py-2 text-xs text-white focus:outline-none focus:border-eco-accent"
                    >
                      {speakerDevices.length === 0 ? (
                        <option value="" className="bg-neutral-900 text-white">
                          Default system speaker
                        </option>
                      ) : (
                        speakerDevices.map((d, i) => (
                          <option
                            key={d.deviceId || i}
                            value={d.deviceId}
                            className="bg-neutral-900 text-white"
                          >
                            {d.label || `Speaker ${i + 1}`}
                          </option>
                        ))
                      )}
                    </select>
                    <button
                      type="button"
                      onClick={playTestSound}
                      disabled={testSoundPlaying}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-eco-accent/30 bg-eco-accent/10 px-3 py-2 text-xs font-medium text-eco-accent hover:bg-eco-accent/20 transition-colors shrink-0"
                    >
                      <VolumeIcon size={14} />
                      <span>{testSoundPlaying ? 'Playing…' : 'Test'}</span>
                    </button>
                  </div>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3 text-xs space-y-2">
                  <div className="flex items-center justify-between text-white/60">
                    <span>AI Voice Isolation (Krisp)</span>
                    <span
                      className={
                        noiseFilterEnabled ? 'text-emerald-400 font-semibold' : 'text-white/40'
                      }
                    >
                      {noiseFilterEnabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-white/60">
                    <span>Network Stream Quality</span>
                    <span className="text-eco-accent font-semibold">HD 1080p · Adaptive</span>
                  </div>
                </div>
              </div>

              <div className="mt-6 flex justify-end">
                <button
                  type="button"
                  onClick={() => setSettingsOpen(false)}
                  className="rounded-xl bg-white/10 px-5 py-2 text-xs font-semibold text-white hover:bg-white/15 transition-colors"
                >
                  Done
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// EcoInterview Root Gate Component
// ────────────────────────────────────────────────────────────────────────────
/**
 * The join handoff: a short, sequential confirmation that the candidate's
 * devices came up, shown over the green room while the interview room connects.
 *
 * Modelled on the conclude screen's line-by-line reveal so the two ends of the
 * interview feel like the same product. It is deliberately brief (~1.1s): long
 * enough to read, short enough not to feel like a loading screen.
 */
function JoiningScreen({ camera, mic }: { camera: boolean; mic: boolean }) {
  return (
    <motion.div
      className="absolute inset-0 z-[60] flex flex-col items-center justify-center overflow-hidden bg-black"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.4, ease: EASE }}
    >
      {/* Animated blob gradient in place of a spinner. */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <motion.div
          className="absolute left-1/2 top-1/2 h-[540px] w-[540px] -translate-x-1/2 -translate-y-1/2 rounded-full blur-[120px]"
          style={{
            background:
              'radial-gradient(circle at center, rgba(32,200,245,0.38), rgba(36,91,255,0.26) 45%, rgba(0,0,0,0) 70%)',
          }}
          animate={{ x: [-50, 70, -30, -50], y: [-30, 20, 50, -30], scale: [1, 1.16, 0.94, 1] }}
          transition={{ duration: 14, repeat: Infinity, ease: 'easeInOut' }}
        />
        <motion.div
          className="absolute left-1/2 top-1/2 h-[460px] w-[460px] -translate-x-1/2 -translate-y-1/2 rounded-full blur-[120px]"
          style={{
            background:
              'radial-gradient(circle at center, rgba(243,75,181,0.32), rgba(16,185,129,0.20) 50%, rgba(0,0,0,0) 72%)',
          }}
          animate={{ x: [60, -50, 30, 60], y: [30, -40, -20, 30], scale: [1, 0.9, 1.12, 1] }}
          transition={{ duration: 17, repeat: Infinity, ease: 'easeInOut' }}
        />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_35%,rgba(0,0,0,0.85)_100%)]" />
      </div>

      <div className="relative z-10 flex flex-col items-center gap-5 px-6 text-center">
        <motion.span
          className="text-[11px] font-semibold uppercase tracking-[0.22em] text-white/55"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: EASE }}
        >
          MeeXt · AI Interview
        </motion.span>
        <motion.h1
          className="text-4xl sm:text-6xl lg:text-7xl font-black tracking-tight leading-[1.08] bg-gradient-to-b from-white via-neutral-100 to-neutral-400 bg-clip-text text-transparent"
          initial={{ opacity: 0, y: 14, filter: 'blur(6px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          transition={{ duration: 0.6, delay: 0.08, ease: EASE }}
        >
          Joining your interview…
        </motion.h1>
        <motion.p
          className="max-w-md text-sm text-neutral-400"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.2, ease: EASE }}
        >
          Setting up your room with Monica — this only takes a moment.
        </motion.p>
        <motion.p
          className="text-[11px] text-neutral-500"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.35 }}
        >
          {camera ? 'Camera on' : 'Camera off'} · {mic ? 'Microphone on' : 'Microphone off'}
        </motion.p>
      </div>

      <div className="absolute bottom-7 text-[11px] text-white/35">MeeXt by HireXt</div>
    </motion.div>
  );
}

export function EcoInterview(props: EcoInterviewProps) {
  const [preAcquiredTracks, setPreAcquiredTracks] = React.useState<Awaited<
    ReturnType<typeof createLocalTracks>
  > | null>(null);
  const [userChoices, setUserChoices] = React.useState<{
    videoEnabled: boolean;
    audioEnabled: boolean;
    videoDeviceId?: string;
    audioDeviceId?: string;
  }>({ videoEnabled: true, audioEnabled: true });
  const [resolvedUsername, setResolvedUsername] = React.useState<string>(props.candidateName || '');
  const [screenStream, setScreenStream] = React.useState<MediaStream | null>(null);

  // Cross-fade the green room into the interview.
  //
  // This used to be an abrupt return: joining unmounted the green room and
  // mounted LiveKitRoom in the same commit, so the screen cut hard and there was
  // nothing on screen while the room connected. The green room now stays mounted
  // as an overlay until the interview room reports it is actually connected, then
  // fades out over it.
  // Explicit phases. Two components share layoutId="eco-candidate-video", and a
  // duplicate layoutId in the tree is undefined behaviour in Framer Motion (it
  // cannot know which one to fly from). Phases guarantee only one is mounted:
  //   green   -> green room
  //   handoff -> green room + the device checklist
  //   morph   -> green room unmounts, interview room mounts in the same commit,
  //              so the shared element travels from one layout to the other
  //   live    -> room connected
  const [phase, setPhase] = React.useState<'green' | 'handoff' | 'morph' | 'live'>('green');
  const [poster, setPoster] = React.useState<string | null>(null);
  const greenMounted = phase === 'green' || phase === 'handoff';
  const roomMounted = phase === 'morph' || phase === 'live';

  // Let the checklist be read, then hand over. Bounded so a slow (or failed)
  // connection cannot leave the overlay covering the UI forever.
  React.useEffect(() => {
    if (phase !== 'handoff') return;
    const t = setTimeout(() => setPhase('morph'), 700);
    return () => clearTimeout(t);
  }, [phase]);

  // Safety net: if the room never reports ready, stop covering the screen so the
  // candidate is not stuck on the green room. The room's own UI shows its
  // connecting state from here.
  React.useEffect(() => {
    if (phase !== 'morph') return;
    const t = setTimeout(() => setPhase('live'), 8000);
    return () => clearTimeout(t);
  }, [phase]);

  // Recording availability for the green-room notice: a phone can still join,
  // it just cannot be recorded, and the server only mints a token when
  // candidate-side recording is enabled.
  const recordingAvailable = React.useMemo(
    () => !!props.recordToken && !isMobileBrowser(),
    [props.recordToken],
  );

  return (
    // LayoutGroup so the candidate video is a SHARED element: the same
    // layoutId in the green room and in the interview room lets Framer Motion
    // move it from one layout to the other instead of cutting between them.
    <LayoutGroup>
      <div className="relative w-full h-full min-h-[100dvh] bg-black">
        {roomMounted && preAcquiredTracks && (
          <LiveKitRoom
            token={props.token}
            serverUrl={props.liveKitUrl}
            connect
            audio={false}
            video={false}
            className="w-full h-full min-h-[100dvh] flex flex-col"
          >
            <RoomAudioRenderer />
            <EcoInterviewRoom
              candidateName={resolvedUsername || 'Candidate'}
              interviewTitle={props.interviewTitle}
              companyName={props.companyName}
              resultBase={props.resultBase}
              sessionId={props.sessionId}
              previewTracks={preAcquiredTracks}
              userChoices={userChoices}
              posterUrl={poster}
              recordToken={props.recordToken}
              initialScreenStream={screenStream}
              onReady={() => setPhase('live')}
            />
          </LiveKitRoom>
        )}

        <AnimatePresence>
          {greenMounted && (
            <motion.div
              key="green-room"
              className="absolute inset-0 z-50"
              initial={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.55, ease: EASE }}
            >
              <EcoPreJoin
                defaultUsername={props.candidateName}
                isNameFixed={props.isNameFixed}
                interviewTitle={props.interviewTitle || 'Assessment'}
                companyName={props.companyName || 'HireXt'}
                recordingAvailable={recordingAvailable}
                onJoin={(tracks, name, choices, frozen, capturedScreen) => {
                  setResolvedUsername(name);
                  setUserChoices(choices);
                  setPoster(frozen ?? null);
                  setPreAcquiredTracks(tracks);
                  setScreenStream(capturedScreen ?? null);
                  setPhase('handoff');
                }}
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Themed joining/loading screen — covers the whole connect until live. */}
        <AnimatePresence>
          {(phase === 'handoff' || phase === 'morph') && (
            <JoiningScreen
              key="joining"
              camera={userChoices.videoEnabled}
              mic={userChoices.audioEnabled}
            />
          )}
        </AnimatePresence>
      </div>
    </LayoutGroup>
  );
}
