import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PaymentRequestDetailedInfo } from "@/components/payment-request/PaymentRequestDetailedInfo";
import { ToastProvider } from "@/components/Toast";

const data = {
  billNo: "",
  amount: "",
  currencyCode: "HKD",
  description: "",
  contact: "",
  xero_contact_id: "",
  accountCode: "",
  invoiceDate: "",
  dueDate: "",
};

describe("the Payment No. field while editing", () => {
  it("prompts for a number without showing another company's (2026-12-25)", () => {
    render(
      <ToastProvider>
        <PaymentRequestDetailedInfo data={data} isEditing />
      </ToastProvider>,
    );

    const field = screen.getByLabelText(/Payment No\./);
    expect(field).toHaveAttribute("placeholder", "Enter a payment number");
    expect(field.getAttribute("placeholder")).not.toMatch(/MBI/);
  });
});
