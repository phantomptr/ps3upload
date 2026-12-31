import { Radar } from "lucide-react";
import { type ReactNode, useState } from "react";
import { api, type Console, type Found } from "../api";
import { t } from "../strings";
import { ActionError, Button, Check, Field, useAction } from "../ui";

/** Adds a PS3, found or by address, or changes one. */
export function ConsoleForm({
  console,
  onSaved,
  onCancel,
  extra,
}: {
  console?: Console;
  onSaved: (saved: Console) => void;
  onCancel?: () => void;
  /** Stands beside the buttons. */
  extra?: ReactNode;
}) {
  const [host, setHost] = useState(console?.host ?? "");
  const [name, setName] = useState(console?.name ?? "");
  const [password, setPassword] = useState("");
  const [forget, setForget] = useState(false);
  const [found, setFound] = useState<Found[] | null>(null);
  const scan = useAction();
  const save = useAction();

  const submit = () =>
    save.run(async () => {
      const input = {
        host,
        name,
        password: forget ? "" : password || undefined,
      };
      onSaved(console ? await api.editConsole(console.id, input) : await api.addConsole(input));
    });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {!console && (
        <div className="mb-5" aria-live="polite">
          <Button
            icon={<Radar size={16} />}
            busy={scan.busy}
            onClick={() => scan.run(async () => setFound(await api.discover()))}
          >
            {scan.busy ? t("scanning") : t("scan")}
          </Button>
          <ActionError text={scan.error} />
          {found?.length === 0 && <p className="mt-3 text-(--muted)">{t("scan_none")}</p>}
          {found && found.length > 0 && (
            <ul className="mt-3 flex flex-col gap-2">
              {found.map((f) => (
                <li key={f.host}>
                  <button
                    type="button"
                    aria-pressed={host === f.host}
                    className="card flex w-full items-center justify-between px-4 py-3 text-start hover:bg-(--float) aria-pressed:border-(--accent)!"
                    onClick={() => setHost(f.host)}
                  >
                    <span className="font-medium">{f.host}</span>
                    <span className="text-xs text-(--muted)">{f.what}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <Field
        label={t("address")}
        hint={t("address_hint")}
        placeholder="192.168.1.50"
        required
        value={host}
        onChange={(e) => setHost(e.target.value)}
      />
      <Field
        label={t("name")}
        placeholder="PS3"
        maxLength={60}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {/* PS3Upload's own way needs none. */}
      <details className="mt-3" open={console?.has_password || undefined}>
        <summary className="cursor-pointer text-sm text-(--muted) hover:text-(--color-text)">{t("password_for")}</summary>
        <Field
          label={t("password")}
          hint={console?.has_password ? t("password_kept") : t("password_hint")}
          type="password"
          maxLength={20}
          autoComplete="new-password"
          disabled={forget}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {console?.has_password && (
          <Check label={t("password_forget")} checked={forget} onChange={setForget} />
        )}
      </details>
      <ActionError text={save.error} />
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {extra}
        {onCancel && <Button onClick={onCancel}>{t("cancel")}</Button>}
        <Button look="primary" type="submit" busy={save.busy} disabled={!host.trim()}>
          {console ? t("save") : t("add")}
        </Button>
      </div>
    </form>
  );
}
