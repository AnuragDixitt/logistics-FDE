import { calculateSettlement, type Trip } from "./data";

export type PaymentFollowup = {
  tripId: string;
  customer: string;
  invoice: Trip["invoice"];
  amountDue: number;
  paymentAgeDays: number;
  priority: "Low" | "Medium" | "High";
  message: string;
};

type PaymentPriority = PaymentFollowup["priority"];

export function buildPaymentFollowups(trips: Trip[]): PaymentFollowup[] {
  const priorityOrder = { High: 0, Medium: 1, Low: 2 };

  return trips
    .filter((trip) => trip.invoice !== "Paid" && (trip.invoice !== "Not raised" || trip.pod === "Verified"))
    .map((trip) => {
      const settlement = calculateSettlement(trip);
      // Mirror the server's build_followup (services/api/domain.py) exactly so the
      // offline/Local-demo view matches the API: Medium also covers "Partially paid",
      // and "amount due" is the OUTSTANDING balance (net of payments), not the gross
      // receivable.
      const priority: PaymentPriority =
        trip.paymentAgeDays > 21
          ? "High"
          : trip.invoice === "Raised" || trip.invoice === "Approved" || trip.invoice === "Partially paid"
            ? "Medium"
            : "Low";

      let message: string;
      if (trip.invoice === "Not raised") {
        message = `Raise invoice for ${trip.id} after POD verification.`;
      } else if (trip.invoice === "Partially paid") {
        message = `Partial payment received for ${trip.id}: ${trip.customer} still owes Rs ${settlement.amountOutstanding.toLocaleString("en-IN")} of Rs ${settlement.receivable.toLocaleString("en-IN")}.`;
      } else {
        message = `Payment follow-up for ${trip.id}: ${trip.customer} owes Rs ${settlement.amountOutstanding.toLocaleString("en-IN")}.`;
      }

      return {
        tripId: trip.id,
        customer: trip.customer,
        invoice: trip.invoice,
        amountDue: settlement.amountOutstanding,
        paymentAgeDays: trip.paymentAgeDays,
        priority,
        message
      };
    })
    .sort(
      (a, b) =>
        priorityOrder[a.priority] - priorityOrder[b.priority] ||
        b.paymentAgeDays - a.paymentAgeDays
    );
}
