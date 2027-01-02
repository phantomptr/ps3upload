import { Cable, Plus } from "lucide-react";
import { useState } from "react";
import { api, type Console } from "../api";
import { playing, stop } from "../play/session";
import type { Live } from "../status";
import { t } from "../strings";
import { Badge, Button, Card, Confirm, Page } from "../ui";
import { ConsoleForm } from "./ConsoleForm";

export function Connection({
  consoles,
  console,
  live,
  onChoose,
  onAdd,
  onConsoles,
}: {
  consoles: Console[];
  console: Console;
  live: Live;
  onChoose: (id: string) => void;
  onAdd: () => void;
  onConsoles: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  const [saved, setSaved] = useState(0);
  return (
    <Page
      icon={Cable}
      title={t("nav_connection")}
      about={t("connection_about")}
      actions={
        <Button look="primary" icon={<Plus size={16} />} onClick={onAdd}>
          {t("add_ps3")}
        </Button>
      }
    >
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card icon={Cable} title={t("connection_all")}>
          <ul className="space-y-1">
            {consoles.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  aria-pressed={c.id === console.id}
                  onClick={() => onChoose(c.id)}
                  className="flex min-h-12 w-full items-center gap-3 rounded-(--radius-field) px-3 text-start hover:bg-(--hover) aria-pressed:bg-(--pill)"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{c.name}</span>
                    <span className="block truncate text-xs text-(--muted)">{c.host}</span>
                  </span>
                  {c.id === console.id && live.light !== "idle" && (
                    <Badge tone={live.light}>
                      {t(live.light === "good" ? "connected" : "offline_short")}
                    </Badge>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </Card>
        <Card title={t("edit_ps3", { name: console.name })}>
          <ConsoleForm
            key={`${console.id} ${saved}`}
            console={console}
            onSaved={() => {
              setSaved(saved + 1);
              onConsoles();
            }}
            extra={
              <Button look="danger" className="me-auto" onClick={() => setRemoving(true)}>
                {t("remove_ps3")}
              </Button>
            }
          />
        </Card>
      </div>
      {removing && (
        <Confirm
          title={t("remove_ask", { name: console.name })}
          body={t("remove_body")}
          yes={t("remove_ps3")}
          onYes={async () => {
            await api.removeConsole(console.id);
            if (playing()?.console.id === console.id) stop();
            onConsoles();
          }}
          onClose={() => setRemoving(false)}
        />
      )}
    </Page>
  );
}
