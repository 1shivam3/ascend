import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const root = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Form Coach — Streamlined Video Upload Architecture & Isolation', () => {
  const useFormCoachSrc = readSrc('src/features/form-coach/hooks/useFormCoach.ts');
  const modalSrc = readSrc('src/features/form-coach/components/FormCoachModal.tsx');
  const homeSrc = readSrc('src/components/HomePage.tsx');

  it('useFormCoach provides focused video analysis state machine without camera streams', () => {
    // 5 simple states (D4 added the terminal 'no-tracking' state)
    // D6: the union gained 'not-squat' — a tracked movement that is
    // positively a different pattern (hip hinge) ends there, unsaved.
    // Auto-detect (2026-11-05): 'not-squat' is replaced by 'unsupported'
    // — with a deadlift analyzer shipped, a hinge is routed and graded,
    // and the decline outcome now covers any movement that detection
    // cannot confidently identify (unknown / insufficient evidence /
    // preset mismatch), still unsaved.
    expect(useFormCoachSrc).toContain("export type FormCoachState = 'select' | 'analyzing' | 'report' | 'no-tracking' | 'unsupported' | 'error';");

    // Video analysis actions
    expect(useFormCoachSrc).toContain('const analyzeVideo = useCallback');
    expect(useFormCoachSrc).toContain('const completeAnalysis = useCallback');
    expect(useFormCoachSrc).toContain('const reset = useCallback');
    expect(useFormCoachSrc).toContain('setProgressPercent(');
    expect(useFormCoachSrc).toContain('URL.createObjectURL(file)');
    expect(useFormCoachSrc).toContain('URL.revokeObjectURL(');

    // Guaranteed ZERO live camera controllers or getUserMedia
    expect(useFormCoachSrc).not.toContain('navigator.mediaDevices.getUserMedia');
    expect(useFormCoachSrc).not.toContain('CameraController');
    expect(useFormCoachSrc).not.toContain('switchCamera');
  });

  it('useFormCoach manages video playback events and transitions automatically to report', () => {
    expect(useFormCoachSrc).toContain("video.addEventListener('ended', handleEnded)");
    expect(useFormCoachSrc).toContain("video.addEventListener('timeupdate', handleTimeUpdate)");
    expect(useFormCoachSrc).toContain("setState('report')");
    expect(useFormCoachSrc).toContain('FormSessionRepository.saveSession(sessionSummary)');
  });

  it('FormCoachModal renders uncomplicated drag-and-drop video upload and report flow', () => {
    // Select state upload zone
    expect(modalSrc).toContain('onDrop={handleDrop}');
    expect(modalSrc).toContain('onDragOver={handleDragOver}');
    expect(modalSrc).toContain('type="file"');
    expect(modalSrc).toContain('accept="video/mp4,video/quicktime,video/webm,video/*"');
    expect(modalSrc).toContain('Upload Workout Video');

    // Analyzing state
    expect(modalSrc).toContain("state === 'analyzing'");
    // Auto-detect: the analyzing header is exercise-neutral (the lift
    // is not known until detection concludes) and i18n-backed.
    expect(modalSrc).toContain("t('formCoach.analyzingTitle')");
    expect(modalSrc).toContain('View Report Now');

    // Report state
    expect(modalSrc).toContain("state === 'report'");
    expect(modalSrc).toContain('<FormSessionSummaryModal');

    // 100% on-device privacy (audit phase 2, P2-5: the callout copy
    // moved into the i18n dictionary — the modal renders
    // formCoach.privacyLead/privacyLine via t(), and the privacy line
    // no longer mentions WebAssembly; en.ts carries the copy itself).
    expect(modalSrc).toContain("t('formCoach.privacyLine')");
    expect(modalSrc).not.toContain('using WebAssembly');
    const enSrc = readSrc('src/lib/i18n/en.ts');
    // Batch 13D (P2-L3): '100% On-Device & Private' overclaimed —
    // summaries join AI coach-chat context and the model downloads
    // on first use; lead + line now disclose both.
    expect(enSrc).toContain('On-Device Video Analysis');
    expect(enSrc).toContain('Your video is analyzed on your phone and never uploaded.');
    expect(enSrc).toContain('summaries are included in its context');
    expect(enSrc).toContain('about 28 MB');
    expect(modalSrc).not.toContain('CameraSetupGuide');
    expect(modalSrc).not.toContain('LiveAnalysisHUD');
  });

  it('HomePage surfaces Form Check in Quick Actions and wires lazy FormCoachModal', () => {
    expect(homeSrc).toContain("t('home.formCheck')");
    expect(homeSrc).toContain('setIsFormCoachOpen(true)');
    expect(homeSrc).toContain('const [isFormCoachOpen, setIsFormCoachOpen] = useState(false);');
    expect(homeSrc).toContain('const FormCoachModal = dynamic');
    expect(homeSrc).toContain('<FormCoachModal');
  });
});
