import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { Check, TriangleAlert } from 'lucide-react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';

type Request = {
  label: string;
  description?: string;
  destructive: boolean;
  target: HTMLFormElement | HTMLButtonElement;
  opener: HTMLElement | null;
  run: () => void;
};

export function DashboardConfirmation({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request | null>(null);
  const [open, setOpen] = useState(false);
  const pending = useRef<Request | null>(null);
  const accepted = useRef(false);
  const replaying = useRef<Request['target'] | null>(null);
  const restoreTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (restoreTimer.current !== null) window.clearTimeout(restoreTimer.current);
    pending.current = null;
  }, []);

  function prompt(source: HTMLElement, target: Request['target'], opener: HTMLElement | null, run: Request['run']) {
    if (pending.current) return;
    const label = source.dataset.confirmAction?.trim();
    if (!label) return;
    const next = {
      label, description: source.dataset.confirmDescription,
      destructive: source.dataset.confirmVariant === 'destructive',
      target, opener, run,
    };
    accepted.current = false;
    pending.current = next;
    setRequest(next);
    setOpen(true);
  }

  function captureSubmit(event: FormEvent<HTMLDivElement>) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || replaying.current === form || !form.dataset.confirmAction?.trim()) return;
    const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
    event.preventDefault();
    event.stopPropagation();
    const opener = submitter ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    prompt(form, form, opener, () => {
      if (submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement) {
        if (submitter.form === form && !submitter.disabled) form.requestSubmit(submitter);
      } else {
        form.requestSubmit();
      }
    });
  }

  function captureClick(event: MouseEvent<HTMLDivElement>) {
    const target = event.target instanceof Element ? event.target.closest('button[data-confirm-action]') : null;
    if (!(target instanceof HTMLButtonElement) || replaying.current === target || !target.dataset.confirmAction?.trim()) return;
    event.preventDefault();
    event.stopPropagation();
    prompt(target, target, target, () => target.click());
  }

  function finish(event: Event) {
    event.preventDefault();
    const action = pending.current;
    pending.current = null;
    setRequest(null);
    if (!action) return;
    const proceed = accepted.current;
    restoreTimer.current = window.setTimeout(() => {
      restoreTimer.current = null;
      if (!action.target.isConnected) return;
      action.opener?.focus({ preventScroll: true });
      if (!proceed) return;
      replaying.current = action.target;
      try {
        action.run();
      } finally {
        replaying.current = null;
      }
    });
  }

  const Icon = request?.destructive ? TriangleAlert : Check;
  return (
    <div className="contents" onClickCapture={captureClick} onSubmitCapture={captureSubmit}>
      {children}
      <AlertDialog open={open} onOpenChange={setOpen}>
        {request && (
          <AlertDialogContent className="w-[calc(100%-2rem)] max-w-[26rem] gap-0 overflow-hidden rounded-2xl p-0 shadow-2xl"
            onCloseAutoFocus={finish}>
            <AlertDialogHeader className="space-y-2.5 px-5 pb-5 pt-6 text-left sm:px-6">
              <div className={cn('mb-1 grid size-11 place-items-center rounded-xl ring-1 ring-inset',
                request.destructive ? 'bg-destructive/10 text-destructive ring-destructive/15' : 'bg-primary/10 text-primary ring-primary/15')}>
                <Icon size={21} strokeWidth={2} aria-hidden="true" />
              </div>
              <AlertDialogTitle className="text-xl leading-tight tracking-tight">{request.label}?</AlertDialogTitle>
              <AlertDialogDescription className="leading-6">
                {request.description ?? 'This change will be saved to WineStore.'}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="grid grid-cols-2 gap-2 border-t bg-muted/35 px-5 py-4 sm:flex sm:space-x-0 sm:px-6">
              <AlertDialogCancel className="mt-0 h-auto min-h-10 whitespace-normal px-3">
                {request.destructive ? 'Go back' : 'Cancel'}
              </AlertDialogCancel>
              <AlertDialogAction
                className={cn('h-auto min-h-10 whitespace-normal px-3 text-center', request.destructive &&
                  'bg-destructive text-destructive-foreground shadow-none hover:bg-destructive/90')}
                onClick={() => { accepted.current = true; }}>
                {request.label}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </div>
  );
}
