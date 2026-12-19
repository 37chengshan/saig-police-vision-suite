import * as React from 'react';
import { api } from '../api/client';
import type { CameraListItem } from '../types';

export type LocalWebcamStatus = 'idle' | 'starting' | 'active' | 'error';

export interface LocalWebcamContextValue {
  stream: MediaStream | null;
  status: LocalWebcamStatus;
  error: string | null;
  fps: number;
  manuallyStopped: boolean;
  activeCameraIds: string[];
  ensureStarted: (cameraId?: string, opts?: { userInitiated?: boolean }) => Promise<boolean>;
  stopWebcam: () => void;
  syncCameras: (cameras: CameraListItem[]) => void;
  autoStartNetworkCamera: (cameraId: string) => Promise<void>;
}

const LocalWebcamContext = React.createContext<LocalWebcamContextValue | null>(null);

export function LocalWebcamProvider({ children }: { children: React.ReactNode }) {
  const [stream, setStream] = React.useState<MediaStream | null>(null);
  const [status, setStatus] = React.useState<LocalWebcamStatus>('idle');
  const [error, setError] = React.useState<string | null>(null);
  const [fps, setFps] = React.useState<number>(30);
  const [manuallyStopped, setManuallyStopped] = React.useState<boolean>(false);
  const [activeCameraIds, setActiveCameraIds] = React.useState<string[]>([]);

  const streamRef = React.useRef<MediaStream | null>(null);
  const startingPromiseRef = React.useRef<Promise<boolean> | null>(null);
  const manuallyStoppedRef = React.useRef<boolean>(false);
  const activeCameraIdsRef = React.useRef<string[]>([]);
  const autoStartedNetIdsRef = React.useRef<Set<string>>(new Set());
  const autoTriedWebcamRef = React.useRef<boolean>(false);
  const hiddenVideoRef = React.useRef<HTMLVideoElement | null>(null);
  const hiddenCanvasRef = React.useRef<HTMLCanvasElement | null>(null);

  React.useEffect(() => {
    manuallyStoppedRef.current = manuallyStopped;
  }, [manuallyStopped]);

  React.useEffect(() => {
    activeCameraIdsRef.current = activeCameraIds;
  }, [activeCameraIds]);

  const stopWebcam = React.useCallback(() => {
    setManuallyStopped(true);
    manuallyStoppedRef.current = true;
    const s = streamRef.current;
    if (s) {
      s.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (hiddenVideoRef.current) {
      hiddenVideoRef.current.srcObject = null;
    }
    setStream(null);
    setStatus('idle');
    setError(null);
  }, []);

  const ensureStarted = React.useCallback(
    async (cameraId?: string, opts?: { userInitiated?: boolean }): Promise<boolean> => {
      if (opts?.userInitiated) {
        setManuallyStopped(false);
        manuallyStoppedRef.current = false;
      } else if (manuallyStoppedRef.current) {
        return false;
      }

      if (cameraId) {
        setActiveCameraIds((prev) => (prev.includes(cameraId) ? prev : [...prev, cameraId]));
        api.startCamera(cameraId).catch(() => {});
      }

      const cur = streamRef.current;
      if (cur && cur.getVideoTracks().some((t) => t.readyState === 'live')) {
        setStatus('active');
        setError(null);
        return true;
      }

      if (startingPromiseRef.current) {
        return startingPromiseRef.current;
      }

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setStatus('error');
        setError('当前浏览器不支持本机摄像头采集');
        return false;
      }

      const task = (async () => {
        setStatus('starting');
        setError(null);
        try {
          const mediaStream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
          });
          const track = mediaStream.getVideoTracks()[0];
          const trackSettings = track?.getSettings?.();
          if (trackSettings?.frameRate && Number.isFinite(trackSettings.frameRate)) {
            setFps(Math.max(15, Math.min(60, Math.round(trackSettings.frameRate))));
          } else {
            setFps(30);
          }
          if (track) {
            track.onended = () => {
              if (streamRef.current === mediaStream) {
                streamRef.current = null;
                setStream(null);
                setStatus('idle');
              }
            };
          }
          streamRef.current = mediaStream;
          setStream(mediaStream);
          setStatus('active');
          setError(null);
          return true;
        } catch (err) {
          const msg =
            err instanceof Error && err.name === 'NotAllowedError'
              ? '浏览器未授予摄像头权限，请在地址栏允许访问后重试'
              : err instanceof Error && err.name === 'NotFoundError'
                ? '未检测到可用本机摄像头设备'
                : '本机摄像头启动失败，请检查设备占用或权限';
          setStatus('error');
          setError(msg);
          return false;
        } finally {
          startingPromiseRef.current = null;
        }
      })();

      startingPromiseRef.current = task;
      return task;
    },
    [],
  );

  const autoStartNetworkCamera = React.useCallback(async (cameraId: string) => {
    autoStartedNetIdsRef.current.add(cameraId);
    try {
      await api.startCamera(cameraId);
    } catch {
      // ignore unreachable RTSP/HTTP during background auto-start
    }
  }, []);

  const syncCameras = React.useCallback(
    (cameras: CameraListItem[]) => {
      const webrtcIds = cameras
        .filter(
          (c) =>
            c.camera.enabled &&
            (c.camera.protocol === 'browser_webrtc' || c.camera.protocol === 'usb_uvc'),
        )
        .map((c) => c.camera.id);

      setActiveCameraIds((prev) => {
        if (prev.length === webrtcIds.length && prev.every((id, i) => id === webrtcIds[i])) {
          return prev;
        }
        return webrtcIds;
      });

      // Auto-start all standby network cameras so every camera starts immediately once added
      for (const item of cameras) {
        const cam = item.camera;
        if (
          cam.enabled &&
          !cam.isVirtualDemo &&
          cam.protocol !== 'browser_webrtc' &&
          cam.protocol !== 'usb_uvc' &&
          item.runtime.state === 'standby' &&
          !autoStartedNetIdsRef.current.has(cam.id)
        ) {
          autoStartedNetIdsRef.current.add(cam.id);
          api.startCamera(cam.id).catch(() => {});
        }
      }

      // If every local webcam point has been disabled or deleted, immediately stop hardware capture
      if (webrtcIds.length === 0) {
        autoTriedWebcamRef.current = false;
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((t) => {
            try {
              t.stop();
            } catch {
              // ignore
            }
          });
          streamRef.current = null;
          if (hiddenVideoRef.current) hiddenVideoRef.current.srcObject = null;
          setStream(null);
          setStatus('idle');
          setError(null);
        }
        return;
      }

      // Auto-start local webcam immediately whenever enabled browser_webrtc cameras exist
      if (webrtcIds.length > 0 && !manuallyStoppedRef.current) {
        const live = streamRef.current?.getVideoTracks().some((t) => t.readyState === 'live');
        if (!live && !autoTriedWebcamRef.current) {
          autoTriedWebcamRef.current = true;
          for (const id of webrtcIds) {
            api.startCamera(id).catch(() => {});
          }
          void ensureStarted(webrtcIds[0], { userInitiated: false });
        }
      }
    },
    [ensureStarted],
  );

  // Background lightweight JPEG uplink to Rust VMS /api/cameras/:id/ingest so backend runtime & bigscreen stay live
  React.useEffect(() => {
    if (!stream || status !== 'active') return;
    let alive = true;

    const vid = hiddenVideoRef.current ?? document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.autoplay = true;
    vid.srcObject = stream;
    hiddenVideoRef.current = vid;
    vid.play().catch(() => {});

    const canvas = hiddenCanvasRef.current ?? document.createElement('canvas');
    hiddenCanvasRef.current = canvas;

    const pushOnce = async () => {
      if (!alive || vid.readyState < 2 || vid.videoWidth <= 0) return;
      const targets = activeCameraIdsRef.current;
      if (targets.length === 0) return;
      const targetW = Math.min(640, vid.videoWidth);
      const targetH = Math.max(180, Math.round((vid.videoHeight * targetW) / vid.videoWidth));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(vid, 0, 0, targetW, targetH);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.76),
      );
      if (!blob || !alive) return;
      await Promise.allSettled(targets.map((id) => api.ingestFrame(id, blob)));
    };

    const firstTimer = window.setTimeout(() => {
      void pushOnce();
    }, 350);
    const interval = window.setInterval(() => {
      void pushOnce();
    }, 1500);

    return () => {
      alive = false;
      window.clearTimeout(firstTimer);
      window.clearInterval(interval);
    };
  }, [stream, status]);

  React.useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    };
  }, []);

  const value = React.useMemo<LocalWebcamContextValue>(
    () => ({
      stream,
      status,
      error,
      fps,
      manuallyStopped,
      activeCameraIds,
      ensureStarted,
      stopWebcam,
      syncCameras,
      autoStartNetworkCamera,
    }),
    [
      stream,
      status,
      error,
      fps,
      manuallyStopped,
      activeCameraIds,
      ensureStarted,
      stopWebcam,
      syncCameras,
      autoStartNetworkCamera,
    ],
  );

  return <LocalWebcamContext.Provider value={value}>{children}</LocalWebcamContext.Provider>;
}

export function useLocalWebcam(): LocalWebcamContextValue {
  const ctx = React.useContext(LocalWebcamContext);
  if (!ctx) {
    throw new Error('useLocalWebcam must be used inside LocalWebcamProvider');
  }
  return ctx;
}
