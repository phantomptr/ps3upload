import { Disc3, FileBox, FolderCog, Gamepad2, PackagePlus, Square } from "lucide-react";
import { useEffect, useState } from "react";
import {
  api,
  type GameExtra,
  type GameFolder,
  type PackageBuild,
  Refused,
} from "./api";
import { place, size } from "./format";
import { tellWhenBuilt } from "./notices";
import { HowLong } from "./HowLong";
import { LocalPicker } from "./LocalPicker";
import { t } from "./strings";
import { ActionError, Button, Check, Dialog, useAction } from "./ui";

function extraKind(kind: GameExtra["kind"]): string {
  switch (kind) {
    case "update":
      return t("game_folder_extra_update");
    case "dlc":
      return t("game_folder_extra_dlc");
    case "game":
      return t("game_folder_extra_game");
    default:
      return t("game_folder_extra_package");
  }
}

/** Inspect a disc-layout game folder, then either build a package here or copy the game to the PS3. */
export function GameFolderDialog({
  console,
  canCopy,
  start = null,
  onClose,
  onSent,
}: {
  console: string;
  canCopy: boolean;
  /** Dropped on the window, and looked at already. */
  start?: GameFolder | null;
  onClose: () => void;
  onSent: () => void;
}) {
  const [folder, setFolder] = useState<string | null>(null);
  const [info, setInfo] = useState<GameFolder | null>(start);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** The game that is made into a package: it goes on when this window is closed. */
  const [build, setBuild] = useState<PackageBuild | null>(null);
  /** The PS3 has this game already: asked once, then replaced when the person says so. */
  const [there, setThere] = useState(false);
  const [verify, setVerify] = useState(false);
  const inspectAction = useAction();
  const buildAction = useAction();
  const copyAction = useAction();

  const building = build?.state === "running";

  useEffect(() => {
    void api.packageBuild().then(setBuild, () => undefined);
  }, []);
  useEffect(() => {
    if (!building) return;
    const timer = setInterval(() => void api.packageBuild().then(setBuild, () => undefined), 500);
    return () => clearInterval(timer);
  }, [building]);
  // One that ended is told once.
  const close = () => {
    if (building) void tellWhenBuilt();
    else if (build) void api.endPackageBuild().catch(() => undefined);
    onClose();
  };

  const inspect = () =>
    inspectAction.run(async () => {
      if (!folder) return;
      const found = await api.inspectGameFolder(folder);
      setInfo(found);
      setSelected(new Set());
      setThere(false);
    });

  const chooseAnother = () => {
    setInfo(null);
    setSelected(new Set());
    setThere(false);
  };

  const make = (image: boolean) =>
    buildAction.run(async () => {
      if (!info) return;
      setBuild(await api.buildPackage(info.game_dir, image));
    });

  const copy = () =>
    copyAction.run(async () => {
      if (!info) return;
      const extras = info.extras.filter((extra) => selected.has(extra.path)).map((extra) => extra.rel);
      try {
        await api.importGame(console, info.game_dir, extras, { existing: "replace", verify, install: true }, there);
      } catch (e) {
        if (!(e instanceof Refused) || e.status !== 409) throw e;
        setThere(true);
        return;
      }
      onSent();
      close(); // a package that is still being made is told about later
    });

  const toggle = (path: string) => {
    const next = new Set(selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setSelected(next);
  };

  const needsPatch = !!info && !info.eboot_home_ready;
  const patchSelected =
    !!info && info.extras.some((extra) => selected.has(extra.path) && extra.has_eboot);
  const buildBlocked = needsPatch;
  const copyBlocked = !canCopy || (needsPatch && !patchSelected);

  const footer = info ? (
    <>
      <Button className="sm:me-auto" onClick={chooseAnother}>{t("game_folder_back")}</Button>
      <Button onClick={close}>{t("close")}</Button>
      <Button
        look={needsPatch && !patchSelected ? "primary" : undefined}
        icon={<Disc3 size={16} />}
        busy={buildAction.busy}
        disabled={building}
        onClick={() => make(true)}
      >
        {t("game_folder_image")}
      </Button>
      <Button
        icon={<FileBox size={16} />}
        busy={buildAction.busy}
        disabled={buildBlocked || building}
        title={buildBlocked ? t("game_folder_build_blocked") : undefined}
        onClick={() => make(false)}
      >
        {t("game_folder_build")}
      </Button>
      <Button
        look={there ? "danger" : needsPatch && !patchSelected ? undefined : "primary"}
        icon={<PackagePlus size={16} />}
        busy={copyAction.busy}
        disabled={copyBlocked}
        onClick={copy}
      >
        {copyAction.busy ? t("game_folder_copying") : t(there ? "game_folder_replace" : "game_folder_copy")}
      </Button>
    </>
  ) : (
    <>
      <Button onClick={close}>{t("close")}</Button>
      <Button
        look="primary"
        icon={<FolderCog size={16} />}
        busy={inspectAction.busy}
        disabled={!folder}
        onClick={inspect}
      >
        {t("game_folder_inspect")}
      </Button>
    </>
  );

  return (
    <Dialog wide title={t("game_folder_title")} onClose={close} footer={footer}>
      <Build build={build} onStop={() => void api.endPackageBuild().catch(() => undefined)} />
      {!info ? (
        <>
          <p className="mb-3 text-(--muted)">{t("game_folder_pick")}</p>
          <LocalPicker onFolder={setFolder} />
          <ActionError text={inspectAction.error} />
        </>
      ) : (
        <div className="pb-2">
          <section className="rounded-lg border border-(--line) p-4">
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-(--hover) text-(--accent)">
                <Gamepad2 size={20} aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="font-semibold break-words">{info.title}</h2>
                <p className="text-xs text-(--muted)">
                  {[
                    info.title_id,
                    info.version && t("game_folder_version", { version: info.version }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            </div>
            <p className="mt-3 text-xs font-medium text-(--muted)">{t("game_folder_required")}</p>
            <p className="text-sm break-all"><bdi dir="ltr">{info.game_dir}</bdi></p>
            <p className="mt-1 text-sm text-(--muted)">
              {t("game_folder_files", {
                files: info.files,
                size: size(info.bytes),
              })}
            </p>
          </section>

          {info.extras.length > 0 && (
            <section className="mt-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold">{t("game_folder_extras")}</h3>
                  <p className="text-xs text-(--muted)">{t("game_folder_extras_body")}</p>
                  <p className="mt-1 text-xs text-(--warn)">{t("game_folder_extras_care")}</p>
                </div>
                <div className="flex gap-1">
                  <Button
                    className="min-h-8 px-3 text-xs"
                    onClick={() =>
                      setSelected(
                        new Set(
                          info.extras
                            .filter((e) => e.kind === "dlc" && e.readable)
                            .map((e) => e.path),
                        ),
                      )
                    }
                  >
                    {t("game_folder_select_dlc")}
                  </Button>
                  <Button
                    className="min-h-8 px-3 text-xs"
                    onClick={() => setSelected(new Set())}
                  >
                    {t("game_folder_clear")}
                  </Button>
                </div>
              </div>
              <ul className="mt-2 grid gap-2">
                {info.extras.map((extra) => (
                  <li key={extra.path}>
                    <label className="flex items-start gap-3 rounded-lg border border-(--line) p-3">
                      <input
                        type="checkbox"
                        className="mt-1 size-4 shrink-0 accent-(--color-accent-solid)"
                        checked={selected.has(extra.path)}
                        disabled={!extra.readable}
                        onChange={() => toggle(extra.path)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          <span className="break-words">{extra.title}</span>
                          <span className="rounded-full bg-(--hover) px-2 py-0.5 text-[11px] text-(--muted)">
                            {extraKind(extra.kind)}
                          </span>
                          {extra.has_eboot && (
                            <span className="rounded-full bg-(--hover) px-2 py-0.5 text-[11px] text-(--good)">
                              {t("game_folder_extra_eboot")}
                            </span>
                          )}
                        </span>
                        <span className="mt-0.5 block text-xs text-(--muted)">
                          {extra.readable
                            ? [extra.version && `v${extra.version}`, size(extra.bytes), extra.rel]
                                .filter(Boolean)
                                .join(" · ")
                            : t("game_folder_extra_unreadable")}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {info.omitted.length > 0 && (
            <section className="mt-5">
              <h3 className="font-semibold">{t("game_folder_skip")}</h3>
              <ul className="mt-2 grid gap-1 text-sm text-(--muted)">
                {info.omitted.map((item) => (
                  <li key={item.name} className="flex justify-between gap-3">
                    <span>
                      {item.name} —{" "}
                      {t(
                        item.kind === "firmware_update"
                          ? "game_folder_skip_update"
                          : "game_folder_skip_videos",
                      )}
                    </span>
                    <span className="shrink-0">{size(item.bytes)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {canCopy && (
            <HowLong
              console={console}
              bytes={info.extras.reduce((n, e) => n + (selected.has(e.path) ? e.bytes : 0), info.bytes)}
              files={info.files}
            />
          )}
          <p className="mt-5 text-xs text-(--muted)">
            {t("game_folder_image_hint", { choose: t("choose_disc"), games: t("nav_games") })}
          </p>
          {info.eboot_home_ready ? (
            <p className="mt-5 text-xs text-(--muted)">
              {t("game_folder_pkg_hint", { name: `${info.title_id}.pkg` })}
            </p>
          ) : (
            <p className="mt-5 rounded-lg border border-(--line) p-3 text-xs text-(--warn)">
              {t("game_folder_build_blocked")}
            </p>
          )}
          {!canCopy && (
            <p className="mt-2 text-xs text-(--warn)">{t("game_folder_no_helper")}</p>
          )}
          {canCopy && needsPatch && !patchSelected && (
            <p className="mt-2 text-xs text-(--warn)">{t("game_folder_patch_required")}</p>
          )}
          {canCopy && (
            <div className="mt-2">
              <Check label={t("opt_verify")} checked={verify} onChange={setVerify} />
              <p className="text-xs text-(--muted)">{t("game_folder_copy_hint")}</p>
            </div>
          )}
          {info.warnings.includes("needs_home_executable") && (
            <p className="mt-4 rounded-lg border border-(--line) p-3 text-xs text-(--warn)">
              {t("game_folder_warn_exec")}
            </p>
          )}
          {info.warnings.includes("links_ignored") && (
            <p className="mt-2 text-xs text-(--muted)">
              {t("game_folder_warn_links", { count: info.links })}
            </p>
          )}
          <ActionError text={buildAction.error} />
          <ActionError text={copyAction.error} />
          {there && (
            <p role="alert" className="mt-3 rounded-lg border border-(--warn) p-3 text-sm">
              {t("game_folder_there", { name: info.title })}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** How far the package is, or what came of it. */
function Build({ build, onStop }: { build: PackageBuild | null; onStop: () => void }) {
  if (!build) return null;
  const percent = Math.floor((build.bytes_done / Math.max(1, build.bytes_total)) * 100);
  return (
    <section className="mb-4 rounded-lg border border-(--line) bg-(--hover) p-4">
      {build.state === "running" ? (
        <>
          <div className="flex items-center gap-3">
            <p className="min-w-0 flex-1 truncate font-medium">{t(build.image ? "game_folder_building_image" : "game_folder_building", { name: build.title })}</p>
            <span className="text-(--muted) tabular-nums">{percent}%</span>
            <Button className="min-h-8 px-3 text-xs" icon={<Square size={13} />} onClick={onStop}>
              {t("play_stop")}
            </Button>
          </div>
          <progress className="mt-3" aria-label={build.title} max={100} value={percent} />
          <p className="mt-2 text-xs text-(--muted)">{t("game_folder_building_hint")}</p>
        </>
      ) : (
        <p role="status" className={`break-words ${build.state === "failed" ? "text-(--bad)" : ""}`}>
          {build.package
            ? t(build.image ? "game_folder_built_image" : "game_folder_built", { path: place(build.package.path), size: size(build.package.bytes) })
            : (build.error ?? t("game_folder_build_stopped"))}
        </p>
      )}
    </section>
  );
}
