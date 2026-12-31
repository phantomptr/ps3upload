import { Smartphone, X } from "lucide-react";
import { type Console } from "../api";
import { t } from "../strings";
import { ActionError, Button, Card, Confirm, IconButton, useAction } from "../ui";
import { closePhones, decide, openPhones, stillWaits, usePhones } from "./phones";

/** A phone in the same network as the controller. */
export function PhoneCard({ console }: { console: Console }) {
  const { invitation, phones } = usePhones();
  const { busy, error, run } = useAction();
  const waiting = phones.find((p) => !p.allowed);
  return (
    <Card icon={Smartphone} title={t("phone_title")}>
      {!invitation ? (
        <>
          <p className="mb-3 text-sm text-(--muted)">{t("phone_about")}</p>
          <Button busy={busy} icon={<Smartphone size={16} />} onClick={() => run(() => openPhones(console.id))}>
            {t("phone_start")}
          </Button>
        </>
      ) : (
        <div className="flex flex-wrap items-start gap-5">
          <svg viewBox={`-3 -3 ${invitation.size + 6} ${invitation.size + 6}`} role="img" aria-label={t("phone_code")} className="w-44 shrink-0 rounded-xl bg-white" shapeRendering="crispEdges">
            <path d={invitation.path} fill="#000" />
          </svg>
          <div className="min-w-48 flex-1">
            <p className="text-sm">{t("phone_scan")}</p>
            <ul className="my-3 divide-y divide-(--line)">
              {phones
                .filter((p) => p.allowed)
                .map((p) => (
                  <li key={p.id} className="flex items-center gap-2 py-1">
                    <span className="size-2 rounded-full bg-(--good)" aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                    <IconButton label={`${t("phone_away")}: ${p.name}`} onClick={() => decide(p.id, false)}>
                      <X size={16} />
                    </IconButton>
                  </li>
                ))}
            </ul>
            <Button onClick={closePhones}>{t("phone_end")}</Button>
          </div>
        </div>
      )}
      <ActionError text={error} />
      {waiting && (
        <Confirm
          key={waiting.id}
          title={t("phone_ask", { name: waiting.name })}
          body={t("phone_ask_body")}
          yes={t("phone_allow")}
          onYes={async () => decide(waiting.id, true)}
          onClose={() => {
            // Also called after a yes, when it is in already.
            setTimeout(() => stillWaits(waiting.id) && decide(waiting.id, false), 400);
          }}
        />
      )}
    </Card>
  );
}
