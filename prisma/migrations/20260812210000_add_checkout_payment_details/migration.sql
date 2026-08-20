ALTER TABLE "Payment"
  ADD COLUMN "checkout_url" TEXT,
  ADD COLUMN "pix_payload" TEXT,
  ADD COLUMN "pix_qr_base64" TEXT;
