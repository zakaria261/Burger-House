'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
export type CameraStatus = 'off' | 'starting' | 'ready' | 'blocked';
/** `always`: allowed in the device settings. `ask`: the browser asks each time the camera opens. */
export type CameraAccess = 'unknown' | 'always' | 'ask';
const WIDTH = 480;
/** Keeps the camera on briefly between two uses, so it does not restart for every key. */
const LINGER_MS = 4000;
/** The first images after a wake-up are black or badly exposed. */
const WARM_UP_MS = 450;
/** A camera that takes longer than this to open was waiting for somebody to answer a question. */
const PROMPT_MS = 2500;

async function readAccess(): Promise<CameraAccess> {
  try {
    const answer = await navigator.permissions.query({ name: 'camera' as PermissionName });
    return answer.state === 'granted' ? 'always' : 'ask';
  } catch {
    return 'ask';
  }
}
const release = (media: MediaStream | null) => media?.getTracks().forEach((t) => t.stop());

/**
 * Front camera of the tablet. iPadOS asks for permission again every time a camera is reopened,
 * so unless it is allowed in the device settings, it is opened once and then kept asleep while
 * `hold` is true: a disabled track only carries black images. It is awake only while `active`.
 */
export function useCamera(active: boolean, hold: boolean) {
  const [status, setStatus] = useState<CameraStatus>('off');
  const [access, setAccess] = useState<CameraAccess>('unknown');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [round, setRound] = useState(0);
  const current = useRef<MediaStream | null>(null);
  const wanted = useRef(false);
  const awake = useRef(false);
  const awakeAt = useRef(0);
  const pending = useRef(false);
  /** After a refusal, only a deliberate retry may ask again. */
  const refused = useRef(false);

  useEffect(() => {
    let gone = false;
    void readAccess().then((a) => !gone && setAccess(a));
    return () => {
      gone = true;
    };
  }, []);

  const wake = useCallback((on: boolean) => {
    if (on && !awake.current) awakeAt.current = Date.now();
    awake.current = on;
    current.current?.getVideoTracks().forEach((t) => {
      t.enabled = on;
    });
  }, []);
  const stop = useCallback(() => {
    release(current.current);
    current.current = null;
    setStream(null);
    setStatus((s) => (s === 'blocked' ? s : 'off'));
  }, []);
  const start = useCallback(async () => {
    if (current.current || pending.current || refused.current || document.hidden) return;
    pending.current = true;
    setStatus('starting');
    const askedAt = Date.now();
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Caméra absente');
      const media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      });
      if (Date.now() - askedAt > PROMPT_MS) setAccess('ask');
      if (!wanted.current) {
        release(media);
        setStatus('off');
        return;
      }
      current.current = media;
      awakeAt.current = Date.now();
      media.getVideoTracks().forEach((t) => {
        t.enabled = awake.current;
      });
      // iPadOS ends the capture when another app takes the camera: open it again.
      media.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (current.current !== media) return;
        current.current = null;
        setStream(null);
        setStatus('off');
        if (Date.now() - askedAt > 5000) setRound((n) => n + 1);
      });
      setStream(media);
    } catch (e) {
      refused.current = (e as Error)?.name === 'NotAllowedError';
      setStatus('blocked');
    } finally {
      pending.current = false;
    }
  }, []);

  // Open: as soon as needed, or from the start when closing it would bring the question back.
  const open = active || (hold && access === 'ask');
  useEffect(() => {
    if (access === 'unknown') return;
    if (open) {
      wanted.current = true;
      void start();
      const back = () => {
        if (!document.hidden) void start();
      };
      document.addEventListener('visibilitychange', back);
      return () => document.removeEventListener('visibilitychange', back);
    }
    const timer = setTimeout(() => {
      wanted.current = false;
      stop();
    }, LINGER_MS);
    return () => clearTimeout(timer);
  }, [open, access, round, start, stop]);
  useEffect(
    () => () => {
      wanted.current = false;
      release(current.current);
      current.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!video) return;
    video.srcObject = stream;
    if (stream) void video.play().catch(() => {});
  }, [video, stream]);
  // Awake only for the person in front of the tablet; ready once a real image has arrived.
  useEffect(() => {
    wake(active);
    if (!active) {
      setStatus((s) => (s === 'ready' ? 'off' : s));
      return;
    }
    // A camera that failed (busy, unplugged) gets another chance with each person.
    if (!stream && access !== 'unknown') void start();
    if (!video || !stream) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const left = WARM_UP_MS - (Date.now() - awakeAt.current);
      if (left <= 0 && video.readyState >= 2) setStatus('ready');
      else timer = setTimeout(check, Math.max(60, left));
    };
    check();
    return () => clearTimeout(timer);
  }, [active, video, stream, access, start, wake]);

  const retry = useCallback(() => {
    refused.current = false;
    void start();
  }, [start]);
  /** `null` when no image is available; `dark` when the lens is visibly covered. */
  const capture = useCallback((): { photo: string; dark: boolean } | null => {
    if (status !== 'ready' || !current.current || !video?.videoWidth) return null;
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = Math.round((WIDTH * video.videoHeight) / video.videoWidth);
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    let squares = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4 * 37) {
      const y = 0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2];
      sum += y;
      squares += y * y;
      count++;
    }
    const mean = sum / count;
    const deviation = Math.sqrt(Math.max(0, squares / count - mean * mean));
    return { photo: canvas.toDataURL('image/jpeg', 0.72), dark: mean < 14 || deviation < 5 };
  }, [status, video]);
  return { status, access, attach: setVideo, capture, retry };
}
