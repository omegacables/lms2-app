'use client';

import { useState, useEffect } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/database/supabase';
import { useAuth } from '@/stores/auth';
import { ThemeToggleSwitch } from '@/components/ui/ThemeToggleSwitch';
import { messageEvents } from '@/lib/utils/events';
import { IOS_APP_STORE_URL, SHOW_IOS_APP_LINKS } from '@/lib/iosApp';
import { 
  HomeIcon,
  AcademicCapIcon,
  ChartBarIcon,
  UserGroupIcon,
  DocumentTextIcon,
  Cog6ToothIcon,
  BookOpenIcon,
  TrophyIcon,
  ClipboardDocumentListIcon,
  ArrowRightOnRectangleIcon,
  Bars3Icon,
  XMarkIcon,
  BellIcon,
  UserCircleIcon,
  MoonIcon,
  SunIcon,
  ChatBubbleLeftRightIcon,
  QuestionMarkCircleIcon,
  ExclamationTriangleIcon,
  DevicePhoneMobileIcon,
  ChevronDoubleLeftIcon
} from '@heroicons/react/24/outline';
import { 
  HomeIcon as HomeIconSolid,
  AcademicCapIcon as AcademicCapIconSolid,
  ChartBarIcon as ChartBarIconSolid,
  UserGroupIcon as UserGroupIconSolid,
  DocumentTextIcon as DocumentTextIconSolid,
  Cog6ToothIcon as Cog6ToothIconSolid,
  BookOpenIcon as BookOpenIconSolid,
  TrophyIcon as TrophyIconSolid,
  ClipboardDocumentListIcon as ClipboardDocumentListIconSolid
} from '@heroicons/react/24/solid';

const SIDEBAR_COLLAPSED_KEY = 'lms.sidebarCollapsed';

interface MainLayoutProps {
  children: React.ReactNode;
}

interface NavigationItem {
  name: string;
  href: string;
  icon: React.ForwardRefExoticComponent<any>;
  iconActive: React.ForwardRefExoticComponent<any>;
  roles?: string[];
}

const navigation: NavigationItem[] = [
  {
    name: 'ダッシュボード',
    href: '/dashboard',
    icon: HomeIcon,
    iconActive: HomeIconSolid
  },
  {
    name: 'マイコース',
    href: '/my-courses',
    icon: AcademicCapIcon,
    iconActive: AcademicCapIconSolid
  },
  {
    name: '課題',
    href: '/homework',
    icon: ClipboardDocumentListIcon,
    iconActive: ClipboardDocumentListIconSolid
  },
  { 
    name: '証明書', 
    href: '/certificates', 
    icon: TrophyIcon, 
    iconActive: TrophyIconSolid 
  },
  {
    name: 'サポートチャット',
    href: '/messages',
    icon: ChatBubbleLeftRightIcon,
    iconActive: ChatBubbleLeftRightIcon
  },
  {
    name: 'Q&A',
    href: '/faq',
    icon: QuestionMarkCircleIcon,
    iconActive: QuestionMarkCircleIcon
  },
  {
    name: '設定',
    href: '/settings',
    icon: Cog6ToothIcon,
    iconActive: Cog6ToothIconSolid
  },
];

const adminNavigation: NavigationItem[] = [
  {
    name: '管理ダッシュボード',
    href: '/admin',
    icon: HomeIcon,
    iconActive: HomeIconSolid
  },
  {
    name: '生徒管理',
    href: '/admin/students',
    icon: UserGroupIcon,
    iconActive: UserGroupIconSolid
  },
  {
    name: 'コース管理',
    href: '/admin/courses',
    icon: AcademicCapIcon,
    iconActive: AcademicCapIconSolid
  },
  {
    name: '証明書管理',
    href: '/admin/certificates',
    icon: TrophyIcon,
    iconActive: TrophyIconSolid
  },
  {
    name: '学習ログ',
    href: '/admin/learning-logs',
    icon: ChartBarIcon,
    iconActive: ChartBarIconSolid
  },
  {
    name: '再生の不調',
    href: '/admin/playback-issues',
    icon: ExclamationTriangleIcon,
    iconActive: ExclamationTriangleIcon
  },
  {
    name: '受講状況',
    href: '/admin/student-progress',
    icon: ClipboardDocumentListIcon,
    iconActive: ClipboardDocumentListIconSolid
  },
  {
    name: '小テスト管理',
    href: '/admin/quizzes',
    icon: DocumentTextIcon,
    iconActive: DocumentTextIconSolid
  },
  {
    name: '添削',
    href: '/admin/essay-reviews',
    icon: QuestionMarkCircleIcon,
    iconActive: QuestionMarkCircleIcon
  },
  {
    name: '帳票・記録',
    href: '/admin/records',
    icon: DocumentTextIcon,
    iconActive: DocumentTextIconSolid
  },
  {
    name: '社労士事務所管理',
    href: '/admin/labor-consultants',
    icon: UserGroupIcon,
    iconActive: UserGroupIconSolid
  },
  {
    name: 'サポートチャット',
    href: '/admin/support',
    icon: ChatBubbleLeftRightIcon,
    iconActive: ChatBubbleLeftRightIcon
  },
  {
    name: 'システム設定',
    href: '/admin/settings',
    icon: Cog6ToothIcon,
    iconActive: Cog6ToothIconSolid
  },
];

const laborConsultantNavigation: NavigationItem[] = [
  {
    name: 'ダッシュボード',
    href: '/labor-consultant/dashboard',
    icon: HomeIcon,
    iconActive: HomeIconSolid
  },
  {
    name: '担当生徒',
    href: '/labor-consultant/students',
    icon: UserGroupIcon,
    iconActive: UserGroupIconSolid
  },
  {
    name: '学習ログ',
    href: '/labor-consultant/learning-logs',
    icon: ChartBarIcon,
    iconActive: ChartBarIconSolid
  },
  {
    name: 'テスト・添削',
    href: '/labor-consultant/tests',
    icon: ClipboardDocumentListIcon,
    iconActive: ClipboardDocumentListIconSolid
  },
  {
    name: '帳票・記録',
    href: '/labor-consultant/records',
    icon: DocumentTextIcon,
    iconActive: DocumentTextIconSolid
  },
  {
    name: '証明書',
    href: '/labor-consultant/certificates',
    icon: TrophyIcon,
    iconActive: TrophyIconSolid
  },
  {
    name: 'サポートチャット',
    href: '/labor-consultant/support',
    icon: ChatBubbleLeftRightIcon,
    iconActive: ChatBubbleLeftRightIcon
  },
];

export function MainLayout({ children }: MainLayoutProps) {
  // スマホ・タブレット：重ねて開くメニュー（既定は閉）
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // PC：左の固定メニューを閉じているか（ブラウザに記憶）
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [showNotifications, setShowNotifications] = useState(false);
  const { user, isAdmin, isLaborConsultant, signOut } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  const currentNavigation = isAdmin ? adminNavigation : isLaborConsultant ? laborConsultantNavigation : navigation;

  // 未読メッセージ数を取得
  const fetchUnreadMessages = async () => {
    if (!user?.id) return;

    try {
      if (isAdmin) {
        // 管理者の場合：自分以外（生徒）からの未読メッセージ数
        const { count } = await supabase
          .from('support_messages')
          .select('*', { count: 'exact', head: true })
          .neq('sender_id', user.id)
          .eq('is_read', false);

        setUnreadMessages(count || 0);
      } else if (isLaborConsultant) {
        // 社労士事務所の場合：担当会社の生徒からの未読メッセージ数
        // まず担当会社を取得
        const { data: assignedCompanies } = await supabase
          .from('labor_consultant_companies')
          .select('company')
          .eq('labor_consultant_id', user.id);

        if (assignedCompanies && assignedCompanies.length > 0) {
          const companies = assignedCompanies.map(ac => ac.company);

          // 担当会社の生徒を取得
          const { data: students } = await supabase
            .from('user_profiles')
            .select('id')
            .eq('role', 'student')
            .in('company', companies);

          if (students && students.length > 0) {
            const studentIds = students.map(s => s.id);

            // 生徒の会話を取得
            const { data: conversations } = await supabase
              .from('support_conversations')
              .select('id')
              .in('student_id', studentIds);

            if (conversations && conversations.length > 0) {
              const conversationIds = conversations.map(conv => conv.id);

              // 生徒からの未読メッセージ数を取得（社労士以外の sender = 生徒）
              const { count } = await supabase
                .from('support_messages')
                .select('*', { count: 'exact', head: true })
                .neq('sender_id', user.id)
                .eq('is_read', false)
                .in('conversation_id', conversationIds);

              setUnreadMessages(count || 0);
            } else {
              setUnreadMessages(0);
            }
          } else {
            setUnreadMessages(0);
          }
        } else {
          setUnreadMessages(0);
        }
      } else {
        // 生徒の場合：まず自分の会話を取得
        const { data: conversations } = await supabase
          .from('support_conversations')
          .select('id')
          .eq('student_id', user.id);

        if (conversations && conversations.length > 0) {
          const conversationIds = conversations.map(conv => conv.id);

          // 管理者からの未読メッセージ数を取得（自分以外の sender = 管理者）
          const { count } = await supabase
            .from('support_messages')
            .select('*', { count: 'exact', head: true })
            .neq('sender_id', user.id)
            .eq('is_read', false)
            .in('conversation_id', conversationIds);

          setUnreadMessages(count || 0);
        } else {
          setUnreadMessages(0);
        }
      }
    } catch (error) {
      console.error('未読メッセージ数取得エラー:', error);
    }
  };

  // 通知を取得（notifications テーブル。RLSで自分の行のみ）
  const fetchNotifications = async () => {
    if (!user?.id) return;
    try {
      const { data } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(20);
      setNotifications(data || []);
      setUnreadNotifications((data || []).filter((n: any) => !n.is_read).length);
    } catch (error) {
      console.error('通知取得エラー:', error);
    }
  };

  const markNotificationsRead = async () => {
    if (!user?.id) return;
    const unreadIds = notifications.filter((n) => !n.is_read).map((n) => n.id);
    if (unreadIds.length === 0) return;
    try {
      await supabase
        .from('notifications')
        .update({ is_read: true, read_at: new Date().toISOString() })
        .in('id', unreadIds);
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      setUnreadNotifications(0);
    } catch (error) {
      console.error('通知既読エラー:', error);
    }
  };

  useEffect(() => {
    fetchUnreadMessages();
    fetchNotifications();

    // 30秒ごとに未読メッセージ数・通知を更新
    const interval = setInterval(() => {
      fetchUnreadMessages();
      fetchNotifications();
    }, 30000); // 30秒ごとにチェック（パフォーマンス最適化）

    // メッセージ既読イベントをリッスン
    const handleMessageRead = () => {
      fetchUnreadMessages();
    };
    messageEvents.on('message-read', handleMessageRead);

    return () => {
      clearInterval(interval);
      messageEvents.off('message-read', handleMessageRead);
    };
  }, [user?.id, isAdmin, isLaborConsultant]);

  // 閉じた状態をブラウザに記憶する（PC の固定メニューのみ）
  useEffect(() => {
    try {
      setSidebarCollapsed(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1');
    } catch {
      // localStorage が使えない環境では記憶しない
    }
  }, []);

  const setCollapsed = (next: boolean) => {
    setSidebarCollapsed(next);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      // 記憶できなくても開閉はできる
    }
  };

  // ヘッダーのメニューボタン：PC は固定メニューの開閉、スマホは重ねて開く
  const handleMenuButton = () => {
    const isDesktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches;
    if (isDesktop) {
      setCollapsed(!sidebarCollapsed);
    } else {
      setSidebarOpen(true);
    }
  };

  const handleSignOut = async () => {
    await signOut();
    router.push('/auth/login');
  };

  const isActivePath = (href: string) => {
    if (href === '/dashboard' || href === '/admin') {
      return pathname === href;
    }
    return pathname.startsWith(href);
  };

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-900 flex">
      {/* Mobile sidebar backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/20 backdrop-blur-sm lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      {/* スマホ：画面の左から重ねて開く。PC：画面に固定（sticky）し、メニューの中だけスクロール。
          どちらもログアウトボタンは常に下端に見える。 */}
      <div
        id="main-sidebar"
        className={`fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col bg-white dark:bg-zinc-950 border-r border-zinc-950/10 dark:border-white/10 transform transition-transform duration-200 ease-out lg:sticky lg:top-0 lg:h-screen lg:self-start lg:translate-x-0 lg:z-30 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        } ${sidebarCollapsed ? 'lg:hidden' : ''}`}
      >
        {/* Logo section */}
        <div className="flex shrink-0 items-center gap-x-3 px-6 py-5 border-b border-zinc-950/5 dark:border-white/5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/icon-192.png"
            alt="Minova"
            className="h-10 w-10 shrink-0 rounded-lg shadow-sm"
          />
          <div className="flex flex-col">
            <span className="text-base font-semibold text-zinc-950 dark:text-white">Minova</span>
            <span className="text-xs text-zinc-500 dark:text-zinc-400">Learning Platform</span>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            className="ml-auto lg:hidden -mr-2 p-2 text-zinc-500 hover:text-zinc-600 dark:text-zinc-400 dark:hover:text-zinc-300"
            aria-label="メニューを閉じる"
            title="メニューを閉じる"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
          <button
            onClick={() => setCollapsed(true)}
            className="ml-auto hidden lg:flex -mr-2 p-2 rounded-lg text-zinc-500 hover:bg-zinc-950/5 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-300"
            aria-label="メニューを閉じる"
            title="メニューを閉じる"
          >
            <ChevronDoubleLeftIcon className="h-5 w-5" />
          </button>
        </div>

        {/* Navigation */}
        <nav className="flex min-h-0 flex-1 flex-col gap-y-1 overflow-y-auto px-4 py-4">
          {currentNavigation.map((item) => {
            const isActive = isActivePath(item.href);
            const Icon = isActive ? item.iconActive : item.icon;
            // サポートチャット項目には未読件数の赤丸バッジを表示
            const isSupportChat = ['/messages', '/admin/support', '/labor-consultant/support'].includes(item.href);
            const showUnreadBadge = isSupportChat && unreadMessages > 0;

            // ロール制限チェック
            if (item.roles && !item.roles.includes(user?.profile?.role || 'student')) {
              return null;
            }

            return (
              <Link
                key={item.name}
                href={item.href}
                className={`group relative flex items-center gap-x-3 rounded-lg px-3 py-2 text-sm font-medium transition-all ${
                  isActive
                    ? 'bg-zinc-950/5 dark:bg-white/5 text-zinc-950 dark:text-white'
                    : 'text-zinc-700 hover:bg-zinc-950/5 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white'
                }`}
                onClick={() => setSidebarOpen(false)}
              >
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${
                  isActive
                    ? 'text-zinc-950 dark:text-white'
                    : 'text-zinc-500 group-hover:text-zinc-700 dark:text-zinc-400 dark:group-hover:text-zinc-300'
                }`}>
                  <Icon className="h-4 w-4" />
                </span>
                <span className="truncate">{item.name}</span>
                {showUnreadBadge && (
                  <span className="ml-auto flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-red-500 px-1.5 text-[11px] font-bold text-white">
                    {unreadMessages > 99 ? '99+' : unreadMessages}
                  </span>
                )}
                {isActive && (
                  <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-zinc-950 dark:bg-white" />
                )}
              </Link>
            );
          })}
        </nav>

        {/* User section */}
        <div className="shrink-0 border-t border-zinc-950/5 dark:border-white/5 p-4">
          <div className="flex items-center gap-x-3 rounded-lg px-3 py-2 hover:bg-zinc-950/5 dark:hover:bg-white/5 transition-colors">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
              {user?.profile?.avatar_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={user.profile.avatar_url} alt="" className="h-full w-full object-cover" />
              ) : (
                <UserCircleIcon className="h-6 w-6 text-zinc-600 dark:text-zinc-400" />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-zinc-950 dark:text-white">
                {user?.profile?.display_name || user?.email}
              </p>
              <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                {user?.profile?.role === 'admin' ? '管理者' : user?.profile?.role === 'labor_consultant' ? '社労士事務所' : '学習者'}
              </p>
            </div>
          </div>

          {/* iOSアプリ版のダウンロード (モバイル用メニュー) */}
          {SHOW_IOS_APP_LINKS && (
            <a
              href={IOS_APP_STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setSidebarOpen(false)}
              className="lg:hidden mt-2 flex w-full items-center gap-x-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-300 dark:hover:bg-blue-900/40 transition-colors"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center">
                <DevicePhoneMobileIcon className="h-4 w-4" />
              </span>
              {/* 幅が足りないときは「iOSアプリの／ダウンロードはこちら」で改行させる */}
              <span className="leading-snug">
                <span className="inline-block">iOSアプリの</span>
                <span className="inline-block">ダウンロードはこちら</span>
              </span>
            </a>
          )}

          {/* テーマ切り替え (モバイル用) */}
          <div className="lg:hidden px-3 py-2 border-t border-zinc-950/5 dark:border-white/5 mt-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                ダークモード
              </span>
              <ThemeToggleSwitch />
            </div>
          </div>
          <button
            onClick={handleSignOut}
            className="mt-2 flex w-full items-center gap-x-3 rounded-lg px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-900/20 dark:hover:text-red-300 transition-colors"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center">
              <ArrowRightOnRectangleIcon className="h-4 w-4" />
            </span>
            <span>ログアウト</span>
          </button>
        </div>
      </div>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top header */}
        <header className="sticky top-0 z-40 flex h-16 shrink-0 items-center gap-x-4 sm:gap-x-6 border-b border-zinc-950/10 dark:border-white/10 bg-white/95 dark:bg-zinc-950/95 backdrop-blur px-4 sm:px-6">
            {/* スマホ：メニューを開く。PC：固定メニューを開く・閉じる */}
            <button
              onClick={handleMenuButton}
              className={`-ml-2 p-2 rounded-lg text-zinc-500 hover:bg-zinc-950/5 hover:text-zinc-600 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-300 ${
                sidebarCollapsed ? '' : 'lg:hidden'
              }`}
              aria-controls="main-sidebar"
              aria-expanded={sidebarOpen}
              aria-label="メニューを開く"
              title="メニューを開く"
            >
              <Bars3Icon className="h-6 w-6" />
            </button>

            <div className="flex-1" />

            <div className="flex items-center gap-x-4">
              <div className="hidden lg:flex items-center text-sm text-zinc-600 dark:text-zinc-400">
                <span>{new Date().toLocaleDateString('ja-JP', {
                  weekday: 'long',
                  month: 'short',
                  day: 'numeric'
                })}</span>
              </div>

              {/* サポートチャット */}
              <Link
                href={isAdmin ? '/admin/support' : isLaborConsultant ? '/labor-consultant/support' : '/messages'}
                className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-950/5 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-300 transition-colors"
                title="サポートチャット"
              >
                <ChatBubbleLeftRightIcon className="h-5 w-5" />
                {unreadMessages > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
                    {unreadMessages > 99 ? '99+' : unreadMessages}
                  </span>
                )}
              </Link>

              <div className="relative">
                <button
                  onClick={() => {
                    const next = !showNotifications;
                    setShowNotifications(next);
                    if (next) markNotificationsRead();
                  }}
                  className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-950/5 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-300 transition-colors"
                >
                  <BellIcon className="h-5 w-5" />
                  {unreadNotifications > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
                      {unreadNotifications > 99 ? '99+' : unreadNotifications}
                    </span>
                  )}
                </button>

                {showNotifications && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setShowNotifications(false)} />
                    <div className="absolute right-0 mt-2 w-80 max-h-96 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-lg z-50">
                      <div className="px-4 py-2 border-b border-gray-100 dark:border-gray-700 text-sm font-medium text-gray-700 dark:text-gray-200">通知</div>
                      {notifications.length === 0 ? (
                        <div className="px-4 py-6 text-sm text-gray-500 text-center">通知はありません</div>
                      ) : (
                        <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                          {notifications.map((n) => (
                            <li key={n.id} className="px-4 py-3">
                              <div className="text-sm font-medium text-gray-900 dark:text-gray-100">{n.title}</div>
                              <div className="text-xs text-gray-600 dark:text-gray-300 mt-0.5 whitespace-pre-wrap">{n.message}</div>
                              <div className="text-[10px] text-gray-400 mt-1">{new Date(n.created_at).toLocaleString('ja-JP')}</div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </>
                )}
              </div>

              <ThemeToggleSwitch />

              <div className="flex items-center gap-x-3">
                <span className="hidden lg:block text-sm font-medium text-zinc-950 dark:text-white">
                  {user?.profile?.display_name || 'ユーザー'}
                </span>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                  {user?.profile?.avatar_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={user.profile.avatar_url} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <UserCircleIcon className="h-5 w-5 text-zinc-600 dark:text-zinc-400" />
                  )}
                </span>
              </div>
            </div>
        </header>

        {/* Page content */}
        <main className="flex-1 min-w-0 p-4 sm:p-6 bg-zinc-50 dark:bg-zinc-900">
          {children}
        </main>
      </div>
    </div>
  );
}