"use client";

import React, { useRef, useState, useEffect, useMemo } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { useStore } from '@/lib/store';
import { isSetCompleted } from '@/lib/types';
import { calculateDOTS, getDOTSClassification, getBigThreeStats } from '@/lib/dots';
import { X, Share2, Download, MessageCircle, Trophy, Flame, Dumbbell, Sparkles } from 'lucide-react';
import { useToast } from './ui/Toast';
import { getWeekRange, parseLocalDate, formatNumber, formatDateShort, getLocalTodayStr } from '@/lib/formatters';
import { selectWeeklyRecapPRs } from '@/lib/weekly-recap';
import { calculateWorkoutVolumeKg } from '@/lib/volume';
import { useTranslation } from '@/lib/i18n';
import { kgToLbs } from '@/lib/units';
import { exportFile } from '@/lib/export-file';

interface WeeklyRecapModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function WeeklyRecapModal({ isOpen, onClose }: WeeklyRecapModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const profile = useStore((state) => state.profile);
  const workouts = useStore((state) => state.workouts);
  const prs = useStore((state) => state.prs);
  const { t } = useTranslation();
  const toast = useToast();

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  // Calculate past 7 days stats
  const weeklyStats = useMemo(() => {
    // Calendar week: Monday to Sunday (not a rolling 7-day window).
    const { start: weekStartStr, end: weekEndStr } = getWeekRange(new Date());
    const monday = parseLocalDate(weekStartStr);
    const sunday = parseLocalDate(weekEndStr);

    const thisWeekWorkouts = workouts.filter((w) => {
      const dStr = (w.date || '').split('T')[0];
      return dStr >= weekStartStr && dStr <= weekEndStr;
    });

    // Final-cert D-2: volume is the canonical DI-05 definition
    // (calculateWorkoutVolumeKg — lbs→kg conversion + bodyweight load),
    // not an ad-hoc raw weight×reps sum. The old loop showed 1000 "KG"
    // for a 100 lbs × 10 set (canonical: 453.6 kg) and 0 for all
    // bodyweight work. The stored/displayed number is converted from
    // the canonical kg result into the profile unit, so the unit label
    // beside it (canvas + share text) stays honest.
    let totalVolumeKg = 0;
    let totalSets = 0;

    for (const w of thisWeekWorkouts) {
      totalVolumeKg += calculateWorkoutVolumeKg(w, profile?.bodyweightKg);
      for (const ex of w.exercises) {
        for (const set of ex.sets) {
          if (!isSetCompleted(set)) continue;
          totalSets += 1;
        }
      }
    }
    const totalVolume = profile?.unit === 'lbs' ? kgToLbs(totalVolumeKg) : totalVolumeKg;

    // Recent PRs this calendar week (Mon–Sun). F8 (certification):
    // selection lives in lib/weekly-recap — baselines excluded by the
    // PR page's own rule (flag OR 'Baseline' notes; the finish flow
    // never sets the flag), the headline count is the true number of
    // new records, and highlights are the best record per exercise so
    // a superseding all-time PR replaces the set it beat.
    const { count: newPRsCount, highlights: recentPRs } = selectWeeklyRecapPRs(
      prs,
      weekStartStr,
      weekEndStr
    );

    // Big 3 lifts for DOTS (FUNC-98: BEST canonical record per lift
    // via getBigThreeStats — first substring match understated DOTS
    // and counted variants).
    const big3 = getBigThreeStats(prs);
    const squatPR = big3.squatMax;
    const benchPR = big3.benchMax;
    const deadliftPR = big3.deadliftMax;
    const totalBig3 = big3.totalKg;

    // SIM-P1-07: DOTS is defined only for a full S/B/D total — a
    // partial total must not produce a DOTS number.
    const dotsScore = profile?.bodyweightKg && squatPR > 0 && benchPR > 0 && deadliftPR > 0
      ? calculateDOTS(profile.bodyweightKg, totalBig3, profile.gender || 'male')
      : 0;

    const classification = getDOTSClassification(dotsScore);

    return {
      workoutsCount: thisWeekWorkouts.length,
      totalVolume: Math.round(totalVolume),
      totalSets,
      recentPRs,
      newPRsCount,
      totalBig3: Math.round(totalBig3),
      dotsScore: Math.round(dotsScore),
      tier: classification.tier,
      dateRange: `${formatDateShort(getLocalTodayStr(monday), 'en-US')} – ${formatDateShort(getLocalTodayStr(sunday), 'en-US')}`,
    };
  }, [workouts, prs, profile]);

  // ── Canvas helpers ─────────────────────────────────────────────────────
  function roundRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ) {
    ctx.beginPath();
    if (typeof (ctx as any).roundRect === 'function') {
      (ctx as any).roundRect(x, y, w, h, r);
    } else {
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }
  }

  function drawText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    font: string,
    color: string,
    align: CanvasTextAlign = 'center',
    maxWidth?: number
  ) {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, x, y, maxWidth);
  }

  // Generate the Canvas graphic (1080x1350 vertical high-res card)
  useEffect(() => {
    if (!isOpen) return;

    setIsGenerating(true);
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = 1080;
    const height = 1350;
    canvas.width = width;
    canvas.height = height;

    const ACCENT = '#f97316';
    const ACCENT_SOFT = 'rgba(249, 115, 22, 0.55)';
    const INK = '#fafafa';
    const MUTED = '#a1a1aa';
    const FAINT = '#71717a';

    // ── 1. Background: deep charcoal diagonal gradient + orange glow ──
    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, '#17171c');
    bgGrad.addColorStop(0.45, '#0e0e12');
    bgGrad.addColorStop(1, '#070709');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Orange radial glow, top-right
    const glow = ctx.createRadialGradient(880, 180, 40, 880, 180, 620);
    glow.addColorStop(0, 'rgba(249, 115, 22, 0.28)');
    glow.addColorStop(0.55, 'rgba(249, 115, 22, 0.06)');
    glow.addColorStop(1, 'rgba(249, 115, 22, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    // Diagonal accent stripes (top-left, clipped)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, 560);
    ctx.clip();
    ctx.fillStyle = 'rgba(249, 115, 22, 0.10)';
    for (let i = 0; i < 3; i++) {
      ctx.save();
      ctx.translate(-140 + i * 90, 0);
      ctx.rotate(Math.PI / 7);
      ctx.fillRect(0, -300, 34, 900);
      ctx.restore();
    }
    ctx.restore();

    // Subtle dot texture on lower half
    ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
    for (let y = 700; y < height; y += 46) {
      for (let x = 60; x < width; x += 46) {
        ctx.beginPath();
        ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // ── 2. Header: brand + recap label ──
    drawText(ctx, 'ASCEND', width / 2, 150, '900 84px system-ui, sans-serif', INK);
    // Orange underline bar
    ctx.fillStyle = ACCENT;
    roundRectPath(ctx, width / 2 - 130, 172, 260, 8, 4);
    ctx.fill();
    drawText(ctx, t('recap.cardTitle'), width / 2, 226, '700 30px system-ui, sans-serif', MUTED);
    drawText(ctx, weeklyStats.dateRange.toUpperCase(), width / 2, 268, '600 24px ui-monospace, monospace', FAINT);

    // ── 3. Athlete name + tier pill ──
    const athleteName = (profile?.name || t('recap.athlete')).toUpperCase();
    drawText(ctx, athleteName, width / 2, 348, '800 44px system-ui, sans-serif', INK, 'center', 900);
    // QA-hardening R4: the pill names the system — this is the
    // strength tier (DOTS-based), not the XP level.
    const tierText = weeklyStats.dotsScore > 0
      ? `${t('recap.strengthTier')}: ${weeklyStats.tier} · ${weeklyStats.dotsScore} DOTS`
      : `${t('recap.strengthTier')}: ${weeklyStats.tier}`;
    ctx.font = '700 22px ui-monospace, monospace';
    const tierW = ctx.measureText(tierText).width + 56;
    ctx.fillStyle = 'rgba(249, 115, 22, 0.14)';
    ctx.strokeStyle = ACCENT_SOFT;
    ctx.lineWidth = 2;
    roundRectPath(ctx, width / 2 - tierW / 2, 372, tierW, 52, 26);
    ctx.fill();
    ctx.stroke();
    drawText(ctx, tierText, width / 2, 407, '700 22px ui-monospace, monospace', ACCENT);

    // ── 4. Hero: giant total volume ──
    const unit = profile?.unit || 'kg';
    // Phase 4, Task 4.8 (P3-1): volume reads in the profile unit
    // with grouped thousands ("1,200") — the unit label is drawn
    // right below. The old "1.2t" tonnes shorthand (kg mode only)
    // disagreed with the share text and with Fuel's kg figures.
    const heroValue = formatNumber(weeklyStats.totalVolume);
    drawText(ctx, heroValue, width / 2, 640, '900 200px system-ui, sans-serif', INK);
    drawText(ctx, `${t('recap.totalVolume')} · ${unit.toUpperCase()}`, width / 2, 690, '700 26px ui-monospace, monospace', MUTED);

    // ── 5. Stat tiles: sessions / sets / streak proxy (PR count) ──
    const tiles = [
      { value: `${weeklyStats.workoutsCount}`, label: weeklyStats.workoutsCount === 1 ? t('recap.session') : t('recap.sessions') },
      { value: `${weeklyStats.totalSets}`, label: weeklyStats.totalSets === 1 ? t('recap.set') : t('recap.sets') },
      { value: `${weeklyStats.newPRsCount}`, label: weeklyStats.newPRsCount === 1 ? t('recap.newPr') : t('recap.newPrs') },
    ];
    const tileW = 300;
    const tileH = 150;
    const gap = 30;
    const tilesTotalW = tiles.length * tileW + (tiles.length - 1) * gap;
    const tilesX0 = (width - tilesTotalW) / 2;
    const tilesY = 740;
    tiles.forEach((t, i) => {
      const x = tilesX0 + i * (tileW + gap);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
      ctx.lineWidth = 2;
      roundRectPath(ctx, x, tilesY, tileW, tileH, 22);
      ctx.fill();
      ctx.stroke();
      // Accent top notch
      ctx.fillStyle = ACCENT;
      roundRectPath(ctx, x + tileW / 2 - 40, tilesY, 80, 6, 3);
      ctx.fill();
      drawText(ctx, t.value, x + tileW / 2, tilesY + 88, '900 64px system-ui, sans-serif', INK);
      drawText(ctx, t.label, x + tileW / 2, tilesY + 122, '700 20px ui-monospace, monospace', MUTED);
    });

    // ── 6. Weekly highlights (PRs) ──
    const hlY = 990;
    drawText(ctx, t('recap.highlights'), 90, hlY, '800 28px system-ui, sans-serif', INK, 'left');
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(90, hlY + 18);
    ctx.lineTo(width - 90, hlY + 18);
    ctx.stroke();

    if (weeklyStats.recentPRs.length > 0) {
      weeklyStats.recentPRs.forEach((pr, idx) => {
        const rowY = hlY + 70 + idx * 72;
        // Row card
        ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
        ctx.strokeStyle = 'rgba(249, 115, 22, 0.30)';
        ctx.lineWidth = 1.5;
        roundRectPath(ctx, 90, rowY - 42, width - 180, 64, 16);
        ctx.fill();
        ctx.stroke();
        // Gold dot
        ctx.fillStyle = ACCENT;
        ctx.beginPath();
        ctx.arc(128, rowY - 10, 10, 0, Math.PI * 2);
        ctx.fill();
        drawText(ctx, pr.exercise, 156, rowY - 2, '700 26px system-ui, sans-serif', INK, 'left', 560);
        drawText(
          ctx,
          `${profile?.unit === 'lbs' ? pr.weightLbs : pr.weightKg} ${unit} × ${pr.reps}`,
          width - 120,
          rowY - 2,
          '800 26px ui-monospace, monospace',
          ACCENT,
          'right'
        );
      });
    } else {
      drawText(
        ctx,
        t('recap.quote'),
        width / 2,
        hlY + 90,
        'italic 400 26px system-ui, sans-serif',
        MUTED
      );
    }

    // ── 7. Footer: brand seal ──
    ctx.fillStyle = ACCENT;
    roundRectPath(ctx, width / 2 - 200, 1236, 400, 4, 2);
    ctx.fill();
    drawText(ctx, t('recap.trackedWith'), width / 2, 1280, '800 24px ui-monospace, monospace', 'rgba(249, 115, 22, 0.95)');
    drawText(ctx, 'ascendtonext.vercel.app', width / 2, 1312, '500 20px ui-monospace, monospace', FAINT);

    // Convert to Image URL
    try {
      const url = canvas.toDataURL('image/png');
      setImagePreviewUrl(url);
    } catch (e) {
      console.error('WeeklyRecapModal: recap image render failed:', e);
    }
    setIsGenerating(false);
  }, [isOpen, weeklyStats, profile, t]);

  const handleDownload = async () => {
    if (!imagePreviewUrl || !canvasRef.current) return;
    // Native: share sheet via exportFile (a.download no-ops in the
    // Android WebView — AND-8). Toast only on real success.
    const blob = await new Promise<Blob | null>((resolve) =>
      canvasRef.current?.toBlob(resolve, 'image/png'),
    );
    if (!blob) return;
    const res = await exportFile({
      // FUNC-98: local date in the filename, not UTC.
      filename: `ASCEND_Weekly_Recap_${getLocalTodayStr()}.png`,
      data: blob,
      mimeType: 'image/png',
    });
    if (res.ok) {
      toast.success(t('recap.downloadedMsg'), t('recap.cardSaved'));
    } else if (!res.cancelled) {
      toast.error(t('settings.exportErrorMsg'), t('settings.exportErrorTitle'));
    }
  };

  const handleShareWhatsApp = async () => {
    const text =
      `*ASCEND — ${t('recap.shareTitle')}*\n` +
      `• *${t('recap.shareVolume')}*: ${formatNumber(weeklyStats.totalVolume)} ${profile?.unit || 'kg'}\n` +
      `• *${t('recap.shareWorkouts')}*: ${weeklyStats.workoutsCount} ${weeklyStats.workoutsCount === 1 ? t('recap.sessionWord') : t('recap.sessionsWord')} (${weeklyStats.totalSets} ${weeklyStats.totalSets === 1 ? t('recap.setWord') : t('recap.setsWord')})\n` +
      (weeklyStats.dotsScore > 0 ? `• *${t('recap.shareDots')}*: ${weeklyStats.dotsScore} (${weeklyStats.tier})\n` : '') +
      `\n${t('recap.shareTracked')}\nhttps://ascendtonext.vercel.app/`;

    // FUNC-98: share cancel is a user choice (no fallback, no
    // unhandled rejection); other failures fall back to WhatsApp;
    // window.open carries noopener and a blocked popup is surfaced.
    const openWhatsApp = () => {
      const opened = window.open(
        `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`,
        '_blank',
        'noopener,noreferrer',
      );
      if (!opened) toast.error(t('recap.shareFailed'), t('toast.titleError'));
    };

    if (typeof navigator !== 'undefined' && (navigator as any).share && canvasRef.current) {
      try {
        const blob = await new Promise<Blob | null>((resolve) =>
          canvasRef.current?.toBlob(resolve, 'image/png'),
        );
        if (blob && (navigator as any).canShare) {
          const file = new File([blob], 'ascend-weekly-recap.png', { type: 'image/png' });
          if ((navigator as any).canShare({ files: [file] })) {
            await (navigator as any).share({
              title: t('recap.shareTitle'),
              text,
              files: [file],
            });
            toast.success(t('recap.sharedMsg'), t('recap.sharedTitle'));
            return;
          }
        }
        openWhatsApp();
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return; // user cancelled
        openWhatsApp();
        return;
      }
    }

    openWhatsApp();
  };

  if (!isOpen) return null;

  return (
    <div ref={modalRef} {...dialogProps} className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content max-w-sm w-full p-4 space-y-3.5"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border/70 pb-2.5">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-accent/15 flex items-center justify-center text-accent">
              <Trophy className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-sm text-text-primary leading-tight">
                {t('recap.modalTitle')}
              </h3>
              <p className="text-xs text-text-muted font-mono">{t('recap.modalSubtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-secondary transition-colors cursor-pointer"
          aria-label={t('common.close')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Hidden Canvas used for high-res rendering */}
        <canvas ref={canvasRef} className="hidden" />

        {/* Card Live Preview */}
        <div className="rounded-xl overflow-hidden border border-border/80 shadow-md w-fit mx-auto">
          {imagePreviewUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={imagePreviewUrl}
              alt={t('recap.previewAlt')}
              decoding="async"
              className="block h-auto max-h-[380px] w-auto max-w-full"
            />
          ) : (
            <div className="h-64 min-w-[220px] flex flex-col items-center justify-center text-text-muted text-xs font-mono gap-2">
              <Sparkles className="w-5 h-5 text-accent animate-spin" />
              <span>{t('recap.generating')}</span>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            onClick={handleShareWhatsApp}
            className="py-2.5 min-h-[44px] rounded-xl bg-brand-whatsapp hover:bg-brand-whatsappHover text-black font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-md active:scale-95"
          >
            <MessageCircle className="w-4 h-4" />
            <span>{t('recap.shareWhatsapp')}</span>
          </button>

          <button
            type="button"
            onClick={handleDownload}
            className="py-2.5 min-h-[44px] rounded-xl bg-bg-secondary hover:bg-accent/15 border border-border hover:border-accent/50 text-text-primary hover:text-accent-text font-bold text-xs flex items-center justify-center gap-1.5 transition-all active:scale-95"
          >
            <Download className="w-4 h-4 text-accent" />
            <span>{t('recap.saveImage')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
