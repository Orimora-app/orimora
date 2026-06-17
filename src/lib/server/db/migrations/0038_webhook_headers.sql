ALTER TABLE "webhook_deliveries"
  ADD COLUMN "request_headers" text,
  ADD COLUMN "response_headers" text;
