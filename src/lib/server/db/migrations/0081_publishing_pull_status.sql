-- Pull-channel status visibility: the only honest end-to-end signal for a pull
-- channel is "did a consumer actually fetch?". The Pull-API stamps this column
-- on every authenticated request; the settings UI shows "last pulled at".
ALTER TABLE "publishing_channels" ADD COLUMN "last_pulled_at" timestamp with time zone;
