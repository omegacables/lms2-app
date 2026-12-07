'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * 横に長い表の「上」にもスクロールバーを出すための入れ物。
 * 表の下端のスクロールバーだけだと、縦に長い一覧では一番下まで行かないと横に動かせないため、
 * 上部に同じ幅のスクロールバーを置いて表と同期させる。上部のバーはヘッダーの下に貼り付く（sticky）。
 * 表が横にはみ出さないときは上部のバーを出さない。
 */
export function TopScrollContainer({
  children,
  className = '',
  stickyTopClassName = 'top-16',
}: {
  children: React.ReactNode;
  className?: string;
  /** 上部バーを貼り付ける位置（既定はヘッダー h-16 の直下） */
  stickyTopClassName?: string;
}) {
  const topRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [scrollWidth, setScrollWidth] = useState(0);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => {
      setScrollWidth(body.scrollWidth);
      setOverflowing(body.scrollWidth > body.clientWidth + 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(body);
    if (body.firstElementChild) ro.observe(body.firstElementChild);
    // 行の増減で表の幅が変わることもあるので中身の変化も見る
    const mo = new MutationObserver(measure);
    mo.observe(body, { childList: true, subtree: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, []);

  // 上部バーが出た直後に位置を合わせる
  useEffect(() => {
    if (overflowing && topRef.current && bodyRef.current) {
      topRef.current.scrollLeft = bodyRef.current.scrollLeft;
    }
  }, [overflowing]);

  // 相手と位置が違うときだけ合わせる（ほぼ同じ位置なら何もしないので往復しない。高解像度画面の端数も吸収）
  const onTopScroll = () => {
    const top = topRef.current;
    const body = bodyRef.current;
    if (top && body && Math.abs(body.scrollLeft - top.scrollLeft) >= 1) body.scrollLeft = top.scrollLeft;
  };

  const onBodyScroll = () => {
    const top = topRef.current;
    const body = bodyRef.current;
    if (top && body && Math.abs(top.scrollLeft - body.scrollLeft) >= 1) top.scrollLeft = body.scrollLeft;
  };

  return (
    <div className={className}>
      <div
        ref={topRef}
        onScroll={onTopScroll}
        aria-hidden="true"
        className={`sticky ${stickyTopClassName} z-20 overflow-x-auto overflow-y-hidden bg-white dark:bg-neutral-900 border-b border-gray-100 dark:border-neutral-800 ${
          overflowing ? '' : 'hidden'
        }`}
      >
        <div style={{ width: scrollWidth, height: 1 }} />
      </div>
      <div ref={bodyRef} onScroll={onBodyScroll} className="overflow-x-auto">
        {children}
      </div>
    </div>
  );
}
