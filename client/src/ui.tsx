import { LoaderCircle, TriangleAlert } from "lucide-react";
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
  primary: "bg-(--accent-fill) text-white hover:brightness-110",
  plain: "bg-(--pill) hover:brightness-110",
  quiet: "hover:bg-(--hover)",
  danger: "bg-(--pill) text-(--bad) hover:brightness-110",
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
      className={`inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-full px-4 py-1.5 font-medium disabled:opacity-50 ${LOOK[look]} ${className ?? ""}`}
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
      className={`grid size-9 shrink-0 place-items-center rounded-lg transition hover:bg-(--pill) disabled:opacity-40 ${danger ? "text-(--bad)" : "text-(--muted) hover:text-(--text)"}`}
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
        className="size-4 accent-(--accent-fill)"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}
