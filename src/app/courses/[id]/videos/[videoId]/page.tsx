'use client';

import { useState, useEffect, useRef } from 'react';
import { checkAndGenerateCertificate } from '@/lib/certificate/autoGenerateCertificate';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { MainLayout } from '@/components/layout/MainLayout';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { supabase } from '@/lib/database/supabase';
import { useAuth } from '@/stores/auth';
import { EnhancedVideoPlayer } from '@/components/video/EnhancedVideoPlayer';
import { generateUUID } from '@/lib/utils/uuid';
import { buildMediaUrl, directPlaybackUrl, warmUpMediaUrl } from '@/lib/utils/mediaUrl';
import { fetchLearningPathSteps, findNextStep, isFinalTest, stepHref } from '@/lib/quiz/nextStep';
import type { Tables } from '@/lib/database/supabase';
import {
  DocumentTextIcon,
  ClipboardDocumentCheckIcon,
  BookOpenIcon,
  ChatBubbleLeftRightIcon,
  ArrowDownTrayIcon,
  PaperClipIcon,
  DocumentIcon
} from '@heroicons/react/24/outline';

type Course = Tables<'courses'>;
type Video = Tables<'videos'>;
type VideoViewLog = Tables<'video_view_logs'>;

type VideoResource = {
  id: number;
  video_id: number;
  resource_type: 'material' | 'assignment' | 'reference' | 'explanation';
  title: string;
  description?: string;
  file_url?: string;
  file_name?: string;
  file_size?: number;
  file_type?: string;
  content?: string;
  display_order: number;
  is_required: boolean;
  created_at: string;
};

// 視聴完了後に進む先（小テスト・最終テスト・次の動画）
type NextTarget = {
  href: string;
  title: string;
  label: '小テスト' | '最終テスト' | '次の動画';
};

export default function VideoPlayerPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, isAdmin } = useAuth();
  const courseId = parseInt(params.id as string);
  const videoId = parseInt(params.videoId as string);
  // 自動再生遷移（前の動画の完了から遷移してきた場合）
  const autoStart = searchParams.get('autoplay') === '1';
  // 添削の「見直すとよい場面」から開いたときの再生開始位置（秒）。視聴済みの動画だけで使う
  const sceneStartAt = Math.max(0, Number(searchParams.get('t')) || 0);

  const [course, setCourse] = useState<Course | null>(null);
  const [video, setVideo] = useState<Video | null>(null);
  const [allVideos, setAllVideos] = useState<Video[]>([]);
  const [viewLog, setViewLog] = useState<VideoViewLog | null>(null);
  const [resources, setResources] = useState<VideoResource[]>([]);
  const [activeTab, setActiveTab] = useState<'description' | 'materials' | 'assignments' | 'references'>('description');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasCompletedBefore, setHasCompletedBefore] = useState(false);
  const [lastPosition, setLastPosition] = useState<number>(0);

  // 動画完了時の自動遷移（直後に小テストがあれば小テストへ、無ければ次の動画へ）。
  // showNextOverlay が true で nextTarget が null の間は、進む先を確認している途中
  const [nextTarget, setNextTarget] = useState<NextTarget | null>(null);
  const [nextCountdown, setNextCountdown] = useState(5);
  const [showNextOverlay, setShowNextOverlay] = useState(false);
  // 完了後の確認の途中で別の動画へ移ったら、古い確認の結果を捨てるための番号
  const completeRunRef = useRef(0);

  const [playbackUrl, setPlaybackUrl] = useState<string>('');
  // 同一ドメイン経由の配信URL（社内フィルタ等でSupabase直アクセスが遮断される場合の復旧用）
  const [sameOriginUrl, setSameOriginUrl] = useState<string>('');
  // サーバーサイドゲート：小テスト未通過等で視聴がロックされている場合の情報
  const [gateLock, setGateLock] = useState<{ reason?: string; pending?: { type: string; id: number; title: string; quiz_type?: string } | null } | null>(null);

  const sessionId = useRef<string>(generateUUID());
  const progressUpdateTimerRef = useRef<NodeJS.Timeout | null>(null);
  const pendingUpdateRef = useRef<{ position: number; videoDuration: number; progressPercent: number } | null>(null);
  // sendBeacon は Authorization ヘッダを付けられないため、最新のアクセストークンを保持して本文に載せる
  const accessTokenRef = useRef<string | null>(null);
  // 離脱時（beforeunload / visibilitychange / アンマウント）処理用に最新値を保持する ref。
  // ⚠️ 離脱時保存の useEffect の依存配列に viewLog 等を入れてはいけない。
  //    viewLog は保存のたびに更新されるため、依存に入れるとクリーンアップ（＝離脱時のつもりの
  //    beacon 送信）が再生中に何度も実行され、/api/videos/save-progress への大量リクエストが
  //    発生する（2026-07 のVercel課金急増の原因）。
  const viewLogRef = useRef<VideoViewLog | null>(null);
  // 再生開始時の視聴ログ作成中（二重作成を防ぐ）
  const creatingLogRef = useRef<Promise<void> | null>(null);
  const hasCompletedBeforeRef = useRef(false);
  const saveProgressImmediatelyRef = useRef<() => void>(() => {});

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (active) accessTokenRef.current = data.session?.access_token ?? null;
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      accessTokenRef.current = session?.access_token ?? null;
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  // 離脱時処理用 ref を最新の state に同期
  useEffect(() => {
    viewLogRef.current = viewLog;
  }, [viewLog]);
  useEffect(() => {
    hasCompletedBeforeRef.current = hasCompletedBefore;
  }, [hasCompletedBefore]);

  // file_url から Storage 内のパスを抽出（public / sign / 直接パス いずれも対応）
  const extractStoragePath = (url: string | null | undefined): string | null => {
    if (!url) return null;
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
    const publicPrefix = `${supabaseUrl}/storage/v1/object/public/videos/`;
    const signedPrefix = `${supabaseUrl}/storage/v1/object/sign/videos/`;
    if (url.startsWith(publicPrefix)) return url.slice(publicPrefix.length);
    if (url.startsWith(signedPrefix)) return url.slice(signedPrefix.length).split('?')[0];
    if (!url.startsWith('http')) return url; // 既にパスのみ
    return null;
  };

  // 再生URLはサーバーサイドゲートAPIから取得する。
  // ゲートAPIは「直前までの動画完了＋配置済み小テスト全通過」を検証し、
  // 通過時のみ署名付きURL（＋storageパス）を返す。未通過なら 403（gateLock を設定）。
  // これにより、フロントの表示制御だけでなくURL発行自体をサーバーで制御する。
  useEffect(() => {
    if (!video?.file_url) {
      setPlaybackUrl('');
      setSameOriginUrl('');
      return;
    }
    // 再生URLが決まるまでプレイヤーは出さない（前の動画のURLや file_url を読ませない）
    setPlaybackUrl('');
    let cancelled = false;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch(`/api/videos/${videoId}/playback-url`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: session?.access_token ? `Bearer ${session.access_token}` : '',
          },
          body: JSON.stringify({}),
        });
        const json = await res.json();
        if (cancelled) return;

        if (res.status === 403 && json.locked) {
          setGateLock({ reason: json.reason, pending: json.pending });
          setPlaybackUrl('');
          setSameOriginUrl('');
          return;
        }
        setGateLock(null);

        if (!res.ok || !json.allowed) {
          // 予期しない失敗時は file_url を直接試す（R2 配信なら同じパスの R2 URL に読み替える）
          setPlaybackUrl(directPlaybackUrl(video.file_url));
          setSameOriginUrl('');
          return;
        }

        const path: string | null = json.path;
        if (path) {
          const encodedPath = path.split('/').map(encodeURIComponent).join('/');
          setSameOriginUrl(`/media/videos/${encodedPath}`);
          // 配信ベース（R2）が設定されていればそこから直接配信（転送費回避）。未設定なら署名付きURL。
          const mediaUrl = buildMediaUrl(path);
          // 配信側の「最初の範囲要求にだけ全体を返す」癖を避けるため、先に小さな要求を1回出す
          await warmUpMediaUrl(mediaUrl || json.signedUrl);
          if (cancelled) return;
          setPlaybackUrl(mediaUrl || json.signedUrl);
        } else {
          // 外部URL
          setPlaybackUrl(json.signedUrl);
          setSameOriginUrl('');
        }
      } catch {
        if (!cancelled) {
          setPlaybackUrl(directPlaybackUrl(video.file_url));
          setSameOriginUrl('');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [video?.file_url, videoId]);

  // タイムスタンプを取得する関数（日本時間・タイムゾーン付きISO 8601形式）
  const getJSTTimestamp = () => {
    const now = new Date();
    // UTCから日本時間（UTC+9）に変換
    const jstOffset = 9 * 60; // 9時間 = 540分
    const jstTime = new Date(now.getTime() + jstOffset * 60 * 1000);

    const year = jstTime.getUTCFullYear();
    const month = String(jstTime.getUTCMonth() + 1).padStart(2, '0');
    const date = String(jstTime.getUTCDate()).padStart(2, '0');
    const hours = String(jstTime.getUTCHours()).padStart(2, '0');
    const minutes = String(jstTime.getUTCMinutes()).padStart(2, '0');
    const seconds = String(jstTime.getUTCSeconds()).padStart(2, '0');
    const milliseconds = String(jstTime.getUTCMilliseconds()).padStart(3, '0');

    // タイムゾーン情報（+09:00）を含むISO 8601形式
    return `${year}-${month}-${date}T${hours}:${minutes}:${seconds}.${milliseconds}+09:00`;
  };

  // ファイルダウンロード関数
  const handleDownload = async (fileUrl: string, fileName: string) => {
    try {
      const response = await fetch(fileUrl);
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || 'download';
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (error) {
      console.error('ダウンロードエラー:', error);
      alert('ファイルのダウンロードに失敗しました');
    }
  };

  useEffect(() => {
    if (courseId && videoId && user?.id) {
      fetchVideoDetails();
    }
    // 依存は user?.id のみ（トークン自動更新でuserオブジェクト参照が変わっても再取得＝プレーヤー再マウントしない）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId, videoId, user?.id]);

  // コンポーネントのアンマウント時とページ離脱時に進捗を保存
  // ⚠️ 依存配列は必ず空（マウント時に1回だけ登録）にすること。
  //    以前は [viewLog, hasCompletedBefore] を依存にしていたため、保存のたびに viewLog が
  //    更新される→クリーンアップが実行される→beacon送信、が再生中に約0.5秒ごとに繰り返され、
  //    /api/videos/save-progress へ月2,800万リクエスト（Vercel課金急増）が発生した。
  //    最新値は viewLogRef / hasCompletedBeforeRef / saveProgressImmediatelyRef 経由で参照する。
  useEffect(() => {
    // 終了時刻を sendBeacon で送信（送信した場合 true）
    const sendEndTimeBeacon = (): boolean => {
      const log = viewLogRef.current;
      if (!log || hasCompletedBeforeRef.current) return false;

      const now = getJSTTimestamp();
      const payload = {
        access_token: accessTokenRef.current,
        log_id: log.id,
        end_time: now,
        last_updated: now,
      };
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      return navigator.sendBeacon('/api/videos/update-end-time', blob);
    };

    // ページ離脱時（ブラウザを閉じる、タブを閉じる、ブラウザバック等）
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const sent = sendEndTimeBeacon();
      console.log('beforeunload: 終了時刻を記録', sent ? '成功' : '失敗');

      // 進捗がある場合は進捗も保存
      if (pendingUpdateRef.current) {
        saveProgressImmediatelyRef.current();
        console.log('beforeunload: 進捗を保存しました');
      }
    };

    // visibilitychangeイベント（タブを切り替えた時など）
    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (sendEndTimeBeacon()) {
          console.log('visibilitychange: 終了時刻を記録しました');
        }

        // 進捗がある場合は進捗も保存
        if (pendingUpdateRef.current) {
          saveProgressImmediatelyRef.current();
          console.log('visibilitychange: 進捗を保存しました');
        }
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      // イベントリスナーを削除
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);

      // アンマウント時（ブラウザバック、ページ遷移時）に進捗を保存
      if (sendEndTimeBeacon()) {
        console.log('アンマウント: 終了時刻を記録しました');
      }

      if (pendingUpdateRef.current) {
        // 同期的に保存
        saveProgressImmediatelyRef.current();
        console.log('コンポーネントアンマウント時に進捗を保存しました');
      }
    };
  }, []);

  // 定期的に進捗全体を更新（5秒ごと）
  useEffect(() => {
    if (!viewLog || hasCompletedBefore) return;

    const updateProgressInterval = setInterval(async () => {
      if (!viewLog || !user || !video) return;

      // 最新の進捗データがある場合は、それを使って更新
      if (pendingUpdateRef.current) {
        const { position, videoDuration, progressPercent } = pendingUpdateRef.current;

        // 0秒や0%の進捗は記録しない
        if (position < 1 || progressPercent < 1) {
          console.log('[定期更新] スキップ: 位置が0秒または0%です');
          return;
        }

        // 進捗が戻らないようにする
        const currentProgress = viewLog.progress_percent || 0;
        if (progressPercent < currentProgress) {
          console.log('[定期更新] スキップ: 進捗が戻っています', {
            現在の進捗: currentProgress + '%',
            新しい進捗: progressPercent + '%'
          });
          return;
        }

        const now = getJSTTimestamp();
        const isCompleted = progressPercent >= 98;
        const calculatedWatchedTime = Math.min(
          Math.floor(videoDuration * (progressPercent / 100)),
          Math.floor(videoDuration)
        );

        const updateData: any = {
          current_position: Math.round(position),
          progress_percent: Math.round(progressPercent),
          total_watched_time: calculatedWatchedTime,
          status: isCompleted ? 'completed' : 'in_progress',
          end_time: now,
          last_updated: now,
        };

        if (isCompleted && viewLog.status !== 'completed') {
          updateData.completed_at = now;
        }

        console.log('[定期更新] 進捗を更新:', {
          progressPercent: progressPercent + '%',
          position: position.toFixed(1) + '秒',
          status: updateData.status
        });

        const { error: updateError } = await supabase
          .from('video_view_logs')
          .update(updateData)
          .eq('id', viewLog.id);

        if (updateError) {
          console.error('[定期更新] 更新エラー:', updateError);
        } else {
          console.log('[定期更新] 成功:', viewLog.id);

          // viewLogを更新
          setViewLog({ ...viewLog, ...updateData });
        }
      }
    }, 5000); // 5秒ごと

    return () => {
      clearInterval(updateProgressInterval);
    };
  }, [viewLog, hasCompletedBefore, user, video]);


  const fetchVideoDetails = async () => {
    try {
      setLoading(true);
      setError(null);

      // コース詳細を取得
      const { data: courseData, error: courseError } = await supabase
        .from('courses')
        .select('*')
        .eq('id', courseId)
        .single();

      if (courseError) throw courseError;
      setCourse(courseData);

      // 動画詳細を取得
      const { data: videoData, error: videoError } = await supabase
        .from('videos')
        .select('*')
        .eq('id', videoId)
        .eq('course_id', courseId)
        .single();

      if (videoError) throw videoError;

      // 非公開動画は管理者のみ視聴可能
      if (videoData.status !== 'active' && !isAdmin) {
        throw new Error('この動画は現在公開されていません');
      }

      setVideo(videoData);

      // コース内の全動画を取得（動画ファイルが無い「枠」動画は受講者側の遷移対象から除外）
      const { data: allVideosData, error: allVideosError } = await supabase
        .from('videos')
        .select('*')
        .eq('course_id', courseId)
        .not('file_url', 'is', null)
        .order('order_index', { ascending: true });

      if (allVideosError) throw allVideosError;
      setAllVideos(allVideosData || []);

      // 過去に完了済みのログがあるか確認
      const { data: completedLogs } = await supabase
        .from('video_view_logs')
        .select('*')
        .eq('user_id', user!.id)
        .eq('video_id', videoId)
        .eq('status', 'completed')
        .limit(1);

      // 完了済みフラグを設定
      const isCompleted = (completedLogs && completedLogs.length > 0) || false;
      setHasCompletedBefore(isCompleted);

      // 最新の視聴ログから続きの位置と進捗率を取得
      const { data: latestLogs, error: latestLogError } = await supabase
        .from('video_view_logs')
        .select('*')
        .eq('user_id', user!.id)
        .eq('video_id', videoId)
        .order('last_updated', { ascending: false })
        .limit(1);

      if (latestLogError) {
        console.error('[続きから再生] ログ取得エラー:', latestLogError);
      }

      // 最後の視聴位置を設定（完了済みの場合は0から開始）
      const startPosition = isCompleted
        ? 0
        : (latestLogs && latestLogs.length > 0 ? latestLogs[0].current_position : 0);
      setLastPosition(startPosition);

      // 最新のログをviewLogに設定（進捗表示用）
      if (latestLogs && latestLogs.length > 0) {
        setViewLog(latestLogs[0]);
        console.log('[続きから再生] 最新のログを設定:', {
          開始位置: startPosition,
          進捗率: latestLogs[0].progress_percent + '%',
          ログID: latestLogs[0].id
        });
      } else {
        console.log('[続きから再生] 最新のログなし、新規作成します');
      }

      // 視聴ログは「再生を始めたとき」に作る（handlePlayStart）。
      // ページを開いただけ（小テスト未完了などでロック中＝再生できない場合を含む）ではログを作らない。
      // 以前はここで作っていたため、ロック中の動画でも学習ログに載り「受講中」「学習を再開」になっていた。
      if (isCompleted) {
        console.log('[視聴セッション] 完了済みのため、ログを作成しません');
      } else if (latestLogs && latestLogs.length > 0) {
        console.log('[視聴セッション] 既存のログを使用します');
      } else {
        console.log('[視聴セッション] 再生開始時にログを作成します');
      }

      // リソースを取得
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) {
          console.warn('認証セッションがありません');
        }

        const headers: HeadersInit = {
          'Content-Type': 'application/json',
        };

        if (session) {
          headers['Authorization'] = `Bearer ${session.access_token}`;
        }

        const response = await fetch(`/api/videos/${videoId}/resources`, {
          headers
        });

        if (response.ok) {
          const { data: resourcesData } = await response.json();
          console.log('取得したリソース:', resourcesData);
          console.log('参考資料:', resourcesData?.filter(r => r.resource_type === 'reference'));
          console.log('課題:', resourcesData?.filter(r => r.resource_type === 'assignment'));
          setResources(resourcesData || []);
        } else {
          console.error('リソース取得失敗:', response.status, response.statusText);
        }
      } catch (err) {
        console.error('リソース取得エラー:', err);
      }

    } catch (err) {
      console.error('動画詳細取得エラー:', err);
      setError('動画の詳細情報を取得できませんでした');
    } finally {
      setLoading(false);
    }
  };

  const startViewingSession = async (videoData: Video) => {
    if (!user || !videoData) {
      console.error('[セッション開始] スキップ:', { user: !!user, video: !!videoData, userId: user?.id });
      return;
    }

    try {
      const now = getJSTTimestamp();
      const insertData = {
        user_id: user.id,
        video_id: videoId,
        course_id: courseId,
        session_id: sessionId.current,
        current_position: 0,
        total_watched_time: 0,
        progress_percent: 0,
        status: 'in_progress' as const,
        start_time: now, // セッション開始時に開始時刻を記録
        last_updated: now,
      };

      console.log('[セッション開始] 新しいログを作成します:', insertData);

      // 視聴履歴として毎回新しいログを作成
      const { data, error } = await supabase
        .from('video_view_logs')
        .insert(insertData)
        .select()
        .single();

      if (error) {
        console.error('[セッション開始] 作成エラー:', {
          error,
          code: error.code,
          message: error.message,
          details: error.details,
          hint: error.hint
        });
        alert(`視聴ログの作成に失敗しました。\nエラー: ${error.message}\nコード: ${error.code}\n\n管理者に連絡してください。`);
      } else if (data) {
        viewLogRef.current = data; // 続けて再生ボタンが押されても二重に作らないよう、state の反映を待たずに持つ
        setViewLog(data);
        console.log('[セッション開始] 成功 - ログID:', data.id, 'ユーザーID:', user.id);
      } else {
        console.error('[セッション開始] データが返されませんでした');
        alert('視聴ログの作成に失敗しました。データが返されませんでした。');
      }
    } catch (err) {
      console.error('[セッション開始] 予期しないエラー:', err);
      alert(`視聴ログの作成で予期しないエラーが発生しました: ${err}`);
    }
  };


  // 実際の進捗保存処理（バックグラウンドで実行）
  const saveProgressToDatabase = async (position: number, videoDuration: number, progressPercent: number) => {
    if (!user || !video || !viewLog) {
      console.warn('[進捗保存] スキップ:', {
        user: !!user,
        video: !!video,
        viewLog: !!viewLog,
        viewLogId: viewLog?.id,
        position,
        progressPercent
      });
      return;
    }

    // 0秒や0%の進捗は記録しない（1%以上のみ保存）
    if (position < 1 || progressPercent < 1) {
      console.log('[進捗保存] スキップ: 位置が0秒または0%です', { position, progressPercent });
      return;
    }

    // 進捗が戻らないようにする：現在の進捗率よりも高い場合のみ更新
    const currentProgress = viewLog.progress_percent || 0;
    if (progressPercent < currentProgress) {
      console.log('[進捗保存] スキップ: 進捗が戻っています', {
        現在の進捗: currentProgress + '%',
        新しい進捗: progressPercent + '%',
        差分: (progressPercent - currentProgress).toFixed(1) + '%'
      });
      return;
    }

    console.log('[進捗保存] 開始:', {
      position,
      progressPercent,
      currentProgress,
      進捗差分: '+' + (progressPercent - currentProgress).toFixed(1) + '%',
      viewLogId: viewLog.id,
      sessionId: sessionId.current
    });

    try {
      // 完了判定: コース設定の完了閾値（未設定なら95%）以上で完了
      // ※ 動画終端のエンディング部分でタブを閉じても完了になるよう、98%固定をやめた
      const completionThreshold = course?.completion_threshold ?? 95;
      const isCompleted = progressPercent >= completionThreshold;

      // 視聴時間を計算：動画時間 × 進捗率（％を小数に変換）/ 100
      // ただし、動画時間を超えないように制限
      const calculatedWatchedTime = Math.min(
        Math.floor(videoDuration * (progressPercent / 100)),
        Math.floor(videoDuration)
      );

      const now = getJSTTimestamp();
      const updateData: any = {
        session_id: sessionId.current,
        // 完了時は100%・終端位置で確定させる（98%表示のまま止まる問題の修正）
        current_position: isCompleted ? Math.round(videoDuration) : Math.round(position),
        progress_percent: isCompleted ? 100 : Math.round(progressPercent),
        total_watched_time: isCompleted ? Math.floor(videoDuration) : calculatedWatchedTime,
        status: isCompleted ? 'completed' as const : 'in_progress' as const,
        last_updated: now,
        end_time: now, // 毎回終了時刻を記録（進捗保存時、ページ離脱時）
      };

      if (isCompleted && viewLog.status !== 'completed') {
        updateData.completed_at = now;
        setHasCompletedBefore(true); // 完了フラグを更新
        console.log('動画完了を検出！ 動画ID:', videoId, '進捗:', progressPercent, '%', '視聴時間:', calculatedWatchedTime, '秒');

        // 動画完了時にコース全体の完了状態を確認
        setTimeout(async () => {
          console.log('証明書生成チェックを開始...');
          await checkCourseCompletionAndGenerateCertificate();
        }, 2000);
      }

      // 現在のセッションのログを更新
      const { data: updatedData, error: updateError } = await supabase
        .from('video_view_logs')
        .update(updateData)
        .eq('id', viewLog.id)
        .select();

      if (updateError) {
        console.error('[進捗保存] 更新エラー:', {
          error: updateError,
          viewLogId: viewLog.id,
          sessionId: sessionId.current,
          updateData
        });
        return;
      }

      if (!updatedData || updatedData.length === 0) {
        console.warn('[進捗保存] 更新されたデータなし。セッションIDが一致しない可能性があります:', {
          viewLogId: viewLog.id,
          sessionId: sessionId.current,
          currentViewLogSessionId: viewLog.session_id
        });
        return;
      }

      console.log('[進捗保存] 成功:', {
        progressPercent,
        position,
        updatedRecords: updatedData.length,
        viewLogId: viewLog.id
      });

      // ローカルステートを更新
      setViewLog({ ...viewLog, ...updateData });

      if (isCompleted) {
        console.log('視聴ログを完了状態に更新しました:', viewLog.id);
      }
    } catch (err) {
      // エラーが発生しても動画再生を妨げない
      console.error('進捗保存エラー:', err);
    }
  };

  // デバウンスされた進捗更新（動画に影響を与えない）
  const updateProgress = async (position: number, videoDuration: number, progressPercent: number) => {
    if (!user || !video) {
      console.log('[進捗更新] スキップ:', { user: !!user, video: !!video });
      return;
    }

    // ⭐ 100%完了済みの動画は進捗を記録しない
    if (hasCompletedBefore) {
      console.log('[進捗更新] 完了済みのため、進捗を記録しません');
      return;
    }

    // 0秒や0%の進捗は記録しない（誤った進捗の上書きを防ぐ）
    if (position < 1 || progressPercent < 1) {
      console.log('[進捗更新] スキップ: 位置が0秒または0%です', { position, progressPercent });
      return;
    }

    // 進捗が戻らないようにする：現在の進捗率よりも高い場合のみ更新
    if (viewLog) {
      const currentProgress = viewLog.progress_percent || 0;
      if (progressPercent < currentProgress) {
        console.log('[進捗更新] スキップ: 進捗が戻っています', {
          現在の進捗: currentProgress + '%',
          新しい進捗: progressPercent.toFixed(1) + '%'
        });
        return;
      }
    }

    console.log('[進捗更新] 受信:', {
      position: position.toFixed(2),
      progressPercent: progressPercent.toFixed(2),
      viewLogId: viewLog?.id,
      現在の進捗: (viewLog?.progress_percent || 0) + '%'
    });

    // 最新の値を保存
    pendingUpdateRef.current = { position, videoDuration, progressPercent };

    // 既存のタイマーをクリア
    if (progressUpdateTimerRef.current) {
      clearTimeout(progressUpdateTimerRef.current);
    }

    // 500ms後に実際の保存処理を実行（デバウンス）
    progressUpdateTimerRef.current = setTimeout(() => {
      if (pendingUpdateRef.current) {
        const { position, videoDuration, progressPercent } = pendingUpdateRef.current;
        // バックグラウンドで非同期実行
        requestAnimationFrame(() => {
          saveProgressToDatabase(position, videoDuration, progressPercent);
        });
      }
    }, 500); // 500msのデバウンス（常に保存）
  };

  // 即座に進捗を保存（ブラウザバック・ページ離脱時用）
  const saveProgressImmediately = async () => {
    // ⭐ 100%完了済みの動画は進捗を記録しない
    if (hasCompletedBefore) {
      console.log('[即座に保存] 完了済みのため、進捗を記録しません');
      return;
    }

    if (pendingUpdateRef.current && viewLog) {
      const { position, videoDuration, progressPercent } = pendingUpdateRef.current;

      // 0秒や0%の進捗は記録しない（1%以上のみ保存）
      if (position < 1 || progressPercent < 1) {
        console.log('[即座に保存] スキップ: 位置が0秒または0%です', { position, progressPercent });
        return;
      }

      // 進捗が戻らないようにする：現在の進捗率よりも高い場合のみ更新
      const currentProgress = viewLog.progress_percent || 0;
      if (progressPercent < currentProgress) {
        console.log('[即座に保存] スキップ: 進捗が戻っています', {
          現在の進捗: currentProgress + '%',
          新しい進捗: progressPercent + '%'
        });
        return;
      }

      // sendBeacon APIを使って確実に送信
      const now = getJSTTimestamp();
      // 完了判定はコース設定の完了閾値（未設定なら95%）と同期
      const completionThreshold = course?.completion_threshold ?? 95;
      const isCompleted = progressPercent >= completionThreshold;
      const calculatedWatchedTime = Math.min(
        Math.floor(videoDuration * (progressPercent / 100)),
        Math.floor(videoDuration)
      );

      const payload = {
        access_token: accessTokenRef.current,
        user_id: user!.id,
        video_id: videoId,
        course_id: courseId,
        session_id: sessionId.current,
        current_position: isCompleted ? Math.round(videoDuration) : Math.round(position),
        total_watched_time: isCompleted ? Math.floor(videoDuration) : calculatedWatchedTime,
        progress_percent: isCompleted ? 100 : Math.round(progressPercent),
        video_duration: videoDuration,
        status: isCompleted ? 'completed' : 'in_progress',
        start_time: viewLog.start_time || now,
        end_time: now,
        log_id: viewLog.id,
      };

      // sendBeacon を使って非同期送信（ページ離脱時でも送信が完了する）
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      const beaconSent = navigator.sendBeacon('/api/videos/save-progress', blob);

      if (beaconSent) {
        console.log('sendBeaconで進捗を送信しました');
      } else {
        // sendBeaconが失敗した場合は通常の方法で保存
        console.log('sendBeacon失敗、通常の方法で保存します');
        await saveProgressToDatabase(position, videoDuration, progressPercent);
      }

      console.log('進捗を即座に保存しました');
    }
  };

  // 離脱時保存の useEffect（依存配列が空）から最新の saveProgressImmediately を呼べるように
  // ref を毎レンダリング更新する
  useEffect(() => {
    saveProgressImmediatelyRef.current = saveProgressImmediately;
  });

  // 再生開始時のハンドラー（開始時刻を記録）
  const handlePlayStart = async () => {
    // ⭐ 100%完了済みの動画は開始時刻を記録しない
    if (hasCompletedBefore) {
      console.log('[再生開始] 完了済みのため、開始時刻を記録しません');
      return;
    }

    // ロック中（小テスト未完了など）は再生できないのでログを作らない
    if (gateLock || !user || !video) {
      console.log('[再生開始] スキップ:', { gateLock: !!gateLock, user: !!user, video: !!video });
      return;
    }

    // まだ視聴ログが無ければ、再生を始めたこのときに作る（開始時刻＝再生開始時刻）
    if (!viewLogRef.current) {
      if (!creatingLogRef.current) {
        creatingLogRef.current = startViewingSession(video).finally(() => {
          creatingLogRef.current = null;
        });
      }
      await creatingLogRef.current;
      return;
    }

    if (!viewLog) {
      console.log('[再生開始] スキップ: ログの反映待ち');
      return;
    }

    try {
      const now = getJSTTimestamp();
      console.log('[再生開始] 呼び出されました:', { viewLogId: viewLog.id, currentStartTime: viewLog.start_time });

      // 開始時刻が未設定の場合のみ記録
      if (!viewLog.start_time) {
        const { error: updateError } = await supabase
          .from('video_view_logs')
          .update({
            start_time: now,
            last_updated: now,
          })
          .eq('id', viewLog.id);

        if (updateError) {
          console.error('[再生開始] 更新エラー:', updateError);
          alert(`開始時刻の記録に失敗しました: ${updateError.message}`);
          return;
        }

        setViewLog({ ...viewLog, start_time: now, last_updated: now });
        console.log('[再生開始] 成功 - 開始時刻を記録:', now);
      } else {
        console.log('[再生開始] スキップ - 既に開始時刻が設定されています:', viewLog.start_time);
      }
    } catch (err) {
      console.error('[再生開始] 予期しないエラー:', err);
    }
  };

  // コースに戻るボタンのハンドラー
  const handleBackToCourse = async () => {
    // 進捗を保存してからナビゲート
    await saveProgressImmediately();
    router.push(`/courses/${courseId}`);
  };

  // 動画の完了がサーバーに保存されてから、学習パス（動画と小テストの並び）を読む。
  // 完了の保存は再生終了の少し後になることがあり、保存前だと直後の小テストが未解放のまま返るので、
  // この動画が完了になるまで数回だけ読み直す。
  const loadPathAfterCompletion = async () => {
    let steps = await fetchLearningPathSteps(courseId);
    for (let i = 0; i < 4 && steps; i++) {
      const me = steps.find(s => s.type === 'video' && s.id === videoId);
      if (!me || me.passed) break;
      await new Promise(resolve => setTimeout(resolve, 800));
      steps = await fetchLearningPathSteps(courseId);
    }
    return steps;
  };

  const handleVideoComplete = async () => {
    console.log('動画視聴完了');
    const run = ++completeRunRef.current;
    setNextTarget(null);
    setNextCountdown(5);
    setShowNextOverlay(true);

    const steps = await loadPathAfterCompletion();
    if (run !== completeRunRef.current) return;
    const next = steps ? findNextStep(steps, { type: 'video', id: videoId }) : undefined;

    // 直後にまだ受けていないテストがあれば、そのテストへ案内する。
    // 最後の動画でも、テストが残っている間は受講完了ページへ進めない
    // （以前は全動画の完了だけで受講完了ページへ移り、最後の小テストを受けないままになっていた）
    if (next && next.type === 'quiz' && next.unlocked) {
      setNextTarget({
        href: stepHref(courseId, next),
        title: next.title,
        label: isFinalTest(next) ? '最終テスト' : '小テスト',
      });
      return;
    }

    // コース完了確認と証明書生成
    const courseCompleted = await checkCourseCompletionAndGenerateCertificate();
    if (run !== completeRunRef.current) return;

    if (courseCompleted) {
      // コースの全動画を完了 → お疲れさまでしたページへ
      router.push(`/courses/${courseId}/complete`);
      return;
    }

    // 次の公開動画があればカウントダウン付きで自動遷移（並びは学習パス＝コース画面と同じ順を優先）
    const pathNext = next && next.type === 'video'
      ? allVideos.find(v => v.id === next.id && v.status === 'active')
      : null;
    const nextVideo = pathNext || getNextActiveVideo();
    if (nextVideo) {
      setNextTarget({
        href: `/courses/${courseId}/videos/${nextVideo.id}?autoplay=1`,
        title: nextVideo.title,
        label: '次の動画',
      });
    } else {
      setShowNextOverlay(false);
    }
  };

  // 次の「公開中」動画を取得（非公開はスキップ）
  const getNextActiveVideo = (): Video | null => {
    const currentIndex = allVideos.findIndex(v => v.id === videoId);
    if (currentIndex === -1) return null;
    return allVideos.slice(currentIndex + 1).find(v => v.status === 'active') || null;
  };

  // 「次へ」カウントダウン
  useEffect(() => {
    if (!showNextOverlay || !nextTarget) return;
    if (nextCountdown <= 0) {
      setShowNextOverlay(false);
      router.push(nextTarget.href);
      return;
    }
    const timer = setTimeout(() => setNextCountdown(c => c - 1), 1000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNextOverlay, nextCountdown, nextTarget]);

  // 動画が切り替わったらオーバーレイをリセット
  useEffect(() => {
    completeRunRef.current++;
    setShowNextOverlay(false);
    setNextTarget(null);
  }, [videoId]);

  // コース完了確認と証明書自動生成（コース全動画が完了していれば true を返す）
  const checkCourseCompletionAndGenerateCertificate = async (): Promise<boolean> => {
    if (!user || !courseId) return false;

    try {
      // コース内の公開動画のみを取得（動画ファイルが無い「枠」動画は完了判定から除外）
      const { data: courseVideos, error: videosError } = await supabase
        .from('videos')
        .select('id')
        .eq('course_id', courseId)
        .eq('status', 'active')
        .not('file_url', 'is', null);

      if (videosError) {
        console.error('動画一覧取得エラー:', videosError);
        return false;
      }

      const totalVideos = courseVideos?.length || 0;
      if (totalVideos === 0) return false;

      // ユーザーの完了した動画を取得
      const { data: completedLogs, error: logsError } = await supabase
        .from('video_view_logs')
        .select('video_id')
        .eq('user_id', user.id)
        .eq('course_id', courseId)
        .eq('status', 'completed');

      if (logsError) {
        console.error('視聴ログ取得エラー:', logsError);
        return false;
      }

      // 同一動画の複数ログを重複カウントしないよう動画ID単位で数える
      const completedVideoIds = new Set((completedLogs || []).map(l => l.video_id));
      const completedVideos = completedVideoIds.size;
      console.log(`コース進捗: ${completedVideos}/${totalVideos}`);

      // すべての動画が完了した場合、証明書を生成
      if (completedVideos >= totalVideos) {
        console.log('コース完了を検出！証明書を生成中...');

        const result = await checkAndGenerateCertificate(user.id, parseInt(courseId));
        console.log('証明書生成結果:', result);
        // 通知は受講完了ページ側で表示するため、ここでのalertは廃止
        return true;
      }

      console.log(`コース未完了: ${completedVideos}/${totalVideos} 動画完了`);
      return false;
    } catch (err) {
      console.error('コース完了確認エラー:', err);
      return false;
    }
  };


  const formatTime = (seconds: number) => {
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.floor(seconds % 60);
    if (minutes < 60) {
      return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
    }
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return `${hours}:${remainingMinutes.toString().padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
  };

  const getNextVideo = () => {
    const currentIndex = allVideos.findIndex(v => v.id === videoId);
    return currentIndex < allVideos.length - 1 ? allVideos[currentIndex + 1] : null;
  };

  const getPreviousVideo = () => {
    const currentIndex = allVideos.findIndex(v => v.id === videoId);
    return currentIndex > 0 ? allVideos[currentIndex - 1] : null;
  };

  if (loading) {
    return (
      <AuthGuard>
        <MainLayout>
          <div className="flex justify-center items-center min-h-screen">
            <LoadingSpinner size="lg" />
          </div>
        </MainLayout>
      </AuthGuard>
    );
  }

  if (error || !video || !course) {
    return (
      <AuthGuard>
        <MainLayout>
          <div className="container mx-auto px-4 py-8">
            <div className="text-center py-12">
              <p className="text-destructive mb-4">
                {error || '動画が見つかりませんでした'}
              </p>
              <Link href={`/courses/${courseId}`}>
                <Button variant="outline">
                  コースに戻る
                </Button>
              </Link>
            </div>
          </div>
        </MainLayout>
      </AuthGuard>
    );
  }

  const progressPercent = viewLog?.progress_percent || 0;
  const nextVideo = getNextVideo();
  const prevVideo = getPreviousVideo();

  return (
    <AuthGuard>
      <MainLayout>
      <div className="min-h-screen bg-black -m-4 sm:m-0">
        {/* ビデオプレイヤー */}
        <div className="relative bg-black">
          <div className="aspect-video max-h-[70vh]">
            {gateLock ? (
              <div className="w-full h-full flex items-center justify-center bg-neutral-900 text-center p-6">
                <div className="max-w-md">
                  <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-yellow-100">
                    <svg className="h-8 w-8 text-yellow-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                    </svg>
                  </div>
                  <h2 className="text-lg font-bold text-white mb-2">この動画はまだ視聴できません</h2>
                  <p className="text-sm text-gray-300 mb-4">
                    先に{gateLock.reason || '前のステップ'}を完了してください。
                  </p>
                  {gateLock.pending?.type === 'quiz' && (
                    <Button onClick={() => router.push(`/courses/${courseId}/quiz/${gateLock.pending!.id}`)}>
                      {gateLock.pending.title} を受ける
                    </Button>
                  )}
                  {gateLock.pending?.type === 'video' && gateLock.pending.id !== videoId && (
                    <Button onClick={() => router.push(`/courses/${courseId}/videos/${gateLock.pending!.id}`)}>
                      「{gateLock.pending.title}」を視聴する
                    </Button>
                  )}
                </div>
              </div>
            ) : !playbackUrl ? (
              // 再生URL（R2 等）が決まるまでは <video> を作らない。
              // 以前は待つ間 file_url（Supabase の公開URL）を渡していたが、R2 にしか無い動画では
              // 読み込みエラー（code=4）を5回繰り返して「動画を再生できません」が一瞬出ていた（2026-10-29）
              <div className="w-full h-full flex items-center justify-center bg-black">
                {video.file_url ? (
                  <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-white" aria-label="動画を準備しています" />
                ) : (
                  <p className="text-sm text-gray-300">この動画のファイルが登録されていません</p>
                )}
              </div>
            ) : (
            <EnhancedVideoPlayer
              videoUrl={playbackUrl}
              fallbackVideoUrl={sameOriginUrl || undefined}
              videoId={videoId}
              title={video.title}
              currentPosition={lastPosition}
              onProgressUpdate={updateProgress}
              onComplete={handleVideoComplete}
              onBeforeUnload={saveProgressImmediately}
              onPlayStart={handlePlayStart}
              enableSkipPrevention={!isAdmin && !hasCompletedBefore && user?.profile?.can_skip_videos !== true} // 管理者・完了済み・スキップ許可ユーザーはスキップ防止を無効化
              completionThreshold={course?.completion_threshold || 95}
              isCompleted={hasCompletedBefore}
              showViewingNotice={course?.show_viewing_notice !== false} // コース設定で注意事項ポップアップのON/OFF
              autoStart={autoStart}
              posterUrl={(course?.video_thumbnails_enabled && video.thumbnail_url) || undefined}
              completedStartAt={sceneStartAt}
            />
            )}

            {/* 視聴完了後の自動遷移オーバーレイ（小テスト／次の動画） */}
            {showNextOverlay && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
                <div className="bg-white dark:bg-neutral-900 rounded-2xl max-w-md w-full p-6 sm:p-8 text-center">
                  <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-green-100 dark:bg-green-900/30">
                    <svg className="h-8 w-8 text-green-600 dark:text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                    </svg>
                  </div>
                  <h2 className="text-lg sm:text-xl font-bold text-gray-900 dark:text-white mb-1">
                    視聴完了！
                  </h2>
                  {nextTarget ? (
                    <>
                      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                        <span className="font-bold text-blue-600 dark:text-blue-400 text-lg">{nextCountdown}</span> 秒後に{nextTarget.label}へ移動します
                      </p>
                      <p className="text-sm font-medium text-gray-900 dark:text-white bg-gray-50 dark:bg-neutral-800 rounded-lg px-4 py-3 mb-5 truncate">
                        次: {nextTarget.title}
                      </p>
                      <div className="flex flex-wrap justify-center gap-2">
                        <Button
                          onClick={() => {
                            setShowNextOverlay(false);
                            router.push(nextTarget.href);
                          }}
                        >
                          すぐに{nextTarget.label}へ
                        </Button>
                        <Button variant="outline" onClick={() => setShowNextOverlay(false)}>
                          このページに留まる
                        </Button>
                      </div>
                    </>
                  ) : (
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-2" role="status">
                      次のステップを確認しています…
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

        </div>

        {/* 動画情報とコントロール */}
        <div className="bg-background text-foreground p-4 sm:p-6">
          <div className="max-w-6xl mx-auto">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {/* 動画情報 */}
              <div className="md:col-span-2 min-w-0">
                <h1 className="text-xl sm:text-2xl font-bold mb-2 break-words">{video.title}</h1>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-4">
                  <span className="text-sm text-muted-foreground">
                    コース: {course.title}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    進捗: {progressPercent}%
                  </span>
                  <span className="text-sm text-muted-foreground">
                    時間: {formatTime(video.duration)}
                  </span>
                </div>

                {/* 進捗バー */}
                <div className="w-full bg-muted rounded-full h-2 mb-6">
                  <div
                    className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>

                {/* タブナビゲーション */}
                <div className="border-b border-gray-200 dark:border-gray-700 mb-6">
                  <nav className="-mb-px flex gap-x-5 sm:gap-x-8 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    <button
                      onClick={() => setActiveTab('description')}
                      className={`whitespace-nowrap py-2 px-1 border-b-2 font-medium text-sm transition-colors ${
                        activeTab === 'description'
                          ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                          : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300'
                      }`}
                    >
                      <DocumentTextIcon className="h-5 w-5 inline-block mr-2" />
                      説明
                    </button>
                    <button
                      onClick={() => setActiveTab('materials')}
                      className={`whitespace-nowrap py-2 px-1 border-b-2 font-medium text-sm transition-colors ${
                        activeTab === 'materials'
                          ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                          : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300'
                      }`}
                    >
                      <PaperClipIcon className="h-5 w-5 inline-block mr-2" />
                      配布資料 {resources.filter(r => r.resource_type === 'material').length > 0 &&
                        `(${resources.filter(r => r.resource_type === 'material').length})`}
                    </button>
                    <button
                      onClick={() => setActiveTab('assignments')}
                      className={`whitespace-nowrap py-2 px-1 border-b-2 font-medium text-sm transition-colors ${
                        activeTab === 'assignments'
                          ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                          : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300'
                      }`}
                    >
                      <ClipboardDocumentCheckIcon className="h-5 w-5 inline-block mr-2" />
                      課題 {resources.filter(r => r.resource_type === 'assignment').length > 0 &&
                        `(${resources.filter(r => r.resource_type === 'assignment').length})`}
                    </button>
                    <button
                      onClick={() => setActiveTab('references')}
                      className={`whitespace-nowrap py-2 px-1 border-b-2 font-medium text-sm transition-colors ${
                        activeTab === 'references'
                          ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                          : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300'
                      }`}
                    >
                      <BookOpenIcon className="h-5 w-5 inline-block mr-2" />
                      参考資料 {resources.filter(r => r.resource_type === 'reference').length > 0 &&
                        `(${resources.filter(r => r.resource_type === 'reference').length})`}
                    </button>
                  </nav>
                </div>

                {/* タブコンテンツ */}
                <div className="mb-6">
                  {activeTab === 'description' && (
                    <div>
                      {video.description ? (
                        <p className="text-gray-700 dark:text-gray-300 whitespace-pre-wrap">
                          {video.description}
                        </p>
                      ) : (
                        <p className="text-gray-500 dark:text-gray-400 italic">
                          説明はありません
                        </p>
                      )}

                      {/* 解説セクション */}
                      {resources.filter(r => r.resource_type === 'explanation').map(resource => (
                        <div key={resource.id} className="mt-6 p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
                          <h4 className="font-semibold text-blue-900 dark:text-blue-400 mb-2">
                            <ChatBubbleLeftRightIcon className="h-5 w-5 inline-block mr-2" />
                            {resource.title}
                          </h4>
                          {resource.content && (
                            <div className="text-gray-700 dark:text-gray-300 whitespace-pre-wrap">
                              {resource.content}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {activeTab === 'materials' && (
                    <div className="space-y-3">
                      {resources.filter(r => r.resource_type === 'material').length > 0 ? (
                        resources.filter(r => r.resource_type === 'material').map(resource => (
                          <div key={resource.id} className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors">
                            <div className="flex items-center space-x-3">
                              <DocumentIcon className="h-6 w-6 text-gray-500" />
                              <div>
                                <h4 className="font-medium text-gray-900 dark:text-gray-100">{resource.title}</h4>
                                {resource.description && (
                                  <p className="text-sm text-gray-500 dark:text-gray-400 whitespace-pre-wrap">{resource.description}</p>
                                )}
                              </div>
                            </div>
                            {resource.file_url && (
                              <button
                                onClick={() => handleDownload(resource.file_url, resource.file_name || resource.title)}
                                className="flex items-center px-3 py-1 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors"
                              >
                                <ArrowDownTrayIcon className="h-4 w-4 mr-1" />
                                ダウンロード
                              </button>
                            )}
                          </div>
                        ))
                      ) : (
                        <p className="text-gray-500 dark:text-gray-400 italic">配布資料はありません</p>
                      )}
                    </div>
                  )}

                  {activeTab === 'assignments' && (
                    <div className="space-y-3">
                      {resources.filter(r => r.resource_type === 'assignment').length > 0 ? (
                        resources.filter(r => r.resource_type === 'assignment').map(resource => (
                          <div key={resource.id} className="p-4 bg-yellow-50 dark:bg-yellow-900/20 rounded-lg border border-yellow-200 dark:border-yellow-800">
                            <div className="flex items-start space-x-3">
                              <ClipboardDocumentCheckIcon className="h-6 w-6 text-yellow-600 dark:text-yellow-400 flex-shrink-0 mt-1" />
                              <div className="flex-1">
                                <h4 className="font-medium text-gray-900 dark:text-gray-100 mb-1">
                                  {resource.title}
                                  {resource.is_required && (
                                    <span className="ml-2 text-xs bg-red-100 dark:bg-red-900/50 text-red-600 dark:text-red-400 px-2 py-0.5 rounded">必須</span>
                                  )}
                                </h4>
                                {resource.description && (
                                  <p className="text-sm text-gray-600 dark:text-gray-400 mb-3 whitespace-pre-wrap">{resource.description}</p>
                                )}
                                {resource.content && (
                                  <div className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap mb-3">
                                    {resource.content}
                                  </div>
                                )}
                                <Button
                                  size="sm"
                                  variant="primary"
                                  onClick={() => router.push('/homework')}
                                >
                                  課題を提出
                                </Button>
                              </div>
                            </div>
                          </div>
                        ))
                      ) : (
                        <p className="text-gray-500 dark:text-gray-400 italic">課題はありません</p>
                      )}
                    </div>
                  )}

                  {activeTab === 'references' && (
                    <div className="space-y-3">
                      {resources.filter(r => r.resource_type === 'reference').length > 0 ? (
                        resources.filter(r => r.resource_type === 'reference').map(resource => (
                          <div key={resource.id} className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors">
                            <div className="flex items-center space-x-3">
                              <BookOpenIcon className="h-6 w-6 text-gray-500" />
                              <div>
                                <h4 className="font-medium text-gray-900 dark:text-gray-100">{resource.title}</h4>
                                {resource.description && (
                                  <p className="text-sm text-gray-500 dark:text-gray-400 whitespace-pre-wrap">{resource.description}</p>
                                )}
                              </div>
                            </div>
                            {resource.file_url && (
                              <div className="flex gap-2">
                                <button
                                  onClick={() => handleDownload(resource.file_url, resource.file_name || resource.title)}
                                  className="flex items-center px-3 py-1 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors"
                                >
                                  <ArrowDownTrayIcon className="h-4 w-4 mr-1" />
                                  ダウンロード
                                </button>
                                <a
                                  href={resource.file_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="flex items-center px-3 py-1 bg-gray-600 text-white rounded-md hover:bg-gray-700 transition-colors"
                                >
                                  開く
                                </a>
                              </div>
                            )}
                          </div>
                        ))
                      ) : (
                        <p className="text-gray-500 dark:text-gray-400 italic">参考資料はありません</p>
                      )}
                    </div>
                  )}
                </div>

                {/* ナビゲーションボタン */}
                <div className="flex flex-wrap gap-2 sm:gap-4">
                  {prevVideo && (
                    <Link href={`/courses/${courseId}/videos/${prevVideo.id}`}>
                      <Button variant="outline">
                        ← 前の動画
                      </Button>
                    </Link>
                  )}

                  <Button variant="outline" onClick={handleBackToCourse}>
                    コースに戻る
                  </Button>

                  {nextVideo && (
                    <Link href={`/courses/${courseId}/videos/${nextVideo.id}`}>
                      <Button>
                        次の動画 →
                      </Button>
                    </Link>
                  )}
                </div>
              </div>

              {/* コース内の他の動画 */}
              <div>
                <h3 className="text-lg font-semibold mb-4">このコースの動画</h3>
                <div className="space-y-2">
                  {allVideos.map((v, index) => {
                    const isInactive = v.status !== 'active';
                    const isClickable = !isInactive || isAdmin;

                    return (
                      <Link
                        key={v.id}
                        href={isClickable ? `/courses/${courseId}/videos/${v.id}` : '#'}
                        onClick={(e) => {
                          if (!isClickable) {
                            e.preventDefault();
                            alert('この動画は現在公開されていません');
                          }
                        }}
                        className={`block p-3 rounded-lg border transition-colors ${
                          v.id === videoId
                            ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-200'
                            : isInactive && !isAdmin
                            ? 'bg-gray-100 dark:bg-gray-800 border-gray-300 dark:border-gray-700 opacity-60 cursor-not-allowed'
                            : 'bg-card border-border hover:bg-muted'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <span className="text-sm text-muted-foreground">
                            {index + 1}.
                          </span>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="text-sm font-medium truncate">
                                {v.title}
                              </p>
                              {isInactive && (
                                <span className="px-2 py-0.5 text-xs bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-400 rounded">
                                  非公開
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {formatTime(v.duration)}
                            </p>
                          </div>
                          {v.id === videoId && (
                            <div className="w-2 h-2 bg-blue-600 rounded-full" />
                          )}
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      </MainLayout>
    </AuthGuard>
  );
}