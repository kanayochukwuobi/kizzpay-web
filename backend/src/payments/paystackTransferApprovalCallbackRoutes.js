import { timingSafeEqual } from "node:crypto";
import { Router } from "express";

const REFERENCE_PATTERN = /^kizzpay_wd_[a-f0-9]{32}$/;

function matchesSecret(candidate, expected) {
  if (typeof candidate !== "string" || typeof expected !== "string") return false;
  const candidateBuffer = Buffer.from(candidate, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  return candidateBuffer.length === expectedBuffer.length
    && timingSafeEqual(candidateBuffer, expectedBuffer);
}

export function createPaystackTransferApprovalCallbackRouter({ withdrawalService, approvalToken }) {
  if (!withdrawalService || typeof withdrawalService.validatePaystackTransferApproval !== "function"
    || typeof approvalToken !== "string" || Buffer.byteLength(approvalToken, "utf8") < 32) {
    throw new TypeError("Paystack Test Mode approval requires a service and a 32-byte URL token.");
  }

  const router = Router();
  router.post("/:token", async (req, res) => {
    if (!matchesSecret(req.params.token, approvalToken)) {
      return res.status(404).json({});
    }

    const payload = req.body && typeof req.body === "object" ? req.body : {};
    const reference = payload.reference;
    const amountMinor = payload.amount;
    const recipientCode = payload.recipient;
    const source = payload.source;

    if (typeof reference !== "string" || !REFERENCE_PATTERN.test(reference)
      || !Number.isSafeInteger(amountMinor) || amountMinor <= 0
      || typeof recipientCode !== "string" || !/^RCP_[A-Za-z0-9_-]{4,100}$/.test(recipientCode)
      || source !== "balance") {
      return res.status(400).json({});
    }

    try {
      const approved = await withdrawalService.validatePaystackTransferApproval({
        reference, amountMinor, recipientCode, source,
      });
      return res.status(approved === true ? 200 : 400).json({});
    } catch {
      return res.status(400).json({});
    }
  });
  return router;
}
