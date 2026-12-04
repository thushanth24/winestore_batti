import { useEffect, useRef, useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { requestAppUpdate } from '@/lib/appUpdater';

type UpdateState = 'idle' | 'checking' | 'up-to-date' | 'updating' | 'error';

interface AppUpdateButtonProps {
  hasUnsavedWork?: boolean;
  className?: string;
}

export function AppUpdateButton({ hasUnsavedWork = false, className }: AppUpdateButtonProps) {
  const [state, setState] = useState<UpdateState>('idle');
  const resetTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (resetTimer.current) window.clearTimeout(resetTimer.current);
  }, []);

  const resetLater = () => {
    if (resetTimer.current) window.clearTimeout(resetTimer.current);
    resetTimer.current = window.setTimeout(() => setState('idle'), 3_000);
  };

  const handleUpdate = async () => {
    if (hasUnsavedWork && !window.confirm(
      'A sale or form is currently open. Updating will reload this screen. Finish or clear it first, or select OK to continue.'
    )) return;

    setState('checking');
    try {
      const result = await requestAppUpdate();
      if (result === 'unsupported') {
        setState('error');
      } else {
        setState(result);
      }
      if (result !== 'updating') resetLater();
    } catch {
      setState('error');
      resetLater();
    }
  };

  const checking = state === 'checking' || state === 'updating';
  const label = state === 'checking'
    ? 'Checking...'
    : state === 'updating'
      ? 'Updating...'
      : state === 'up-to-date'
        ? 'Up to date'
        : state === 'error'
          ? 'Try update again'
          : 'Update App';

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={className}
      onClick={() => void handleUpdate()}
      disabled={checking}
      title="Check for and install the latest WineStore release"
    >
      {state === 'up-to-date'
        ? <Check className="mr-1.5 h-4 w-4" />
        : <RefreshCw className={`mr-1.5 h-4 w-4 ${checking ? 'animate-spin' : ''}`} />}
      {label}
    </Button>
  );
}

