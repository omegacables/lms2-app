'use client';

import { useState, useRef, useEffect } from 'react';
import { supabase } from '@/lib/database/supabase';
import { generateUUID } from '@/lib/utils/uuid';
import {
  ExclamationTriangleIcon,
  ArrowPathIcon,
  PlayIcon,
  PauseIcon,
  ArrowsPointingOutIcon,
  ArrowsPointingInIcon,
  SpeakerWaveIcon,
  SpeakerXMarkIcon
} from '@heroicons/react/24/outline';

interface EnhancedVideoPlayerProps {
  videoUrl: string;
  /** 再生失敗時に切り替える予備の配信URL（同一ドメイン経由など） */
  fallbackVideoUrl?: string;
  videoId: number;
  title?: string;
  currentPosition?: number;
  onProgressUpdate?: (position: number, videoDuration: number, progressPercent: number) => void;
  onComplete?: () => void;
  onBeforeUnload?: () => void;
  onPlayStart?: () => void;
  enableSkipPrevention?: boolean;
  completionThreshold?: number;
  isCompleted?: boolean;
  showViewingNotice?: boolean;
  /** 前の動画完了からの自動遷移時: 注意事項をスキップして再生を自動開始する */
  autoStart?: boolean;
  /** 再生前に出す画像（コースで「動画ごとのサムネイル」が ON のときの videos.thumbnail_url） */
  posterUrl?: string;
  /** 視聴済みの動画をこの秒から再生する（添削の「見直すとよい場面」から開いたとき）。未視聴の動画では使わない */
  completedStartAt?: number;
}

export function EnhancedVideoPlayer({
  videoUrl,
  fallbackVideoUrl,
  videoId,
  title = '',
  currentPosition = 0,
  onProgressUpdate,
  onComplete,
  onBeforeUnload,
  onPlayStart,
  enableSkipPrevention = true,
  completionThreshold = 95,
  isCompleted = false,
  showViewingNotice = true,
  autoStart = false,
  posterUrl,
  completedStartAt = 0
}: EnhancedVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [showWarning, setShowWarning] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [progress, setProgress] = useState(0);
  const [maxWatchedTime, setMaxWatchedTime] = useState(0);
  const [viewingSession, setViewingSession] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const hideControlsTimer = useRef<NodeJS.Timeout | null>(null);

  const playbackRateOptions = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

  // 未完了の間は早送り（未視聴部分へのシーク・倍速再生）をロック
  const skipLocked = !isCompleted && enableSkipPrevention;

  // ===== 再生の自動復旧（ネットワーク断・社内フィルタによる遮断対策） =====
  //
  // 方針（2026-10 見直し）: 1時間前後・1〜2GB の動画で「途切れる」報告があったため、
  //  - 「再生が進まない」だけでは復旧しない。読み込み（buffered）も進んでいない＝通信が止まっている
  //    ときだけ復旧する。回線が遅いだけなら読み込み中の表示のまま待つ（以前は20秒で再読み込みしていた）。
  //  - 復旧は 同じURLの読み直し → 予備URL（サイト経由）→ 元のURL … と交互に試し、5回で断念する。
  //  - 何が起きたかを /api/videos/[id]/playback-events に記録して原因を追えるようにする。
  const [currentSrc, setCurrentSrc] = useState(videoUrl);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [slowNetwork, setSlowNetwork] = useState(false); // 読み込みが進んでいるが遅い
  const recoveryResumePosRef = useRef<number | null>(null); // 復旧後に戻る再生位置
  const recoveryAttemptsRef = useRef(0);
  const usedFallbackRef = useRef(false);
  const lastRecoveryAtRef = useRef(0);
  const lastTimeUpdateAtRef = useRef(0);
  const lastBufferedEndRef = useRef(0);
  const lastBufferGrowthAtRef = useRef(0);
  const waitingSinceRef = useRef<number | null>(null);
  const lastGoodPosRef = useRef(0); // 最後に再生が進んでいた位置（切替直後に 0 に戻っても失わないため）
  // 再生中の進捗通知（onProgressUpdate）の間引き用：最後に通知した時刻
  const lastProgressEmitAtRef = useRef(0);

  // 再生の不調の記録（まとめて送る）。DB の行を増やしすぎないよう、
  // 読み込み待ちは1件ずつではなく「回数・合計・最長」にまとめ、送るのは最短5分おき・1回の視聴で最大6行まで
  const sessionIdRef = useRef<string>(generateUUID());
  const issueEventsRef = useRef<{ type: string; at: string; position: number; buffered_ahead: number; src_kind: string; attempt?: number; detail?: string }[]>([]);
  const issueFlushCountRef = useRef(0);
  const issueFlushTimerRef = useRef<NodeJS.Timeout | null>(null);
  const accessTokenRef = useRef<string | null>(null);
  const stallCountRef = useRef(0);
  const stallSecondsRef = useRef(0);
  // 前回送ってから今回までの読み込み待ちのまとめ
  const stallSummaryRef = useRef<{ count: number; seconds: number; max: number; from: number; to: number } | null>(null);

  useEffect(() => {
    // 離脱時にも送れるように、トークンを先に手元に置いておく
    supabase.auth.getSession().then(({ data }) => {
      accessTokenRef.current = data.session?.access_token ?? null;
    });
  }, []);

  // video.currentSrc は絶対URL、fallbackVideoUrl は相対URL（/media/videos/...）なので中身で見分ける
  const srcKind = (src: string) =>
    src.includes('/media/videos/') ? 'relay' : src.includes('supabase.co') ? 'supabase' : 'cdn';

  /** 現在位置から先に読み込めている秒数 */
  const bufferedAheadOf = (video: HTMLVideoElement) => {
    const t = video.currentTime;
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= t + 0.5 && video.buffered.end(i) >= t) return video.buffered.end(i) - t;
    }
    return 0;
  };

  const flushIssueEvents = (useKeepalive = false) => {
    // 読み込み待ちのまとめを1件の記録にする
    const summary = stallSummaryRef.current;
    if (summary) {
      stallSummaryRef.current = null;
      issueEventsRef.current.unshift({
        type: 'stall_summary',
        at: new Date().toISOString(),
        position: summary.to,
        buffered_ahead: 0,
        src_kind: srcKind(videoRef.current?.currentSrc || currentSrc),
        detail: `${summary.count}回・合計${Math.round(summary.seconds)}秒・最長${Math.round(summary.max)}秒（${Math.floor(summary.from / 60)}分〜${Math.floor(summary.to / 60)}分）。この視聴の累計 ${stallCountRef.current}回・${Math.round(stallSecondsRef.current)}秒`,
      });
    }
    const events = issueEventsRef.current.splice(0, 40);
    if (events.length === 0 || issueFlushCountRef.current >= 6) return;
    issueFlushCountRef.current += 1;
    const video = videoRef.current;
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    const conn = nav?.connection;
    const body = JSON.stringify({
      access_token: accessTokenRef.current,
      session: sessionIdRef.current,
      events,
      client: {
        connection: conn?.effectiveType || '',
        downlink_mbps: conn?.downlink ?? null,
        duration: video?.duration || null,
        mobile: isMobile,
        src: video?.currentSrc || currentSrc,
      },
    });
    fetch(`/api/videos/${videoId}/playback-events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: useKeepalive,
    }).catch(() => {});
  };

  // 最短5分おきにまとめて送る（離脱時は残りをすぐ送る）
  const scheduleIssueFlush = () => {
    if (!issueFlushTimerRef.current) {
      issueFlushTimerRef.current = setTimeout(() => {
        issueFlushTimerRef.current = null;
        flushIssueEvents();
      }, 5 * 60 * 1000);
    }
  };

  const reportIssue = (type: string, extra: { attempt?: number; detail?: string } = {}) => {
    const video = videoRef.current;
    if (issueEventsRef.current.length >= 40) return;
    issueEventsRef.current.push({
      type,
      at: new Date().toISOString(),
      position: video?.currentTime || 0,
      buffered_ahead: video ? bufferedAheadOf(video) : 0,
      src_kind: srcKind(video?.currentSrc || currentSrc),
      ...extra,
    });
    scheduleIssueFlush();
  };

  /** 10秒以上の読み込み待ちを、まとめに足す（1件ずつは記録しない） */
  const recordStall = (seconds: number, position: number) => {
    stallCountRef.current += 1;
    stallSecondsRef.current += seconds;
    const s = stallSummaryRef.current;
    if (s) {
      s.count += 1;
      s.seconds += seconds;
      s.max = Math.max(s.max, seconds);
      s.to = position;
    } else {
      stallSummaryRef.current = { count: 1, seconds, max: seconds, from: position, to: position };
    }
    scheduleIssueFlush();
  };

  // 離脱時は残りをすぐ送る
  useEffect(() => {
    const onHide = () => {
      if (issueFlushTimerRef.current) {
        clearTimeout(issueFlushTimerRef.current);
        issueFlushTimerRef.current = null;
      }
      flushIssueEvents(true);
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      onHide();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId]);

  // 動画（videoUrl）が切り替わったら復旧状態をリセット
  useEffect(() => {
    setCurrentSrc(videoUrl);
    setPlaybackError(null);
    setSlowNetwork(false);
    recoveryAttemptsRef.current = 0;
    usedFallbackRef.current = false;
    recoveryResumePosRef.current = null;
    lastBufferedEndRef.current = 0;
    lastBufferGrowthAtRef.current = Date.now();
    waitingSinceRef.current = null;
  }, [videoUrl]);

  // 再生の復旧を試みる：位置を記憶して読み直す。
  // 予備（サイト経由＝Vercel を通るので転送費がかかる）に切り替えるのは、配信元がエラーで読めないとき
  // （社内フィルタでの遮断など）に1回だけ。通信が遅い・止まっただけのときは配信元を読み直す
  const attemptRecovery = (reason: string, kind: 'stall' | 'error' = 'stall') => {
    const video = videoRef.current;
    if (!video || !currentSrc) return;

    // 切替直後は currentTime が 0 に戻っていることがあるので、最後に進んでいた位置を使う
    const pos = (video.currentTime || 0) > 0.5 ? video.currentTime : lastGoodPosRef.current;

    if (recoveryAttemptsRef.current >= 5) {
      console.error('[VideoPlayer] 再生復旧を断念:', reason);
      reportIssue('gave_up', { attempt: recoveryAttemptsRef.current, detail: reason });
      flushIssueEvents();
      setPlaybackError(
        '動画の再生に繰り返し失敗しました。\n' +
        'ネットワーク環境（社内のセキュリティ・フィルタリングやWi-Fiの通信制限など）により、動画データが遮断されている可能性があります。\n' +
        '有線接続や別のネットワークでお試しいただくか、管理者にお問い合わせください。'
      );
      return;
    }

    recoveryAttemptsRef.current += 1;
    lastRecoveryAtRef.current = Date.now();
    lastBufferGrowthAtRef.current = Date.now();
    const attempt = recoveryAttemptsRef.current;

    recoveryResumePosRef.current = pos;
    const switchToRelay = kind === 'error' && !!fallbackVideoUrl && !usedFallbackRef.current;
    if (switchToRelay) usedFallbackRef.current = true;
    const target = usedFallbackRef.current && fallbackVideoUrl ? fallbackVideoUrl : videoUrl;
    if (target !== currentSrc) {
      console.warn('[VideoPlayer] 配信元を読めないため経路を切り替えます:', { reason, attempt, relay: switchToRelay, pos: pos.toFixed(1) });
      reportIssue(switchToRelay ? 'recover_relay' : 'recover_primary', { attempt, detail: reason });
      setCurrentSrc(target); // src が変わると自動で読み直される
    } else {
      console.warn('[VideoPlayer] 再生を再読み込みで復旧します:', { reason, attempt, pos: pos.toFixed(1) });
      reportIssue('recover_reload', { attempt, detail: reason });
      video.load();
    }
  };

  // 停止検知ウォッチドッグ：再生中なのに再生も読み込みも30秒以上進まなければ復旧を試みる。
  // 読み込みが進んでいる（＝通信は生きているが遅い）あいだは待つ。
  useEffect(() => {
    if (!isPlaying) return;
    lastTimeUpdateAtRef.current = Date.now();
    lastBufferGrowthAtRef.current = Date.now();
    const watchdog = setInterval(() => {
      const video = videoRef.current;
      if (!video || video.paused || video.ended) return;
      const now = Date.now();

      // 読み込みの進み具合（現在位置の先がどこまで読めているか）
      const ahead = bufferedAheadOf(video);
      const bufferedEnd = video.currentTime + ahead;
      if (bufferedEnd > lastBufferedEndRef.current + 0.5) {
        lastBufferedEndRef.current = bufferedEnd;
        lastBufferGrowthAtRef.current = now;
      }

      const stalledFor = now - lastTimeUpdateAtRef.current;
      const noDataFor = now - lastBufferGrowthAtRef.current;

      // waiting が出ないまま止まることもあるので、10秒以上進んでいなければ待ちの開始を記録する
      if (stalledFor > 10000 && waitingSinceRef.current === null) {
        waitingSinceRef.current = lastTimeUpdateAtRef.current;
      }

      if (stalledFor > 15000 && noDataFor <= 15000) {
        // 再生は止まっているが読み込みは進んでいる＝回線が遅い
        if (!slowNetwork) setSlowNetwork(true);
        return;
      }
      if (stalledFor > 30000 && noDataFor > 30000) {
        lastTimeUpdateAtRef.current = now;
        lastBufferGrowthAtRef.current = now;
        attemptRecovery('30秒以上、再生も読み込みも進んでいません');
      }
    }, 5000);
    return () => clearInterval(watchdog);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, currentSrc, fallbackVideoUrl, videoUrl]);
  // ===== 自動復旧ここまで =====

  // バッファリング状態の管理
  const [isBuffering, setIsBuffering] = useState(true);
  const [bufferProgress, setBufferProgress] = useState(0);
  const [isReadyToPlay, setIsReadyToPlay] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('動画を読み込んでいます...');
  const [wasPlayingBeforeBlur, setWasPlayingBeforeBlur] = useState(false);
  // 復帰判定は ref で行う（state は描画用、ref は handler 内の即時参照用）
  const wasPlayingBeforeBlurRef = useRef<boolean>(false);
  const bufferCheckInterval = useRef<NodeJS.Timeout | null>(null);
  const autoResumeTimeout = useRef<NodeJS.Timeout | null>(null);
  const savedPositionBeforeBlur = useRef<number>(0);

  // デバイスタイプの検出
  // iPadOS 13以降のSafariはUAが「Macintosh」になるため、タッチポイント数でも判定する
  const isMobile = typeof window !== 'undefined' && (
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
    (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)
  );

  // iOS/iPadOS では video.volume がJSから変更不可（ハードウェアボタンのみ）のため、
  // 音量スライダーは表示しない（ミュート切替のみ提供）
  const isIOS = typeof window !== 'undefined' && (
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)
  );

  // 初期位置を設定（初回マウント時のみ）
  useEffect(() => {
    if (currentPosition > 0) {
      setCurrentTime(currentPosition);
      setMaxWatchedTime(currentPosition);
      console.log('[VideoPlayer] 初期位置を設定:', currentPosition);
    }
  }, [currentPosition]); // currentPositionが変わったら再設定

  // 警告ダイアログの承認
  const handleAcceptWarning = () => {
    setShowWarning(false);
    startWatching();
  };

  // 視聴開始
  const startWatching = async () => {
    const sessionId = generateUUID();
    setViewingSession(sessionId);

    // 再生開始時に親コンポーネントに通知（開始時刻を記録）
    if (onPlayStart) {
      onPlayStart();
    }

    // 動画のロードを開始し、ユーザー操作（タップ）の中で即座に play() を呼ぶ。
    // iOS/iPadOS の Safari はユーザー操作起点の play() が無い限り動画データを
    // バッファしないため、「バッファが貯まるまで再生しない」方式はデッドロックになる。
    // バッファ待ちはオーバーレイ表示のみで行い、再生自体はブロックしない。
    setLoadingMessage('動画を読み込んでいます...');
    setIsBuffering(true);

    if (videoRef.current) {
      videoRef.current.load();
      const playPromise = videoRef.current.play();
      if (playPromise) {
        playPromise
          .then(() => {
            setIsPlaying(true);
            console.log('[VideoPlayer] 再生開始（バッファはバックグラウンドで継続）');
          })
          .catch((err) => {
            // 自動再生ポリシー等で拒否された場合はオーバーレイを解除してタップ再生を促す
            console.warn('[VideoPlayer] 初回再生開始に失敗:', err);
            setIsPlaying(false);
            setIsBuffering(false);
          });
      } else {
        setIsPlaying(true);
      }
    }
  };

  // 進捗を保存する関数（一時停止時、シーク時、終了時に呼ばれる）
  const saveProgress = () => {
    if (!onProgressUpdate || !videoRef.current || duration === 0) return;

    const currentPos = videoRef.current.currentTime;
    const progressPercent = duration > 0 ? Math.floor((currentPos / duration) * 100) : 0;

    // 0秒や0%の進捗は保存しない（誤った進捗の上書きを防ぐ）
    if (currentPos < 1 || progressPercent < 1) {
      console.log('[VideoPlayer] 進捗保存スキップ: 位置が0秒または0%です', { currentPos, progressPercent });
      return;
    }

    console.log('[VideoPlayer] 進捗を保存:', { currentPos: currentPos.toFixed(2), progressPercent });

    // 進捗を親コンポーネントに送信
    setTimeout(() => {
      onProgressUpdate(currentPos, duration, progressPercent);
    }, 0);
  };

  // バッファの進捗を更新
  const updateBufferProgress = () => {
    if (!videoRef.current) return;

    const video = videoRef.current;
    if (video.buffered.length > 0) {
      const bufferedEnd = video.buffered.end(video.buffered.length - 1);
      const duration = video.duration;

      if (duration > 0) {
        const bufferPercent = Math.floor((bufferedEnd / duration) * 100);
        setBufferProgress(bufferPercent);

        // 現在の再生位置から先のバッファ量を計算
        const currentTime = video.currentTime;
        const bufferedAhead = bufferedEnd - currentTime;

        console.log('[VideoPlayer] バッファ状態:', {
          device: isMobile ? 'モバイル' : 'PC',
          bufferPercent: bufferPercent + '%',
          bufferedAhead: bufferedAhead.toFixed(1) + '秒先まで',
          currentTime: currentTime.toFixed(1),
          bufferedEnd: bufferedEnd.toFixed(1)
        });

        // スマホはより厳格なバッファリング閾値を使用
        const requiredBufferPercent = isMobile ? 60 : 50; // スマホは60%、PCは50%
        const requiredBufferAhead = isMobile ? 90 : 60;   // スマホは90秒、PCは60秒

        // バッファが十分貯まったら再生準備完了
        if ((bufferPercent >= requiredBufferPercent || bufferedAhead >= requiredBufferAhead) && !isReadyToPlay) {
          setIsReadyToPlay(true);
          setIsBuffering(false);
          setLoadingMessage('読み込み完了！');
          console.log('[VideoPlayer] バッファ準備完了:', bufferPercent + '% (', bufferedAhead.toFixed(1), '秒先まで) - デバイス:', isMobile ? 'モバイル' : 'PC');
        }

        // バッファが不足している場合は警告（スマホはより早めに警告）
        const warningThreshold = isMobile ? 15 : 10;
        if (bufferedAhead < warningThreshold && isPlaying && !isBuffering) {
          console.warn('[VideoPlayer] バッファ不足警告: 残り', bufferedAhead.toFixed(1), '秒 - デバイス:', isMobile ? 'モバイル' : 'PC');
        }
      }
    }
  };

  // 動画のメタデータ読み込み
  const handleLoadedMetadata = () => {
    if (videoRef.current) {
      const videoDuration = videoRef.current.duration;
      setDuration(videoDuration);
      setLoadingMessage('動画データを読み込んでいます...');

      console.log('[VideoPlayer] メタデータ読み込み完了 - 動画時間:', videoDuration, '秒');

      // 自動復旧からの再開：記憶した位置に戻して再生を続ける
      if (recoveryResumePosRef.current !== null) {
        const resumeAt = Math.max(0, Math.min(recoveryResumePosRef.current, (videoDuration || 1) - 0.5));
        recoveryResumePosRef.current = null;
        videoRef.current.currentTime = resumeAt;
        setCurrentTime(resumeAt);
        console.log('[VideoPlayer] 復旧: 続きから再開します:', resumeAt.toFixed(1), '秒');
        videoRef.current.play().then(() => setIsPlaying(true)).catch(() => {
          // 自動再生がブロックされた場合はユーザーの再生操作を待つ
        });
        updateBufferProgress();
        return;
      }

      // 保存された位置から再開（完了済みでない場合のみ）
      if (currentPosition > 0 && !isCompleted) {
        // 位置が動画の長さを超えていないか確認
        const startPosition = Math.min(currentPosition, videoDuration - 5); // 最後の5秒は避ける
        videoRef.current.currentTime = startPosition;
        setCurrentTime(startPosition);
        setMaxWatchedTime(startPosition);
        console.log('[VideoPlayer] 続きから再生:', startPosition, '秒から開始');
      } else if (isCompleted) {
        // 完了済みの場合は最初から（添削の「見直すとよい場面」から開いたときはその時刻から）
        const startAt =
          completedStartAt > 0 && completedStartAt < videoDuration - 1 ? completedStartAt : 0;
        videoRef.current.currentTime = startAt;
        setCurrentTime(startAt);
        console.log('[VideoPlayer] 完了済みのため最初から再生');
      } else {
        console.log('[VideoPlayer] 最初から再生');
      }

      // バッファの進捗を開始
      updateBufferProgress();
    }
  };

  // バッファリング開始
  const handleWaiting = () => {
    setIsBuffering(true);
    setLoadingMessage('バッファリング中...');
    console.log('[VideoPlayer] バッファリング開始');
    if (waitingSinceRef.current === null) waitingSinceRef.current = Date.now();

    // 5秒経っても再開しない場合は自動的に再開を試みる
    if (autoResumeTimeout.current) {
      clearTimeout(autoResumeTimeout.current);
    }

    autoResumeTimeout.current = setTimeout(() => {
      if (videoRef.current && isBuffering && !videoRef.current.paused) {
        console.log('[VideoPlayer] 自動復帰: 再生を再開します');
        videoRef.current.play().catch(err => {
          console.error('[VideoPlayer] 自動復帰失敗:', err);
        });
      }
    }, 5000);
  };

  // 再生可能になった
  const handleCanPlay = () => {
    updateBufferProgress();
    setIsBuffering(false);
    console.log('[VideoPlayer] 再生可能');

    // バッファリングから復帰した場合、再生を再開
    if (wasPlayingBeforeBlur && videoRef.current && videoRef.current.paused) {
      console.log('[VideoPlayer] バッファリング復帰: 再生を再開');
      videoRef.current.play().catch(err => {
        console.error('[VideoPlayer] 再生再開失敗:', err);
      });
    }
  };

  // 十分にバッファされた
  const handleCanPlayThrough = () => {
    setIsReadyToPlay(true);
    setIsBuffering(false);
    setLoadingMessage('');
    console.log('[VideoPlayer] 十分なバッファあり');

    // タイマーをクリア
    if (autoResumeTimeout.current) {
      clearTimeout(autoResumeTimeout.current);
      autoResumeTimeout.current = null;
    }
  };

  // バッファ進捗の更新
  const handleProgress = () => {
    updateBufferProgress();
  };

  // 再生時間更新
  const handleTimeUpdate = () => {
    if (videoRef.current) {
      const current = videoRef.current.currentTime;

      // 停止検知ウォッチドッグ用：再生が進んでいることを記録
      lastTimeUpdateAtRef.current = Date.now();
      if (current > 0.5) lastGoodPosRef.current = current;
      if (slowNetwork) setSlowNetwork(false);
      // 長い読み込み待ち（10秒以上）が終わったら記録する
      if (waitingSinceRef.current !== null) {
        const waited = (Date.now() - waitingSinceRef.current) / 1000;
        waitingSinceRef.current = null;
        if (waited >= 10) {
          // 読み直し直後は位置が一瞬 0 に戻るので、最後に進んでいた位置で記録する
          recordStall(waited, current > 0.5 ? current : lastGoodPosRef.current);
        }
      }
      // 復旧後2分以上正常に再生できていれば、復旧の試行回数をリセット
      if (recoveryAttemptsRef.current > 0 && Date.now() - lastRecoveryAtRef.current > 120000) {
        recoveryAttemptsRef.current = 0;
      }

      // 未完了の間は未視聴部分への早送りを阻止（ネイティブコントロール等の迂回対策）
      const allowedMax = Math.max(maxWatchedTime, currentPosition);
      if (skipLocked && current > allowedMax + 2) {
        videoRef.current.currentTime = allowedMax;
        setCurrentTime(allowedMax);
        return;
      }

      setCurrentTime(current);

      // 最大視聴時間を更新
      setMaxWatchedTime(prev => Math.max(prev, current));

      const progressPercent = duration > 0 ? (current / duration) * 100 : 0;
      setProgress(progressPercent);

      // 再生中の進捗通知は5秒に1回に間引く
      // ※ timeupdate は毎秒約4回発火するため、毎回通知すると親側の保存処理が
      //    連鎖的に大量実行される（2026-07 の save-progress 大量リクエストの一因）。
      //    一時停止・シーク・終了時は saveProgress() が別途即時通知するので精度は落ちない。
      if (onProgressUpdate && duration > 0 && current > 0 && Date.now() - lastProgressEmitAtRef.current >= 5000) {
        lastProgressEmitAtRef.current = Date.now();
        onProgressUpdate(current, duration, progressPercent);
        console.log('[EnhancedVideoPlayer] 進捗更新:', { current: current.toFixed(2), duration: duration.toFixed(2), progressPercent: progressPercent.toFixed(2) });
      }

      // 再生中はバッファリング状態を解除
      if (isBuffering && videoRef.current && !videoRef.current.paused) {
        setIsBuffering(false);
        setLoadingMessage('');
      }
    }
  };

  // 動画終了時
  const handleEnded = async () => {
    // 全画面のまま終わると、終了後の案内（小テスト・次の動画へ）が全画面の裏に隠れるので解除する
    exitFullscreen();
    // 動画終了時に進捗を保存（完了として）
    saveProgress();
    if (onComplete) {
      onComplete();
    }
    setIsPlaying(false);
  };

  // 5秒戻る
  const handleRewind = () => {
    if (videoRef.current) {
      videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 5);
    }
  };

  // 全画面を解除する（全画面でなければ何もしない）
  const exitFullscreen = () => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element;
      webkitExitFullscreen?: () => Promise<void>;
    };
    // iOS Safari は <video> 要素だけが全画面になる
    const videoEl = videoRef.current as (HTMLVideoElement & {
      webkitDisplayingFullscreen?: boolean;
      webkitExitFullscreen?: () => void;
    }) | null;
    try {
      if (doc.fullscreenElement) {
        doc.exitFullscreen().catch(() => {});
      } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
        doc.webkitExitFullscreen();
      } else if (videoEl?.webkitDisplayingFullscreen && videoEl.webkitExitFullscreen) {
        videoEl.webkitExitFullscreen();
      }
    } catch (err) {
      console.error('Fullscreen error:', err);
    }
  };

  // フルスクリーン切り替え
  const toggleFullscreen = async () => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container && !video) return;

    const doc = document as Document & {
      webkitFullscreenElement?: Element;
      webkitExitFullscreen?: () => Promise<void>;
      mozFullScreenElement?: Element;
      mozCancelFullScreen?: () => Promise<void>;
      msFullscreenElement?: Element;
      msExitFullscreen?: () => Promise<void>;
    };

    const isInFullscreen = !!(
      doc.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement
    );

    try {
      if (isInFullscreen) {
        if (doc.exitFullscreen) {
          await doc.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        } else if (doc.mozCancelFullScreen) {
          await doc.mozCancelFullScreen();
        } else if (doc.msExitFullscreen) {
          await doc.msExitFullscreen();
        }
        setIsFullscreen(false);
        return;
      }

      const target = container as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void>;
        mozRequestFullScreen?: () => Promise<void>;
        msRequestFullscreen?: () => Promise<void>;
      };
      const videoEl = video as HTMLVideoElement & {
        webkitEnterFullscreen?: () => void;
        webkitRequestFullscreen?: () => Promise<void>;
      };

      if (target?.requestFullscreen) {
        await target.requestFullscreen();
        setIsFullscreen(true);
      } else if (target?.webkitRequestFullscreen) {
        await target.webkitRequestFullscreen();
        setIsFullscreen(true);
      } else if (target?.mozRequestFullScreen) {
        await target.mozRequestFullScreen();
        setIsFullscreen(true);
      } else if (target?.msRequestFullscreen) {
        await target.msRequestFullscreen();
        setIsFullscreen(true);
      } else if (videoEl?.webkitEnterFullscreen) {
        // iOS Safari は <video> 要素のみ全画面表示可能
        videoEl.webkitEnterFullscreen();
        setIsFullscreen(true);
      } else if (videoEl?.requestFullscreen) {
        await videoEl.requestFullscreen();
        setIsFullscreen(true);
      } else if (videoEl?.webkitRequestFullscreen) {
        await videoEl.webkitRequestFullscreen();
        setIsFullscreen(true);
      } else {
        alert('お使いのブラウザは全画面表示に対応していません。');
      }
    } catch (err) {
      console.error('Fullscreen error:', err);
    }
  };

  // フルスクリーン変更の監視
  useEffect(() => {
    const handleFullscreenChange = () => {
      const doc = document as Document & {
        webkitFullscreenElement?: Element;
        mozFullScreenElement?: Element;
        msFullscreenElement?: Element;
      };
      setIsFullscreen(!!(
        doc.fullscreenElement ||
        doc.webkitFullscreenElement ||
        doc.mozFullScreenElement ||
        doc.msFullscreenElement
      ));
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    document.addEventListener('mozfullscreenchange', handleFullscreenChange);
    document.addEventListener('MSFullscreenChange', handleFullscreenChange);

    // iOS Safari は video 要素の webkitbeginfullscreen / webkitendfullscreen を使う
    const videoEl = videoRef.current;
    const handleWebkitBegin = () => setIsFullscreen(true);
    const handleWebkitEnd = () => setIsFullscreen(false);
    videoEl?.addEventListener('webkitbeginfullscreen', handleWebkitBegin);
    videoEl?.addEventListener('webkitendfullscreen', handleWebkitEnd);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.removeEventListener('mozfullscreenchange', handleFullscreenChange);
      document.removeEventListener('MSFullscreenChange', handleFullscreenChange);
      videoEl?.removeEventListener('webkitbeginfullscreen', handleWebkitBegin);
      videoEl?.removeEventListener('webkitendfullscreen', handleWebkitEnd);
    };
  }, []);

  // 再生速度の変更（未完了の間は等速より速い再生＝早送りは不可）
  const handlePlaybackRateChange = (rate: number) => {
    if (skipLocked && rate > 1) {
      return;
    }
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
      setPlaybackRate(rate);
      setShowSpeedMenu(false);
    }
  };

  // メタデータ読み込み後、保存された再生速度を適用
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, duration]);

  // コントロールの自動非表示
  const hideControlsAfterDelay = () => {
    if (hideControlsTimer.current) {
      clearTimeout(hideControlsTimer.current);
    }

    hideControlsTimer.current = setTimeout(() => {
      if (isPlaying) {
        setShowControls(false);
      }
    }, 3000);
  };

  const handleMouseMove = () => {
    setShowControls(true);
    hideControlsAfterDelay();
  };

  const handleMouseLeave = () => {
    if (isPlaying) {
      hideControlsAfterDelay();
    }
  };

  // 再生/一時停止
  const togglePlay = () => {
    if (videoRef.current) {
      if (isPlaying) {
        videoRef.current.pause();
        setIsPlaying(false);
        setShowControls(true);
        // 一時停止時に進捗を保存
        saveProgress();
      } else {
        // 再生開始時に親コンポーネントに通知（開始時刻を記録）
        if (onPlayStart) {
          onPlayStart();
        }
        // バッファ不足でもブロックしない（iOSはユーザー操作内のplay()が必須。
        // 読み込み中はブラウザ側が自動的に待機し、waitingイベントでオーバーレイが出る）
        videoRef.current.play().catch((err) => {
          console.warn('[VideoPlayer] 再生開始に失敗:', err);
          setIsPlaying(false);
        });
        setIsPlaying(true);
        hideControlsAfterDelay();
      }
    }
  };

  // ミュート切り替え
  const toggleMute = () => {
    if (videoRef.current) {
      const newMuted = !isMuted;
      videoRef.current.muted = newMuted;
      setIsMuted(newMuted);
      if (!newMuted && volume === 0) {
        setVolume(1);
        videoRef.current.volume = 1;
      }
    }
  };

  // ボリューム変更
  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newVolume = parseFloat(e.target.value);
    const wasPlaying = videoRef.current && !videoRef.current.paused;

    setVolume(newVolume);
    if (videoRef.current) {
      videoRef.current.volume = newVolume;
      // 要素側の muted も必ず同期する（stateだけ解除して実際は消音のままになるのを防ぐ）
      const shouldMute = newVolume === 0;
      videoRef.current.muted = shouldMute;
      setIsMuted(shouldMute);

      // 音量変更後も再生状態を維持
      if (wasPlaying && videoRef.current.paused) {
        console.log('[VideoPlayer] 音量変更後に再生を再開');
        videoRef.current.play().catch(err => {
          console.error('[VideoPlayer] 音量変更後の再生再開失敗:', err);
        });
      }
    }
  };

  // シーク
  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newTime = parseFloat(e.target.value);
    if (videoRef.current) {
      // 完了済みまたはスキップ防止が無効な場合はシーク可能
      if (isCompleted || !enableSkipPrevention) {
        videoRef.current.currentTime = newTime;
        setCurrentTime(newTime);
        // シーク後に進捗を保存
        saveProgress();
      } else if (newTime <= maxWatchedTime) {
        // 未完了でも既に視聴した範囲内ならシーク可能
        videoRef.current.currentTime = newTime;
        setCurrentTime(newTime);
        // シーク後に進捗を保存
        saveProgress();
      } else {
        alert('まだ視聴していない部分にはスキップできません。');
      }
    }
  };

  // ページ離脱時の進捗保存
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      // 進捗がある場合、確認ダイアログを表示して保存
      if (videoRef.current && duration > 0 && currentTime > 0) {
        // 進捗を保存
        saveProgress();
        // 親コンポーネントにも通知（即座に保存）
        if (onBeforeUnload) {
          onBeforeUnload();
        }

        // 確認ダイアログを表示（ブラウザの標準機能）
        e.preventDefault();
        e.returnValue = '視聴進捗を保存しています。ページを離れますか？';
        return '視聴進捗を保存しています。ページを離れますか？';
      }
    };

    // 復帰時に再生を試みる共通処理（リトライ付き）
    const attemptResume = (label: string) => {
      const video = videoRef.current;
      if (!video) return;

      // 位置がリセットされていたら復元
      if (savedPositionBeforeBlur.current > 1) {
        const savedPos = savedPositionBeforeBlur.current;
        const currentPos = video.currentTime;
        if (Math.abs(currentPos - savedPos) > 5 || currentPos < 1) {
          video.currentTime = savedPos;
          setCurrentTime(savedPos);
          console.log(`[VideoPlayer] (${label}) 位置を復元: ${savedPos.toFixed(2)}秒 (前: ${currentPos.toFixed(2)}秒)`);
        }
      }

      // 復帰前が再生中だった場合のみ再開
      if (!wasPlayingBeforeBlurRef.current) return;
      if (!video.paused) return; // 既に再生中なら何もしない

      const tryPlay = (attempt: number) => {
        const v = videoRef.current;
        if (!v || !v.paused) return;
        console.log(`[VideoPlayer] (${label}) 自動再開を試行 #${attempt}`);
        v.play()
          .then(() => {
            console.log(`[VideoPlayer] (${label}) 自動再開成功`);
            setIsPlaying(true);
          })
          .catch(err => {
            console.warn(`[VideoPlayer] (${label}) 自動再開失敗 #${attempt}:`, err?.name ?? err);
            // autoplay policy で弾かれた場合は数回リトライ
            if (attempt < 3) {
              setTimeout(() => tryPlay(attempt + 1), 600);
            }
          });
      };
      // ブラウザの準備を待ってから実行
      setTimeout(() => tryPlay(1), 300);
    };

    const handleVisibilityChange = () => {
      const video = videoRef.current;
      if (!video) return;

      if (document.hidden) {
        // ページが非表示になる時
        // 非表示のあいだはブラウザが読み込みや再生を保留することがあるので、それまでの読み込み待ちは記録しない
        waitingSinceRef.current = null;
        if (duration > 0 && currentTime > 0) {
          const isPlayingNow = !video.paused;
          wasPlayingBeforeBlurRef.current = isPlayingNow;
          setWasPlayingBeforeBlur(isPlayingNow);
          savedPositionBeforeBlur.current = video.currentTime;
          console.log('[VideoPlayer] バックグラウンドへ移行:', {
            isPlaying: isPlayingNow ? '再生中' : '一時停止中',
            position: savedPositionBeforeBlur.current.toFixed(2),
          });
          saveProgress();
          if (onBeforeUnload) onBeforeUnload();
        }
      } else {
        // フォアグラウンド復帰
        console.log('[VideoPlayer] フォアグラウンドへ復帰');
        attemptResume('visibilitychange');
      }
    };

    // window focus でも再開を試みる（visibilitychange が発火しない一部ブラウザ向け）
    const handleWindowFocus = () => {
      if (!document.hidden) {
        attemptResume('focus');
      }
    };

    // bfcache から戻った場合の保険
    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        console.log('[VideoPlayer] bfcache から復帰');
        attemptResume('pageshow');
      }
    };

    const handlePageHide = () => {
      if (videoRef.current && duration > 0 && currentTime > 0) {
        saveProgress();
        if (onBeforeUnload) onBeforeUnload();
      }
    };

    // 各種イベントリスナーを登録
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('pagehide', handlePageHide);

      // コンポーネントのアンマウント時に保存
      if (videoRef.current && duration > 0 && currentTime > 0) {
        saveProgress();
        if (onBeforeUnload) onBeforeUnload();
      }
    };
  }, [isPlaying, duration, currentTime, onBeforeUnload]);

  // 右クリック無効化（未完了動画のみ）
  const handleContextMenu = (e: React.MouseEvent) => {
    if (!isCompleted) {
      e.preventDefault();
      return false;
    }
  };

  // 完了済み動画、コース設定で注意事項が無効、または自動遷移時は警告をスキップ
  useEffect(() => {
    if ((isCompleted || !showViewingNotice || autoStart) && showWarning) {
      setShowWarning(false);
      setViewingSession(generateUUID());
    }
  }, [isCompleted, showWarning, showViewingNotice, autoStart]);

  // 自動遷移時は再生を自動開始する（自動再生ポリシーで拒否された場合は
  // startWatching 内の catch でオーバーレイが解除され、タップで再生できる）
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (autoStart && !showWarning && !autoStartedRef.current && videoRef.current) {
      autoStartedRef.current = true;
      startWatching();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, showWarning]);

  // スペースキーで再生/停止（input/textarea/button 等にフォーカス中は無効）
  const togglePlayRef = useRef<() => void>(() => {});
  togglePlayRef.current = togglePlay;
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' && e.key !== ' ') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button' || target?.isContentEditable) return;
      e.preventDefault();
      togglePlayRef.current();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  // 定期的なバッファチェック（再生中のみ）
  useEffect(() => {
    if (isPlaying && videoRef.current) {
      // 2秒ごとにバッファ状態をチェック
      bufferCheckInterval.current = setInterval(() => {
        updateBufferProgress();
      }, 2000);

      return () => {
        if (bufferCheckInterval.current) {
          clearInterval(bufferCheckInterval.current);
          bufferCheckInterval.current = null;
        }
      };
    }
  }, [isPlaying]);

  // コンポーネントのアンマウント時
  useEffect(() => {
    return () => {
      if (hideControlsTimer.current) {
        clearTimeout(hideControlsTimer.current);
      }
      if (bufferCheckInterval.current) {
        clearInterval(bufferCheckInterval.current);
      }
      if (autoResumeTimeout.current) {
        clearTimeout(autoResumeTimeout.current);
      }
    };
  }, []);

  // 時間フォーマット
  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  // 警告ダイアログまたは動画プレイヤーを表示
  if (showWarning && !isCompleted && showViewingNotice) {
    return (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
        <div className="bg-white dark:bg-neutral-900 rounded-lg p-5 sm:p-8 w-full max-w-2xl max-h-full overflow-y-auto shadow-xl">
          <div className="flex items-center mb-4">
            <ExclamationTriangleIcon className="h-7 w-7 sm:h-8 sm:w-8 flex-shrink-0 text-yellow-500 mr-3" />
            <h2 className="text-lg sm:text-2xl font-bold text-gray-900 dark:text-white">視聴に関する重要な注意事項</h2>
          </div>

          <div className="space-y-4 mb-6">
            {/* 前回の続きから再生する場合の通知 */}
            {currentPosition > 0 && (
              <div className="bg-green-50 dark:bg-green-900/20 border-l-4 border-green-400 p-4">
                <p className="font-semibold text-green-800 dark:text-green-200">
                  📍 前回の続きから再生します
                </p>
                <p className="text-sm text-green-700 dark:text-green-300 mt-1">
                  前回視聴した位置: {formatTime(currentPosition)} から再開されます
                </p>
              </div>
            )}

            <div className="bg-yellow-50 dark:bg-yellow-900/20 border-l-4 border-yellow-400 p-4">
              <p className="font-semibold text-yellow-800 dark:text-yellow-200">以下の点にご注意ください：</p>
              <ol className="list-decimal list-inside mt-2 space-y-2 text-yellow-800 dark:text-yellow-200">
                <li>動画の視聴は必ず就業時間内に行ってください。</li>
                <li>1回目の視聴のみ視聴ログを記録します。</li>
              </ol>
            </div>

            {/* スマホ専用の追加情報 */}
            {isMobile && (
              <div className="bg-purple-50 dark:bg-purple-900/20 border-l-4 border-purple-400 p-4">
                <p className="font-semibold text-purple-800 dark:text-purple-300">📱 スマホで快適に視聴するために：</p>
                <ul className="list-disc list-inside mt-2 space-y-1 text-sm text-purple-700 dark:text-purple-200">
                  <li>Wi-Fi環境での視聴を強く推奨します</li>
                  <li>再生前に十分なバッファを確保します（60%または90秒先まで）</li>
                  <li>別のアプリに切り替えても、視聴位置は保持されます</li>
                  <li>バッファリング中は少々お待ちください</li>
                </ul>
              </div>
            )}
          </div>

          <div className="flex justify-center gap-3 sm:gap-4">
            <button
              onClick={() => window.history.back()}
              className="whitespace-nowrap px-5 sm:px-6 py-2 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 text-gray-900 dark:text-white"
            >
              戻る
            </button>
            <button
              onClick={handleAcceptWarning}
              className="whitespace-nowrap px-5 sm:px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
            >
              理解して視聴を開始
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="relative bg-black rounded-lg overflow-hidden group"
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <video
        ref={videoRef}
        src={currentSrc}
        poster={posterUrl}
        className={`w-full h-full ${!showControls && isPlaying ? 'cursor-none' : ''}`}
        onClick={togglePlay}
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={handleTimeUpdate}
        onEnded={handleEnded}
        onError={() => {
          if (currentSrc) {
            const err = videoRef.current?.error;
            const detail = `読み込みエラー code=${err?.code ?? '?'} ${err?.message || ''} networkState=${videoRef.current?.networkState ?? '?'}`.trim();
            reportIssue('error', { detail: detail.slice(0, 300) });
            attemptRecovery(detail, 'error');
          }
        }}
        onContextMenu={handleContextMenu}
        onPlay={() => {
          setIsPlaying(true);
          hideControlsAfterDelay();
        }}
        onPause={() => {
          setIsPlaying(false);
          setShowControls(true);
          // 一時停止中は読み込み待ちに数えない（数えると、待ちの途中で止めてから再開するまでの時間が
          // 「0分で数十分の読み込み待ち」として記録されていた）
          waitingSinceRef.current = null;
          // 一時停止時に進捗を保存
          saveProgress();
        }}
        onWaiting={handleWaiting}
        onCanPlay={handleCanPlay}
        onCanPlayThrough={handleCanPlayThrough}
        onProgress={handleProgress}
        controlsList="nodownload"
        disablePictureInPicture={!isCompleted}
        preload="auto"
        playsInline
      />

      {/* 再生失敗（復旧不能）のオーバーレイ */}
      {playbackError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black bg-opacity-85 z-20 p-6">
          <div className="text-white text-center max-w-lg">
            <ExclamationTriangleIcon className="h-12 w-12 text-yellow-400 mx-auto mb-4" />
            <p className="text-lg font-semibold mb-3">動画を再生できません</p>
            <p className="text-sm text-gray-200 whitespace-pre-line mb-6">{playbackError}</p>
            <button
              onClick={() => {
                setPlaybackError(null);
                recoveryAttemptsRef.current = 0;
                usedFallbackRef.current = false;
                reportIssue('manual_retry');
                attemptRecovery('手動での再試行');
              }}
              className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg"
            >
              もう一度試す
            </button>
          </div>
        </div>
      )}

      {/* 読み込み中のオーバーレイ（pointer-events-none: タップは下のvideo要素に通す。
          iOSではタップ起点のplay()が再生開始に必須のため、オーバーレイで遮断しない） */}
      {isBuffering && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black bg-opacity-75 z-10 pointer-events-none">
          <div className="text-white text-center">
            {/* ローディングスピナー */}
            <div className="mb-4">
              <div className="animate-spin rounded-full h-16 w-16 border-b-2 border-white mx-auto"></div>
            </div>

            {/* 読み込みメッセージ */}
            <p className="text-lg mb-2">{loadingMessage}</p>
            {slowNetwork && (
              <p className="text-sm text-yellow-300 mb-2">通信が遅いため、読み込みに時間がかかっています。そのままお待ちください。</p>
            )}

            {/* バッファ進捗バー */}
            {bufferProgress > 0 && (
              <div className="w-64 mx-auto">
                <div className="bg-gray-700 rounded-full h-2 overflow-hidden">
                  <div
                    className="bg-blue-500 h-full transition-all duration-300"
                    style={{ width: `${bufferProgress}%` }}
                  />
                </div>
                <p className="text-sm mt-2 text-gray-300">
                  {bufferProgress}% 読み込み済み
                </p>
              </div>
            )}

            {/* デバイス別のヒント */}
            {isMobile ? (
              <div className="text-xs text-gray-400 mt-4 max-w-xs space-y-2">
                <p className="font-semibold text-yellow-400">📱 スマホ・タブレットで視聴中</p>
                <p>
                  再生しながらバックグラウンドで読み込みを続けます。
                </p>
                <p>
                  Wi-Fi環境での視聴を強く推奨します。
                  <br />
                  別のアプリを開いても、戻ると自動的に再生が再開されます。
                </p>
              </div>
            ) : (
              <p className="text-xs text-gray-400 mt-4 max-w-xs">
                動画が大きい場合、読み込みに時間がかかることがあります。
                <br />
                Wi-Fi環境での視聴を推奨します。
              </p>
            )}
          </div>
        </div>
      )}

      {/* カスタムコントロール */}
      <div className={`absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/90 to-transparent p-2 sm:p-4 transition-opacity duration-300 ${
        showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}>
        {/* プログレスバー */}
        <div className="relative mb-2 sm:mb-3">
          <input
            type="range"
            min={0}
            max={duration}
            value={currentTime}
            onChange={handleSeek}
            disabled={!isCompleted && enableSkipPrevention && currentTime > maxWatchedTime}
            className="w-full h-1 sm:h-2 bg-gray-600 rounded-full appearance-none cursor-pointer slider"
            style={{
              background: `linear-gradient(to right, #3b82f6 0%, #3b82f6 ${(currentTime / duration) * 100}%, #4b5563 ${(currentTime / duration) * 100}%, #4b5563 100%)`
            }}
          />
          {!isCompleted && enableSkipPrevention && (
            <div
              className="absolute h-full bg-blue-300 opacity-50 rounded-full pointer-events-none"
              style={{
                width: `${(maxWatchedTime / duration) * 100}%`,
                top: 0,
                left: 0
              }}
            />
          )}
        </div>

        {/* コントロールボタン */}
        <div className="flex items-center justify-between text-white">
          <div className="flex items-center gap-2 sm:gap-4">
            {/* 再生/一時停止ボタン */}
            <button
              onClick={togglePlay}
              className="p-1 hover:bg-white/20 rounded transition-colors"
            >
              {isPlaying ? (
                <PauseIcon className="h-5 w-5 sm:h-6 sm:w-6" />
              ) : (
                <PlayIcon className="h-5 w-5 sm:h-6 sm:w-6" />
              )}
            </button>

            {/* 5秒戻るボタン */}
            <button
              onClick={handleRewind}
              className="flex items-center px-2 sm:px-3 py-1 hover:bg-white/20 rounded transition-colors"
            >
              <ArrowPathIcon className="h-4 w-4 sm:h-5 sm:w-5 mr-1" />
              <span className="text-xs sm:text-sm">5秒</span>
            </button>

            {/* ボリュームコントロール */}
            <div className="flex items-center gap-1 sm:gap-2">
              <button
                onClick={toggleMute}
                className="p-1 hover:bg-white/20 rounded transition-colors"
              >
                {isMuted || volume === 0 ? (
                  <SpeakerXMarkIcon className="h-4 w-4 sm:h-5 sm:w-5" />
                ) : (
                  <SpeakerWaveIcon className="h-4 w-4 sm:h-5 sm:w-5" />
                )}
              </button>
              {/* iOSは音量をJSから変更できない（本体ボタンのみ）ためスライダー非表示 */}
              {!isIOS && (
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.1}
                  value={isMuted ? 0 : volume}
                  onChange={handleVolumeChange}
                  className="w-12 sm:w-20 h-1 bg-gray-600 rounded-full appearance-none cursor-pointer"
                />
              )}
            </div>

            {/* 時間表示 */}
            <span className="text-xs sm:text-sm">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {/* 進捗表示 */}
            <span className="text-xs sm:text-sm">
              進捗: {Math.floor(progress)}%
            </span>

            {/* 再生速度ボタン */}
            <div className="relative">
              <button
                onClick={() => setShowSpeedMenu((v) => !v)}
                className="px-2 py-1 hover:bg-white/20 rounded transition-colors text-xs sm:text-sm font-semibold min-w-[2.5rem]"
                title="再生速度"
                aria-label="再生速度"
              >
                {playbackRate}x
              </button>
              {showSpeedMenu && (
                <div className="absolute bottom-full right-0 mb-2 bg-black/90 rounded-lg overflow-hidden shadow-lg min-w-[5rem] z-20">
                  {playbackRateOptions.map((rate) => {
                    const rateLocked = skipLocked && rate > 1;
                    return (
                      <button
                        key={rate}
                        onClick={() => handlePlaybackRateChange(rate)}
                        disabled={rateLocked}
                        title={rateLocked ? '視聴完了後に利用できます' : undefined}
                        className={`block w-full text-left px-3 py-2 text-xs sm:text-sm transition-colors ${
                          rateLocked
                            ? 'text-gray-500 cursor-not-allowed'
                            : rate === playbackRate
                            ? 'text-blue-400 font-semibold hover:bg-white/20'
                            : 'text-white hover:bg-white/20'
                        }`}
                      >
                        {rate}x{rate === 1 ? ' (標準)' : ''}{rateLocked ? ' 🔒' : ''}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* フルスクリーンボタン */}
            <button
              onClick={toggleFullscreen}
              className="p-1 hover:bg-white/20 rounded transition-colors"
              title={isFullscreen ? "全画面を終了" : "全画面表示"}
              aria-label={isFullscreen ? "全画面を終了" : "全画面表示"}
            >
              {isFullscreen ? (
                <ArrowsPointingInIcon className="h-5 w-5 sm:h-6 sm:w-6" />
              ) : (
                <ArrowsPointingOutIcon className="h-5 w-5 sm:h-6 sm:w-6" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}