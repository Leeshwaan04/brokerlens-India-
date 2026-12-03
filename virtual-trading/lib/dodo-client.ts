// Pure client-safe helpers for Dodo checkout and return confirmation handling.

export function isRetryableConfirmStatus(status: number | null): boolean {
  return status === null || status === 202 || status === 429 || status >= 500;
}

export function checkoutErrorMessage(status: number | null, serverError?: unknown): string {
  if (typeof serverError === "string" && serverError.trim().length > 0) {
    return serverError;
  }
  if (status === null) {
    return "Network error while starting payment. Please try again.";
  }
  if (status >= 500) {
    return "Payment server is temporarily busy. Please try again in a moment.";
  }
  return "Could not start the payment.";
}
