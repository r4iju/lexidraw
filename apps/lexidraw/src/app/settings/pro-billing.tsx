"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "~/components/ui/button";
import { useTRPC } from "~/trpc/react";
import type { ProStatus } from "./pro-trial";
export function ProBillingDetails({
  billing,
  eligible,
  renewalAt = null,
}: {
  billing: ProStatus["billing"];
  eligible: ProStatus["eligible"];
  renewalAt?: ProStatus["renewalAt"];
}) {
  if (!eligible)
    return <p>Pro Coming soon. Public purchases are unavailable.</p>;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <h4 className="font-semibold">Sandbox/test payment</h4>
      <p>
        {renewalAt !== null
          ? "Current allowance period"
          : "Current sandbox trial offer"}
        : ${billing.monthlyUsd.toLocaleString("en-US")}/month ·{" "}
        {billing.monthlyCredits.toLocaleString("en-US")} credits per period.
        Test payment only, no customer charge. No annual plan, top-ups, overage
        or rollover.
      </p>
      {billing.source === "apple" && (
        <p>
          Apple sandbox subscription. Purchase and restore use a dedicated
          internal iOS test build.
        </p>
      )}
      <p>
        {billing.appleAvailable
          ? "Apple sandbox purchase and restore are available only in the internal iOS test build."
          : "Apple sandbox billing unavailable. Use an internal iOS test build after external setup is verified."}
      </p>
      {!billing.available && (
        <p>
          Web sandbox checkout unavailable. External test setup is missing or
          unsupported.
        </p>
      )}
      <p>
        Status:{" "}
        {billing.state === "none"
          ? "No sandbox subscription"
          : billing.state.replaceAll("_", " ")}
      </p>
      {billing.expiresAt && (
        <p>
          {billing.cancelAtEnd && billing.state === "active"
            ? "Ends at period expiry"
            : "Period expiry"}
          : {new Date(billing.expiresAt).toISOString().slice(0, 10)}
        </p>
      )}
      <p>
        Billing does not enable an unavailable Pro capability. Your account
        allowance is shared with iOS. Saved playback, local AI and your own key
        remain available after expiry.
      </p>
    </div>
  );
}
export function ProBillingSection({ status }: { status: ProStatus }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const checkout = useMutation(
    trpc.pro.sandboxCheckout.mutationOptions({
      onSuccess: async (data) => {
        await queryClient.invalidateQueries(trpc.pro.status.queryFilter());
        window.location.assign(data.url);
      },
    }),
  );
  const management = useMutation(
    trpc.pro.sandboxManagement.mutationOptions({
      onSuccess: async (data) => {
        await queryClient.invalidateQueries(trpc.pro.status.queryFilter());
        window.location.assign(data.url);
      },
    }),
  );
  const pending = checkout.isPending || management.isPending;
  return (
    <section className="flex flex-col gap-3" aria-label="Sandbox billing">
      <ProBillingDetails
        billing={status.billing}
        eligible={status.eligible}
        renewalAt={status.renewalAt}
      />
      {status.eligible && status.billing.available && (
        <div className="flex gap-2">
          {status.billing.canCheckout === true ? (
            <Button disabled={pending} onClick={() => checkout.mutate({})}>
              Buy sandbox subscription
            </Button>
          ) : null}
          {status.billing.canManageWeb === true && (
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => management.mutate({})}
            >
              Manage sandbox subscription
            </Button>
          )}
        </div>
      )}
      {(checkout.isError || management.isError) && (
        <p role="alert">
          Sandbox billing could not open. Try again after refreshing your
          account status.
        </p>
      )}
    </section>
  );
}
