import { LoaderCircle, type LucideIcon, TriangleAlert } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { errorText } from "./api";
import { t } from "./strings";

const LOOK = {
  primary: "bg-(--color-accent-solid) text-white hover:brightness-110",
  plain: "bg-(--color-surface-3) hover:bg-(--pill)",
  quiet: "hover:bg-(--color-surface-2)",
  danger: "text-(--bad) hover:bg-(--color-bad-soft)",
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  look?: keyof typeof LOOK;
  icon?: ReactNode;
  busy?: boolean;
}

export function Button({ look = "plain", icon, busy, children, className, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={`inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${LOOK[look]} ${className ?? ""}`}
    >
      {busy ? <Spinner /> : icon}
      {children}
    </button>
  );
}

/** A button that is only an icon: `label` is its name and its tooltip. */
export function IconButton({
  label,
  children,
  danger,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; danger?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={`grid size-9 shrink-0 place-items-center rounded-full transition hover:bg-(--pill) disabled:opacity-40 ${danger ? "text-(--bad)" : "text-(--muted) hover:text-(--text)"}`}
    >
      {children}
    </button>
  );
}

export function Spinner() {
  return <LoaderCircle size={16} className="animate-spin" aria-hidden />;
}

export function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div role="alert" className="card flex flex-wrap items-center gap-3 px-4 py-3">
      <TriangleAlert size={18} className="shrink-0 text-(--warn)" aria-hidden />
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {action}
    </div>
  );
}

/** A modal window. It is open while it is rendered; `onClose` must stop rendering it. */
export function Dialog({
  title,
  onClose,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <h1 id={id} className="px-5 pt-5 pb-3 text-lg font-semibold break-words">
        {title}
      </h1>
      <div className="min-h-0 flex-1 overflow-y-auto px-5">{children}</div>
      <div className="flex flex-wrap justify-end gap-2 p-5">{footer}</div>
    </dialog>
  );
}

export function Confirm({
  title,
  body,
  yes,
  onYes,
  onClose,
}: {
  title: string;
  body: string;
  yes: string;
  onYes: () => Promise<unknown>;
  onClose: () => void;
}) {
  const action = useAction();
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button autoFocus onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            look="danger"
            busy={action.busy}
            onClick={() => action.run(async () => (await onYes(), onClose()))}
          >
            {yes}
          </Button>
        </>
      }
    >
      <p className="text-(--muted)">{body}</p>
      <ActionError text={action.error} />
    </Dialog>
  );
}

export function ActionError({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="alert" className="mt-3 break-words text-(--bad)">
      {text}
    </p>
  );
}

/** Runs one thing at a time and keeps why it failed. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (what: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await what();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

export function Field({
  label,
  hint,
  ...rest
}: { label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="mb-4">
      <label htmlFor={id} className="mb-1 block font-medium">
        {label}
      </label>
      <input
        id={id}
        className="field"
        autoComplete="off"
        spellCheck={false}
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...rest}
      />
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-(--muted)">
          {hint}
        </p>
      )}
    </div>
  );
}

export function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="flex min-h-8 items-center gap-2">
      <input
        type="checkbox"
        className="size-4 accent-(--color-accent-solid)"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

const TONE = {
  good: "text-(--good)",
  warn: "text-(--warn)",
  bad: "text-(--bad)",
  idle: "text-(--muted)",
};
export type Tone = keyof typeof TONE;

export function Dot({ light }: { light: Tone }) {
  return (
    <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full bg-current ${TONE[light]}`} />
  );
}

/** A short status in a tinted pill. */
export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${TONE[tone]}`}
      style={{ background: "color-mix(in srgb, currentColor 14%, transparent)" }}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}

/** A screen: its icon in a round tile, the large title, one line on what it is for, its actions. */
export function Page({
  icon: Icon,
  title,
  about,
  actions,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  about?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="app-page">
      <header className="mb-7">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            {Icon && (
              <span className="card grid size-10 shrink-0 place-items-center rounded-full! text-(--accent)">
                <Icon size={18} aria-hidden />
              </span>
            )}
            <h1 className="min-w-0 text-[1.75rem] leading-[1.1] font-bold tracking-[-0.03em] [overflow-wrap:anywhere] sm:text-[2.25rem]">
              {title}
            </h1>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        {about && <p className="mt-2 max-w-3xl leading-relaxed text-(--muted)">{about}</p>}
      </header>
      {children}
    </div>
  );
}

export function Card({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <section className="card p-4 sm:p-5">
      <h2 className="mb-3 flex items-center gap-2 text-[0.9375rem] font-semibold tracking-[-0.01em]">
        {Icon && <Icon size={16} aria-hidden className="shrink-0 text-(--accent)" />}
        {title}
      </h2>
      {children}
    </section>
  );
}

/** A name and its value on one line. */
export function Metric({ label, value, tone }: { label: string; value: ReactNode; tone?: Tone }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="metric-row">
      <span className="text-(--muted)">{label}</span>
      <span className={`min-w-0 truncate text-end font-medium ${tone ? TONE[tone] : ""}`}>{value}</span>
    </div>
  );
}
