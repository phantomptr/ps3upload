import { ArrowUpDown, FolderOpen, Gamepad2, Info, MonitorPlay, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type Console, EngineGone, type Transfer } from "./api";
import { About } from "./screens/About";
import { ConsoleForm } from "./screens/ConsoleForm";
import { Files } from "./screens/Files";
import { Overview } from "./screens/Overview";
import { Play } from "./screens/Play";
import { Transfers } from "./screens/Transfers";
import { t } from "./strings";
import { Button, Dialog, IconButton, Notice, Spinner } from "./ui";
import { dailyCheck } from "./update";

const TABS = [
  { id: "console", label: t("tab_console"), icon: Gamepad2 },
  { id: "play", label: t("tab_play"), icon: MonitorPlay },
  { id: "files", label: t("tab_files"), icon: FolderOpen },
  { id: "transfers", label: t("tab_transfers"), icon: ArrowUpDown },
] as const;
type Tab = (typeof TABS)[number]["id"];

const CHOSEN = "ps3upload.console";

export function App() {
  const [consoles, setConsoles] = useState<Console[] | null>(null);
  const [chosen, setChosen] = useState(() => localStorage.getItem(CHOSEN));
  const [tab, setTab] = useState<Tab>("console");
  const [path, setPath] = useState("/dev_hdd0");
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [gone, setGone] = useState(false);
  const [adding, setAdding] = useState(false);
  const [about, setAbout] = useState(false);
  const [newer, setNewer] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setTransfers(await api.transfers());
      setGone(false);
    } catch (e) {
      setGone(e instanceof EngineGone);
    }
  }, []);
  const loadConsoles = useCallback(async () => {
    setConsoles(await api.consoles().catch(() => null));
  }, []);

  const active = transfers.filter((j) => j.status === "running" || j.status === "queued").length;
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, active > 0 ? 1000 : 4000);
    return () => clearInterval(timer);
  }, [refresh, active > 0]);
  useEffect(() => {
    void api
      .version()
      .then((v) => dailyCheck(v.version))
      .then(setNewer, () => undefined);
  }, []);
  // Again once the engine is back.
  useEffect(() => {
    if (!gone) void loadConsoles();
  }, [gone, loadConsoles]);

  const console = consoles?.find((c) => c.id === chosen) ?? consoles?.[0];
  const choose = (id: string) => {
    localStorage.setItem(CHOSEN, id);
    setChosen(id);
    setPath("/dev_hdd0");
  };
  const added = (c: Console) => {
    choose(c.id);
    setAdding(false);
    void loadConsoles();
  };
  const sent = () => {
    setTab("transfers");
    void refresh();
  };

  if (gone && !consoles) {
    return (
      <main className="mx-auto max-w-lg p-6">
        <Notice>{t("engine_gone")}</Notice>
      </main>
    );
  }
  if (!consoles) {
    return (
      <main className="grid h-full place-items-center">
        <Spinner />
      </main>
    );
  }
  if (!console) {
    return (
      <main className="mx-auto max-w-lg px-6 py-12">
        <img src="/icon.svg" alt="" className="mb-5 size-14" />
        <h1 className="mb-2 text-2xl font-semibold">{t("welcome")}</h1>
        <p className="mb-6 text-(--muted)">{t("welcome_body")}</p>
        <div className="card p-5">
          <ConsoleForm onSaved={added} />
        </div>
        <Button look="quiet" className="mt-4" icon={<Info size={16} />} onClick={() => setAbout(true)}>
          {t("about")}
        </Button>
        {about && <About newer={newer} onClose={() => setAbout(false)} />}
      </main>
    );
  }

  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className="flex shrink-0 items-center gap-2 border-(--line) bg-(--side) p-3 max-md:border-b md:w-56 md:flex-col md:items-stretch md:border-r">
        <div className="flex items-center gap-2 md:mb-3">
          <select
            aria-label={t("tab_console")}
            className="field min-w-0 md:flex-1"
            value={console.id}
            onChange={(e) => choose(e.target.value)}
          >
            {consoles.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <IconButton label={t("add_ps3")} onClick={() => setAdding(true)}>
            <Plus size={18} />
          </IconButton>
        </div>
        <nav className="flex gap-1 md:flex-col">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={tab === id ? "page" : undefined}
              className="flex min-h-9 items-center gap-3 rounded-lg px-3 text-left hover:bg-(--hover) aria-[current=page]:bg-(--pill) aria-[current=page]:font-medium"
              onClick={() => setTab(id)}
            >
              <Icon size={17} aria-hidden />
              <span className="max-md:sr-only md:flex-1">{label}</span>
              {id === "transfers" && active > 0 && (
                <span className="rounded-full bg-(--accent-fill) px-2 text-xs leading-5 text-white">
                  {active}
                </span>
              )}
            </button>
          ))}
        </nav>
        <button
          type="button"
          className="flex min-h-9 items-center gap-3 rounded-lg px-3 text-left text-(--muted) hover:bg-(--hover) max-md:ml-auto md:mt-auto"
          onClick={() => setAbout(true)}
        >
          <Info size={17} aria-hidden />
          <span className="max-md:sr-only md:flex-1">
            {newer ? t("update_found", { version: newer }) : t("about")}
          </span>
        </button>
      </aside>
      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 md:p-6">
        {gone && (
          <div className="mb-4">
            <Notice>{t("engine_gone")}</Notice>
          </div>
        )}
        {tab === "console" && (
          <Overview
            key={console.id}
            console={console}
            onConsoles={loadConsoles}
            onSent={sent}
            openDrive={(drive) => {
              setPath(drive);
              setTab("files");
            }}
          />
        )}
        {tab === "play" && <Play key={console.id} console={console} />}
        {tab === "files" && (
          <Files console={console} path={path} onPath={setPath} onSent={sent} />
        )}
        {tab === "transfers" && (
          <Transfers transfers={transfers} consoles={consoles} onChange={refresh} />
        )}
      </main>
      {about && <About newer={newer} onClose={() => setAbout(false)} />}
      {adding && (
        <Dialog title={t("add_ps3")} onClose={() => setAdding(false)} footer={null}>
          <ConsoleForm onSaved={added} onCancel={() => setAdding(false)} />
        </Dialog>
      )}
    </div>
  );
}
