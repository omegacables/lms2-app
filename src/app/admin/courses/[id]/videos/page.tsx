'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter, useParams } from 'next/navigation';
import Link from 'next/link';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { MainLayout } from '@/components/layout/MainLayout';
import { useAuth } from '@/stores/auth';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { supabase } from '@/lib/database/supabase';
import {
  validateVideoFile,
  detectUnsupportedVideoCodec,
  formatFileSize
} from '@/utils/supabase-storage';
import { BulkVideoUploader } from '@/components/admin/BulkVideoUploader';
import { VideoThumbnailEditor } from '@/components/admin/VideoThumbnailEditor';
import { uploadVideoFile, removeUploadedVideo } from '@/lib/utils/videoUpload';
import { getVideoFileDuration } from '@/lib/utils/videoDuration';
import {
  ArrowLeftIcon,
  PlusIcon,
  PencilIcon,
  TrashIcon,
  EyeIcon,
  ClockIcon,
  VideoCameraIcon,
  ArrowsUpDownIcon,
  ArrowUpTrayIcon,
  DocumentDuplicateIcon,
  DocumentTextIcon,
  DocumentIcon,
  AcademicCapIcon,
  BookOpenIcon
} from '@heroicons/react/24/outline';

interface Course {
  id: string;
  title: string;
  description: string;
  thumbnail_url?: string;
  /** 動画ごとのサムネイルを受講者に表示する */
  video_thumbnails_enabled?: boolean;
  sequential_viewing?: boolean;
}

interface Video {
  id: string;
  title: string;
  description: string;
  duration: number;
  order_index: number;
  file_url: string;
  file_size: number;
  mime_type: string;
  status: 'active' | 'inactive';
  created_at: string;
  file_path?: string;
  thumbnail_url?: string | null;
}

export default function CourseVideosPage() {
  const { user } = useAuth();
  const router = useRouter();
  const params = useParams();
  const courseId = params.id as string;

  const [course, setCourse] = useState<Course | null>(null);
  const [videos, setVideos] = useState<Video[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [editingVideo, setEditingVideo] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({
    title: '',
    description: '',
    order_index: 1,
    status: 'active' as 'active' | 'inactive'
  });

  // 動画追加用の状態
  const [showAddModal, setShowAddModal] = useState(false);
  // 動画ファイル無しの「枠」動画を追加するモーダル
  const [showPlaceholderModal, setShowPlaceholderModal] = useState(false);
  const [placeholderForm, setPlaceholderForm] = useState({ title: '', description: '' });
  const [creatingPlaceholder, setCreatingPlaceholder] = useState(false);

  // アップロード済み動画から選択する用の状態
  const [showLibraryModal, setShowLibraryModal] = useState(false);
  const [libraryVideos, setLibraryVideos] = useState<any[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [librarySearch, setLibrarySearch] = useState('');
  const [addingFromLibrary, setAddingFromLibrary] = useState<string | null>(null);

  // 動画置き換え用の状態
  const [replacingVideo, setReplacingVideo] = useState<string | null>(null);
  const [savingThumbnailSetting, setSavingThumbnailSetting] = useState(false);
  const [savingSequentialSetting, setSavingSequentialSetting] = useState(false);
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  // ドラッグ&ドロップ用の状態
  const [draggedVideo, setDraggedVideo] = useState<Video | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  // 権限チェックは削除（AuthGuardで処理されるため）

  useEffect(() => {
    if (courseId) {
      fetchCourse();
      fetchVideos();
    }
  }, [courseId]);

  const fetchCourse = async () => {
    try {
      const { data: courseData, error: courseError } = await supabase
        .from('courses')
        .select('*')
        .eq('id', courseId)
        .single();

      if (!courseError && courseData) {
        setCourse(courseData);
      }
    } catch (error) {
      console.error('Videos Page: Error fetching course:', error);
    }
  };

  const fetchVideos = async () => {
    try {
      setLoading(true);
      const { data: videosData, error: videosError } = await supabase
        .from('videos')
        .select('*')
        .eq('course_id', courseId)
        .order('order_index');

      if (!videosError && videosData) {
        setVideos(videosData);
      }
    } catch (error) {
      console.error('Videos Page: Error fetching videos:', error);
    } finally {
      setLoading(false);
    }
  };

  // 動画ごとのサムネイル（コース設定）。ON のときだけ受講者の一覧・プレイヤーに表示する
  const handleToggleVideoThumbnails = async (enabled: boolean) => {
    if (!course) return;
    setSavingThumbnailSetting(true);
    const { error } = await supabase
      .from('courses')
      .update({ video_thumbnails_enabled: enabled, updated_at: new Date().toISOString() })
      .eq('id', courseId);
    setSavingThumbnailSetting(false);
    if (error) {
      alert(`設定を保存できませんでした: ${error.message}`);
      return;
    }
    setCourse({ ...course, video_thumbnails_enabled: enabled });
  };

  // 動画を順番に視聴させる（コース設定）。ON のとき受講者は前の動画を完了するまで次の動画を再生できない
  const handleToggleSequentialViewing = async (enabled: boolean) => {
    if (!course) return;
    setSavingSequentialSetting(true);
    const { error } = await supabase
      .from('courses')
      .update({ sequential_viewing: enabled, updated_at: new Date().toISOString() })
      .eq('id', courseId);
    setSavingSequentialSetting(false);
    if (error) {
      alert(`設定を保存できませんでした: ${error.message}`);
      return;
    }
    setCourse({ ...course, sequential_viewing: enabled });
  };

  const handleDeleteVideo = async (videoId: string) => {
    if (!confirm('この動画を削除してもよろしいですか？')) {
      return;
    }

    try {
      const { data: { session } } = await supabase.auth.getSession();

      const response = await fetch(`/api/courses/${courseId}/videos/${videoId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': session?.access_token ? `Bearer ${session.access_token}` : '',
        }
      });

      if (response.ok) {
        alert('動画を削除しました');
        await fetchVideos();
      } else {
        const error = await response.json();
        alert(`削除に失敗しました: ${error.error}`);
      }
    } catch (error) {
      console.error('Error deleting video:', error);
      alert('削除中にエラーが発生しました');
    }
  };

  const handleDuplicateVideo = async (videoId: string) => {
    if (!confirm('この動画を複製しますか？')) {
      return;
    }

    try {
      // 複製元の動画データを取得
      const videoToDuplicate = videos.find(v => v.id === videoId);
      if (!videoToDuplicate) {
        alert('動画が見つかりません');
        return;
      }

      // 最大のorder_indexを取得
      const maxOrderIndex = Math.max(...videos.map(v => v.order_index), 0);

      // 新しい動画レコードを作成
      const { data, error } = await supabase
        .from('videos')
        .insert({
          course_id: courseId,
          title: `${videoToDuplicate.title}（コピー）`,
          description: videoToDuplicate.description,
          file_url: videoToDuplicate.file_url,
          file_size: videoToDuplicate.file_size,
          mime_type: videoToDuplicate.mime_type,
          duration: videoToDuplicate.duration,
          order_index: maxOrderIndex + 1,
          status: 'inactive', // 複製は非公開で作成
        })
        .select()
        .single();

      if (error) {
        console.error('Error duplicating video:', error);
        alert(`複製に失敗しました: ${error.message}`);
        return;
      }

      alert('動画を複製しました');
      await fetchVideos();
    } catch (error) {
      console.error('Error duplicating video:', error);
      alert('複製中にエラーが発生しました');
    }
  };

  // アップロード済み動画の一覧を取得
  const openLibrary = async () => {
    setShowLibraryModal(true);
    setLibraryLoading(true);
    setLibraryError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const response = await fetch('/api/admin/videos/library', {
        headers: {
          'Authorization': session?.access_token ? `Bearer ${session.access_token}` : '',
        },
      });
      if (response.ok) {
        const data = await response.json();
        setLibraryVideos(data.videos || []);
      } else {
        const error = await response.json().catch(() => ({}));
        setLibraryError(`一覧の取得に失敗しました: ${error.error || response.status}`);
      }
    } catch (error) {
      console.error('Error fetching video library:', error);
      setLibraryError('一覧の取得中にエラーが発生しました');
    } finally {
      setLibraryLoading(false);
    }
  };

  // 動画ファイル無しの「枠」動画を作成する
  // （受講者には表示されない。ログ・管理用に枠だけ登録し、後から動画を差し替え可能）
  const handleCreatePlaceholder = async () => {
    if (!placeholderForm.title.trim()) {
      alert('タイトルを入力してください');
      return;
    }
    setCreatingPlaceholder(true);
    try {
      const maxOrderIndex = Math.max(...videos.map(v => v.order_index), 0);
      const { error } = await supabase
        .from('videos')
        .insert({
          course_id: courseId,
          title: placeholderForm.title.trim(),
          description: placeholderForm.description.trim() || null,
          file_url: null,      // 動画ファイル無し（受講者に非表示の目印）
          file_path: null,
          duration: 0,
          order_index: maxOrderIndex + 1,
          status: 'inactive',  // 受講者に表示しない
        });

      if (error) {
        console.error('枠動画の作成エラー:', error);
        alert(`追加に失敗しました: ${error.message}`);
        return;
      }

      setShowPlaceholderModal(false);
      setPlaceholderForm({ title: '', description: '' });
      alert('動画枠を追加しました（受講者には表示されません。動画は後から「置き換え」で登録できます）');
      await fetchVideos();
    } catch (error) {
      console.error('枠動画の作成エラー:', error);
      alert('追加中にエラーが発生しました');
    } finally {
      setCreatingPlaceholder(false);
    }
  };

  // 既存ファイルを再利用してこのコースに動画を追加（再アップロードなし＝容量を圧迫しない）
  const handleAddFromLibrary = async (libVideo: any) => {
    setAddingFromLibrary(libVideo.id);
    try {
      const maxOrderIndex = Math.max(...videos.map(v => v.order_index), 0);

      const { error } = await supabase
        .from('videos')
        .insert({
          course_id: courseId,
          title: libVideo.title,
          description: libVideo.description ?? null,
          file_url: libVideo.file_url,
          file_path: libVideo.file_path ?? null,
          file_size: libVideo.file_size ?? null,
          mime_type: libVideo.mime_type ?? null,
          duration: libVideo.duration ?? 0,
          thumbnail_url: libVideo.thumbnail_url ?? null,
          order_index: maxOrderIndex + 1,
          status: 'inactive', // 追加直後は非公開
        });

      if (error) {
        console.error('Error adding from library:', error);
        alert(`追加に失敗しました: ${error.message}`);
        return;
      }

      await fetchVideos();
      alert('動画を追加しました（同じファイルを再利用したため容量は増えません）');
    } catch (error) {
      console.error('Error adding from library:', error);
      alert('追加中にエラーが発生しました');
    } finally {
      setAddingFromLibrary(null);
    }
  };

  // プレビュー: 保存済み URL から path を抽出し、24時間有効な署名付きURLで開く
  const handlePreviewVideo = async (video: Video) => {
    if (!video.file_url) {
      alert('動画URLが設定されていません');
      return;
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
    const publicPrefix = `${supabaseUrl}/storage/v1/object/public/videos/`;
    const signedPrefix = `${supabaseUrl}/storage/v1/object/sign/videos/`;

    let path: string | null = null;
    if (video.file_url.startsWith(publicPrefix)) {
      path = video.file_url.slice(publicPrefix.length);
    } else if (video.file_url.startsWith(signedPrefix)) {
      path = video.file_url.slice(signedPrefix.length).split('?')[0];
    } else if (!video.file_url.startsWith('http')) {
      path = video.file_url; // 既にパスのみ
    }

    if (!path) {
      // 外部URLや形式不明 → そのまま開く
      window.open(video.file_url, '_blank');
      return;
    }

    // R2配信が設定されていれば R2 から直接プレビュー（Supabaseに実体が無くても再生可能）
    const mediaBase = (process.env.NEXT_PUBLIC_MEDIA_BASE_URL || '').replace(/\/+$/, '');
    if (mediaBase) {
      const encoded = path.split('/').map(encodeURIComponent).join('/');
      window.open(`${mediaBase}/${encoded}`, '_blank');
      return;
    }

    try {
      const { data, error } = await supabase.storage
        .from('videos')
        .createSignedUrl(path, 60 * 60 * 24);

      if (error || !data?.signedUrl) {
        // bucket not found / object not found などのケース
        const msg = error?.message ?? 'プレビューURLの生成に失敗しました';
        if (msg.toLowerCase().includes('bucket')) {
          alert(
            'プレビューに失敗しました: videos バケットが見つかりません。\n' +
            '管理画面の「ストレージ設定」から初期化するか、Supabase ダッシュボードを確認してください。'
          );
        } else if (msg.toLowerCase().includes('not found') || msg.toLowerCase().includes('object')) {
          alert(
            'プレビューに失敗しました: 動画ファイルが見つかりません。\n' +
            'パス: ' + path + '\n' +
            'Supabase Storage から削除されている可能性があります。'
          );
        } else {
          alert(`プレビューに失敗しました: ${msg}`);
        }
        return;
      }

      window.open(data.signedUrl, '_blank');
    } catch (err) {
      console.error('[Preview] Error:', err);
      alert(`プレビューに失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleEditVideo = (video: Video) => {
    setEditingVideo(video.id);
    setEditForm({
      title: video.title,
      description: video.description || '',
      order_index: video.order_index,
      status: video.status
    });
  };

  const handleSaveEdit = async () => {
    if (!editingVideo) return;

    try {
      const { data: { session } } = await supabase.auth.getSession();

      // デバッグ: ユーザーIDを表示
      console.log('Current user ID:', session?.user?.id);
      console.log('Current user email:', session?.user?.email);

      const response = await fetch(`/api/videos/${editingVideo}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': session?.access_token ? `Bearer ${session.access_token}` : '',
        },
        body: JSON.stringify({
          title: editForm.title,
          description: editForm.description,
          order_index: editForm.order_index,
          status: editForm.status
        })
      });

      if (response.ok) {
        await fetchVideos();
        setEditingVideo(null);
        alert('動画情報を更新しました');
      } else {
        const error = await response.json();
        console.error('API Error:', error);
        alert(`更新に失敗しました: ${error.error}\n\nユーザーID: ${session?.user?.id}\nメール: ${session?.user?.email}\n\n詳細: ${JSON.stringify(error.debug || {})}`);
      }
    } catch (error) {
      console.error('Error updating video:', error);
      alert('更新中にエラーが発生しました');
    }
  };

  const handleCancelEdit = () => {
    setEditingVideo(null);
    setEditForm({
      title: '',
      description: '',
      order_index: 1,
      status: 'active'
    });
  };

  const handleReplaceVideo = async (videoId: string) => {
    if (!replaceFile) {
      alert('ファイルを選択してください');
      return;
    }

    const validation = validateVideoFile(replaceFile);
    if (!validation.valid) {
      alert(validation.error);
      return;
    }

    // ブラウザで再生できないコーデック（HEVC/Dolby Vision）を事前検出
    const unsupportedCodec = await detectUnsupportedVideoCodec(replaceFile);
    if (unsupportedCodec) {
      alert(
        `この動画は ${unsupportedCodec.toUpperCase()}（HEVC/H.265 系）でエンコードされており、` +
        `Chrome や Firefox などのブラウザで再生できません。\n\n` +
        `H.264 (AVC) に再エンコードしてからアップロードしてください。\n` +
        `例: ffmpeg -i input.mp4 -c:v libx264 -c:a aac output.mp4`
      );
      return;
    }

    setUploading(true);
    setUploadProgress(0);

    try {
      // 既存の動画情報を取得
      const video = videos.find(v => v.id === videoId);
      if (!video) {
        alert('動画が見つかりません');
        return;
      }

      setUploadProgress(5);

      // 新しいファイルの長さを先に読む（差し替え後の duration が古いままにならないように）
      const newDuration = await getVideoFileDuration(replaceFile);

      // 認証トークンを取得
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        throw new Error('ログインが必要です');
      }

      setUploadProgress(10);

      // 配信先（R2 または Supabase Storage）へアップロード
      const uploaded = await uploadVideoFile({
        file: replaceFile,
        courseId,
        accessToken: session.access_token,
        onProgress: (fraction) => setUploadProgress(Math.floor(fraction * 75) + 10), // 10-85%
      });

      setUploadProgress(90);

      // データベースを更新（file_path も同期して古いパスが残らないようにする）
      const { error: updateError } = await supabase
        .from('videos')
        .update({
          file_url: uploaded.fileUrl,
          file_path: uploaded.filePath,
          file_size: replaceFile.size,
          mime_type: replaceFile.type,
          ...(newDuration > 0 ? { duration: newDuration } : {}),
          updated_at: new Date().toISOString()
        })
        .eq('id', videoId);

      if (updateError) {
        console.error('データベース更新エラー:', updateError);
        // アップロードしたファイルを削除
        await removeUploadedVideo(uploaded);
        throw new Error('動画情報の更新に失敗しました');
      }

      // 古いファイルを削除（Supabase Storage と R2 の両方。他コース/他レコードと共有している場合は残す＝参照カウント）
      // コース複製で共有されたファイルを消して元コースを壊さないよう、サーバー側で安全に処理する
      let cleanupNote = '';
      if (video.file_url && video.file_url !== uploaded.fileUrl) {
        try {
          const cleanupRes = await fetch('/api/videos/cleanup-file', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': session.access_token ? `Bearer ${session.access_token}` : '',
            },
            body: JSON.stringify({ file_url: video.file_url, video_id: videoId }),
          });
          const result = await cleanupRes.json().catch(() => ({}));
          if (!cleanupRes.ok || result.error) {
            console.warn('古いファイルの削除に失敗:', cleanupRes.status, result.error || '');
            cleanupNote = '\n※ 古い動画ファイルの削除に失敗しました。管理者にお知らせください。';
          } else if (result.sharedWith > 0) {
            cleanupNote = `\n※ 古い動画ファイルは他のコースでも使われているため残しました（${result.sharedWith}件）。`;
          } else if (result.deleted) {
            cleanupNote = '\n古い動画ファイルは削除しました。';
          }
        } catch (deleteError) {
          console.warn('古いファイルの削除の呼び出しに失敗:', deleteError);
          cleanupNote = '\n※ 古い動画ファイルの削除に失敗しました。管理者にお知らせください。';
        }
      }

      setUploadProgress(100);
      const durationNote = newDuration > 0 ? '' : '\n※ 新しい動画の長さを読み取れなかったので、動画時間を手動で確認してください。';
      alert(`動画を置き換えました${durationNote}${cleanupNote}`);
      await fetchVideos();
      setReplacingVideo(null);
      setReplaceFile(null);
    } catch (error) {
      console.error('Error replacing video:', error);
      alert(`置き換え中にエラーが発生しました: ${error instanceof Error ? error.message : '不明なエラー'}`);
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  // ドラッグ&ドロップのハンドラー
  const handleDragStart = (e: React.DragEvent<HTMLTableRowElement>, video: Video) => {
    setDraggedVideo(video);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: React.DragEvent<HTMLTableRowElement>, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverIndex(index);
  };

  const handleDragLeave = () => {
    setDragOverIndex(null);
  };

  const handleDrop = async (e: React.DragEvent<HTMLTableRowElement>, dropIndex: number) => {
    e.preventDefault();
    setDragOverIndex(null);

    if (!draggedVideo) return;

    const draggedIndex = videos.findIndex(v => v.id === draggedVideo.id);
    if (draggedIndex === dropIndex) return;

    const newVideos = [...videos];
    newVideos.splice(draggedIndex, 1);
    newVideos.splice(dropIndex, 0, draggedVideo);

    // 新しい順序を計算
    const updatedVideos = newVideos.map((video, index) => ({
      ...video,
      order_index: index + 1
    }));

    setVideos(updatedVideos);

    // APIで順序を更新
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const videoUpdates = updatedVideos.map(video => ({
        id: video.id,
        order_index: video.order_index
      }));

      const response = await fetch(`/api/courses/${courseId}/videos`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': session?.access_token ? `Bearer ${session.access_token}` : '',
        },
        body: JSON.stringify({ videoUpdates })
      });

      if (!response.ok) {
        console.error('Failed to update video order');
        // 失敗したら元に戻す
        await fetchVideos();
      }
    } catch (error) {
      console.error('Error updating video order:', error);
      await fetchVideos();
    }

    setDraggedVideo(null);
  };

  const formatDuration = (seconds: number) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    const parts = [];
    if (hours > 0) parts.push(`${hours}時間`);
    if (minutes > 0) parts.push(`${minutes}分`);
    if (secs > 0 || parts.length === 0) parts.push(`${secs}秒`);

    return parts.join('');
  };

  const filteredVideos = videos.filter(video =>
    video.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
    video.description?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <AuthGuard requiredRoles={['admin', 'instructor']}>
      <MainLayout>
        <div className="min-h-screen bg-gray-50 dark:bg-neutral-950">
          {/* Navigation */}
          <div className="mb-8 pt-6 px-4 sm:px-6 lg:px-8">
            <Link
              href="/admin/courses"
              className="inline-flex items-center text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200"
            >
              <ArrowLeftIcon className="h-4 w-4 mr-2" />
              コース管理に戻る
            </Link>
          </div>

          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            {/* Header */}
            <div className="bg-white dark:bg-neutral-900 rounded-xl border border-gray-200 dark:border-neutral-800 p-6 mb-6">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center space-x-4">
                  <VideoCameraIcon className="h-8 w-8 shrink-0 text-blue-600 dark:text-blue-500" />
                  <div>
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
                      動画管理
                    </h1>
                    <p className="text-gray-600 dark:text-gray-400 mt-1">
                      {course ? `${course.title} の動画一覧` : 'コースの動画を管理します'}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 sm:justify-end">
                  <Link href={`/admin/courses/${courseId}/chapters`}>
                    <Button variant="outline">
                      <BookOpenIcon className="h-4 w-4 mr-2" />
                      章を管理
                    </Button>
                  </Link>
                  <Button variant="outline" onClick={openLibrary}>
                    <VideoCameraIcon className="h-4 w-4 mr-2" />
                    アップロード済みから選択
                  </Button>
                  <Button variant="outline" onClick={() => setShowPlaceholderModal(true)}>
                    <PlusIcon className="h-4 w-4 mr-2" />
                    動画なしで追加
                  </Button>
                  <Button onClick={() => setShowAddModal(true)}>
                    <PlusIcon className="h-4 w-4 mr-2" />
                    動画を追加
                  </Button>
                </div>
              </div>
            </div>

            {/* Search and Stats */}
            <div className="bg-white dark:bg-neutral-900 rounded-xl border border-gray-200 dark:border-neutral-800 p-6 mb-6">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between space-y-4 md:space-y-0">
                <div className="flex-1 max-w-md">
                  <div className="relative">
                    <input
                      type="text"
                      placeholder="動画を検索..."
                      className="w-full pl-4 pr-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-neutral-900 text-gray-900 dark:text-gray-100"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex items-center space-x-6 text-sm text-gray-600 dark:text-gray-400">
                  <div className="flex items-center">
                    <VideoCameraIcon className="h-4 w-4 mr-1" />
                    <span>動画数: {videos.length}</span>
                  </div>
                  <div className="flex items-center">
                    <ClockIcon className="h-4 w-4 mr-1" />
                    <span>
                      総時間: {formatDuration(videos.reduce((sum, v) => sum + (v.duration || 0), 0))}
                    </span>
                  </div>
                  <div className="flex items-center">
                    <ArrowsUpDownIcon className="h-4 w-4 mr-1" />
                    <span className="text-xs">ドラッグで順序変更</span>
                  </div>
                  {course && (
                    <label
                      className="flex items-center gap-2 cursor-pointer"
                      title="ON にすると動画ごとにサムネイルを設定でき、受講者のコース画面の動画一覧と再生前の画面に表示されます"
                    >
                      <input
                        type="checkbox"
                        checked={!!course.video_thumbnails_enabled}
                        disabled={savingThumbnailSetting}
                        onChange={(e) => handleToggleVideoThumbnails(e.target.checked)}
                      />
                      <span>動画ごとのサムネイル</span>
                    </label>
                  )}
                  {course && (
                    <label
                      className="flex items-center gap-2 cursor-pointer"
                      title="ON にすると、受講者は前の動画を最後まで見終える（完了になる）まで次の動画を再生できません。管理者・講師・社労士は対象外です"
                    >
                      <input
                        type="checkbox"
                        checked={!!course.sequential_viewing}
                        disabled={savingSequentialSetting}
                        onChange={(e) => handleToggleSequentialViewing(e.target.checked)}
                      />
                      <span>動画を順番に視聴させる</span>
                    </label>
                  )}
                </div>
              </div>
            </div>

            {/* Videos List */}
            <div className="bg-white dark:bg-neutral-900 rounded-xl border border-gray-200 dark:border-neutral-800">
              {filteredVideos.length === 0 ? (
                <div className="text-center py-12">
                  <VideoCameraIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
                  <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">
                    {searchTerm ? '検索結果がありません' : '動画がまだありません'}
                  </h3>
                  <p className="text-gray-600 dark:text-gray-400 mb-6">
                    {searchTerm
                      ? '別のキーワードで検索してみてください'
                      : 'このコースに最初の動画を追加しましょう'
                    }
                  </p>
                  {!searchTerm && (
                    <Button onClick={() => setShowAddModal(true)}>
                      <PlusIcon className="h-4 w-4 mr-2" />
                      動画を追加
                    </Button>
                  )}
                </div>
              ) : (
                <div className="overflow-hidden">
                  <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gray-50 dark:bg-black">
                      <tr>
                        <th className="w-12 px-6 py-3"></th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                          順番
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                          動画情報
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                          時間
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                          ステータス
                        </th>
                        <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                          操作
                        </th>
                      </tr>
                    </thead>
                    <tbody className="bg-white dark:bg-neutral-900 divide-y divide-gray-200 dark:divide-neutral-800">
                      {filteredVideos.map((video, index) => (
                        <tr
                          key={video.id}
                          draggable
                          onDragStart={(e) => handleDragStart(e, video)}
                          onDragOver={(e) => handleDragOver(e, index)}
                          onDragLeave={handleDragLeave}
                          onDrop={(e) => handleDrop(e, index)}
                          className={`
                            ${dragOverIndex === index ? 'bg-blue-50 dark:bg-blue-900/20' : ''}
                            ${draggedVideo?.id === video.id ? 'opacity-50' : ''}
                            hover:bg-gray-50 dark:hover:bg-neutral-800 cursor-move
                          `}
                        >
                          <td className="px-6 py-4">
                            <ArrowsUpDownIcon className="h-5 w-5 text-gray-400" />
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-900 dark:text-white">
                            {video.order_index}
                          </td>
                          <td className="px-6 py-4">
                            {editingVideo === video.id ? (
                              <div className="space-y-2">
                                <Input
                                  value={editForm.title}
                                  onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                                  placeholder="タイトル"
                                />
                                <textarea
                                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-neutral-800 text-gray-900 dark:text-white"
                                  value={editForm.description}
                                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                                  placeholder="説明"
                                  rows={2}
                                />
                                <select
                                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-neutral-800 text-gray-900 dark:text-white"
                                  value={editForm.status}
                                  onChange={(e) => setEditForm({ ...editForm, status: e.target.value as 'active' | 'inactive' })}
                                >
                                  <option value="active">公開</option>
                                  <option value="inactive">非公開</option>
                                </select>
                                <div className="flex space-x-2">
                                  <Button size="sm" onClick={handleSaveEdit}>保存</Button>
                                  <Button size="sm" variant="outline" onClick={handleCancelEdit}>キャンセル</Button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-start gap-3">
                                {course?.video_thumbnails_enabled && (
                                  <VideoThumbnailEditor
                                    videoId={video.id}
                                    thumbnailUrl={video.thumbnail_url}
                                    onChange={(url) =>
                                      setVideos((prev) => prev.map((v) => (v.id === video.id ? { ...v, thumbnail_url: url } : v)))
                                    }
                                  />
                                )}
                              <div className="min-w-0">
                                <p className="text-sm font-medium text-gray-900 dark:text-white flex items-center gap-2 flex-wrap">
                                  {video.title}
                                  {!video.file_url && (
                                    <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-300">
                                      動画なし（受講者非表示）
                                    </span>
                                  )}
                                </p>
                                {video.description && (
                                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                                    {video.description}
                                  </p>
                                )}
                                <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">
                                  {video.file_url
                                    ? `サイズ: ${formatFileSize(video.file_size)}`
                                    : '「置き換え」から動画を登録できます'}
                                </p>
                              </div>
                              </div>
                            )}
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-900 dark:text-white whitespace-nowrap">
                            {formatDuration(video.duration || 0)}
                          </td>
                          <td className="px-6 py-4">
                            <span
                              className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${
                                video.status === 'active'
                                  ? 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200'
                                  : 'bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-300'
                              }`}
                            >
                              {video.status === 'active' ? '公開' : '非公開'}
                            </span>
                          </td>
                          <td className="px-6 py-4 text-right text-sm font-medium">
                            <div className="flex justify-end space-x-2">
                              <button
                                onClick={() => handlePreviewVideo(video)}
                                className="text-blue-600 hover:text-blue-900 dark:text-blue-400 dark:hover:text-blue-300"
                                title="プレビュー"
                              >
                                <EyeIcon className="h-5 w-5" />
                              </button>
                              <button
                                onClick={() => handleEditVideo(video)}
                                className="text-indigo-600 hover:text-indigo-900 dark:text-indigo-400 dark:hover:text-indigo-300"
                                title="編集"
                              >
                                <PencilIcon className="h-5 w-5" />
                              </button>
                              <button
                                onClick={() => setReplacingVideo(video.id)}
                                className="text-yellow-600 hover:text-yellow-900 dark:text-yellow-400 dark:hover:text-yellow-300"
                                title="置き換え"
                              >
                                <ArrowUpTrayIcon className="h-5 w-5" />
                              </button>
                              <button
                                onClick={() => handleDuplicateVideo(video.id)}
                                className="text-green-600 hover:text-green-900 dark:text-green-400 dark:hover:text-green-300"
                                title="複製"
                              >
                                <DocumentDuplicateIcon className="h-5 w-5" />
                              </button>
                              <button
                                onClick={() => handleDeleteVideo(video.id)}
                                className="text-red-600 hover:text-red-900 dark:text-red-400 dark:hover:text-red-300"
                                title="削除"
                              >
                                <TrashIcon className="h-5 w-5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Video Resources Section */}
            {filteredVideos.length > 0 && (
              <div className="bg-white dark:bg-neutral-900 rounded-xl border border-gray-200 dark:border-neutral-800 p-6 mt-6">
                <div className="flex items-center mb-4">
                  <DocumentTextIcon className="h-5 w-5 text-gray-600 dark:text-gray-400 mr-2" />
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                    課題・参考資料設定
                  </h3>
                </div>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                  各動画に課題や参考資料を追加して、学習効果を高めることができます。
                </p>
                <div className="space-y-3">
                  {filteredVideos.map((video) => (
                    <div key={video.id} className="border border-gray-200 dark:border-neutral-800 rounded-lg p-4 hover:bg-gray-50 dark:hover:bg-neutral-800 transition-colors">
                      <div className="flex items-center justify-between mb-3">
                        <h4 className="font-medium text-gray-900 dark:text-white flex items-center">
                          <VideoCameraIcon className="h-4 w-4 mr-2 text-gray-500" />
                          {video.title}
                        </h4>
                        <Link
                          href={`/admin/courses/${courseId}/videos/${video.id}/edit`}
                          className="inline-flex items-center px-3 py-1 text-sm text-blue-600 hover:text-blue-800 dark:text-blue-400 border border-blue-200 dark:border-blue-800 rounded-md hover:bg-blue-50 dark:hover:bg-blue-900 transition-colors"
                        >
                          <PencilIcon className="h-3 w-3 mr-1" />
                          リソース編集
                        </Link>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                        <div className="flex items-start">
                          <AcademicCapIcon className="h-4 w-4 text-gray-400 mt-0.5 mr-2 flex-shrink-0" />
                          <div>
                            <span className="text-gray-600 dark:text-gray-400">課題:</span>
                            <span className="ml-2 text-gray-500 dark:text-gray-500">
                              未設定
                            </span>
                          </div>
                        </div>
                        <div className="flex items-start">
                          <DocumentIcon className="h-4 w-4 text-gray-400 mt-0.5 mr-2 flex-shrink-0" />
                          <div>
                            <span className="text-gray-600 dark:text-gray-400">参考資料:</span>
                            <span className="ml-2 text-gray-500 dark:text-gray-500">
                              未設定
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 動画なしで追加モーダル */}
            {showPlaceholderModal && (
              <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
                <div className="bg-white dark:bg-neutral-900 rounded-lg max-w-md w-full">
                  <div className="p-4 sm:p-6 border-b border-gray-200 dark:border-neutral-800">
                    <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                      動画なしで追加
                    </h2>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                      動画ファイル無しの「枠」を追加します。受講者には表示されず、進捗・完了率にも影響しません。動画は後から「置き換え」で登録できます。
                    </p>
                  </div>
                  <div className="p-4 sm:p-6 space-y-4">
                    <Input
                      label="タイトル"
                      value={placeholderForm.title}
                      onChange={(e) => setPlaceholderForm({ ...placeholderForm, title: e.target.value })}
                      placeholder="例: 第4章 準備中"
                      required
                    />
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        説明（任意）
                      </label>
                      <textarea
                        value={placeholderForm.description}
                        onChange={(e) => setPlaceholderForm({ ...placeholderForm, description: e.target.value })}
                        rows={3}
                        className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-neutral-900 text-gray-900 dark:text-gray-100"
                        placeholder="メモや管理用の説明"
                      />
                    </div>
                    <div className="flex justify-end gap-2 pt-2">
                      <Button
                        variant="outline"
                        onClick={() => {
                          setShowPlaceholderModal(false);
                          setPlaceholderForm({ title: '', description: '' });
                        }}
                        disabled={creatingPlaceholder}
                      >
                        キャンセル
                      </Button>
                      <Button onClick={handleCreatePlaceholder} disabled={creatingPlaceholder || !placeholderForm.title.trim()}>
                        {creatingPlaceholder ? '追加中...' : '追加する'}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Add Video Modal */}
            {showAddModal && (
              <div className="fixed inset-0 bg-black bg-opacity-50 flex items-end sm:items-center justify-center p-0 sm:p-4 z-50">
                <div className="bg-white dark:bg-neutral-900 rounded-t-xl sm:rounded-lg max-w-4xl w-full max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">
                  <div className="p-4 sm:p-6 border-b border-gray-200 dark:border-neutral-800">
                    <h2 className="text-xl font-semibold text-gray-900 dark:text-white">
                      動画をアップロード（複数可）
                    </h2>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                      ドラッグ＆ドロップでまとめて追加できます
                    </p>
                  </div>
                  <div className="p-4 sm:p-6">
                    <BulkVideoUploader
                      courseId={parseInt(courseId)}
                      initialOrderIndex={videos.length}
                      onSuccess={() => {
                        fetchVideos();
                      }}
                      onCancel={() => setShowAddModal(false)}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* アップロード済み動画から選択するモーダル */}
            {showLibraryModal && (
              <div className="fixed inset-0 bg-black bg-opacity-50 flex items-end sm:items-center justify-center p-0 sm:p-4 z-50">
                <div className="bg-white dark:bg-neutral-900 rounded-t-xl sm:rounded-lg max-w-3xl w-full max-h-[95vh] sm:max-h-[85vh] flex flex-col">
                  <div className="p-4 sm:p-6 border-b border-gray-200 dark:border-neutral-800">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xl font-semibold text-gray-900 dark:text-white">
                        アップロード済みから選択
                      </h2>
                      <button
                        onClick={() => setShowLibraryModal(false)}
                        className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-2xl leading-none"
                        aria-label="閉じる"
                      >
                        ×
                      </button>
                    </div>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                      既存の動画ファイルを再利用して追加します。再アップロードしないため容量を圧迫しません。
                    </p>
                    <div className="mt-3">
                      <Input
                        placeholder="タイトル・コース名で検索"
                        value={librarySearch}
                        onChange={(e) => setLibrarySearch(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto p-4 sm:p-6">
                    {libraryLoading ? (
                      <div className="flex justify-center py-10">
                        <LoadingSpinner />
                      </div>
                    ) : libraryError ? (
                      <div className="text-center py-10">
                        <p className="text-red-600 dark:text-red-400 mb-4">{libraryError}</p>
                        <Button variant="outline" onClick={openLibrary}>再試行</Button>
                      </div>
                    ) : (
                      (() => {
                        const existingUrls = new Set(videos.map((v) => v.file_url));
                        const term = librarySearch.trim().toLowerCase();
                        const filtered = libraryVideos.filter((v) => {
                          if (!term) return true;
                          return (
                            (v.title || '').toLowerCase().includes(term) ||
                            (v.course_title || '').toLowerCase().includes(term)
                          );
                        });

                        if (filtered.length === 0) {
                          return (
                            <p className="text-center text-gray-500 dark:text-gray-400 py-10">
                              該当する動画がありません
                            </p>
                          );
                        }

                        return (
                          <ul className="divide-y divide-gray-200 dark:divide-neutral-800">
                            {filtered.map((v) => {
                              const alreadyAdded = existingUrls.has(v.file_url);
                              return (
                                <li key={v.id} className="py-3 flex items-center gap-3">
                                  <div className="flex-shrink-0 w-10 h-10 rounded bg-gray-100 dark:bg-neutral-800 flex items-center justify-center">
                                    <VideoCameraIcon className="h-5 w-5 text-gray-400" />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                                      {v.title || '(無題)'}
                                    </p>
                                    <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                                      {v.course_title}
                                      {v.file_size ? ` ・ ${formatFileSize(v.file_size)}` : ''}
                                    </p>
                                  </div>
                                  <Button
                                    variant={alreadyAdded ? 'outline' : 'primary'}
                                    onClick={() => handleAddFromLibrary(v)}
                                    disabled={addingFromLibrary !== null || alreadyAdded}
                                  >
                                    {alreadyAdded
                                      ? '追加済み'
                                      : addingFromLibrary === v.id
                                      ? '追加中...'
                                      : '追加'}
                                  </Button>
                                </li>
                              );
                            })}
                          </ul>
                        );
                      })()
                    )}
                  </div>

                  <div className="p-4 border-t border-gray-200 dark:border-neutral-800 flex justify-end">
                    <Button variant="outline" onClick={() => setShowLibraryModal(false)}>
                      閉じる
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* Replace Video Modal */}
            {replacingVideo && (
              <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
                <div className="bg-white dark:bg-neutral-900 rounded-lg max-w-md w-full">
                  <div className="p-6">
                    <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
                      動画を置き換え
                    </h2>
                    <input
                      type="file"
                      accept="video/*"
                      onChange={(e) => setReplaceFile(e.target.files?.[0] || null)}
                      className="mb-4 text-sm text-gray-900 dark:text-white"
                      disabled={uploading}
                    />
                    {uploading && (
                      <div className="mb-4">
                        <div className="w-full bg-gray-200 rounded-full h-2">
                          <div
                            className="bg-blue-600 h-2 rounded-full"
                            style={{ width: `${uploadProgress}%` }}
                          />
                        </div>
                        <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                          アップロード中: {uploadProgress}%
                        </p>
                      </div>
                    )}
                    <div className="flex justify-end space-x-2">
                      <Button
                        variant="outline"
                        onClick={() => {
                          setReplacingVideo(null);
                          setReplaceFile(null);
                        }}
                        disabled={uploading}
                      >
                        キャンセル
                      </Button>
                      <Button
                        onClick={() => handleReplaceVideo(replacingVideo)}
                        disabled={!replaceFile || uploading}
                      >
                        置き換え
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </MainLayout>
    </AuthGuard>
  );
}