import { Disc3, FolderCog, FolderUp, Link, type LucideIcon, PackagePlus, Send as Icon, Upload } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { Console, LocalEntry } from "../api";
import { DiscDialog } from "../DiscDialog";
import { GameFolderDialog } from "../GameFolderDialog";
import { asked, href } from "../nav";
import { placeName } from "../places";
import { SendDialog } from "../SendDialog";
import { LinkDialog } from "../UnpackDialog";
import type { Live } from "../status";
import { t } from "../strings";
import { Button, Page } from "../ui";

export const PACKAGES = "/dev_hdd0/packages";

const OPEN = ["package", "disc", "link", "files", "game"] as const;
const wanted = () => OPEN.find((o) => o === asked("open")) ?? null;

function Way(p: { icon: LucideIcon; title: string; body: string; children: ReactNode }) {
  return (
    <section className="card flex flex-col items-start p-5">
      <span className="mb-4 grid size-11 place-items-center rounded-2xl bg-(--color-accent-soft) text-(--accent)">
        <p.icon size={20} aria-hidden />
      </span>
      <h2 className="text-base font-semibold tracking-[-0.01em]">{p.title}</h2>
      <p className="mt-1 mb-5 flex-1 text-(--muted) [overflow-wrap:anywhere]">{p.body}</p>
      {p.children}
    </section>
  );
}

export function Send({
  console,
  live,
  path,
  onSent,
  onArchive,
  onFound,
}: {
  console: Console;
  live: Live;
  path: string;
  onSent: () => void;
  onArchive: (archive: LocalEntry) => void;
  /** What came from a link. */
  onFound: (entries: LocalEntry[]) => void;
}) {
  const [open, setOpen] = useState(wanted);
  // Asked for in the search window while this screen is open.
  useEffect(() => {
    const changed = () => setOpen((now) => wanted() ?? now);
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  const close = () => {
    setOpen(null);
    // Or the same wish again would change nothing.
    if (asked("open")) history.replaceState(null, "", href("send"));
  };
  const { status } = live;
  const only = status?.can_install === false;
  // The root is a list of drives: nothing goes there.
  const into = path === "/" ? "/dev_hdd0" : path;
  return (
    <Page icon={Icon} title={t("nav_install")} about={t("send_about")}>
      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        <Way
          icon={PackagePlus}
          title={t(only ? "send_package_only" : "send_package")}
          body={t(
            only
              ? "send_package_only_body"
              : status?.helper
                ? "send_package_stream_body"
                : "send_package_body",
          )}
        >
          <Button look="primary" icon={<PackagePlus size={16} />} onClick={() => setOpen("package")}>
            {t("choose_package")}
          </Button>
        </Way>
        <Way icon={Disc3} title={t("send_disc")} body={t("send_disc_body")}>
          <Button look="primary" icon={<Disc3 size={16} />} onClick={() => setOpen("disc")}>
            {t("choose_disc")}
          </Button>
        </Way>
        <Way icon={Link} title={t("link_title")} body={t("link_about")}>
          <Button icon={<Link size={16} />} onClick={() => setOpen("link")}>
            {t("link_enter")}
          </Button>
        </Way>
        <Way icon={FolderUp} title={t("send_files")} body={t("send_files_body", { path: placeName(into) })}>
          <Button icon={<FolderUp size={16} />} onClick={() => setOpen("files")}>
            {t("choose_files")}
          </Button>
        </Way>
        <Way icon={FolderCog} title={t("game_folder_card")} body={t("game_folder_card_body")}>
          <Button icon={<FolderCog size={16} />} onClick={() => setOpen("game")}>
            {t("game_folder_open")}
          </Button>
        </Way>
      </div>
      <div className="mt-4 hidden flex-col items-center gap-2 rounded-(--radius-panel) border-2 border-dashed border-(--color-border-strong) px-6 py-10 text-center text-(--muted) md:flex">
        <Upload size={24} aria-hidden />
        <p>{t("drop_about")}</p>
      </div>
      {(open === "package" || open === "files") && (
        <SendDialog
          console={console.id}
          into={open === "package" ? PACKAGES : into}
          packages={open === "package"}
          canInstall={!only}
          onClose={close}
          onSent={onSent}
          onArchive={(archive) => {
            close();
            onArchive(archive);
          }}
        />
      )}
      {open === "link" && (
        <LinkDialog
          onClose={close}
          onFound={(entries) => {
            close();
            onFound(entries);
          }}
        />
      )}
      {open === "disc" && (
        <DiscDialog console={console.id} drives={status?.volumes ?? []} onClose={close} onSent={onSent} />
      )}
      {open === "game" && (
        <GameFolderDialog
          console={console.id}
          canCopy={!!status?.helper}
          onClose={close}
          onSent={onSent}
        />
      )}
    </Page>
  );
}
