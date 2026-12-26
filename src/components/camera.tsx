'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
export type CameraStatus = 'off' | 'starting' | 'ready' | 'blocked';
const WIDTH = 480;
/** Keeps the camera on briefly between two uses, so it does not restart for every key. */
const LINGER_MS = 4000;

/** Front camera of the tablet. It only runs while `active`, never in the background. */
export function useCamera(active: boolean) {
  const [status, setStatus] = useState<CameraStatus>('off');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const current = useRef<MediaStream | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const wanted = useRef(false);
  const pending = useRef(false);

  const stop = useCallback(() => {
    current.current?.getTracks().forEach((t) => t.stop());
    current.current = null;
    setStream(null);
    setStatus((s) => (s === 'blocked' ? s : 'off'));
  }, []);
  const start = useCallback(async () => {
    if (current.current || pending.current) return;
    pending.current = true;
    setStatus('starting');
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Caméra absente');
      const media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      });
      if (!wanted.current) {
        media.getTracks().forEach((t) => t.stop());
        setStatus('off');
        return;
      }
      current.current = media;
      // iPadOS ends the capture when another app takes the camera.
      media.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (current.current !== media) return;
        current.current = null;
        setStream(null);
        setStatus('blocked');
      });
      setStream(media);
    } catch {
      setStatus('blocked');
    } finally {
      pending.current = false;
    }
  }, []);
  useEffect(() => {
    if (active) {
      wanted.current = true;
      void start();
      return;
    }
    const timer = setTimeout(() => {
      wanted.current = false;
      stop();
    }, LINGER_MS);
    return () => clearTimeout(timer);
  }, [active, start, stop]);
  useEffect(
    () => () => {
      wanted.current = false;
      current.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );
  const attach = useCallback(
    (element: HTMLVideoElement | null) => {
      video.current = element;
      if (!element || !stream) return;
      element.srcObject = stream;
      const ready = () => setStatus('ready');
      element.onloadeddata = ready;
      if (element.readyState >= 2) ready();
      void element.play().catch(() => {});
    },
    [stream],
  );
  /** `null` when no image is available; `dark` when the lens is visibly covered. */
  const capture = useCallback((): { photo: string; dark: boolean } | null => {
    const v = video.current;
    if (!current.current || !v?.videoWidth) return null;
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = Math.round((WIDTH * v.videoHeight) / v.videoWidth);
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(v, 0, 0, canvas.width, canvas.height);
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
  }, []);
  return { status, attach, capture, retry: start };
}
