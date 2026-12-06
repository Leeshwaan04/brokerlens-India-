import type { RankedBroker } from "@/lib/cost-replay";
import { goHref, type BrokerRow } from "@/lib/brokers";
import type { CtaPlacement } from "@/lib/schema";
import { switchBrokerAction } from "@/app/(app)/actions";
import { inr, signedInr } from "@/lib/format";
import { buttonClass, cx, Pill } from "./ui";
import { SubmitButton } from "./SubmitButton";

// Brokers ranked by what the same trades cost at each, cheapest first. The
// order comes only from rankBrokersForFills (cost, then name), never from
// partner status, and every row gets the same "open an account" link.
export function RankingTable({
  rows,
  brokers,
  placement,
  currentId,
  baselineTotal,
  allowSwitch = false,
}: {
  rows: RankedBroker[];
  brokers: Map<string, BrokerRow>;
  placement: CtaPlacement;
  currentId?: string;
  baselineTotal?: number;
  allowSwitch?: boolean;
}) {
  return (
    <div className="md:overflow-x-auto md:rounded-xl md:border md:border-line">
      <table className="block w-full text-sm md:table md:min-w-[900px]">
        <thead className="hidden whitespace-nowrap bg-sub text-left text-xs uppercase tracking-wide text-muted md:table-header-group">
          <tr>
            <th className="px-4 py-3 font-medium">#</th>
            <th className="px-4 py-3 font-medium">Broker</th>
            <th className="px-4 py-3 text-right font-medium">Brokerage</th>
            <th className="px-4 py-3 text-right font-medium">DP charges</th>
            <th className="px-4 py-3 text-right font-medium">Taxes and fees</th>
            <th className="px-4 py-3 text-right font-medium">Total</th>
            {baselineTotal !== undefined && <th className="px-4 py-3 text-right font-medium">vs yours</th>}
            <th className="px-4 py-3 font-medium">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="flex flex-col gap-3 md:table-row-group md:divide-y md:divide-line md:whitespace-nowrap md:bg-raised">
          {rows.map((r) => {
            const b = brokers.get(r.id);
            const isCurrent = r.id === currentId;
            const diff = baselineTotal !== undefined ? r.totalCharges - baselineTotal : 0;
            return (
              <tr
                key={r.id}
                className={cx(
                  "grid grid-cols-3 gap-x-3 gap-y-2.5 rounded-xl border border-line bg-raised p-4 md:table-row md:rounded-none md:border-0 md:p-0",
                  isCurrent && "border-accent/40 bg-accent-soft/60",
                  r.rank === 1 && !isCurrent && "border-up/40 bg-up-soft/50",
                )}
              >
                <td className="num order-2 flex items-start justify-end text-muted md:table-cell md:px-4 md:py-3 md:text-left">
                  <span className="mr-0.5 text-xs md:hidden">#</span>
                  {r.rank}
                </td>
                <td className="col-span-2 order-1 min-w-0 md:table-cell md:px-4 md:py-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-ink">{r.brand}</span>
                    {r.rank === 1 && <Pill tone="up">Lowest cost</Pill>}
                    {isCurrent && <Pill tone="accent">Your practice broker</Pill>}
                    {b && !b.feeScheduleComplete && <Pill tone="warn">Indicative</Pill>}
                  </div>
                  {b?.dematAmc != null && Number(b.dematAmc) > 0 && (
                    <div className="num mt-0.5 text-xs text-muted">Plus {inr(Number(b.dematAmc))} a year demat AMC</div>
                  )}
                </td>
                <td className="num order-4 text-ink md:table-cell md:px-4 md:py-3 md:text-right">
                  <span className="block text-[11px] text-muted md:hidden">Brokerage</span>
                  {inr(r.brokerage)}
                </td>
                <td className="num order-4 text-ink md:table-cell md:px-4 md:py-3 md:text-right">
                  <span className="block text-[11px] text-muted md:hidden">DP charge</span>
                  {inr(r.dpCharges)}
                </td>
                <td className="num order-4 text-right text-ink md:table-cell md:px-4 md:py-3">
                  <span className="block text-[11px] text-muted md:hidden">Taxes &amp; fees</span>
                  {inr(r.taxesAndFees)}
                </td>
                <td className={cx("num order-3 font-semibold text-ink md:table-cell md:px-4 md:py-3 md:text-right", baselineTotal !== undefined ? "col-span-2" : "col-span-3 flex items-baseline justify-between")}>
                  <span className="mr-1.5 text-xs font-normal text-muted md:hidden">Total</span>
                  {inr(r.totalCharges)}
                </td>
                {baselineTotal !== undefined && (
                  <td
                    className={cx(
                      "num order-3 text-right md:table-cell md:px-4 md:py-3",
                      diff < -0.005 ? "text-up" : diff > 0.005 ? "text-down" : "text-muted",
                    )}
                  >
                    {isCurrent ? "-" : signedInr(diff)}
                  </td>
                )}
                <td className="col-span-3 order-5 pt-1 md:table-cell md:px-4 md:py-3 md:pt-3">
                  <div className="flex flex-wrap justify-end gap-2">
                    {allowSwitch && !isCurrent && (
                      <form action={switchBrokerAction} className="flex-1 md:flex-initial">
                        <input type="hidden" name="brokerId" value={r.id} />
                        <input type="hidden" name="returnTo" value="/costs" />
                        <SubmitButton className={cx(buttonClass("ghost", "sm"), "w-full md:w-auto")} pendingLabel="Switching…">
                          Practise with
                        </SubmitButton>
                      </form>
                    )}
                    <a
                      href={goHref(r.id, placement)}
                      target="_blank"
                      rel="noopener sponsored nofollow"
                      className={cx(buttonClass(r.rank === 1 ? "primary" : "secondary", "sm"), "flex-1 md:flex-initial")}
                    >
                      Open account
                    </a>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
