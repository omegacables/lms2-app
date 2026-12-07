'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { MainLayout } from '@/components/layout/MainLayout';
import { useAuth } from '@/stores/auth';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { Button } from '@/components/ui/Button';
import { supabase } from '@/lib/database/supabase';
import { generateCertificatePDF, generateCertificatePDFBlob, type CertificateData } from '@/lib/utils/certificatePDF';
import { generateCertificateId } from '@/lib/utils';
import { format } from 'date-fns';
import { ja } from 'date-fns/locale';
import JSZip from 'jszip';
import {
  DocumentCheckIcon,
  ArrowDownTrayIcon,
  MagnifyingGlassIcon,
  ArrowPathIcon,
  DocumentArrowDownIcon,
  Cog6ToothIcon,
  PencilIcon,
  XMarkIcon
} from '@heroicons/react/24/outline';
import { TopScrollContainer } from '@/components/table/TopScrollContainer';

interface Certificate {
  id: string;
  user_id: string;
  course_id: number;
  user_name: string;
  course_title: string;
  completion_date: string;
  manual_issue_date?: string | null;
  pdf_url?: string | null;
  is_active: boolean;
  created_at: string;
  // ユーザー情報
  user_profiles?: {
    display_name?: string;
    email?: string;
    company?: string;
    department?: string;
  };
  // コース情報
  courses?: {
    title?: string;
    description?: string;
  };
}

export default function CertificatesManagement() {
  const { user, isAdmin } = useAuth();
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [reissuingId, setReissuingId] = useState<string | null>(null);
  const [editingIssueDateId, setEditingIssueDateId] = useState<string | null>(null);
  const [editingIssueDate, setEditingIssueDate] = useState('');
  const [savingIssueDate, setSavingIssueDate] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [backfilling, setBackfilling] = useState(false);

  // 完了済みなのに未発行の受講者へ、まとめて証明書を発行する
  const runBackfill = async () => {
    if (!confirm('コースを完了しているのに証明書が未発行の受講者へ、まとめて発行します。よろしいですか？')) return;
    setBackfilling(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/admin/certificates/backfill', {
        method: 'POST',
        headers: { Authorization: session?.access_token ? `Bearer ${session.access_token}` : '' },
      });
      const json = await res.json();
      if (res.ok) {
        alert(`一括発行が完了しました。\n対象: ${json.checked}件 / 新規発行: ${json.issued}件 / スキップ: ${json.skipped}件`);
        fetchCertificates();
      } else {
        alert(json.error || '一括発行に失敗しました');
      }
    } catch (e) {
      alert('一括発行に失敗しました: ' + String(e));
    }
    setBackfilling(false);
  };
  const [bulkProcessing, setBulkProcessing] = useState(false);
  const [bulkProgress, setBulkProgress] = useState({ current: 0, total: 0, action: '' });

  useEffect(() => {
    if (user && isAdmin) {
      fetchCertificates();
    }
  }, [user, isAdmin]);

  // 証明書署名設定を取得
  const fetchCertificateSettings = async () => {
    try {
      console.log('=== 証明書設定を取得中（管理者画面） ===');
      const { data: settingsData, error } = await supabase
        .from('system_settings')
        .select('*')
        .in('setting_key', [
          'certificate.company_name',
          'certificate.signer_name',
          'certificate.signer_title',
          'certificate.stamp_image_url'
        ]);

      if (error) {
        console.error('❌ 証明書設定取得エラー:', error);
        return null;
      }

      console.log('取得した設定データ（生データ）:', settingsData);

      // 設定を整形
      const settings = {
        company_name: '',
        signer_name: '',
        signer_title: '',
        stamp_image_url: ''
      };

      settingsData?.forEach(item => {
        console.log(`設定項目: ${item.setting_key} = ${item.setting_value}`);
        const key = item.setting_key.split('.')[1];
        if (key) {
          settings[key as keyof typeof settings] = item.setting_value || '';
        }
      });

      console.log('✅ 証明書設定を取得しました:', settings);
      return settings;
    } catch (err) {
      console.error('❌ 証明書設定取得エラー:', err);
      return null;
    }
  };

  // コース完了日付を再計算（完了した動画のend_timeの最終日時）
  const recalculateCompletionDate = async (userId: string, courseId: number) => {
    try {
      console.log('=== コース完了日付を再計算中（管理者画面） ===');

      // 完了した視聴ログを取得（status = 'completed'）
      const { data: logsData, error: logsError } = await supabase
        .from('video_view_logs')
        .select('*')
        .eq('course_id', courseId)
        .eq('user_id', userId)
        .eq('status', 'completed');

      if (logsError) {
        console.error('❌ 視聴ログ取得エラー:', logsError);
        return new Date();
      }

      console.log('完了済み視聴ログ件数:', logsData?.length || 0);

      // end_timeが最も遅いログの日付 = コース完了日
      if (logsData && logsData.length > 0) {
        const lastLog = logsData.reduce((latest, log) => {
          const logDate = new Date(log.end_time || log.completed_at || log.last_updated || log.created_at);
          const latestDate = new Date(latest.end_time || latest.completed_at || latest.last_updated || latest.created_at);
          return logDate > latestDate ? log : latest;
        }, logsData[0]);

        const completionDate = new Date(lastLog.end_time || lastLog.completed_at || lastLog.last_updated || lastLog.created_at);
        console.log('✅ 再計算した完了日付（end_time基準）:', completionDate.toISOString());
        return completionDate;
      }

      console.log('⚠️ 完了済みログがありません。現在時刻を使用します');
      return new Date();
    } catch (err) {
      console.error('❌ 完了日付再計算エラー:', err);
      return new Date();
    }
  };

  const fetchCertificates = async () => {
    try {
      setLoading(true);
      console.log('管理者画面: 証明書を取得中...');

      // 証明書を取得
      const { data: certificatesData, error: certError } = await supabase
        .from('certificates')
        .select('*')
        .order('created_at', { ascending: false });

      if (certError) {
        console.error('証明書取得エラー:', certError);
        setCertificates([]);
      } else if (certificatesData) {
        // ユーザー情報とコース情報を個別に取得
        const enrichedCertificates = await Promise.all(
          certificatesData.map(async (cert) => {
            const { data: userProfile } = await supabase
              .from('user_profiles')
              .select('id, display_name, email, company, department')
              .eq('id', cert.user_id)
              .single();

            const { data: courseData } = await supabase
              .from('courses')
              .select('id, title, description')
              .eq('id', cert.course_id)
              .single();

            return {
              ...cert,
              user_profiles: userProfile,
              courses: courseData
            };
          })
        );

        console.log('管理者画面: 取得した証明書:', enrichedCertificates);
        setCertificates(enrichedCertificates);
      }
    } catch (error) {
      console.error('証明書データの取得エラー:', error);
      setCertificates([]);
    } finally {
      setLoading(false);
    }
  };

  const handleRevokeCertificate = async (certificateId: string) => {
    if (!confirm('この証明書を無効化しますか？')) return;

    try {
      const { error } = await supabase
        .from('certificates')
        .update({ is_active: false })
        .eq('id', certificateId);

      if (error) throw error;

      await fetchCertificates();
      alert('証明書を無効化しました。');
    } catch (error) {
      console.error('証明書無効化エラー:', error);
      alert('証明書の無効化に失敗しました。');
    }
  };

  const handleActivateCertificate = async (certificateId: string) => {
    if (!confirm('この証明書を有効化しますか？')) return;

    try {
      const { error } = await supabase
        .from('certificates')
        .update({ is_active: true })
        .eq('id', certificateId);

      if (error) throw error;

      await fetchCertificates();
      alert('証明書を有効化しました。');
    } catch (error) {
      console.error('証明書有効化エラー:', error);
      alert('証明書の有効化に失敗しました。');
    }
  };

  const handleReissueCertificate = async (certificate: Certificate) => {
    const manualNote = certificate.manual_issue_date ? '手動で修正した発行日は視聴ログの日付に戻ります。' : '';
    if (!confirm(`既存の証明書を削除して、新しい証明書番号で再発行します。完了日付は視聴ログから再計算されます。${manualNote}よろしいですか？`)) return;

    setReissuingId(certificate.id);

    try {
      console.log('=== 証明書を削除して再発行します（管理者画面） ===');
      console.log('既存証明書ID:', certificate.id);
      console.log('ユーザーID:', certificate.user_id);
      console.log('コースID:', certificate.course_id);

      // 1. 完了日付を再計算
      console.log('ステップ1: 完了日付を再計算');
      const newCompletionDate = await recalculateCompletionDate(certificate.user_id, certificate.course_id);

      // 2. 証明書設定を取得
      console.log('ステップ2: 証明書設定を取得');
      const settings = await fetchCertificateSettings();

      console.log('再発行時の証明書設定:', settings);
      console.log('再発行時の完了日付:', newCompletionDate);

      // 3. ユーザー情報・コース情報を先に取得（最新の氏名を反映）
      console.log('ステップ3: ユーザー・コース情報を取得');
      const { data: userProfile } = await supabase
        .from('user_profiles')
        .select('*')
        .eq('id', certificate.user_id)
        .single();

      const { data: courseData } = await supabase
        .from('courses')
        .select('*')
        .eq('id', certificate.course_id)
        .single();

      // 視聴ログを取得して総視聴時間を計算
      const { data: viewLogs } = await supabase
        .from('video_view_logs')
        .select('*')
        .eq('course_id', certificate.course_id)
        .eq('user_id', certificate.user_id);

      const totalWatchTime = viewLogs?.reduce((sum, log) => sum + (log.total_watched_time || 0), 0) || 0;

      // 動画数を取得
      const { data: videos } = await supabase
        .from('videos')
        .select('id')
        .eq('course_id', certificate.course_id)
        .eq('status', 'active');

      const totalVideos = videos?.length || 0;

      // 4. 既存の証明書を削除
      console.log('ステップ4: 既存証明書を削除');
      const { error: deleteError } = await supabase
        .from('certificates')
        .delete()
        .eq('id', certificate.id);

      if (deleteError) {
        console.error('証明書削除エラー:', deleteError);
        throw new Error('既存の証明書の削除に失敗しました');
      }

      console.log('✅ 既存証明書を削除しました');

      // 5. 新しい証明書を生成
      console.log('ステップ5: 新しい証明書を生成');
      const newCertificateId = generateCertificateId();
      const newUserName = userProfile?.display_name || userProfile?.email || 'ユーザー';

      const insertData = {
        id: newCertificateId,
        user_id: certificate.user_id,
        course_id: certificate.course_id,
        user_name: newUserName,
        course_title: courseData?.title || 'コース名',
        completion_date: newCompletionDate.toISOString(),
        pdf_url: null,
        is_active: true,
        created_at: new Date().toISOString()
      };

      console.log('新規証明書データ:', insertData);

      const { data: newCertificateData, error: dbError } = await supabase
        .from('certificates')
        .insert(insertData)
        .select()
        .single();

      if (dbError) {
        console.error('証明書保存エラー:', dbError);
        throw new Error('新しい証明書の保存に失敗しました');
      }

      const newCertificate = newCertificateData;

      if (!newCertificate) {
        throw new Error('新しい証明書の生成結果が空です');
      }

      console.log('✅ 新しい証明書を生成しました:', newCertificate);

      // 5. PDFダウンロード（最新の設定と完了日付を使用）
      console.log('ステップ5: PDFを生成してダウンロード');
      const certificateData: CertificateData = {
        certificateId: newCertificate.id,
        courseName: courseData?.title || 'コース名',
        userName: userProfile?.display_name || userProfile?.email || 'ユーザー',
        completionDate: format(newCompletionDate, 'yyyy年MM月dd日', { locale: ja }),
        issueDate: format(newCompletionDate, 'yyyy年MM月dd日', { locale: ja }),
        totalVideos: totalVideos,
        totalWatchTime: Math.round(totalWatchTime / 60),
        courseDescription: courseData?.description || '',
        organization: 'Minova',
        company: userProfile?.company || undefined,
        issuerCompanyName: settings?.company_name || undefined,
        signerName: settings?.signer_name || undefined,
        signerTitle: settings?.signer_title || undefined,
        stampImageUrl: settings?.stamp_image_url || undefined,
      };

      console.log('=== 再発行証明書PDFデータ（署名情報・完了日付含む） ===');
      console.log(certificateData);
      await generateCertificatePDF(certificateData);

      console.log('✅ 証明書を再発行しました:', newCertificate.id);

      // 証明書一覧を更新
      await fetchCertificates();
      alert('証明書を再発行しました。PDFがダウンロードされます。');

    } catch (error) {
      console.error('❌ 証明書再発行エラー:', error);
      alert('証明書の再発行に失敗しました: ' + (error instanceof Error ? error.message : '不明なエラー'));
      // エラー時は証明書一覧を再取得
      await fetchCertificates();
    } finally {
      setReissuingId(null);
    }
  };

  const handleDownloadCertificate = async (certificate: Certificate): Promise<boolean> => {
    if (downloadingId === certificate.id) return false;

    setDownloadingId(certificate.id);

    try {
      console.log('=== 証明書PDFをダウンロード（管理者画面） ===');

      // 証明書設定を取得
      const settings = await fetchCertificateSettings();
      const certificateData = await buildCertificateData(certificate, settings);

      console.log('証明書PDFデータ（署名情報含む）:', certificateData);
      await generateCertificatePDF(certificateData);
      return true;
    } catch (error) {
      console.error('ダウンロードエラー:', error);
      alert('ダウンロードに失敗しました。');
      return false;
    } finally {
      setDownloadingId(null);
    }
  };

  // manual_issue_date は JST 0時 (= UTC 15:00) で保存されているため、
  // toISOString() で UTC 日付を切り出すと前日にズレる。JST で整形する。
  const formatDateForInput = (dateString: string) => {
    const date = new Date(dateString);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  };

  const startEditingIssueDate = (certificate: Certificate) => {
    setEditingIssueDateId(certificate.id);
    setEditingIssueDate(formatDateForInput(certificate.manual_issue_date || certificate.completion_date));
  };

  // 発行日を修正して、新しい日付の PDF を発行する（証明書番号は変わらない）
  // 社労士画面と同じ API を使う（管理者は全件操作可）
  const handleSaveIssueDate = async (certificate: Certificate) => {
    if (!editingIssueDate) {
      alert('発行日を入力してください。');
      return;
    }

    setSavingIssueDate(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        alert('認証セッションが見つかりません。再ログインしてください。');
        return;
      }

      const response = await fetch('/api/labor-consultant/certificates', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          certificateId: certificate.id,
          completionDate: editingIssueDate,
        }),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        console.error('発行日更新エラー:', result);
        alert(`発行日の更新に失敗しました。${result?.error ? `\n${result.error}` : ''}`);
        return;
      }

      setEditingIssueDateId(null);
      await fetchCertificates();

      const downloaded = await handleDownloadCertificate({ ...certificate, ...result.certificate });
      alert(downloaded
        ? '発行日を更新し、新しいPDFをダウンロードしました。'
        : '発行日の更新は完了しています。「PDF」ボタンからもう一度お試しください。');
    } catch (error) {
      console.error('発行日更新エラー:', error);
      alert('発行日の更新に失敗しました。');
    } finally {
      setSavingIssueDate(false);
    }
  };

  // 選択操作
  const toggleSelectAll = () => {
    if (selectedIds.size === filteredCertificates.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredCertificates.map(c => c.id)));
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // 証明書データを構築する共通関数
  const buildCertificateData = async (certificate: Certificate, settings: any): Promise<CertificateData> => {
    const { data: userProfile } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('id', certificate.user_id)
      .single();

    const { data: courseData } = await supabase
      .from('courses')
      .select('*')
      .eq('id', certificate.course_id)
      .single();

    const { data: viewLogs } = await supabase
      .from('video_view_logs')
      .select('*')
      .eq('course_id', certificate.course_id)
      .eq('user_id', certificate.user_id);

    const totalWatchTime = viewLogs?.reduce((sum, log) => sum + (log.total_watched_time || 0), 0) || 0;

    const { data: videos } = await supabase
      .from('videos')
      .select('id')
      .eq('course_id', certificate.course_id)
      .eq('status', 'active');

    // 発行日: 完了した動画のend_time（終了時刻）の最終日を取得
    const completedLogs = viewLogs?.filter(log => log.status === 'completed') || [];
    let effectiveIssueDate: Date;
    if (certificate.manual_issue_date) {
      effectiveIssueDate = new Date(certificate.manual_issue_date);
    } else if (completedLogs.length > 0) {
      // end_timeが最も遅いログの日付 = コース完了日
      const lastLog = completedLogs.reduce((latest, log) => {
        const logDate = new Date(log.end_time || log.completed_at || log.last_updated || log.created_at);
        const latestDate = new Date(latest.end_time || latest.completed_at || latest.last_updated || latest.created_at);
        return logDate > latestDate ? log : latest;
      }, completedLogs[0]);
      effectiveIssueDate = new Date(lastLog.end_time || lastLog.completed_at || lastLog.last_updated || lastLog.created_at);
    } else {
      effectiveIssueDate = new Date(certificate.completion_date);
    }

    return {
      certificateId: certificate.id,
      courseName: certificate.course_title || courseData?.title || 'コース名',
      userName: certificate.user_name || userProfile?.display_name || userProfile?.email || 'ユーザー名',
      completionDate: effectiveIssueDate.toLocaleDateString('ja-JP', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      }),
      issueDate: effectiveIssueDate.toLocaleDateString('ja-JP', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      }),
      totalVideos: videos?.length || 0,
      totalWatchTime: Math.round(totalWatchTime / 60),
      courseDescription: courseData?.description || '',
      organization: 'Minova',
      company: userProfile?.company || undefined,
      issuerCompanyName: settings?.company_name || undefined,
      signerName: settings?.signer_name || undefined,
      signerTitle: settings?.signer_title || undefined,
      stampImageUrl: settings?.stamp_image_url || undefined,
    };
  };

  // ZIP内でファイル名が衝突した場合に連番を付けて一意化する（上書き＝件数欠落の防止）
  const uniqueZipName = (fileName: string, used: Set<string>): string => {
    if (!used.has(fileName)) {
      used.add(fileName);
      return fileName;
    }
    const dot = fileName.lastIndexOf('.');
    const base = dot > 0 ? fileName.slice(0, dot) : fileName;
    const ext = dot > 0 ? fileName.slice(dot) : '';
    let n = 2;
    while (used.has(`${base}_${n}${ext}`)) n++;
    const nextName = `${base}_${n}${ext}`;
    used.add(nextName);
    return nextName;
  };

  // 一括PDF出力
  const handleBulkDownload = async () => {
    const selectedCerts = filteredCertificates.filter(c => selectedIds.has(c.id));
    if (selectedCerts.length === 0) {
      alert('証明書を選択してください。');
      return;
    }
    if (!confirm(`${selectedCerts.length}件の証明書PDFを一括ダウンロードします。よろしいですか？`)) return;

    setBulkProcessing(true);
    setBulkProgress({ current: 0, total: selectedCerts.length, action: 'PDF一括出力' });

    try {
      const settings = await fetchCertificateSettings();
      const zip = new JSZip();
      const usedNames = new Set<string>();
      const failures: string[] = [];

      for (let i = 0; i < selectedCerts.length; i++) {
        setBulkProgress({ current: i + 1, total: selectedCerts.length, action: 'PDF一括出力' });
        const cert = selectedCerts[i];
        try {
          const certData = await buildCertificateData(cert, settings);
          const { blob, fileName } = await generateCertificatePDFBlob(certData);
          zip.file(uniqueZipName(fileName, usedNames), blob);
        } catch (e) {
          // 1件失敗しても残りは出力する（従来は途中で中断していた）
          console.error('証明書PDF生成に失敗:', cert.id, e);
          failures.push(`${cert.user_name} / ${cert.course_title}`);
        }
      }

      const successCount = selectedCerts.length - failures.length;
      if (successCount === 0) {
        alert('証明書PDFの生成にすべて失敗しました。');
        return;
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `certificates_bulk_${format(new Date(), 'yyyyMMdd_HHmmss')}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      alert(
        failures.length === 0
          ? `${successCount}件の証明書PDFをダウンロードしました。`
          : `${successCount}件をダウンロードしました。\n${failures.length}件は生成に失敗しました:\n${failures.slice(0, 10).join('\n')}`
      );
    } catch (error) {
      console.error('一括ダウンロードエラー:', error);
      alert('一括ダウンロードに失敗しました: ' + (error instanceof Error ? error.message : '不明なエラー'));
    } finally {
      setBulkProcessing(false);
      setBulkProgress({ current: 0, total: 0, action: '' });
    }
  };

  // 一括再発行
  const handleBulkReissue = async () => {
    const selectedCerts = filteredCertificates.filter(c => selectedIds.has(c.id));
    if (selectedCerts.length === 0) {
      alert('証明書を選択してください。');
      return;
    }
    const manualCount = selectedCerts.filter(c => c.manual_issue_date).length;
    const manualNote = manualCount > 0 ? `手動で修正した発行日（${manualCount}件）は視聴ログの日付に戻ります。` : '';
    if (!confirm(`${selectedCerts.length}件の証明書を一括再発行します。既存の証明書は削除され、新しい証明書番号で再発行されます。完了日付は視聴ログから再計算されます。${manualNote}よろしいですか？`)) return;

    setBulkProcessing(true);
    setBulkProgress({ current: 0, total: selectedCerts.length, action: '一括再発行' });

    const settings = await fetchCertificateSettings();
    const zip = new JSZip();
    const usedNames = new Set<string>();
    let successCount = 0;
    let failCount = 0;

    try {
      for (let i = 0; i < selectedCerts.length; i++) {
        setBulkProgress({ current: i + 1, total: selectedCerts.length, action: '一括再発行' });
        const cert = selectedCerts[i];

        try {
          // 1. 完了日付を再計算
          const newCompletionDate = await recalculateCompletionDate(cert.user_id, cert.course_id);

          // 2. ユーザー・コース情報を取得
          const { data: userProfile } = await supabase
            .from('user_profiles')
            .select('*')
            .eq('id', cert.user_id)
            .single();

          const { data: courseData } = await supabase
            .from('courses')
            .select('*')
            .eq('id', cert.course_id)
            .single();

          // 3. 既存証明書を削除
          const { error: deleteError } = await supabase
            .from('certificates')
            .delete()
            .eq('id', cert.id);

          if (deleteError) throw deleteError;

          // 4. 新しい証明書を作成
          const newCertificateId = generateCertificateId();
          const newUserName = userProfile?.display_name || userProfile?.email || 'ユーザー';

          const { data: newCert, error: insertError } = await supabase
            .from('certificates')
            .insert({
              id: newCertificateId,
              user_id: cert.user_id,
              course_id: cert.course_id,
              user_name: newUserName,
              course_title: courseData?.title || 'コース名',
              completion_date: newCompletionDate.toISOString(),
              pdf_url: null,
              is_active: true,
              created_at: new Date().toISOString()
            })
            .select()
            .single();

          if (insertError) throw insertError;

          // 5. PDFを生成してZIPに追加
          const certData = await buildCertificateData({ ...newCert, manual_issue_date: null, user_profiles: userProfile, courses: courseData }, settings);
          const { blob, fileName } = await generateCertificatePDFBlob(certData);
          zip.file(uniqueZipName(fileName, usedNames), blob);

          successCount++;
        } catch (err) {
          console.error(`証明書 ${cert.id} の再発行に失敗:`, err);
          failCount++;
        }
      }

      // ZIPダウンロード
      if (successCount > 0) {
        const zipBlob = await zip.generateAsync({ type: 'blob' });
        const url = URL.createObjectURL(zipBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `certificates_reissued_${format(new Date(), 'yyyyMMdd_HHmmss')}.zip`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }

      await fetchCertificates();
      setSelectedIds(new Set());

      let message = `${successCount}件の証明書を再発行しました。`;
      if (failCount > 0) message += ` ${failCount}件は失敗しました。`;
      if (successCount > 0) message += ' PDFがダウンロードされます。';
      alert(message);
    } catch (error) {
      console.error('一括再発行エラー:', error);
      alert('一括再発行に失敗しました: ' + (error instanceof Error ? error.message : '不明なエラー'));
      await fetchCertificates();
    } finally {
      setBulkProcessing(false);
      setBulkProgress({ current: 0, total: 0, action: '' });
    }
  };

  // フィルタリング
  const filteredCertificates = certificates.filter(cert => {
    const matchesSearch =
      cert.user_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      cert.user_profiles?.display_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      cert.user_profiles?.email?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      cert.course_title?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      cert.courses?.title?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      cert.id?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      cert.user_profiles?.company?.toLowerCase().includes(searchTerm.toLowerCase());

    const matchesStatus =
      statusFilter === 'all' ||
      (statusFilter === 'active' && cert.is_active) ||
      (statusFilter === 'inactive' && !cert.is_active);

    return matchesSearch && matchesStatus;
  });

  if (!user || !isAdmin) {
    return (
      <AuthGuard>
        <MainLayout>
          <div className="max-w-2xl mx-auto px-4 py-16 text-center">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-4">アクセス権限がありません</h1>
            <p className="text-gray-600 dark:text-gray-400 mb-6">このページは管理者のみアクセス可能です。</p>
            <Link href="/dashboard">
              <Button>ダッシュボードに戻る</Button>
            </Link>
          </div>
        </MainLayout>
      </AuthGuard>
    );
  }

  if (loading) {
    return (
      <AuthGuard>
        <MainLayout>
          <div className="container mx-auto px-4 py-8">
            <div className="flex justify-center items-center min-h-64">
              <LoadingSpinner size="lg" />
            </div>
          </div>
        </MainLayout>
      </AuthGuard>
    );
  }

  return (
    <AuthGuard>
      <MainLayout>
        <div className="max-w-7xl mx-auto px-4 py-8">
          {/* ヘッダーセクション */}
          <div className="mb-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center">
                <div className="w-12 h-12 shrink-0 bg-orange-100 rounded-lg flex items-center justify-center mr-4">
                  <DocumentCheckIcon className="h-6 w-6 text-orange-600" />
                </div>
                <div>
                  <h1 className="text-3xl font-bold text-gray-900 dark:text-white">証明書管理</h1>
                  <p className="text-gray-600 dark:text-gray-400">発行された証明書の管理・監視ができます。</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 sm:gap-3 sm:justify-end">
                <Button onClick={fetchCertificates} variant="outline" className="flex items-center">
                  <ArrowPathIcon className="h-4 w-4 mr-2" />
                  更新
                </Button>
                <Button onClick={runBackfill} variant="primary" loading={backfilling} className="flex items-center">
                  未発行を一括発行
                </Button>
                <Link href="/admin">
                  <Button variant="outline">
                    ダッシュボードに戻る
                  </Button>
                </Link>
              </div>
            </div>
          </div>

          {/* 統計サマリー */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 sm:gap-6 mb-8">
            <div className="bg-gradient-to-r from-green-500 to-green-600 rounded-lg px-3 py-2.5 sm:p-6 text-white min-w-0">
              <div className="text-base sm:text-2xl font-bold truncate">{certificates.filter(c => c.is_active).length}</div>
              <div className="text-[11px] sm:text-base text-green-100 truncate">有効な証明書</div>
            </div>
            <div className="bg-gradient-to-r from-blue-500 to-blue-600 rounded-lg px-3 py-2.5 sm:p-6 text-white min-w-0">
              <div className="text-base sm:text-2xl font-bold truncate">{certificates.length}</div>
              <div className="text-[11px] sm:text-base text-blue-100 truncate">総発行数</div>
            </div>
            <div className="bg-gradient-to-r from-purple-500 to-purple-600 rounded-lg px-3 py-2.5 sm:p-6 text-white min-w-0">
              <div className="text-base sm:text-2xl font-bold truncate">{certificates.filter(c => {
                const now = new Date();
                const certDate = new Date(c.created_at);
                return (now.getTime() - certDate.getTime()) <= (7 * 24 * 60 * 60 * 1000);
              }).length}</div>
              <div className="text-[11px] sm:text-base text-purple-100 truncate">今週の発行</div>
            </div>
            <div className="bg-gradient-to-r from-red-500 to-red-600 rounded-lg px-3 py-2.5 sm:p-6 text-white min-w-0">
              <div className="text-base sm:text-2xl font-bold truncate">{certificates.filter(c => !c.is_active).length}</div>
              <div className="text-[11px] sm:text-base text-red-100 truncate">無効化済み</div>
            </div>
          </div>

          {/* フィルターセクション */}
          <div className="bg-white dark:bg-neutral-900 rounded-lg border p-4 mb-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">検索</label>
                <div className="relative">
                  <MagnifyingGlassIcon className="h-5 w-5 text-gray-400 absolute left-3 top-1/2 transform -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="学生名、コース名、証明書ID..."
                    className="w-full pl-10 pr-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-neutral-800 text-gray-900 dark:text-gray-100"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">ステータス</label>
                <select
                  className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-neutral-800 text-gray-900 dark:text-gray-100"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
                >
                  <option value="all">すべて</option>
                  <option value="active">有効</option>
                  <option value="inactive">無効</option>
                </select>
              </div>
            </div>
          </div>

          {/* 一括操作セクション */}
          {selectedIds.size > 0 && (
            <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4 mb-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-blue-800 dark:text-blue-200">
                  {selectedIds.size}件の証明書を選択中
                </span>
                <div className="flex flex-wrap gap-2 sm:gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex items-center text-blue-600 border-blue-300 hover:bg-blue-100 dark:text-blue-300 dark:border-blue-600 dark:hover:bg-blue-900/40"
                    onClick={handleBulkDownload}
                    disabled={bulkProcessing}
                  >
                    <ArrowDownTrayIcon className="h-4 w-4 mr-1" />
                    一括PDF出力
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex items-center text-orange-600 border-orange-300 hover:bg-orange-100 dark:text-orange-300 dark:border-orange-600 dark:hover:bg-orange-900/40"
                    onClick={handleBulkReissue}
                    disabled={bulkProcessing}
                  >
                    <ArrowPathIcon className="h-4 w-4 mr-1" />
                    一括再発行
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-gray-500"
                    onClick={() => setSelectedIds(new Set())}
                    disabled={bulkProcessing}
                  >
                    選択解除
                  </Button>
                </div>
              </div>
              {bulkProcessing && (
                <div className="mt-3">
                  <div className="flex items-center justify-between text-sm text-blue-700 dark:text-blue-300 mb-1">
                    <span>{bulkProgress.action}中... ({bulkProgress.current}/{bulkProgress.total})</span>
                    <span>{Math.round((bulkProgress.current / bulkProgress.total) * 100)}%</span>
                  </div>
                  <div className="w-full bg-blue-200 dark:bg-blue-800 rounded-full h-2">
                    <div
                      className="bg-blue-600 dark:bg-blue-400 h-2 rounded-full transition-all duration-300"
                      style={{ width: `${(bulkProgress.current / bulkProgress.total) * 100}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 証明書一覧 */}
          <div className="bg-white dark:bg-neutral-900 rounded-lg shadow-sm dark:shadow-gray-900/20 border">
            <div className="p-6 border-b border-gray-200 dark:border-neutral-800">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                証明書一覧 ({filteredCertificates.length}件)
              </h2>
            </div>
            <TopScrollContainer>
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50 dark:bg-black">
                  <tr>
                    <th className="px-3 sm:px-4 py-3 text-left">
                      <input
                        type="checkbox"
                        className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 h-4 w-4"
                        checked={filteredCertificates.length > 0 && selectedIds.size === filteredCertificates.length}
                        onChange={toggleSelectAll}
                      />
                    </th>
                    <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      証明書ID
                    </th>
                    <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      受講者
                    </th>
                    <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      コース
                    </th>
                    <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      発行日
                    </th>
                    <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      ステータス
                    </th>
                    <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      アクション
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white dark:bg-neutral-900 divide-y divide-gray-200 dark:divide-gray-700">
                  {filteredCertificates.map((certificate) => (
                    <tr key={certificate.id} className={`hover:bg-gray-50 dark:hover:bg-gray-800 ${selectedIds.has(certificate.id) ? 'bg-blue-50 dark:bg-blue-900/10' : ''}`}>
                      <td className="px-3 sm:px-4 py-4">
                        <input
                          type="checkbox"
                          className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 h-4 w-4"
                          checked={selectedIds.has(certificate.id)}
                          onChange={() => toggleSelect(certificate.id)}
                        />
                      </td>
                      <td className="px-3 sm:px-6 py-4 whitespace-nowrap text-sm font-mono text-gray-900 dark:text-gray-100">
                        {certificate.id.substring(0, 8)}...
                      </td>
                      <td className="px-3 sm:px-6 py-4 whitespace-nowrap">
                        <div>
                          <div className="text-sm font-medium text-gray-900 dark:text-white">
                            {certificate.user_name || certificate.user_profiles?.display_name || certificate.user_profiles?.email}
                          </div>
                          <div className="text-sm text-gray-500 dark:text-gray-400">
                            {certificate.user_profiles?.email}
                          </div>
                          {certificate.user_profiles?.company && (
                            <div className="text-xs text-gray-400">
                              {certificate.user_profiles.company}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-3 sm:px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-white">
                        {certificate.course_title || certificate.courses?.title}
                      </td>
                      <td className="px-3 sm:px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-white">
                        {editingIssueDateId === certificate.id ? (
                          <div className="flex items-center space-x-2">
                            <input
                              type="date"
                              aria-label="発行日"
                              value={editingIssueDate}
                              onChange={(e) => setEditingIssueDate(e.target.value)}
                              className="px-2 py-1 border border-gray-300 dark:border-gray-600 rounded text-sm bg-white dark:bg-neutral-800 text-gray-900 dark:text-white w-36"
                            />
                            <Button
                              size="sm"
                              onClick={() => handleSaveIssueDate(certificate)}
                              disabled={savingIssueDate}
                            >
                              {savingIssueDate ? '処理中...' : '保存してPDF発行'}
                            </Button>
                            <button
                              onClick={() => setEditingIssueDateId(null)}
                              disabled={savingIssueDate}
                              className="p-1 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 disabled:opacity-50"
                              title="キャンセル"
                              aria-label="キャンセル"
                            >
                              <XMarkIcon className="h-4 w-4" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center space-x-1">
                            <span>
                              {new Date(certificate.manual_issue_date || certificate.completion_date).toLocaleDateString('ja-JP')}
                            </span>
                            {certificate.manual_issue_date && (
                              <span className="text-xs text-blue-600 dark:text-blue-400">(手動)</span>
                            )}
                            <button
                              onClick={() => startEditingIssueDate(certificate)}
                              disabled={savingIssueDate}
                              className="p-1 text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 disabled:opacity-50"
                              title="発行日を修正"
                              aria-label="発行日を修正"
                            >
                              <PencilIcon className="h-4 w-4" />
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="px-3 sm:px-6 py-4 whitespace-nowrap">
                        <span className={`px-2 py-1 text-xs rounded-full ${
                          certificate.is_active
                            ? 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200'
                            : 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200'
                        }`}>
                          {certificate.is_active ? '有効' : '無効'}
                        </span>
                      </td>
                      <td className="px-3 sm:px-6 py-4 whitespace-nowrap text-sm font-medium">
                        <div className="flex space-x-2">
                          <Button
                            size="sm"
                            variant="outline"
                            className="flex items-center text-blue-600 hover:text-blue-700"
                            onClick={() => handleDownloadCertificate(certificate)}
                            disabled={downloadingId === certificate.id}
                          >
                            <DocumentArrowDownIcon className="h-4 w-4 mr-1" />
                            {downloadingId === certificate.id ? '生成中...' : 'PDF'}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-orange-600 hover:text-orange-700"
                            onClick={() => handleReissueCertificate(certificate)}
                            disabled={reissuingId === certificate.id}
                          >
                            {reissuingId === certificate.id ? '再発行中...' : '再発行'}
                          </Button>
                          {certificate.is_active ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-red-600 hover:text-red-700"
                              onClick={() => handleRevokeCertificate(certificate.id)}
                            >
                              無効化
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-green-600 hover:text-green-700"
                              onClick={() => handleActivateCertificate(certificate.id)}
                            >
                              有効化
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TopScrollContainer>

            {filteredCertificates.length === 0 && (
              <div className="text-center py-12">
                <DocumentCheckIcon className="mx-auto h-12 w-12 text-gray-400" />
                <h3 className="mt-2 text-sm font-medium text-gray-900 dark:text-white">証明書がありません</h3>
                <p className="mt-1 text-sm text-gray-500">
                  {searchTerm || statusFilter !== 'all' ? '検索条件に一致する証明書が見つかりません。' : '発行された証明書がありません。'}
                </p>
              </div>
            )}
          </div>
        </div>
      </MainLayout>
    </AuthGuard>
  );
}